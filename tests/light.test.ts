import { describe, expect, it } from "vitest";
import { category, CURTAIN, HIGH, LOW, lastReading, MIN_SKY, SEASONS, skyShare, windowLight, zoneCalendar, zoneLight, zoneSummary } from "../src/core/light.js";
import { sunHours } from "../src/core/sun.js";
import { samplePlan } from "../src/core/plan.js";
import { tasksOf } from "../src/core/care.js";
import { addDays } from "../src/core/days.js";
import { ids, PARIS, plan, room, win, zone } from "./helpers.js";
import type { Reading, Window } from "../src/core/types.js";

// a 4 × 4 m room, a 2 m window in the middle of its south wall (centre at 2, 4)
const r = room("r", 0, 0, 4, 4);
const south = win("w", "r", "s", 0.5, 2);

describe("category (SPEC 3.3)", () => {
  it("cuts at 1.2 and 3", () => {
    expect([LOW, HIGH]).toEqual([1.2, 3]);
    expect(category(0)).toBe("faible");
    expect(category(1.1999)).toBe("faible");
    expect(category(1.2)).toBe("moyenne");
    expect(category(2.9999)).toBe("moyenne");
    expect(category(3)).toBe("forte");
  });
});

describe("zoneLight (SPEC 3.3)", () => {
  it("sums largeur × (1.2 + 0.6 × hours) / (1 + 0.9 × distance)", () => {
    const z = zone("z", "r", 2, 2); // 2 m from the window
    const h = sunHours(180, PARIS.latitude, 12);
    const l = zoneLight(z, plan({ rooms: [r], windows: [south], zones: [z] }), PARIS, 12);
    expect(l.score).toBeCloseTo((2 * (1.2 + 0.6 * h)) / (1 + 0.9 * 2), 12);
    expect(l.source).toBe("estimation");
  });

  it("gives the hours of the closest windows under 3 m, halved at the reach, rounded to 0.5 h", () => {
    const h = sunHours(180, PARIS.latitude, 12);
    const near = zone("a", "r", 2, 3.5), far = zone("b", "r", 2, 0.5); // 0.5 m and 3.5 m away
    const p = plan({ rooms: [r], windows: [south], zones: [near, far] });
    expect(zoneLight(near, p, PARIS, 12).hours).toBe(Math.round(h * (1 - 0.5 / 6) * 2) / 2);
    expect(zoneLight(far, p, PARIS, 12).hours).toBe(0);
  });

  it("follows the plan's orientation: the same window turned north gets no winter sun", () => {
    const z = zone("z", "r", 2, 3.5), p = plan({ rooms: [r], windows: [south], zones: [z] });
    expect(zoneLight(z, p, { ...PARIS, nord: 180 }, 12).hours).toBe(0);
    expect(zoneLight(z, p, PARIS, 12).score).toBeGreaterThan(zoneLight(z, p, { ...PARIS, nord: 180 }, 12).score);
  });

  it("is faible with 0 h in a room without a window, and only counts its own room's windows", () => {
    const other = room("o", 4, 0, 3, 3), z = zone("z", "o", 4.1, 3.9);
    const l = zoneLight(z, plan({ rooms: [r, other], windows: [south], zones: [z] }), PARIS, 6);
    expect(l).toEqual({ cat: "faible", hours: 0, score: 0, source: "estimation" });
  });

  it("gives a calendar for January, April, July and October", () => {
    const z = zone("z", "r", 2, 3.5);
    const cal = zoneCalendar(z, plan({ rooms: [r], windows: [south], zones: [z] }), PARIS);
    expect(cal.map((c) => c.month)).toEqual(SEASONS);
    expect(cal.every((c) => c.light.source === "estimation")).toBe(true);
  });

  it("reads the prototype's sample: the living room's ledge is on north windows, the bedroom chest by a south one", () => {
    const p = samplePlan(ids(), "2026-12-07", addDays, tasksOf);
    const home = { latitude: 48.85, nord: 15 };
    const [ledge, , , chest] = p.zones;
    // the ledge's windows face 15°: no direct sun in December, yet two wide windows close by keep it bright
    expect(zoneLight(ledge!, p, home, 12).hours).toBe(0);
    expect(zoneLight(ledge!, p, home, 12).cat).not.toBe("faible");
    expect(zoneLight(chest!, p, home, 12).hours).toBeGreaterThan(0);
    expect(zoneLight(chest!, p, home, 6).score).toBeGreaterThan(zoneLight(ledge!, p, home, 6).score);
  });
});

describe("zoneSummary (SPEC 5.3)", () => {
  const z = zone("z", "r", 2, 3.5, "Rebord");
  const p = plan({ rooms: [{ ...r, nom: "Salon" }], windows: [south], zones: [z] });
  const readings: Reading[] = [
    { roomId: "r", date: "2026-12-05", type: "temp", valeur: 18, source: "manuel" },
    { roomId: "r", date: "2026-12-06", type: "temp", valeur: 19.5, source: "manuel" },
    { roomId: "x", date: "2026-12-07", type: "temp", valeur: 30, source: "manuel" },
  ];

  it("has the prototype's « Copier les zones » fields, the light of the day's month, the room's last readings", () => {
    const s = zoneSummary(z, p, PARIS, readings, "2026-12-07");
    const l = zoneLight(z, p, PARIS, 12);
    expect(s).toEqual({ zoneId: "z", nom: "Rebord", piece: "Salon", lumiere: l.cat, heuresSoleil: l.hours, temp: 19.5,
      source: "estimation", mesures: { temp: { valeur: 19.5, source: "manuel", date: "2026-12-06" } }, maj: "2026-12-07" });
    expect(s).not.toHaveProperty("humidite");
  });

  it("takes the latest day, then the latest recorded", () => {
    const same: Reading[] = [
      { roomId: "r", date: "2026-12-06", type: "humidite", valeur: 50, source: "manuel", recordedAt: "2026-12-06T07:00:00Z" },
      { roomId: "r", date: "2026-12-06", type: "humidite", valeur: 70, source: "manuel", recordedAt: "2026-12-06T19:00:00Z" },
    ];
    expect(lastReading(same, "r", "humidite")?.valeur).toBe(70);
    expect(lastReading(same, "r", "temp")).toBeUndefined();
  });
});

describe("a window's obstacles in the zone's light (SPEC 3.3)", () => {
  const z = zone("z", "r", 2, 3.5);
  const at = (obstacles: Window["obstacles"]) => zoneLight(z, plan({ rooms: [r], windows: [{ ...south, obstacles }], zones: [z] }), PARIS, 12);

  it("weighs a window by largeur × rideau × (1.2 × ciel + 0.6 × heures)", () => {
    const o = { visAVis: { distance: 20, hauteur: 5 }, rideau: "voilage" as const };
    const w = windowLight({ ...south, obstacles: o }, PARIS, 12);
    expect(w.hours).toBe(sunHours(180, PARIS.latitude, 12, { obstacles: o }));
    expect(w.weight).toBeCloseTo(2 * CURTAIN.voilage * (1.2 * skyShare(o) + 0.6 * w.hours), 12);
    expect(skyShare(o)).toBeCloseTo(1 - Math.atan2(5, 20) / (Math.PI / 2), 12);
    expect(skyShare({ visAVis: { distance: 1, hauteur: 200 }, balcon: { profondeur: 5 } })).toBe(MIN_SKY);
    expect(windowLight(south, PARIS, 12).weight).toBeCloseTo(2 * (1.2 + 0.6 * sunHours(180, PARIS.latitude, 12)), 12);
  });

  it("darkens the zone behind a facing building, a sheer curtain, a balcony; null keeps v1's light", () => {
    const bare = at(null);
    expect(at(undefined)).toEqual(bare);
    expect(at({})).toEqual(bare);
    const tower = at({ visAVis: { distance: 12, hauteur: 15 } });
    expect(tower.hours).toBe(0);
    expect(tower.score).toBeLessThan(bare.score);
    expect(at({ rideau: "voilage" }).score).toBeCloseTo(bare.score * CURTAIN.voilage, 12);
    expect(at({ rideau: "occultant" }).score).toBeGreaterThan(at({ rideau: "voilage" }).score);
    expect(at({ balcon: { profondeur: 1.5 } }).score).toBeLessThan(bare.score);
  });

  it("reads the clock at the home's longitude without changing a month's hours much", () => {
    const home = { ...PARIS, longitude: 2.35, timeZone: "Europe/Paris" };
    const p = plan({ rooms: [r], windows: [south], zones: [z] });
    expect(Math.abs(zoneLight(z, p, home, 12).hours - zoneLight(z, p, PARIS, 12).hours)).toBeLessThanOrEqual(0.5);
  });
});
