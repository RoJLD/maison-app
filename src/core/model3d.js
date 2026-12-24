// The 3D model as data (SPEC.md §3.5): what the page gives three.js, computed from the plan alone so it is tested
// without WebGL. Coordinates: x and z on the floor (the plan's x and y), y up, metres.
import { bounds, isPolygon, outline, walls } from "./plan.js";
import { norm, sunAt } from "./sun.js";

/** A window's sill and lintel heights, a wall's thickness, the ceiling height when the home sets none (metres). */
export const SILL = 0.9;
export const LINTEL = 2.1;
export const WALL = 0.1;
export const CEILING = 2.5;

/**
 * @typedef {{kind: "wall" | "glass", x: number, y: number, z: number, sx: number, sy: number, sz: number, ry: number,
 *   roomId: string, mur: import('./types.js').Wall, arete: number | null}} Box `ry` turns the box about the vertical
 *   (radians, as three.js' rotation.y): 0 for the walls along x or z, the edge's angle for a polygon's slanted one
 * @typedef {{roomId: string, usage: import('./types.js').Usage, x: number, z: number, sx: number, sz: number,
 *   points: [number, number][] | null}} Floor a polygon room's floor has its outline in `points` (x, z)
 */

/**
 * The boxes of a rectangle's wall (v1's walls): see edgeBoxes.
 * @param {import('./types.js').Room} r
 * @param {import('./types.js').Wall} mur
 * @param {import('./types.js').Window[]} windows the room's windows
 * @param {number} H the ceiling height
 * @returns {Box[]}
 */
export function wallBoxes(r, mur, windows, H) {
  const wall = /** @type {import('./plan.js').Wall} */ (walls({ ...r, forme: null }).find((o) => o.mur === mur));
  return edgeBoxes(r.id, wall, windows.filter((w) => w.mur === mur), H, null);
}

/**
 * The boxes of one wall: full height between the openings; under each window the sill, over it the lintel, the
 * glass between. Openings are clipped to the wall and taken in order. A wall along x or z keeps axis-aligned boxes;
 * a slanted one is turned by `ry`.
 * @param {string} roomId
 * @param {import('./plan.js').Wall} wall
 * @param {import('./types.js').Window[]} windows the windows on this wall
 * @param {number} H the ceiling height
 * @param {number | null} arete the polygon's edge index, null for a rectangle's wall
 * @returns {Box[]}
 */
export function edgeBoxes(roomId, wall, windows, H, arete) {
  const [ax, az] = wall.a, dx = wall.b[0] - ax, dz = wall.b[1] - az, L = wall.len, mur = wall.mur;
  const alongX = Math.abs(dz) < 1e-9, alongZ = Math.abs(dx) < 1e-9;
  const gaps = windows
    .map((w) => [Math.max(0, w.pos * L - w.largeur / 2), Math.min(L, w.pos * L + w.largeur / 2)])
    .sort((a, b) => /** @type {number} */ (a[0]) - /** @type {number} */ (b[0]));
  /** @type {Box[]} */
  const out = [];
  /** @param {number} a @param {number} c @param {number} y0 @param {number} y1 @param {"wall" | "glass"} kind */
  const seg = (a, c, y0, y1, kind) => {
    if (c - a < 0.01 || y1 - y0 < 0.01) return;
    const t = (a + c) / 2 / L, len = c - a, y = (y0 + y1) / 2, sy = y1 - y0;
    const x = ax + dx * t, z = az + dz * t;
    if (alongZ) out.push({ kind, x, y, z, sx: WALL, sy, sz: len, ry: 0, roomId, mur, arete });
    else out.push({ kind, x, y, z, sx: len, sy, sz: WALL, ry: alongX ? 0 : -Math.atan2(dz, dx), roomId, mur, arete });
  };
  let cur = 0;
  for (const [a = 0, c = 0] of gaps) {
    const from = Math.max(a, cur);
    seg(cur, from, 0, H, "wall");
    seg(from, c, 0, SILL, "wall");
    seg(from, c, LINTEL, H, "wall");
    seg(from, c, SILL, LINTEL, "glass");
    cur = Math.max(cur, c);
  }
  seg(cur, L, 0, H, "wall");
  return out;
}

/**
 * The sun as a direction in the scene: a unit vector from the scene's centre towards the sun, in the plan's frame
 * (its top is `nord`), off below the horizon. The hour is the clock's, read at the home's longitude (§3.1).
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @param {number} hour
 * @returns {{on: boolean, alt: number, az: number, dir: [number, number, number]}}
 */
export function sunDirection(home, month, hour) {
  const s = sunAt(home.latitude, month, hour, home);
  const a = (norm(s.az - home.nord) * Math.PI) / 180, e = (s.alt * Math.PI) / 180;
  // the plan's top (-z) is bearing 0 in the plan's frame, east of it (+x) is 90
  const dir = /** @type {[number, number, number]} */ ([Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]);
  return { on: s.alt > 0, alt: s.alt, az: s.az, dir };
}

/**
 * The whole scene: floors, walls and glass, the ceiling that casts the shadows, the sun, the centre and the size.
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @param {number} hour
 */
export function buildModel(plan, home, month, hour) {
  const H = home.hauteur && home.hauteur > 0 ? home.hauteur : CEILING;
  const b = bounds(plan.rooms);
  /** @type {Floor[]} */
  const floors = plan.rooms.map((r) => ({ roomId: r.id, usage: r.usage, x: r.x + r.w / 2, z: r.y + r.h / 2, sx: r.w, sz: r.h,
    points: isPolygon(r) ? outline(r).map((p) => /** @type {[number, number]} */ ([p[0], p[1]])) : null }));
  /** @type {Box[]} */
  const boxes = [];
  for (const r of plan.rooms) {
    const ws = plan.windows.filter((w) => w.roomId === r.id);
    if (!isPolygon(r)) {
      for (const mur of /** @type {const} */ (["n", "e", "s", "w"])) boxes.push(...wallBoxes(r, mur, ws, H));
      continue;
    }
    for (const wall of walls(r)) boxes.push(...edgeBoxes(r.id, wall, ws.filter((w) => (w.arete ?? 0) === wall.i), H, wall.i));
  }
  const cx = (b.x0 + b.x1) / 2, cz = (b.y0 + b.y1) / 2;
  return {
    floors, boxes, height: H,
    ceiling: { x: cx, y: H, z: cz, sx: b.x1 - b.x0, sz: b.y1 - b.y0 },
    center: { x: cx, z: cz }, size: Math.max(b.x1 - b.x0, b.y1 - b.y0),
    sun: sunDirection(home, month, hour),
  };
}
