import { describe, expect, it } from "vitest";
import { DEFAULT_TASKS, DEVICE_TYPES, dueTasks, isFrequency, isLate, markDone, nextDate, tasksOf } from "../src/core/care.js";
import { headingOf, meanHeading, nordFromHeading } from "../src/core/compass.js";
import { device } from "./helpers.js";

const task = (id: string, jours: number, dernier: string) => ({ id, t: id, jours, dernier });

describe("care due dates (SPEC 3.7)", () => {
  it("is due jours after the last time, in calendar days", () => {
    expect(nextDate(task("a", 90, "2026-12-07"))).toBe("2027-03-07");
    expect(nextDate(task("a", 1, "2026-03-28"))).toBe("2026-03-29");
  });

  it("is late from its due day on", () => {
    const t = task("a", 10, "2026-11-27");
    expect(isLate(t, "2026-12-06")).toBe(false);
    expect(isLate(t, "2026-12-07")).toBe(true);
    expect(isLate(t, "2026-12-20")).toBe(true);
  });

  it("restarts the cycle on « Fait » and keeps a record of it", () => {
    const r = markDone(task("a", 90, "2026-01-01"), "2026-12-07");
    expect(r.task.dernier).toBe("2026-12-07");
    expect(r.done).toEqual({ taskId: "a", date: "2026-12-07" });
    expect(() => markDone(task("a", 90, "2026-01-01"), "hier")).toThrow(RangeError);
  });

  it("allows 1 to 3650 whole days", () => {
    expect([1, 365, 3650].every(isFrequency)).toBe(true);
    expect([0, 3651, 1.5, "7", null].some(isFrequency)).toBe(false);
  });

  it("gives each type its default tasks, none for lamps and blinds", () => {
    expect(tasksOf("hotte")).toEqual([["Nettoyer ou changer le filtre", 90]]);
    expect(tasksOf("chaudiere")).toEqual([["Révision annuelle", 365]]);
    // computers and watercooling (wi-maison-device-pc)
    expect(tasksOf("ordinateur")).toEqual([["Dépoussiérer les filtres et les ventilateurs", 90], ["Changer la pâte thermique", 1095]]);
    expect(tasksOf("watercooling")).toEqual([["Vidanger et remplacer le liquide", 365], ["Dépoussiérer le radiateur", 90]]);
    expect(tasksOf("aio")).toEqual([["Dépoussiérer le radiateur", 90]]);
    expect(tasksOf("lampe")).toEqual([]);
    expect(tasksOf("store")).toEqual([]);
    expect(Object.keys(DEFAULT_TASKS).every((k) => k in DEVICE_TYPES)).toBe(true);
  });

  it("lists every task, the soonest first, then by appliance name", () => {
    const devs = [
      device("1", "r", "VMC", [task("v", 180, "2026-06-01")]),
      device("2", "r", "Chaudière", [task("c", 365, "2025-11-20")]),
      device("3", "r", "Bouche", [task("b", 180, "2026-06-01")]),
      device("4", "r", "Hotte", [task("h", 90, "2026-12-01")]),
    ];
    const d = dueTasks(devs, "2026-12-07");
    expect(d.map((x) => [x.device.nom, x.next, x.late])).toEqual([
      ["Chaudière", "2026-11-20", true],
      ["Bouche", "2026-11-28", true],
      ["VMC", "2026-11-28", true],
      ["Hotte", "2027-03-01", false],
    ]);
    expect(dueTasks([], "2026-12-07")).toEqual([]);
  });
});

describe("compass (SPEC 3.6)", () => {
  it("reads iOS's compass heading, or an absolute alpha the other way round", () => {
    expect(headingOf({ webkitCompassHeading: 370 })).toBe(10);
    expect(headingOf({ alpha: 90, absolute: true })).toBe(270);
    expect(headingOf({ alpha: 0, absolute: true })).toBe(0);
  });

  it("cannot tell from a relative alpha or nothing", () => {
    expect(headingOf({ alpha: 90, absolute: false })).toBeNull();
    expect(headingOf({})).toBeNull();
  });

  it("proposes nord to the degree, and averages headings across 360", () => {
    expect(nordFromHeading(359.6)).toBe(0);
    expect(nordFromHeading(15.4)).toBe(15);
    expect(meanHeading([359, 1])).toBeCloseTo(0, 6);
    expect(meanHeading([10, 20, 30])).toBeCloseTo(20, 6);
    expect(meanHeading([])).toBeNull();
    expect(meanHeading([0, 180])).toBeNull();
  });
});
