import { describe, expect, it } from "vitest";
import { addDays, daysBetween, DEFAULT_TIME_ZONE, isDay, todayIn } from "../src/core/days.js";

describe("todayIn", () => {
  it("is the day in Paris, not the UTC date, late in the evening", () => {
    // 23:30 UTC on 7 December is 00:30 on the 8th in Paris (UTC+1).
    expect(todayIn("Europe/Paris", new Date("2026-12-07T23:30:00Z"))).toBe("2026-12-08");
    expect(todayIn("UTC", new Date("2026-12-07T23:30:00Z"))).toBe("2026-12-07");
  });

  it("follows summer time: UTC+2 in July", () => {
    expect(todayIn("Europe/Paris", new Date("2026-07-14T22:30:00Z"))).toBe("2026-07-15");
    expect(todayIn("Europe/Paris", new Date("2026-07-14T21:30:00Z"))).toBe("2026-07-14");
  });

  it("is Paris by default", () => {
    expect(DEFAULT_TIME_ZONE).toBe("Europe/Paris");
    const at = new Date("2026-03-28T23:30:00Z");
    expect(todayIn(undefined, at)).toBe(todayIn("Europe/Paris", at));
  });
});

describe("addDays and daysBetween", () => {
  it("count calendar days across the spring daylight-saving change", () => {
    // Paris moves to summer time on 29 March 2026: that day has 23 hours, still one day.
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
  });

  it("count calendar days across the autumn change, month and year ends", () => {
    expect(daysBetween("2026-10-24", "2026-10-26")).toBe(2);
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysBetween("2026-12-10", "2026-12-07")).toBe(-3);
  });

  it("refuse what is not a day or not a whole number of days", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
    expect(() => addDays("07/12/2026", 1)).toThrow(RangeError);
    expect(() => addDays("2026-12-07", 1.5)).toThrow(RangeError);
    expect(() => daysBetween("2026-12-07", "")).toThrow(RangeError);
  });
});

describe("isDay", () => {
  it("takes real calendar days only", () => {
    expect(isDay("2026-12-07")).toBe(true);
    expect(isDay("2028-02-29")).toBe(true);
    expect(isDay("2026-02-29")).toBe(false);
    expect(isDay("2026-13-01")).toBe(false);
    expect(isDay("2026-12-07T10:00:00Z")).toBe(false);
    expect(isDay(20261207)).toBe(false);
    expect(isDay(null)).toBe(false);
  });
});
