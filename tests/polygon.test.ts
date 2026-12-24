import { describe, expect, it } from "vitest";
import { area, bbox, centroid, contains, isSimple, segmentsMeet, signedArea, toSegment, type Pt } from "../src/core/polygon.js";
import {
  bearingOf, inRoom, isPolygon, moveRoom, outline, remapWindows, resize, roomArea, roomAt, toPolygon, wallNear,
  walls, windowCenter, windowFacing, withForme,
} from "../src/core/plan.js";
import { windowLight, zoneLight } from "../src/core/light.js";
import { facing } from "../src/core/sun.js";
import { PARIS, device, plan, room, win, zone } from "./helpers.js";

// An L-shaped room: 5 × 4 m with its top right 2 × 2 m cut away. Clockwise on the screen, from the top left.
const L: Pt[] = [[0, 0], [3, 0], [3, 2], [5, 2], [5, 4], [0, 4]];
const ell = { ...room("l", 0, 0, 5, 4), forme: L };

describe("polygon geometry (SPEC 3.4)", () => {
  it("measures the area whatever the winding, and its centroid", () => {
    expect(area(L)).toBe(16);
    expect(signedArea(L)).toBe(16);
    expect(signedArea([...L].reverse())).toBe(-16);
    expect(centroid([[0, 0], [2, 0], [2, 2], [0, 2]])).toEqual({ x: 1, y: 1 });
    expect(bbox(L)).toEqual({ x: 0, y: 0, w: 5, h: 4 });
  });

  it("tells inside from outside, the walls counting as inside", () => {
    expect(contains(L, 1, 1)).toBe(true);
    expect(contains(L, 4, 1)).toBe(false); // the cut corner
    expect(contains(L, 4, 3)).toBe(true);
    expect(contains(L, 3, 1)).toBe(true); // on an edge
    expect(contains(L, 5, 4)).toBe(true); // a vertex
    expect(contains(L, -0.1, 2)).toBe(false);
  });

  it("finds the closest point of a segment", () => {
    expect(toSegment(1, 1, [0, 0], [2, 0])).toEqual({ d: 1, t: 0.5 });
    expect(toSegment(-1, 0, [0, 0], [2, 0])).toEqual({ d: 1, t: 0 });
  });

  it("refuses a polygon that crosses itself, folds back, or repeats a vertex", () => {
    expect(isSimple(L)).toBe(true);
    expect(isSimple([[0, 0], [2, 2], [2, 0], [0, 2]])).toBe(false); // a bow tie
    expect(isSimple([[0, 0], [2, 0], [1, 0], [1, 2]])).toBe(false); // folds back along its first edge
    expect(isSimple([[0, 0], [2, 0], [2, 0], [0, 2]])).toBe(false);
    expect(isSimple([[0, 0], [1, 1]])).toBe(false);
    expect(segmentsMeet([0, 0], [2, 0], [1, 0], [1, 1])).toBe(true); // a T touches
  });
});

describe("a polygon room's walls (SPEC 3.4, ADR « polygon rooms »)", () => {
  it("keeps v1's four walls for a rectangle, with v1's directions and facings", () => {
    const r = room("r", 1, 2, 4, 3);
    expect(isPolygon(r)).toBe(false);
    expect(walls(r).map((w) => [w.mur, w.normal, w.a, w.b])).toEqual([
      ["n", 0, [1, 2], [5, 2]], ["e", 90, [5, 2], [5, 5]], ["s", 180, [1, 5], [5, 5]], ["w", 270, [1, 2], [1, 5]],
    ]);
    for (const mur of ["n", "e", "s", "w"] as const) {
      expect(windowFacing(r, win("w", "r", mur, 0.5, 1), 15)).toBe(facing(mur, 15));
    }
  });

  it("gives a polygon one wall per edge, its outward normal whatever the winding", () => {
    const ws = walls(ell);
    expect(ws.map((w) => w.normal)).toEqual([0, 90, 0, 90, 180, 270]);
    expect(ws.map((w) => w.mur)).toEqual(["n", "e", "n", "e", "s", "w"]);
    const back = walls({ ...ell, forme: [...L].reverse() });
    // reversed, the ring starts with the bottom edge, from (0, 4) to (5, 4)
    expect(back.map((w) => w.normal)).toEqual([180, 90, 0, 90, 0, 270]);
    // a 45° cut faces south-east
    const cut = walls({ ...room("c", 0, 0, 4, 4), forme: [[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]] });
    expect(cut[2]!.normal).toBeCloseTo(135, 9);
    expect(bearingOf(1, 1)).toBeCloseTo(135, 9);
    expect(wallNear(135)).toBe("s"); // 135° rounds to the south wall (half up)
    expect(wallNear(359)).toBe("n");
  });

  it("puts a window on its edge at pos, facing the edge's normal turned by nord", () => {
    const w = { ...win("w", "l", "n", 0.5, 1), arete: 3 }; // the inner edge from (5, 2) to (5, 4)
    expect(windowCenter(ell, w)).toEqual({ x: 5, y: 3 });
    expect(windowFacing(ell, w, 10)).toBe(100);
    expect(windowCenter(ell, { ...w, arete: undefined })).toEqual({ x: 1.5, y: 0 }); // no edge named: the first
  });

  it("places points by the polygon, not its bounding box", () => {
    expect(inRoom(ell, 4, 1)).toBe(false);
    expect(roomAt([ell], 4, 1)).toBeUndefined();
    expect(roomAt([room("r", 3, 0, 2, 2), ell], 4, 1)?.id).toBe("r");
    expect(roomArea(ell)).toBe(16);
    expect(roomArea(room("r", 0, 0, 2, 3))).toBe(6);
  });
});

describe("editing a polygon room (SPEC 3.4)", () => {
  it("turns a rectangle into its four corners, and back to its bounding box", () => {
    const r = room("r", 1, 2, 4, 3);
    expect(toPolygon(r)).toEqual([[1, 2], [5, 2], [5, 5], [1, 5]]);
    expect(outline(r)).toEqual(toPolygon(r));
    expect(withForme(ell, null)).toMatchObject({ forme: null, x: 0, y: 0, w: 5, h: 4 });
    expect(withForme(r, [[0, 0], [2, 0], [2, 2]])).toMatchObject({ x: 0, y: 0, w: 2, h: 2 });
  });

  it("moves its vertices with it, and scales them when its box is resized", () => {
    const p = moveRoom(plan({ rooms: [ell], zones: [zone("z", "l", 1, 1)] }), "l", 1, 0.5);
    expect(p.rooms[0]!.forme).toEqual([[1, 0.5], [4, 0.5], [4, 2.5], [6, 2.5], [6, 4.5], [1, 4.5]]);
    expect(p.zones[0]).toMatchObject({ x: 2, y: 1.5 });
    const big = resize(ell, 10, 8);
    expect(big.forme).toEqual([[0, 0], [6, 0], [6, 4], [10, 4], [10, 8], [0, 8]]);
    expect(big).toMatchObject({ w: 10, h: 8 });
  });

  it("sets the windows on the new outline: a rectangle's onto the polygon's edges, reversed walls included", () => {
    const r = room("r", 0, 0, 4, 3);
    const ws = [win("n", "r", "n", 0.25, 1), win("e", "r", "e", 0.5, 1), win("s", "r", "s", 0.25, 1), win("w", "r", "w", 0.4, 1)];
    const poly = withForme(r, toPolygon(r));
    const out = remapWindows(r, poly, ws);
    expect(out.map((w) => [w.arete, w.mur, w.pos])).toEqual([[0, "n", 0.25], [1, "e", 0.5], [2, "s", 0.75], [3, "w", 0.6]]);
    // the centres do not move
    out.forEach((w, i) => expect(windowCenter(poly, w)).toEqual(windowCenter(r, ws[i]!)));
    // and back to the rectangle
    const back = remapWindows(poly, withForme(poly, null), out);
    expect(back.map((w) => [w.arete, w.mur, w.pos])).toEqual([[null, "n", 0.25], [null, "e", 0.5], [null, "s", 0.25], [null, "w", 0.4]]);
  });

  it("keeps each window's edge when a vertex moves, and finds the nearest edge when one is added", () => {
    const w = { ...win("w", "l", "e", 0.5, 1), arete: 3 };
    const moved = withForme(ell, [[0, 0], [3, 0], [3, 2], [5.5, 2], [5.5, 4], [0, 4]]);
    expect(remapWindows(ell, moved, [w])[0]).toMatchObject({ arete: 3, pos: 0.5, mur: "e" });
    // a vertex added on the top edge: the window on the inner edge moves to index 4
    const added = withForme(ell, [[0, 0], [1.5, 0], [3, 0], [3, 2], [5, 2], [5, 4], [0, 4]]);
    expect(remapWindows(ell, added, [w])[0]).toMatchObject({ arete: 4, pos: 0.5 });
    const top = { ...win("t", "l", "n", 0.8, 1), arete: 0 }; // at x = 2.4 on the top edge
    expect(remapWindows(ell, added, [top])[0]).toMatchObject({ arete: 1, pos: 0.6 });
  });
});

describe("a polygon room's light (SPEC 3.3)", () => {
  it("takes the window's facing from its edge", () => {
    const cut = { ...room("c", 0, 0, 4, 4), forme: [[0, 0], [4, 0], [4, 2], [2, 4], [0, 4]] as Pt[] };
    const w = { ...win("w", "c", "s", 0.5, 1.4), arete: 2 };
    const z = zone("z", "c", 2.5, 2.5);
    const l = windowLight(w, PARIS, 12, cut);
    expect(l.hours).toBeGreaterThan(0);
    expect(l.hours).not.toBe(windowLight(w, PARIS, 12).hours); // its mur alone (south) would say otherwise
    const p = plan({ rooms: [cut], windows: [w], zones: [z], devices: [device("d", "c", "D")] });
    expect(zoneLight(z, p, PARIS, 12).score).toBeCloseTo(l.weight / (1 + 0.9 * Math.hypot(0.5, 0.5)), 12);
  });
});
