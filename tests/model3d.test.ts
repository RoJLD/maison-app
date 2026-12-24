import { describe, expect, it } from "vitest";
import { buildModel, CEILING, LINTEL, SILL, sunDirection, wallBoxes } from "../src/core/model3d.js";
import { PARIS, plan, room, win } from "./helpers.js";

const r = room("r", 0, 0, 4, 3);

describe("wallBoxes (SPEC 3.5)", () => {
  it("cuts a wall around a window: full wall, sill, lintel, glass, full wall", () => {
    const boxes = wallBoxes(r, "n", [win("w", "r", "n", 0.5, 1.2)], 2.5);
    const r2 = (v: number) => Math.round(v * 100) / 100;
    expect(boxes.map((b) => [b.kind, r2(b.x), r2(b.sx), r2(b.y), r2(b.sy)])).toEqual([
      ["wall", 0.7, 1.4, 1.25, 2.5],
      ["wall", 2, 1.2, r2(SILL / 2), SILL],
      ["wall", 2, 1.2, r2((LINTEL + 2.5) / 2), r2(2.5 - LINTEL)],
      ["glass", 2, 1.2, r2((SILL + LINTEL) / 2), r2(LINTEL - SILL)],
      ["wall", 3.3, 1.4, 1.25, 2.5],
    ]);
    expect(boxes.every((b) => b.z === 0 && b.sz === 0.1)).toBe(true);
  });

  it("lays east and west walls along z, clips a window wider than its wall, keeps a wall without one whole", () => {
    const [e] = wallBoxes(r, "e", [], 2.5);
    expect(e).toMatchObject({ kind: "wall", x: 4, z: 1.5, sx: 0.1, sz: 3 });
    const clipped = wallBoxes(r, "w", [win("w", "r", "w", 0.5, 9)], 2.5);
    expect(clipped.map((b) => b.kind)).toEqual(["wall", "wall", "glass"]);
    expect(clipped.find((b) => b.kind === "glass")).toMatchObject({ z: 1.5, sz: 3 });
  });

  it("merges overlapping windows instead of drawing a wall backwards", () => {
    const boxes = wallBoxes(r, "s", [win("a", "r", "s", 0.4, 1.2), win("b", "r", "s", 0.5, 1.2)], 2.5);
    expect(boxes.every((b) => b.sx > 0)).toBe(true);
    const total = boxes.filter((b) => b.y === 1.25).reduce((s, b) => s + b.sx, 0) + boxes.filter((b) => b.kind === "glass").reduce((s, b) => s + b.sx, 0);
    expect(total).toBeCloseTo(4, 9);
  });
});

describe("sunDirection (SPEC 3.5)", () => {
  it("points south at noon in June when the plan's top is north (+z is down the plan)", () => {
    const s = sunDirection(PARIS, 6, 13);
    expect(s.on).toBe(true);
    expect(s.dir[0]).toBeCloseTo(0, 9);
    expect(s.dir[2]).toBeGreaterThan(0);
    expect(Math.hypot(...s.dir)).toBeCloseTo(1, 9);
  });

  it("turns with nord: the plan's top pointing east puts the south sun on the right", () => {
    const s = sunDirection({ ...PARIS, nord: 90 }, 6, 13);
    expect(s.dir[0]).toBeGreaterThan(0.3);
    expect(s.dir[2]).toBeCloseTo(0, 9);
  });

  it("is off at night", () => {
    expect(sunDirection(PARIS, 12, 5).on).toBe(false);
  });
});

describe("buildModel (SPEC 3.5)", () => {
  it("has a floor per room, the walls, the ceiling over the bounds at the home's height", () => {
    const m = buildModel(plan({ rooms: [r], windows: [win("w", "r", "n", 0.5, 1.2)] }), { ...PARIS, hauteur: 2.7 }, 6, 13);
    expect(m.floors).toEqual([{ roomId: "r", usage: "salon", x: 2, z: 1.5, sx: 4, sz: 3, points: null }]);
    expect(m.boxes).toHaveLength(5 + 3);
    expect(m.boxes.filter((b) => b.kind === "glass")).toHaveLength(1);
    expect(m.ceiling.y).toBe(2.7);
    expect(m.ceiling.sx).toBeCloseTo(8 + 2.4, 9);
    expect(m.ceiling.sz).toBeCloseTo(6 + 2.4, 9);
    expect(m.height).toBe(2.7);
    expect(m.sun.on).toBe(true);
  });

  it("uses 2.5 m when the home sets no height", () => {
    expect(CEILING).toBe(2.5);
    expect(buildModel(plan({ rooms: [r] }), PARIS, 6, 13).height).toBe(2.5);
  });
});

describe("a polygon room in 3D (SPEC 3.5, ADR « polygon rooms »)", () => {
  // a 4 × 4 m room with its bottom right corner cut at 45°: five edges, the cut one slanted
  const cut = { ...room("p", 0, 0, 4, 4), forme: [[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]] as [number, number][] };
  const onCut = { ...win("g", "p", "s", 0.5, 1), arete: 2 };

  it("gives its floor the outline, and a wall run per edge", () => {
    const m = buildModel(plan({ rooms: [cut] }), PARIS, 6, 13);
    expect(m.floors[0]).toMatchObject({ x: 2, z: 2, sx: 4, sz: 4, points: cut.forme });
    expect(m.boxes).toHaveLength(5);
    expect(m.boxes.map((b) => b.arete)).toEqual([0, 1, 2, 3, 4]);
  });

  it("turns the slanted edge's boxes by its angle and cuts its window there", () => {
    const m = buildModel(plan({ rooms: [cut], windows: [onCut] }), PARIS, 6, 13);
    const slanted = m.boxes.filter((b) => b.arete === 2);
    expect(slanted.map((b) => b.kind)).toEqual(["wall", "wall", "wall", "glass", "wall"]);
    // the edge runs from (4, 2) to (2, 4): down and left, so three.js turns it by −atan2(2, −2)
    for (const b of slanted) expect(b.ry).toBeCloseTo(-Math.atan2(2, -2), 9);
    const glass = slanted.find((b) => b.kind === "glass")!;
    expect([glass.x, glass.z]).toEqual([3, 3]);
    expect(glass.sx).toBeCloseTo(1, 9);
    const len = slanted.filter((b) => b.y === m.height / 2).reduce((s, b) => s + b.sx, 0) + glass.sx;
    expect(len).toBeCloseTo(Math.hypot(2, 2), 9);
    // the straight edges stay along x or z
    expect(m.boxes.filter((b) => b.arete !== 2).every((b) => b.ry === 0)).toBe(true);
  });
});
