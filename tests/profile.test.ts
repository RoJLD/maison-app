import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createMaison } from "../src/api/maison.ts";
import { Accounts } from "../src/auth/accounts.ts";
import type { WebAuthnLib } from "../src/auth/passkeys.ts";
import { authFrom, hostAllowed, viaHostFrom } from "../src/node/server.ts";
import { envWithProfile, readProfile } from "../src/node/profile.ts";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { Store } from "../src/store/store.ts";
import { counter, memoryDb, NOW } from "./app-helpers.ts";

const ROOM = { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 };

const ORIGIN = "https://pc.example.ts.net:8810";

const file = (content: string) => {
  const dir = mkdtempSync(join(tmpdir(), "maison-profile-"));
  const path = join(dir, "profile.json");
  writeFileSync(path, content);
  return path;
};

describe("the deploy profile", () => {
  it("is local without a file, network with its https origin, and refused when malformed", () => {
    expect(readProfile(join(tmpdir(), "no-such-dir-maison", "profile.json"))).toEqual({ profile: "local" });
    expect(readProfile(file(JSON.stringify({ profile: "network", origin: ORIGIN })))).toEqual({ profile: "network", origin: ORIGIN });
    expect(readProfile(file('{"profile":"local"}'))).toEqual({ profile: "local" });
    expect(() => readProfile(file("{nope"))).toThrow(/not JSON/);
    expect(() => readProfile(file('{"profile":"network","origin":"http://pc:8810"}'))).toThrow(/https origin/);
    expect(() => readProfile(file('{"profile":"cloud"}'))).toThrow(/local or network/);
  });

  it("gives the network profile's environment: passkeys at its origin, labels to it, the local household adopted", () => {
    const env = envWithProfile({}, { profile: "network", origin: ORIGIN });
    expect(env).toEqual({ MAISON_AUTH: "passkey", MAISON_ORIGIN: ORIGIN, MAISON_PUBLIC_ORIGIN: ORIGIN, MAISON_ADOPT_LOCAL: "1", MAISON_SIGNUP: "first" });
    expect(authFrom(env)).toEqual({ mode: "passkey", origin: ORIGIN, signup: "first" });
    expect(() => authFrom({ ...env, MAISON_SIGNUP: "anyone" })).toThrow(/open or first/);
    // what the environment sets wins; an empty value does not
    expect(envWithProfile({ MAISON_AUTH: "local", MAISON_ORIGIN: "" }, { profile: "network", origin: ORIGIN })).toMatchObject({ MAISON_AUTH: "local", MAISON_ORIGIN: ORIGIN });
    expect(envWithProfile({ MAISON_PORT: "9000" }, { profile: "local" })).toEqual({ MAISON_PORT: "9000" });
  });

  it("answers the proxy's host with or without the port, and no other", () => {
    const auth = authFrom(envWithProfile({}, { profile: "network", origin: ORIGIN }));
    expect(hostAllowed("pc.example.ts.net:8810", 8810, auth)).toBe(true);
    expect(hostAllowed("pc.example.ts.net", 8810, auth)).toBe(true);
    expect(hostAllowed("127.0.0.1:8810", 8810, auth)).toBe(true);
    expect(hostAllowed("other.example.ts.net:8810", 8810, auth)).toBe(false);
    expect(hostAllowed(undefined, 8810, auth)).toBe(false);
  });
});

describe("behind an entry proxy", () => {
  it("also answers the tailnet name Tailscale serve answers (via), which the proxy sends", () => {
    const entry = "https://maison.entry.example";
    const via = "pc.tailnet.example:8810";
    const p = readProfile(file(JSON.stringify({ profile: "network", origin: entry, entry: true, via })));
    expect(p).toEqual({ profile: "network", origin: entry, via });
    const env = envWithProfile({}, p);
    expect(env.MAISON_VIA_HOST).toBe(via);
    expect(viaHostFrom(env)).toBe(via);
    const auth = authFrom(env);
    expect(hostAllowed(via, 8810, auth, viaHostFrom(env))).toBe(true);
    expect(hostAllowed("maison.entry.example", 8810, auth, viaHostFrom(env))).toBe(true);
    expect(hostAllowed("pc.tailnet.example", 8810, auth, viaHostFrom(env))).toBe(false);
    // without a via, the tailnet name is foreign; a local server never answers it
    expect(hostAllowed(via, 8810, auth)).toBe(false);
    expect(hostAllowed(via, 8810, authFrom({}), via)).toBe(false);
    expect(() => readProfile(file(JSON.stringify({ profile: "network", origin: entry, via: "http://pc" })))).toThrow(/host:port/);
    expect(() => viaHostFrom({ MAISON_VIA_HOST: "pc" })).toThrow(/host:port/);
    expect(viaHostFrom({})).toBeUndefined();
  });

  it("reads a profile written with a byte-order mark (Windows PowerShell)", () => {
    expect(readProfile(file("﻿" + JSON.stringify({ profile: "network", origin: ORIGIN })))).toEqual({ profile: "network", origin: ORIGIN });
  });
});

// The WebAuthn library stubbed (as in accounts.test.ts): enough to sign up.
let n = 0;
const lib = {
  generateRegistrationOptions: async () => ({ challenge: `reg-${++n}` }),
  verifyRegistrationResponse: async ({ response, expectedChallenge }: { response: { id: string; challenge: string }; expectedChallenge: string }) =>
    response.challenge === expectedChallenge
      ? { verified: true, registrationInfo: { credential: { id: response.id, publicKey: new Uint8Array([1]), counter: 0, transports: [] } } }
      : { verified: false },
} as unknown as WebAuthnLib;

describe("moving from the PC alone to the network profile", () => {
  it("gives the first passkey account the household the local user filled, and the next accounts their own", async () => {
    const raw = memoryDb();
    const db = sqliteDb(raw);
    const store = new Store(db, () => NOW, counter());
    // On the PC alone: the local user draws a room and notes a reading there.
    const local = createMaison({ db, store, samples: false, auth: { mode: "local", userId: "local" } });
    const post = (path: string, body: unknown) => local.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const made = await post("/api/rooms", ROOM);
    expect(made.status).toBe(201);
    const roomId = ((await made.json()) as { rooms: { id: string }[] }).rooms[0]!.id;
    expect((await post("/api/readings", { roomId, temp: 19, ressenti: "Frais" })).status).toBe(201);
    // Then the network profile: passkey accounts, the local household adopted by the first one.
    let u = 0;
    const app = createMaison({ db, store, accounts: new Accounts(db, () => NOW), samples: false, adoptFrom: "local", auth: { mode: "passkey", origin: ORIGIN, lib, newUserId: () => `user-${++u}` } });
    const signUp = async (name: string, cred: string) => {
      const o = await app.request("/auth/register/options", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ displayName: name }) });
      const challengeCookie = o.headers.getSetCookie().find((c) => c.startsWith("maison_challenge="))!.split(";")[0]!;
      const { challenge } = (await o.json()) as { challenge: string };
      const v = await app.request("/auth/register/verify", { method: "POST", headers: { origin: ORIGIN, cookie: challengeCookie, "content-type": "application/json" }, body: JSON.stringify({ response: { id: cred, challenge } }) });
      return v.headers.getSetCookie().find((c) => c.startsWith("maison_session="))!.split(";")[0]!;
    };
    const first = await signUp("Alice", "cred-a");
    const plan = (await (await app.request("/api/plan", { headers: { cookie: first } })).json()) as { rooms: { nom: string }[] };
    expect(plan.rooms.map((r) => r.nom)).toEqual(["Salon"]);
    expect(await store.householdOf("local")).toBeNull();
    // what the local user noted is now the account's
    expect(raw.prepare("SELECT DISTINCT user_id AS u FROM readings").all()).toEqual([{ u: "user-1" }]);
    expect(raw.prepare("SELECT DISTINCT user_id AS u FROM feelings").all()).toEqual([{ u: "user-1" }]);
    const second = await signUp("Bob", "cred-b");
    expect(((await (await app.request("/api/plan", { headers: { cookie: second } })).json()) as { rooms: unknown[] }).rooms).toEqual([]);
  });

  it("closes sign-up after the first account when signup is « first », and still lets that account add a passkey", async () => {
    const db = sqliteDb(memoryDb());
    const app = createMaison({ db, samples: false, auth: { mode: "passkey", origin: ORIGIN, lib, signup: "first", newUserId: () => "user-1" } });
    const options = (cookie?: string, body: unknown = { displayName: "Alice" }) =>
      app.request("/auth/register/options", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    const o = await options();
    expect(o.status).toBe(200);
    const challengeCookie = o.headers.getSetCookie().find((c) => c.startsWith("maison_challenge="))!.split(";")[0]!;
    const { challenge } = (await o.json()) as { challenge: string };
    const v = await app.request("/auth/register/verify", { method: "POST", headers: { origin: ORIGIN, cookie: challengeCookie, "content-type": "application/json" }, body: JSON.stringify({ response: { id: "cred-a", challenge } }) });
    const session = v.headers.getSetCookie().find((c) => c.startsWith("maison_session="))!.split(";")[0]!;
    const closed = await options();
    expect(closed.status).toBe(403);
    expect(((await closed.json()) as { error: string }).error).toMatch(/inscriptions sont fermées/);
    expect((await options(session, {})).status).toBe(200); // another passkey for the signed-in account
  });
});
