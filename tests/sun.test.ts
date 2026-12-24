import { describe, expect, it } from "vitest";
import { angleBetween, cardinal, facing, MONTH_DAY, norm, sunAt, sunHours, toward } from "../src/core/sun.js";

const PARIS = 48.85;

describe("sunAt (SPEC 3.1)", () => {
  it("puts the June noon sun at 90 − φ + δ, due south", () => {
    // n = 162: δ = 23.44 · sin(2π · 446 / 365) ≈ 23.07°, so 90 − 48.85 + 23.07 ≈ 64.2°
    const s = sunAt(PARIS, 6, 13);
    expect(s.alt).toBeCloseTo(64.2, 1);
    expect(s.az).toBeCloseTo(180, 6);
  });

  it("puts the December noon sun at 90 − φ + δ with δ ≈ −23°", () => {
    // n = 344: δ ≈ −23.03°, so 90 − 48.85 − 23.03 ≈ 18.1°
    expect(sunAt(PARIS, 12, 13).alt).toBeCloseTo(18.1, 1);
  });

  it("rises in the east in the morning and sets in the west, below the horizon at night", () => {
    const morning = sunAt(PARIS, 6, 7), evening = sunAt(PARIS, 6, 19);
    expect(morning.az).toBeGreaterThan(45);
    expect(morning.az).toBeLessThan(135);
    expect(evening.az).toBeGreaterThan(225);
    expect(evening.az).toBeLessThan(315);
    expect(sunAt(PARIS, 12, 4).alt).toBeLessThan(0);
    // the hour angle is symmetric about 13:00
    expect(sunAt(PARIS, 3, 10).alt).toBeCloseTo(sunAt(PARIS, 3, 16).alt, 9);
    expect(sunAt(PARIS, 3, 10).az + sunAt(PARIS, 3, 16).az).toBeCloseTo(360, 9);
  });

  it("uses each month's representative day and refuses a month that is not one", () => {
    expect(MONTH_DAY).toHaveLength(12);
    expect(MONTH_DAY[5]).toBe(162);
    expect(() => sunAt(PARIS, 13, 12)).toThrow(RangeError);
    expect(() => sunAt(PARIS, 0, 12)).toThrow(RangeError);
  });
});

describe("facing, angles and names (SPEC 3.2)", () => {
  it("adds the wall's angle to nord", () => {
    expect(facing("n", 0)).toBe(0);
    expect(facing("e", 15)).toBe(105);
    expect(facing("s", 200)).toBe(20);
    expect(facing("w", 90)).toBe(0);
  });

  it("measures the smallest angle and wraps bearings", () => {
    expect(angleBetween(350, 10)).toBe(20);
    expect(angleBetween(90, 270)).toBe(180);
    expect(norm(-30)).toBe(330);
    expect(norm(725)).toBe(5);
  });

  it("names a bearing in 8 sectors", () => {
    expect(cardinal(0)).toBe("nord");
    expect(cardinal(22.4)).toBe("nord");
    expect(cardinal(22.6)).toBe("nord-est");
    expect(cardinal(105)).toBe("est");
    expect(cardinal(180)).toBe("sud");
    expect(cardinal(359)).toBe("nord");
    expect(cardinal(-90)).toBe("ouest");
  });
});

describe("sunHours (SPEC 3.2)", () => {
  it("gives a south window sun all the winter day and a north window none", () => {
    const south = sunHours(180, PARIS, 12);
    expect(south).toBeGreaterThan(6);
    expect(south).toBeLessThan(9);
    expect(sunHours(0, PARIS, 12)).toBe(0);
  });

  it("gives a north window some early and late sun in June only", () => {
    expect(sunHours(0, PARIS, 6)).toBeGreaterThan(0);
    expect(sunHours(0, PARIS, 6)).toBeLessThan(sunHours(180, PARIS, 6));
  });

  it("counts quarter hours, symmetric for east and west", () => {
    for (const m of [1, 4, 7, 10]) {
      expect(sunHours(90, PARIS, m) * 4 % 1).toBe(0);
      expect(sunHours(90, PARIS, m)).toBe(sunHours(270, PARIS, m));
    }
  });
});

describe("toward", () => {
  it("elides the article before a vowel", () => {
    expect(toward(90)).toBe("vers l’est");
    expect(toward(270)).toBe("vers l’ouest");
    expect(toward(180)).toBe("vers le sud");
    expect(toward(30)).toBe("vers le nord-est");
  });
});
