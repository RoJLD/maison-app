import { describe, expect, it } from "vitest";
import { CELL, cells, heatColor, LAYERS, lightLayer, mix, NO_VALUE, readingLayer, SCALES, sunLayer, sunlitAt } from "../src/core/heatmap.js";
import { zoneLight } from "../src/core/light.js";
import { LINTEL, SILL } from "../src/core/model3d.js";
import { sunAt } from "../src/core/sun.js";
import type { Reading } from "../src/core/types.js";
import { PARIS, plan, room, win, zone } from "./helpers.js";

// a 4 × 4 m room, a 2 m window in the middle of its south wall (from x = 1 to x = 3)
const r = room("r", 0, 0, 4, 4);
const south = win("w", "r", "s", 0.5, 2);
const one = plan({ rooms: [r], windows: [south] });

describe("the cells (SPEC 3.11)", () => {
  it("cuts the rooms in cells of 25 cm, by their polygon", () => {
    expect(CELL).toBe(0.25);
    expect(cells(one)).toHaveLength(256);
    const L = { ...room("l", 0, 0, 5, 4), forme: [[0, 0], [3, 0], [3, 2], [5, 2], [5, 4], [0, 4]] as [number, number][] };
    const c = cells(plan({ rooms: [L] }), 0.5);
    expect(c).toHaveLength(64); // 16 m² in cells of 0.25 m²
    expect(c.some((o) => o.x === 4.25 && o.y === 1.75)).toBe(false); // the cut corner
  });

  it("gives an overlapped cell to the room drawn last, as a zone placed there", () => {
    const c = cells(plan({ rooms: [r, room("o", 3, 3, 2, 2)] }), 0.5);
    expect(c.filter((o) => o.x === 3.25 && o.y === 3.25).map((o) => o.roomId)).toEqual(["o"]);
    expect(c).toHaveLength(64 + 16 - 4);
  });
});

describe("the month's light layer (SPEC 3.11)", () => {
  it("is §3.3's score at every cell: a zone there would read the same", () => {
    const l = lightLayer(one, PARIS, 12);
    expect(l.source).toBe("estimation");
    const cell = l.cells.find((c) => c.x === 2.125 && c.y === 3.625)!;
    expect(cell.value).toBeCloseTo(zoneLight(zone("z", "r", 2.125, 3.625), one, PARIS, 12).score, 12);
    // brighter by the window than at the back of the room
    const back = l.cells.find((c) => c.x === 2.125 && c.y === 0.125)!;
    expect(cell.value!).toBeGreaterThan(back.value!);
  });
});

describe("the sun at an hour (SPEC 3.11: a ray through the glass)", () => {
  const s = sunAt(PARIS.latitude, 12, 13); // December, solar noon: the sun due south, about 18° high
  const tan = Math.tan((s.alt * Math.PI) / 180);

  it("lights the floor where the ray to the sun leaves through the glass, between sill and lintel", () => {
    // the ray from (2, y) goes south and meets the wall y = 4 at the height (4 − y) · tan α
    const lit = (y: number) => sunlitAt(r, [south], 2, y, s, 0);
    expect(lit(4 - 1 / tan)).toEqual({ windowId: "w", value: 1 });
    expect(lit(4 - (SILL - 0.05) / tan)).toBeNull(); // under the sill: the wall's shadow
    expect(sunlitAt(r, [south], 0.5, 4 - 1 / tan, s, 0)).toBeNull(); // beside the window
    // June's high sun: over the lintel, the ceiling's shadow
    const june = sunAt(PARIS.latitude, 6, 13), tj = Math.tan((june.alt * Math.PI) / 180);
    expect(sunlitAt(r, [south], 2, 4 - 1.5 / tj, june, 0)).toEqual({ windowId: "w", value: 1 });
    expect(sunlitAt(r, [south], 2, 4 - (LINTEL + 0.05) / tj, june, 0)).toBeNull();
    expect(sunlitAt(r, [south], 2, 1, { alt: -3, az: 180 }, 0)).toBeNull();
  });

  it("makes December's patch a band at the back of the room, June's a strip by the window", () => {
    const winter = sunLayer(one, PARIS, 12, 13);
    const band = (c: { x: number; y: number }) => Math.abs(c.x - 2) <= 1 && (4 - c.y) * tan >= SILL && (4 - c.y) * tan <= LINTEL;
    expect(winter.cells.filter((c) => c.value === 1).length).toBe(winter.cells.filter(band).length);
    expect(winter.cells.filter((c) => c.value === 1).length).toBeGreaterThan(20);
    expect(winter.sun).toMatchObject({ on: true });
    const summer = sunLayer(one, PARIS, 6, 13).cells.filter((c) => c.value === 1);
    expect(summer.length).toBeGreaterThan(0);
    expect(Math.min(...summer.map((c) => c.y))).toBeGreaterThan(2.5);
    expect(sunLayer(one, PARIS, 12, 5).cells.every((c) => c.value === 0)).toBe(true);
  });

  it("follows the window's obstacles: a facing building takes the winter sun, a sheer dims the patch", () => {
    const tower = { ...south, obstacles: { visAVis: { distance: 10, hauteur: 10 } } };
    expect(sunLayer(plan({ rooms: [r], windows: [tower] }), PARIS, 12, 13).cells.every((c) => c.value === 0)).toBe(true);
    const sheer = { ...south, obstacles: { rideau: "voilage" as const } };
    const dim = sunLayer(plan({ rooms: [r], windows: [sheer] }), PARIS, 12, 13).cells.filter((c) => c.value! > 0);
    expect(dim.length).toBeGreaterThan(0);
    expect(dim.every((c) => c.value === 0.6)).toBe(true);
  });

  it("goes through a polygon's slanted wall, turned by nord", () => {
    const cut = { ...room("c", 0, 0, 4, 4), forme: [[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]] as [number, number][] };
    const w = { ...win("g", "c", "s", 0.5, 1), arete: 2 }; // centred at (3, 3), facing 135°
    // from (1, 1) the sun at 135° meets the cut at (3, 3), 2.83 m away: at 28° high, 1.5 m up the glass
    expect(sunlitAt(cut, [w], 1, 1, { alt: 28, az: 135 }, 0)).toEqual({ windowId: "g", value: 1 });
    // the plan turned by 90°: the same sun now comes from the plan's south-west, onto another wall
    expect(sunlitAt(cut, [w], 1, 1, { alt: 28, az: 135 }, 90)).toBeNull();
    expect(sunlitAt(cut, [w], 1, 1, { alt: 28, az: 225 }, 90)).toEqual({ windowId: "g", value: 1 });
  });
});

describe("the readings' layers (SPEC 3.11)", () => {
  const two = plan({ rooms: [r, room("b", 4, 0, 3, 4)] });
  const readings: Reading[] = [
    { roomId: "r", date: "2026-12-05", type: "temp", valeur: 18, source: "manuel" },
    { roomId: "r", date: "2026-12-06", type: "temp", valeur: 19.5, source: "manuel" },
    { roomId: "r", date: "2026-12-06", type: "humidite", valeur: 68, source: "manuel" },
  ];

  it("fills each room with its last reading, and leaves a room without one empty", () => {
    const t = readingLayer(two, readings, "temp");
    expect(new Set(t.cells.filter((c) => c.roomId === "r").map((c) => c.value))).toEqual(new Set([19.5]));
    expect(t.cells.filter((c) => c.roomId === "b").every((c) => c.value === null)).toBe(true);
    expect(t.readings).toEqual([{ roomId: "r", valeur: 19.5, date: "2026-12-06", source: "manuel" }]);
    expect(t.source).toBe("manuel");
    expect(readingLayer(two, [], "humidite").source).toBe("aucune mesure");
  });
});

describe("the colour scales (SPEC 3.11)", () => {
  it("has one per layer, clamped at its ends, linear between its stops", () => {
    expect(Object.keys(SCALES)).toEqual([...LAYERS]);
    expect(heatColor("temp", 10)).toBe("#3b82f6");
    expect(heatColor("temp", 30)).toBe("#dc2626");
    expect(heatColor("temp", 17.5)).toBe(mix("#3b82f6", "#22c55e", 0.5));
    expect(heatColor("lumiere", 0)).toBe("#c9ced8");
    expect(heatColor("humidite", null)).toBe(NO_VALUE);
    expect(heatColor("soleil", 0)).toBe("#d9dee7"); // the shade, light so the rooms' names still read
    expect(heatColor("soleil", 1)).toBe("#ffc300");
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});
