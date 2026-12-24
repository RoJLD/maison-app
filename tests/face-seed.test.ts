// The artifact face's record (kit.json artifact, hub-apps ADR-059): `hub.ps1 artifact maison` starts the server on a
// throwaway store, where the new household gets the app's invented sample flat (its plan, zones, appliances), then
// records the page's reads. Every read the face records must answer, or the face would show less than the sample.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { readProfile } from "../src/node/profile.ts";
import { buildServer } from "../src/node/server.ts";
import { memoryDb } from "./app-helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const kit = JSON.parse(readFileSync(join(ROOT, "kit.json"), "utf8"));
const rec = kit.artifact.record;
const HOST = "127.0.0.1:8810";

describe("the artifact face's record", () => {
  it("is a sandbox on a throwaway store, local, the host's keys, addresses and timers out", () => {
    expect(rec.source).toBe("sandbox");
    expect(rec.env.MAISON_DB).toContain("{tmp}");
    expect(rec.env.MAISON_AUTH).toBe("local");
    // the install's profile would win over an empty variable (envWithProfile drops them): one that does not exist
    expect(rec.env.MAISON_PROFILE).toBe("{tmp}/profile.json");
    expect(readProfile(join(ROOT, "data", "no-such-profile.json"))).toEqual({ profile: "local" });
    for (const k of ["MAISON_REMINDERS", "MAISON_AUTOMATIONS", "MAISON_PRESENCE"]) expect(rec.env[k], k).toBe("off");
    for (const k of ["ANTHROPIC_API_KEY", "MAISON_VAPID_PRIVATE_KEY", "MAISON_VAPID_PUBLIC_KEY", "MAISON_ZONES_TOKENS", "MAISON_PUBLIC_ORIGIN", "MAISON_VIA_HOST", "MAISON_ADOPT_LOCAL"]) expect(rec.env[k], k).toBe("");
  });

  it("shows the sample flat, and every recorded read answers (the plant placement for each light and month)", async () => {
    // the local mode as the Node server builds it, the sample on (the server's default)
    const app = buildServer({ db: sqliteDb(memoryDb()), auth: { mode: "local", userId: "local", displayName: "Moi" }, port: 8810 });
    const get = (path: string) => app.request(`http://${HOST}${path}`, { headers: { host: HOST } });
    const plan = (await (await get("/api/plan")).json()) as { rooms: unknown[]; zones: unknown[] };
    expect(plan.rooms.length).toBeGreaterThan(0);
    expect(plan.zones.length).toBeGreaterThan(0);
    for (const p of rec.paths as string[]) expect((await get(p)).status, p).toBe(200);
    for (const l of ["faible", "moyenne", "forte"]) for (let m = 1; m <= 12; m++) expect(rec.paths).toContain(`/api/placement?lumiere=${l}&mois=${m}`);
  });

  it("bundles three.js from the files the server serves", () => {
    expect(kit.artifact.mounts["/vendor/three/"]).toBe("node_modules/three/build/");
    expect(readFileSync(join(ROOT, "web", "view3d.js"), "utf8")).toContain("from '/vendor/three/three.module.js'");
  });
});
