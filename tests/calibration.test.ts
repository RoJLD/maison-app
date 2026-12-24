// The light estimate calibrated on lux readings (SPEC §3.3b, wi-maison-light-calibration): the factor from daylight
// readings in zones, its bounds, its use by every light rule, the manual light reading and the zone's panel.
import { describe, expect, it } from "vitest";
import { calibrated, calibration, category, FACTOR_MAX, FACTOR_MIN, LUX_PER_SCORE, MIN_MEASURES, zoneLight } from "../src/core/light.js";
import { lightLayer } from "../src/core/heatmap.js";
import { luxCategory } from "../src/core/sensors.js";
import type { Home, Plan, Reading } from "../src/core/types.js";
import { calageBox, panelHtml } from "../web/view.js";
import { ALICE, testApp, TODAY } from "./app-helpers.ts";

const home: Home = { latitude: 48.85, longitude: 2.35, nord: 0, hauteur: 2.5, timeZone: "Europe/Paris" };
const plan = {
  rooms: [{ id: "r", nom: "Salon", usage: "salon", x: 0, y: 0, w: 5, h: 4 }],
  zones: [{ id: "z1", roomId: "r", nom: "Fenêtre", x: 2.5, y: 3.2 }, { id: "z2", roomId: "r", nom: "Fond", x: 2.5, y: 0.8 }],
  windows: [{ id: "w", roomId: "r", mur: "s", pos: 0.5, largeur: 1.4 }],
  devices: [],
} as unknown as Plan;
const score = (zoneId: string) => zoneLight(plan.zones.find((z) => z.id === zoneId)!, plan, home, 12).score;
/** 11:00 in Paris on a December day: daylight; 21:00: night. */
const lux = (zoneId: string, valeur: number, at = "2026-12-07T10:00:00Z", date = TODAY): Reading =>
  ({ roomId: "r", zoneId, type: "lux", valeur, date, source: "capteur", recordedAt: at }) as Reading;

describe("the home's light factor (SPEC 3.3b)", () => {
  it("is the median of the daylight readings' lux over their zones' scores", () => {
    const k = 1.5, s1 = score("z1"), s2 = score("z2");
    const readings = [lux("z1", s1 * LUX_PER_SCORE * k), lux("z2", s2 * LUX_PER_SCORE * k), lux("z1", s1 * LUX_PER_SCORE * 3)];
    expect(calibration(plan, home, readings.slice(0, 2), TODAY)).toBeNull();
    expect(MIN_MEASURES).toBe(3);
    // the median of 1.5, 1.5 and 3
    expect(calibration(plan, home, readings, TODAY)).toEqual({ facteur: 1.5, mesures: 3, zones: 2 });
  });

  it("counts only lux in a zone, in daylight, of the last 90 days, never a future day", () => {
    const s1 = score("z1"), v = s1 * LUX_PER_SCORE * 2;
    const ignored = [
      lux("z1", v, "2026-12-07T20:00:00Z"), // 21:00 in Paris: night
      lux("z1", v, "2026-12-07T07:30:00Z"), // 08:30: before an hour after sunrise
      { ...lux("z1", v), zoneId: null }, // no zone
      { ...lux("z1", v), type: "temp" }, // not a light reading
      lux("gone", v), // a zone that no longer exists
      lux("z1", v, "2026-08-01T10:00:00Z", "2026-08-01"), // over 90 days ago
      lux("z1", v, "2026-12-08T10:00:00Z", "2026-12-08"), // tomorrow
      { ...lux("z1", v), recordedAt: undefined }, // no instant
    ] as Reading[];
    expect(calibration(plan, home, ignored, TODAY)).toBeNull();
    expect(calibration(plan, home, [...ignored, lux("z1", v), lux("z1", v), lux("z1", v)], TODAY)).toMatchObject({ facteur: 2, mesures: 3, zones: 1 });
  });

  it("keeps the factor within its bounds", () => {
    const s1 = score("z1");
    const of = (k: number) => calibration(plan, home, [1, 2, 3].map(() => lux("z1", s1 * LUX_PER_SCORE * k)), TODAY)?.facteur;
    expect(of(100)).toBe(FACTOR_MAX);
    expect(of(0.01)).toBe(FACTOR_MIN);
  });

  it("scales every zone's light and the heat map's cells, and says so", () => {
    const raw = zoneLight(plan.zones[1]!, plan, home, 12);
    const cal = calibrated(home, plan, [1, 2, 3].map(() => lux("z1", score("z1") * LUX_PER_SCORE * 2)), TODAY);
    expect(cal.calage).toEqual({ facteur: 2, mesures: 3, zones: 1 });
    const scaled = zoneLight(plan.zones[1]!, plan, { ...home, calage: cal.calage! }, 12);
    expect(scaled.score).toBeCloseTo(raw.score * 2, 6);
    // calibrated, the category is the measured light's (§3.16), on the lux the score stands for
    const estLux = Math.round(raw.score * 2 * LUX_PER_SCORE);
    expect(scaled).toMatchObject({ cat: luxCategory(estLux), lux: estLux, calee: true, source: "estimation" });
    expect(raw.cat).toBe(category(raw.score));
    expect([luxCategory(999), luxCategory(4500), luxCategory(5000)]).toEqual(["faible", "moyenne", "forte"]);
    expect(raw).not.toHaveProperty("calee");
    const a = lightLayer(plan, home, 12).cells, b = lightLayer(plan, cal, 12).cells;
    expect(b[0]!.value ?? NaN).toBeCloseTo((a[0]!.value ?? NaN) * 2, 6);
  });
});

describe("light readings by hand, and the calibrated home on the API", () => {
  async function room() {
    const app = await testApp();
    const { json } = app;
    const p1 = (await json<Plan>("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 5, h: 4 })).body;
    const r = p1.rooms[0]!.id;
    await json("POST", "/api/windows", ALICE, { roomId: r, mur: "s", pos: 0.5, largeur: 1.4 });
    const p2 = (await json<Plan>("POST", "/api/zones", ALICE, { nom: "Fond", x: 2.5, y: 0.8 })).body;
    return { ...app, r, z: p2.zones[0]!.id };
  }

  it("takes a light reading in a zone of its room, never without one", async () => {
    const { json, r, z } = await room();
    expect((await json("POST", "/api/readings", ALICE, { roomId: r, lux: 1200 })).body).toMatchObject({ field: "zoneId" });
    expect((await json("POST", "/api/readings", ALICE, { roomId: r, zoneId: "other", lux: 1200 })).body).toMatchObject({ field: "zoneId" });
    expect((await json("POST", "/api/readings", ALICE, { roomId: r, zoneId: z, lux: -3 })).body).toMatchObject({ field: "lux" });
    const out = (await json<{ readings: Reading[] }>("POST", "/api/readings", ALICE, { roomId: r, zoneId: z, lux: 1234.4 })).body;
    expect(out.readings).toContainEqual(expect.objectContaining({ type: "lux", valeur: 1234, zoneId: z, source: "manuel" }));
  });

  it("calibrates the home once three daylight readings are in, and serves the calibrated light", async () => {
    const { json, r, z } = await room();
    expect((await json<Home>("GET", "/api/home")).body.calage).toBeNull();
    const before = (await json<{ light: Record<string, { score: number }> }>("GET", "/api/plan")).body.light[z]!;
    // the store's clock is 11:00 in Paris: daylight
    for (let i = 0; i < 3; i++) await json("POST", "/api/readings", ALICE, { roomId: r, zoneId: z, lux: Math.round(before.score * LUX_PER_SCORE * 3) });
    const h = (await json<Home>("GET", "/api/home")).body;
    expect(h.calage).toMatchObject({ mesures: 3, zones: 1 });
    expect(h.calage!.facteur).toBeCloseTo(3, 1);
    const after = (await json<{ light: Record<string, { score: number; calee?: boolean }> }>("GET", "/api/plan")).body.light[z]!;
    expect(after.calee).toBe(true);
    expect(after.score).toBeCloseTo(before.score * h.calage!.facteur, 6);
    expect((await json<Home>("PATCH", "/api/home", ALICE, { nord: 10 })).body.calage).toMatchObject({ mesures: 3 });
  });
});

describe("the zone's panel", () => {
  it("says how the light is calibrated, or how to start, and offers a light reading", () => {
    expect(calageBox(null, "z", "r")).toContain("Pas encore calée : trois mesures de lux en plein jour");
    const on = calageBox({ facteur: 1.3, mesures: 4, zones: 2 }, "z", "r");
    expect(on).toContain("Lumière calée sur 4 mesures de lux dans 2 zones : les estimations du logement sont multipliées par 1,3.");
    expect(on).toContain('data-a="luxZone" data-id="z" data-room="r"');
    const z = plan.zones[0]!;
    const html = panelHtml({ plan, home: { ...home, calage: { facteur: 1.3, mesures: 4, zones: 2 } }, sel: { k: "zone", id: z.id }, month: 12, light: { [z.id]: zoneLight(z, plan, home, 12) }, today: TODAY } as never);
    expect(html).toContain('<span class="chip">estimation calée</span>');
    const calLight = zoneLight(z, plan, { ...home, calage: { facteur: 1.3, mesures: 4, zones: 2 } }, 12);
    const withLux = panelHtml({ plan, home: { ...home, calage: { facteur: 1.3, mesures: 4, zones: 2 } }, sel: { k: "zone", id: z.id }, month: 12, light: { [z.id]: calLight }, today: TODAY } as never);
    expect(withLux).toContain(`≈ ${calLight.lux} lx en plein jour`);
  });
});
