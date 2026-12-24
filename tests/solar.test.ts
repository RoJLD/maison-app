import { describe, expect, it } from "vitest";
import {
  equationOfTime, GLASS, LEGACY_NOON, MONTH_DAY, profileAngle, skyBand, solarNoon, solarNoonOnDay, solarTime, sunAt,
  sunHours, sunOnDay, sunOnWindow, utcOffset,
} from "../src/core/sun.js";
import { LINTEL, SILL, sunDirection } from "../src/core/model3d.js";

// Paris, Notre-Dame's point zero; the household's time zone is Europe/Paris.
const PARIS = { latitude: 48.8566, longitude: 2.3522, timeZone: "Europe/Paris" };

/** Hours and minutes as decimal hours. */
const hm = (h: number, m: number) => h + m / 60;

// timeanddate.com, « Sunrise, Sunset, and Daylength », Paris, 2026 (read on 2026-12-07): the clock time of solar
// noon and the sun's altitude then, refraction included. The days are numbered in the year 2026. The altitude is
// held within 1°: §3.1 keeps Cooper's declination, about 0.7° off in February and November.
const NOON = [
  { day: "11 June", n: 162, noon: hm(13, 50), alt: 64.3 },
  { day: "21 June", n: 172, noon: hm(13, 52), alt: 64.6 },
  { day: "3 November", n: 307, noon: hm(12, 34), alt: 26.0 },
  { day: "14 November", n: 318, noon: hm(12, 35), alt: 22.9 },
  { day: "10 December", n: 344, noon: hm(12, 43), alt: 18.3 },
  { day: "21 December", n: 355, noon: hm(12, 48), alt: 17.8 },
  { day: "11 February", n: 42, noon: hm(13, 4), alt: 27.2 },
  { day: "16 February", n: 47, noon: hm(13, 4), alt: 28.9 },
];

describe("the equation of time (SPEC 3.1)", () => {
  // The extremes, as the almanacs give them (e.g. the U.S. Naval Observatory; Wikipedia, « Equation of time »):
  // about −14 min 15 s around 11 February, +16 min 25 s around 3 November, near zero mid-April, mid-June, early
  // September and at Christmas.
  it("is about −14.2 min on 11 February and +16.4 min on 3 November", () => {
    expect(equationOfTime(42)).toBeCloseTo(-14.25, 0);
    expect(equationOfTime(307)).toBeCloseTo(16.4, 0);
  });

  it("crosses zero near 15 April, 13 June, 1 September and 25 December", () => {
    for (const n of [105, 164, 244, 359]) expect(Math.abs(equationOfTime(n))).toBeLessThan(1);
  });
});

describe("the clock's offset (daylight saving)", () => {
  it("is +1 h in Paris' winter and +2 h in its summer, on the representative days", () => {
    expect(MONTH_DAY.map((n) => utcOffset("Europe/Paris", n))).toEqual([1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 1, 1]);
    expect(utcOffset("UTC", 172)).toBe(0);
    expect(utcOffset("America/New_York", 17)).toBe(-5);
  });
});

describe("solar noon on the clock (SPEC 3.1)", () => {
  it.each(NOON)("matches timeanddate's Paris on $day within 1.5 min", ({ n, noon }) => {
    expect(Math.abs(solarNoonOnDay(n, PARIS) - noon) * 60).toBeLessThan(1.5);
  });

  it.each(NOON)("puts the sun due south at its noon altitude on $day, within 1° (Cooper's declination)", ({ n, noon, alt }) => {
    const s = sunOnDay(PARIS.latitude, n, solarNoonOnDay(n, PARIS), PARIS);
    expect(s.az).toBeCloseTo(180, 6);
    expect(Math.abs(s.alt - alt)).toBeLessThan(1);
    // a clock that ignored the longitude and the season would be off by up to an hour
    expect(Math.abs(sunOnDay(PARIS.latitude, n, noon, PARIS).az - 180)).toBeLessThan(1);
  });

  it("gives each month's noon at its representative day, and keeps v1's 13:00 without a longitude", () => {
    expect(Math.abs(solarNoon(6, PARIS) - hm(13, 50)) * 60).toBeLessThan(1.5);
    expect(Math.abs(solarNoon(12, PARIS) - hm(12, 43)) * 60).toBeLessThan(1.5);
    expect(solarNoon(6)).toBe(LEGACY_NOON);
    expect(solarNoon(6, { longitude: null, timeZone: "Europe/Paris" })).toBe(LEGACY_NOON);
    expect(solarTime(13, 172)).toBe(12);
    expect(sunAt(48.85, 6, 13, { longitude: null })).toEqual(sunAt(48.85, 6, 13));
  });

  it("moves the 3D view's sun with the clock: due south at 13:50 in June, not at 13:00", () => {
    const home = { ...PARIS, nord: 0 };
    expect(sunDirection(home, 6, solarNoon(6, PARIS)).az).toBeCloseTo(180, 6);
    expect(sunDirection(home, 6, 13).az).toBeLessThan(170);
    expect(sunDirection({ latitude: 48.85, nord: 0 }, 6, 13).az).toBeCloseTo(180, 6);
  });

  it("follows the longitude: Brest's noon is about 26 minutes after Strasbourg's", () => {
    const brest = { longitude: -4.49, timeZone: "Europe/Paris" }, strasbourg = { longitude: 7.75, timeZone: "Europe/Paris" };
    expect((solarNoon(3, brest) - solarNoon(3, strasbourg)) * 60).toBeCloseTo((12.24 / 15) * 60, 6);
  });
});

describe("a window's obstacles (SPEC 3.3)", () => {
  it("keeps the whole sky with no obstacle, and the glass at the model's height", () => {
    expect(skyBand(null)).toEqual({ low: 0, high: 90 });
    expect(skyBand({ rideau: "voilage" })).toEqual({ low: 0, high: 90 });
    expect(GLASS).toBeCloseTo(LINTEL - SILL, 9);
  });

  it("raises the band's floor to a facing building's angle, lowers its top under a balcony", () => {
    // a building 10 m away rising 10 m above the window: 45°
    expect(skyBand({ visAVis: { distance: 10, hauteur: 10 } }).low).toBeCloseTo(45, 9);
    // a 1.2 m deep balcony over a 1.2 m glass: the sun above 45° in the window's plane no longer reaches it
    expect(skyBand({ balcon: { profondeur: 1.2 } }).high).toBeCloseTo(45, 9);
    // they never cross
    const b = skyBand({ visAVis: { distance: 2, hauteur: 30 }, balcon: { profondeur: 3 } });
    expect(b.high).toBeGreaterThanOrEqual(b.low);
  });

  it("measures the sun in the window's plane: its altitude in front, higher when it comes from the side", () => {
    expect(profileAngle(30, 180, 180)).toBeCloseTo(30, 9);
    expect(profileAngle(30, 240, 180)).toBeGreaterThan(30);
    expect(sunOnWindow({ alt: 30, az: 180 }, 180, { low: 0, high: 90 })).toBe(true);
    expect(sunOnWindow({ alt: 30, az: 180 }, 180, { low: 40, high: 90 })).toBe(false);
    expect(sunOnWindow({ alt: 30, az: 180 }, 180, { low: 0, high: 25 })).toBe(false);
    expect(sunOnWindow({ alt: 3, az: 180 }, 180, { low: 0, high: 90 })).toBe(false);
    expect(sunOnWindow({ alt: 30, az: 100 }, 180, { low: 0, high: 90 })).toBe(false);
  });

  it("takes the low winter sun away behind a facing building, the high summer sun away under a balcony", () => {
    const bare = sunHours(180, 48.85, 12);
    expect(sunHours(180, 48.85, 12, { obstacles: { visAVis: { distance: 15, hauteur: 12 } } })).toBe(0);
    expect(sunHours(180, 48.85, 12, { obstacles: { balcon: { profondeur: 1 } } })).toBe(bare);
    expect(sunHours(180, 48.85, 6, { obstacles: { balcon: { profondeur: 1.5 } } })).toBeLessThan(sunHours(180, 48.85, 6));
    expect(sunHours(180, 48.85, 12, { obstacles: { rideau: "occultant" } })).toBe(bare);
  });
});
