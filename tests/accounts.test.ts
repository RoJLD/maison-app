import { describe, expect, it } from "vitest";
import { createMaison } from "../src/api/maison.ts";
import { Accounts } from "../src/auth/accounts.ts";
import type { WebAuthnLib } from "../src/auth/passkeys.ts";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { Store } from "../src/store/store.ts";
import { counter, memoryDb, NOW } from "./app-helpers.ts";

/** A room for the plan: what an account notes first. */
const ROOM = { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 };

const ORIGIN = "http://localhost:8810";

// The WebAuthn library stubbed, as in Radar's tests: a « response » says which challenge it answers and whether it is
// good. The real ceremonies are checked end to end in a browser (README, runbook); here, the app's own logic.
let n = 0;
const lib = {
  generateRegistrationOptions: async (o: { rpID: string; rpName: string; userName: string; excludeCredentials?: unknown[] }) => ({ challenge: `reg-${++n}`, rp: { id: o.rpID, name: o.rpName }, user: { name: o.userName }, excludeCredentials: o.excludeCredentials }),
  verifyRegistrationResponse: async ({ response, expectedChallenge, expectedOrigin }: { response: { id: string; challenge: string }; expectedChallenge: string; expectedOrigin: string }) =>
    response.challenge === expectedChallenge && expectedOrigin === ORIGIN
      ? { verified: true, registrationInfo: { credential: { id: response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"] } } }
      : { verified: false },
  generateAuthenticationOptions: async () => ({ challenge: `login-${++n}` }),
  verifyAuthenticationResponse: async ({ response, expectedChallenge, credential }: { response: { challenge: string; sig: string }; expectedChallenge: string; credential: { counter: number; publicKey: Uint8Array } }) =>
    response.challenge === expectedChallenge && response.sig === "good" && credential.publicKey.join() === "1,2,3"
      ? { verified: true, authenticationInfo: { newCounter: credential.counter + 1 } }
      : { verified: false },
} as unknown as WebAuthnLib;

function setup(origin = ORIGIN, now: () => Date = () => NOW) {
  const db = sqliteDb(memoryDb());
  const accounts = new Accounts(db, now);
  const store = new Store(db, now, counter());
  let u = 0;
  const app = createMaison({ db, store, accounts, samples: false, auth: { mode: "passkey", origin, lib, newUserId: () => `user-${++u}` } });
  return { app, accounts, store };
}

/** A browser: keeps the cookies the server sets, sends the page's origin on writes. */
function browser(app: ReturnType<typeof setup>["app"], origin = ORIGIN) {
  const jar = new Map<string, string>();
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(path, {
      method,
      headers: {
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(method !== "GET" ? { origin } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of r.headers.getSetCookie()) {
      const [kv] = sc.split(";");
      const [k, v] = kv!.split("=");
      if (/max-age=0/i.test(sc) || v === "") jar.delete(k!);
      else jar.set(k!, v!);
    }
    return r;
  };
  return { call, jar };
}

async function signUp(b: ReturnType<typeof browser>, displayName: string, credentialId: string) {
  const opts = (await (await b.call("POST", "/auth/register/options", { displayName })).json()) as { challenge: string };
  return b.call("POST", "/auth/register/verify", { response: { id: credentialId, challenge: opts.challenge }, deviceLabel: "PC" });
}

async function signIn(b: ReturnType<typeof browser>, credentialId: string, sig = "good") {
  const opts = (await (await b.call("POST", "/auth/login/options")).json()) as { challenge: string };
  return b.call("POST", "/auth/login/verify", { response: { id: credentialId, challenge: opts.challenge, sig } });
}

describe("passkey sign-up", () => {
  it("creates the account, its passkey, a session in an HttpOnly, Lax cookie, and its household", async () => {
    const { app } = setup();
    const b = browser(app);
    const r = await signUp(b, "Alice", "cred-a");
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ user: { id: "user-1", displayName: "Alice" } });
    const cookie = r.headers.getSetCookie().find((c) => c.startsWith("maison_session="))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Secure/);
    const me = (await (await b.call("GET", "/auth/me")).json()) as { user: { displayName: string }; passkeys: { deviceLabel: string }[] };
    expect(me.user.displayName).toBe("Alice");
    expect(me.passkeys).toEqual([expect.objectContaining({ deviceLabel: "PC" })]);
    expect((await b.call("POST", "/api/rooms", ROOM)).status).toBe(201);
    expect(await (await b.call("GET", "/api/settings")).json()).toMatchObject({ householdName: "Foyer de Alice" });
  });

  it("names the relying party Maison", async () => {
    const { app } = setup();
    const opts = (await (await browser(app).call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { rp: { name: string; id: string } };
    expect(opts.rp).toEqual({ id: "localhost", name: "Maison" });
  });

  it("marks the cookie Secure on an https origin", async () => {
    const origin = "https://maison.example.org";
    const { app } = setup(origin);
    const b = browser(app, origin);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    const r = await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge } });
    // the stub only verifies the localhost origin: the refusal still clears the challenge cookie, Secure
    expect(r.status).toBe(400);
    expect(r.headers.getSetCookie().join()).toMatch(/maison_challenge=;.*Secure/);
  });

  it("needs a name, a live challenge used once, and refuses a passkey twice", async () => {
    const { app } = setup();
    const b = browser(app);
    const noName = await b.call("POST", "/auth/register/options", {});
    expect(noName.status).toBe(400);
    expect(((await noName.json()) as { field: string }).field).toBe("displayName");
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "x", challenge: "none" } })).status).toBe(400);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    const saved = b.jar.get("maison_challenge")!;
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge } })).status).toBe(201);
    b.jar.set("maison_challenge", saved); // a replay of the same challenge
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-b", challenge: opts.challenge } })).status).toBe(400);
    expect((await signUp(browser(app), "Mallory", "cred-a")).status).toBe(409);
  });

  it("lets a challenge expire after five minutes", async () => {
    let t = NOW.getTime();
    const { app } = setup(ORIGIN, () => new Date(t));
    const b = browser(app);
    const opts = (await (await b.call("POST", "/auth/register/options", { displayName: "Alice" })).json()) as { challenge: string };
    t += 6 * 60_000;
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-a", challenge: opts.challenge } })).status).toBe(400);
  });
});

describe("passkey sign-in", () => {
  it("opens a session on another device, in the same household, and counts the passkey's use", async () => {
    const { app, accounts } = setup();
    const pc = browser(app);
    await signUp(pc, "Alice", "cred-a");
    await pc.call("POST", "/api/rooms", ROOM);
    const phone = browser(app);
    expect((await phone.call("GET", "/api/plan")).status).toBe(401);
    const r = await signIn(phone, "cred-a");
    expect(r.status).toBe(200);
    expect(((await r.json()) as { user: { id: string } }).user.id).toBe("user-1");
    expect(((await (await phone.call("GET", "/api/plan")).json()) as { rooms: unknown[] }).rooms.length).toBe(1);
    expect((await accounts.passkey("cred-a"))?.counter).toBe(1);
  });

  it("refuses an unknown passkey and a bad signature", async () => {
    const { app } = setup();
    await signUp(browser(app), "Alice", "cred-a");
    const b = browser(app);
    expect((await signIn(b, "cred-z")).status).toBe(401);
    expect((await signIn(b, "cred-a", "forged")).status).toBe(401);
    expect(b.jar.has("maison_session")).toBe(false);
  });

  it("adds a second passkey to the signed-in account", async () => {
    const { app, accounts } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    const opts = (await (await b.call("POST", "/auth/register/options", {})).json()) as { challenge: string; excludeCredentials: { id: string }[] };
    expect(opts.excludeCredentials.map((c) => c.id)).toEqual(["cred-a"]);
    expect((await b.call("POST", "/auth/register/verify", { response: { id: "cred-phone", challenge: opts.challenge }, deviceLabel: "Téléphone" })).status).toBe(201);
    expect((await accounts.passkeysOf("user-1")).map((p) => p.id)).toEqual(["cred-a", "cred-phone"]);
  });
});

describe("sessions and origins", () => {
  it("keeps each account's household to itself", async () => {
    const { app } = setup();
    const alice = browser(app);
    const bob = browser(app);
    await signUp(alice, "Alice", "cred-a");
    await signUp(bob, "Bob", "cred-b");
    const id = ((await (await alice.call("POST", "/api/rooms", ROOM)).json()) as { rooms: { id: string }[] }).rooms[0]!.id;
    expect(((await (await bob.call("GET", "/api/plan")).json()) as { rooms: unknown[] }).rooms).toEqual([]);
    expect((await bob.call("PATCH", `/api/rooms/${id}`, { nom: "Volé" })).status).toBe(404);
  });

  it("refuses a write from another origin or with none, a reading included", async () => {
    const { app } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    expect((await b.call("POST", "/api/rooms", ROOM, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b.call("POST", "/api/readings", { roomId: "x", temp: 19 }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await b.call("POST", "/auth/login/options", undefined, { origin: "" })).status).toBe(403);
    expect((await b.call("GET", "/api/plan", undefined, { origin: "https://evil.example" })).status).toBe(200);
  });

  it("logs out: the cookie cleared and its token dead", async () => {
    const { app } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    const token = b.jar.get("maison_session")!;
    expect((await b.call("POST", "/auth/logout")).status).toBe(204);
    expect(b.jar.has("maison_session")).toBe(false);
    expect((await b.call("GET", "/auth/me", undefined, { cookie: `maison_session=${token}` })).status).toBe(401);
  });
});

describe("the account", () => {
  it("exports everything of the household's, then is erased with its plan, passkeys and sessions", async () => {
    const { app, accounts, store } = setup();
    const b = browser(app);
    await signUp(b, "Alice", "cred-a");
    await b.call("POST", "/api/rooms", ROOM);
    const exp = await b.call("GET", "/api/account/export");
    expect(exp.headers.get("content-disposition")).toContain("maison-export.json");
    const data = (await exp.json()) as { format: string; plan: { rooms: unknown[] }; passkeys: Record<string, unknown>[] };
    expect(data.format).toBe("maison-export/1");
    expect(data.plan.rooms).toHaveLength(1);
    expect(data.passkeys).toEqual([expect.objectContaining({ deviceLabel: "PC" })]);
    expect(Object.keys(data.passkeys[0]!)).not.toContain("publicKey");
    expect((await b.call("DELETE", "/api/account")).status).toBe(204);
    expect(b.jar.has("maison_session")).toBe(false);
    expect((await b.call("GET", "/api/plan")).status).toBe(401);
    expect(await accounts.passkey("cred-a")).toBeNull();
    expect(await store.householdOf("user-1")).toBeNull();
    expect((await signIn(browser(app), "cred-a")).status).toBe(401);
  });

  it("refuses the erasure when signed out", async () => {
    const { app } = setup();
    expect((await browser(app).call("DELETE", "/api/account")).status).toBe(401);
  });

  it("in local mode: the local user, an export, no deletion", async () => {
    const db = sqliteDb(memoryDb());
    const app = createMaison({ db, samples: false, auth: { mode: "local", userId: "local", displayName: "Moi" } });
    expect(await (await app.request("/auth/me")).json()).toMatchObject({ mode: "local", user: { id: "local" } });
    expect((await app.request("/api/account/export")).status).toBe(200);
    expect((await app.request("/api/account", { method: "DELETE" })).status).toBe(400);
  });
});
