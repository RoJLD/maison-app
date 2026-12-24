import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMaison } from "../src/api/maison.ts";
import { parseZoneTokens, tokenApp } from "../src/api/zones.ts";
import type { ZoneSummary } from "../src/core/light.js";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { Store } from "../src/store/store.ts";
import { counter, memoryDb, NOW, TODAY } from "./app-helpers.ts";

const TOKEN = "a-read-token-for-the-tests-only-0001"; // gitleaks:allow
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

function setup(mode: "local" | "passkey", tokens = `plantes:${sha(TOKEN)}`) {
  const db = sqliteDb(memoryDb());
  const store = new Store(db, () => NOW, counter());
  const auth = mode === "local" ? { mode: "local" as const, userId: "local" } : { mode: "passkey" as const, origin: "https://maison.example" };
  const app = createMaison({ db, store, samples: true, auth, zoneTokens: parseZoneTokens(tokens) });
  const get = (path: string, token?: string) => app.request(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { app, store, get };
}

describe("the zones API (SPEC 5.3)", () => {
  it("lists each zone's summary for the local user on the PC, at /api/zones and the alias /zones", async () => {
    const { get } = setup("local");
    const r = await get("/api/zones");
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const zones = (await r.json()) as ZoneSummary[];
    expect(zones.map((z) => z.nom)).toEqual(["Rebord fenêtre", "Coin canapé", "Étagère", "Commode"]);
    for (const z of zones) {
      expect(Object.keys(z).sort()).toEqual(["heuresSoleil", "lumiere", "maj", "mesures", "nom", "piece", "source", "zoneId"]);
      expect(z).toMatchObject({ source: "estimation", maj: TODAY });
      expect(["faible", "moyenne", "forte"]).toContain(z.lumiere);
    }
    expect(await (await get("/zones")).json()).toEqual(zones);
  });

  it("answers one zone's summary, with its room's last readings and their source, and 404 for another", async () => {
    const { app, get } = setup("local");
    const zones = (await (await get("/api/zones")).json()) as ZoneSummary[];
    const ledge = zones[0]!;
    const plan = (await (await app.request("/api/plan")).json()) as { rooms: { id: string; nom: string }[] };
    const salon = plan.rooms.find((r) => r.nom === "Salon")!;
    await app.request("/api/readings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ roomId: salon.id, temp: 20.5, humidite: 48 }) });
    const s = (await (await get(`/zones/${ledge.zoneId}/summary`)).json()) as ZoneSummary;
    expect(s).toMatchObject({ zoneId: ledge.zoneId, piece: "Salon", temp: 20.5, humidite: 48, mesures: { temp: { valeur: 20.5, source: "manuel", date: TODAY } } });
    expect((await get("/api/zones/nope/summary")).status).toBe(404);
  });

  it("with passkeys: refuses a caller with neither session nor token, or an unknown token", async () => {
    const { get } = setup("passkey");
    expect((await get("/api/zones")).status).toBe(401);
    expect((await get("/zones", "not-the-token")).status).toBe(401);
    expect((await get("/zones")).status).toBe(401);
  });

  it("with a read token: the install's household, whoever signed in first; no home yet answers 404", async () => {
    const { store, get } = setup("passkey");
    expect((await get("/api/zones", TOKEN)).status).toBe(404);
    await store.ensureUser("user-first", "Alice");
    await store.householdFor("user-first");
    await store.ensureUser("user-second", "Bob");
    await store.householdFor("user-second", { samples: false });
    const zones = (await (await get("/api/zones", TOKEN)).json()) as ZoneSummary[];
    expect(zones).toHaveLength(4);
    expect((await get(`/zones/${zones[0]!.zoneId}/summary`, TOKEN)).status).toBe(200);
  });

  it("refuses every token when none is configured", async () => {
    const { store, get } = setup("passkey", "");
    await store.ensureUser("u", "Alice");
    await store.householdFor("u");
    expect((await get("/api/zones", TOKEN)).status).toBe(401);
  });
});

describe("read tokens", () => {
  it("are kept as app:sha256 pairs, and a malformed entry is refused", () => {
    const t = parseZoneTokens(` plantes:${sha(TOKEN).toUpperCase()} , focus:${sha("x")}`);
    expect([...t.keys()]).toEqual(["plantes", "focus"]);
    expect(t.get("plantes")).toBe(sha(TOKEN));
    expect(parseZoneTokens(undefined).size).toBe(0);
    for (const bad of ["plantes", `plantes:${TOKEN}`, `Plantes:${sha(TOKEN)}`, `plantes:${sha(TOKEN)}:x`]) {
      expect(() => parseZoneTokens(bad), bad).toThrow(/MAISON_ZONES_TOKENS/);
    }
  });

  it("name the app a token belongs to, or none", async () => {
    const t = parseZoneTokens(`plantes:${sha(TOKEN)},focus:${sha("other")}`);
    expect(await tokenApp(t, TOKEN)).toBe("plantes");
    expect(await tokenApp(t, "other")).toBe("focus");
    expect(await tokenApp(t, "nope")).toBeNull();
  });
});
