// The plan's geometry (SPEC.md §3.4): snapping, bounds, a window's centre, what lies in a room, moving a room with
// what it holds, polygon rooms (their walls, their windows set again when they change), and the prototype's sample
// flat. Plan units are metres, y pointing down (the `n` wall at the top).
import { area, bbox, contains, signedArea, toSegment } from "./polygon.js";

/** The editing step, and the smallest side of a room (metres). */
export const SNAP = 0.1;
export const MIN_SIDE = 1;
/** The margin around the rooms, and the plan's size when it has none. */
export const MARGIN = 1.2;
export const EMPTY = { w: 8, h: 6 };

/**
 * A length on the 10 cm grid (and no floating-point dust: 0.30000000000000004 is 0.3).
 * @param {number} v
 */
export function snap(v) {
  return Math.round(Math.round(v / SNAP) * SNAP * 1000) / 1000;
}

/**
 * The plan's bounds: the union of its rooms and the empty plan's frame, padded by the margin.
 * @param {import('./types.js').Room[]} rooms
 * @returns {{x0: number, y0: number, x1: number, y1: number}}
 */
export function bounds(rooms) {
  let x0 = 0, y0 = 0, x1 = EMPTY.w, y1 = EMPTY.h;
  for (const r of rooms) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
  }
  return { x0: x0 - MARGIN, y0: y0 - MARGIN, x1: x1 + MARGIN, y1: y1 + MARGIN };
}

/** A polygon room's vertices at most, and its least area (m²). */
export const MAX_VERTICES = 40;
export const MIN_AREA = 1;
/** The rectangle's walls in v1's order, each running left to right or top to bottom. */
export const RECT_WALLS = /** @type {const} */ (["n", "e", "s", "w"]);

/**
 * @typedef {import('./polygon.js').Pt} Pt
 * @typedef {{i: number, a: Pt, b: Pt, len: number, normal: number, mur: import('./types.js').Wall}} Wall a room's
 *   wall: its index, its ends, its length, its outward normal as a bearing in the plan's frame (its top is 0°) and
 *   its nearest cardinal wall
 */

/**
 * Whether a room is drawn as a polygon.
 * @param {import('./types.js').Room} r
 * @returns {boolean}
 */
export const isPolygon = (r) => Array.isArray(r.forme) && r.forme.length >= 3;

/**
 * A room's outline: its polygon, or its rectangle's corners from the top left, clockwise on the screen.
 * @param {import('./types.js').Room} r
 * @returns {Pt[]}
 */
export function outline(r) {
  if (isPolygon(r)) return /** @type {Pt[]} */ (r.forme);
  return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
}

/**
 * A plan vector's bearing in the plan's frame: up (−y) is 0°, right (+x) 90°.
 * @param {number} vx
 * @param {number} vy
 */
export const bearingOf = (vx, vy) => ((Math.atan2(vx, -vy) * 180) / Math.PI + 360) % 360;

/**
 * The cardinal wall nearest a bearing in the plan's frame.
 * @param {number} bearing
 * @returns {import('./types.js').Wall}
 */
export const wallNear = (bearing) => /** @type {import('./types.js').Wall} */ (RECT_WALLS[Math.round((((bearing % 360) + 360) % 360) / 90) % 4]);

/**
 * A room's walls. A rectangle has v1's four, `n`, `e`, `s`, `w`, each running left to right or top to bottom so a
 * window's `pos` keeps its v1 meaning; a polygon has one per edge, edge i from vertex i to vertex i + 1.
 * @param {import('./types.js').Room} r
 * @returns {Wall[]}
 */
export function walls(r) {
  /** @param {number} i @param {Pt} a @param {Pt} b @param {number} normal @returns {Wall} */
  const wall = (i, a, b, normal) => ({ i, a, b, len: Math.hypot(b[0] - a[0], b[1] - a[1]), normal, mur: wallNear(normal) });
  if (!isPolygon(r)) {
    const x1 = r.x + r.w, y1 = r.y + r.h;
    return [wall(0, [r.x, r.y], [x1, r.y], 0), wall(1, [x1, r.y], [x1, y1], 90), wall(2, [r.x, y1], [x1, y1], 180), wall(3, [r.x, r.y], [r.x, y1], 270)];
  }
  const pts = /** @type {Pt[]} */ (r.forme), cw = signedArea(pts) > 0;
  return pts.map((a, i) => {
    const b = /** @type {Pt} */ (pts[(i + 1) % pts.length]), dx = b[0] - a[0], dy = b[1] - a[1];
    // clockwise on the screen, the outside lies to the left of the way: (dy, −dx)
    return wall(i, a, b, cw ? bearingOf(dy, -dx) : bearingOf(-dy, dx));
  });
}

/**
 * The wall a window stands on: its edge in a polygon room (edge 0 when it names none), its `mur` in a rectangle.
 * @param {import('./types.js').Room} r
 * @param {import('./types.js').Window} w
 * @returns {Wall}
 */
export function wallOf(r, w) {
  const ws = walls(r);
  if (isPolygon(r)) return /** @type {Wall} */ (ws[w.arete ?? 0] ?? ws[0]);
  return /** @type {Wall} */ (ws[RECT_WALLS.indexOf(w.mur)] ?? ws[1]);
}

/**
 * The centre of a window on its room's wall: `pos` of the way along it.
 * @param {import('./types.js').Room} r
 * @param {import('./types.js').Window} w
 * @returns {{x: number, y: number}}
 */
export function windowCenter(r, w) {
  const { a, b } = wallOf(r, w);
  return { x: a[0] + (b[0] - a[0]) * w.pos, y: a[1] + (b[1] - a[1]) * w.pos };
}

/**
 * The heading a window faces: its wall's outward normal, turned by `nord`. A rectangle's walls give v1's
 * `(wall angle + nord) mod 360`.
 * @param {import('./types.js').Room} r
 * @param {import('./types.js').Window} w
 * @param {number} nord
 */
export function windowFacing(r, w, nord) {
  return (((wallOf(r, w).normal + nord) % 360) + 360) % 360;
}

/**
 * Whether a point lies in a room, its walls included.
 * @param {import('./types.js').Room} r
 * @param {number} x
 * @param {number} y
 */
export function inRoom(r, x, y) {
  if (!isPolygon(r)) return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  return contains(/** @type {Pt[]} */ (r.forme), x, y);
}

/**
 * The room a point falls in (its edges included), the last drawn first, or undefined.
 * @param {import('./types.js').Room[]} rooms
 * @param {number} x
 * @param {number} y
 */
export function roomAt(rooms, x, y) {
  for (let i = rooms.length - 1; i >= 0; i--) {
    const r = /** @type {import('./types.js').Room} */ (rooms[i]);
    if (inRoom(r, x, y)) return r;
  }
  return undefined;
}

/**
 * A room's floor area (m²).
 * @param {import('./types.js').Room} r
 */
export const roomArea = (r) => area(outline(r));

/**
 * A room resized on the grid, never under 1 m. A polygon is scaled from its bounding box's top left corner.
 * @param {import('./types.js').Room} r
 * @param {number} w
 * @param {number} h
 * @returns {import('./types.js').Room}
 */
export function resize(r, w, h) {
  const nw = Math.max(MIN_SIDE, snap(w)), nh = Math.max(MIN_SIDE, snap(h));
  if (!isPolygon(r)) return { ...r, w: nw, h: nh };
  const forme = /** @type {Pt[]} */ (r.forme).map(([x, y]) => /** @type {Pt} */ ([snap(r.x + ((x - r.x) * nw) / r.w), snap(r.y + ((y - r.y) * nh) / r.h)]));
  return { ...r, forme, ...bbox(forme) };
}

/**
 * A room moved to (x, y) on the grid, with its polygon, its zones and its appliances moved by the same amount.
 * @param {import('./types.js').Plan} plan
 * @param {string} roomId
 * @param {number} x
 * @param {number} y
 * @returns {import('./types.js').Plan}
 */
export function moveRoom(plan, roomId, x, y) {
  const r = plan.rooms.find((o) => o.id === roomId);
  if (!r) return plan;
  const nx = snap(x), ny = snap(y), dx = nx - r.x, dy = ny - r.y;
  /** @template {{roomId: string, x: number, y: number}} T @param {T} o @returns {T} */
  const shift = (o) => (o.roomId === roomId ? { ...o, x: snap(o.x + dx), y: snap(o.y + dy) } : o);
  /** @param {import('./types.js').Room} o @returns {import('./types.js').Room} */
  const moved = (o) => {
    const out = { ...o, x: nx, y: ny };
    if (isPolygon(o)) out.forme = /** @type {Pt[]} */ (o.forme).map(([px, py]) => /** @type {Pt} */ ([snap(px + dx), snap(py + dy)]));
    return out;
  };
  return {
    ...plan,
    rooms: plan.rooms.map((o) => (o.id === roomId ? moved(o) : o)),
    zones: plan.zones.map(shift),
    devices: plan.devices.map(shift),
  };
}

/**
 * A room's vertices as a polygon: its own, or its rectangle's corners (« Forme libre »).
 * @param {import('./types.js').Room} r
 * @returns {Pt[]}
 */
export function toPolygon(r) {
  return outline(r).map((p) => /** @type {Pt} */ ([p[0], p[1]]));
}

/**
 * A room with a new outline: a polygon (its bounding box in x, y, w, h) or null (the rectangle of the bounding box).
 * @param {import('./types.js').Room} r
 * @param {Pt[] | null} forme
 * @returns {import('./types.js').Room}
 */
export function withForme(r, forme) {
  return forme ? { ...r, forme, ...bbox(forme) } : { ...r, forme: null };
}

/**
 * A room's windows set on its new outline (ADR « polygon rooms »): with as many vertices as before, each keeps its
 * edge and its position; otherwise each goes to the wall nearest its old centre, at the nearest place along it.
 * A window of a polygon names its edge (`arete`) and keeps the edge's nearest cardinal in `mur`; a rectangle's has
 * no `arete`.
 * @param {import('./types.js').Room} before
 * @param {import('./types.js').Room} after
 * @param {import('./types.js').Window[]} windows the room's windows
 * @returns {import('./types.js').Window[]}
 */
export function remapWindows(before, after, windows) {
  const ws = walls(after), poly = isPolygon(after);
  const same = poly && isPolygon(before) && outline(before).length === outline(after).length;
  return windows.map((w) => {
    if (same) {
      const i = Math.min(w.arete ?? 0, ws.length - 1);
      return { ...w, arete: i, mur: /** @type {Wall} */ (ws[i]).mur };
    }
    const c = windowCenter(before, w);
    let best = /** @type {Wall} */ (ws[0]), t = 0.5, d = Infinity;
    for (const wall of ws) {
      const s = toSegment(c.x, c.y, wall.a, wall.b);
      if (s.d < d - 1e-9) { d = s.d; best = wall; t = s.t; }
    }
    const pos = Math.round(Math.min(0.95, Math.max(0.05, t)) * 100) / 100;
    return { ...w, mur: best.mur, pos, arete: poly ? best.i : null };
  });
}


/**
 * @typedef {{nom: string, usage: import('./types.js').Usage, x: number, y: number, w: number, h: number}} RoomTemplate
 */

/** The 10-minute setup's templates (SPEC §2, « prise en main »): rooms only, to move and resize afterwards. */
export const TEMPLATES = /** @type {Record<"T1" | "T2" | "T3", {label: string, rooms: RoomTemplate[]}>} */ ({
  T1: { label: "Studio", rooms: [
    { nom: "Pièce de vie", usage: "salon", x: 0, y: 0, w: 5, h: 4 },
    { nom: "Cuisine", usage: "cuisine", x: 5, y: 0, w: 2.5, h: 2.4 },
    { nom: "Salle de bain", usage: "sdb", x: 5, y: 2.4, w: 2.5, h: 1.6 },
  ] },
  T2: { label: "Deux pièces", rooms: [
    { nom: "Salon", usage: "salon", x: 0, y: 0, w: 5, h: 4 },
    { nom: "Cuisine", usage: "cuisine", x: 5, y: 0, w: 3, h: 2.5 },
    { nom: "Entrée", usage: "entree", x: 5, y: 2.5, w: 3, h: 1.5 },
    { nom: "Chambre", usage: "chambre", x: 0, y: 4, w: 4, h: 3.5 },
    { nom: "Salle de bain", usage: "sdb", x: 4, y: 4, w: 2, h: 2 },
  ] },
  T3: { label: "Trois pièces", rooms: [
    { nom: "Salon", usage: "salon", x: 0, y: 0, w: 5, h: 4 },
    { nom: "Cuisine", usage: "cuisine", x: 5, y: 0, w: 3, h: 2.5 },
    { nom: "Entrée", usage: "entree", x: 5, y: 2.5, w: 3, h: 1.5 },
    { nom: "Chambre", usage: "chambre", x: 0, y: 4, w: 4, h: 3.5 },
    { nom: "Salle de bain", usage: "sdb", x: 4, y: 4, w: 2, h: 2 },
    { nom: "Chambre 2", usage: "chambre", x: 6, y: 4, w: 3, h: 3.5 },
  ] },
});

/**
 * Whether two rooms overlap (sharing a wall is not overlapping).
 * @param {{x: number, y: number, w: number, h: number}} a
 * @param {{x: number, y: number, w: number, h: number}} b
 */
export function overlaps(a, b) {
  const e = 1e-9;
  return a.x < b.x + b.w - e && b.x < a.x + a.w - e && a.y < b.y + b.h - e && b.y < a.y + a.h - e;
}

/**
 * The prototype's sample flat (6 rooms, 6 windows, 4 zones, 5 appliances), for an empty account.
 * @param {() => string} id makes each object's id
 * @param {string} today the local day, for the tasks' last date
 * @param {(day: string, n: number) => string} addDays
 * @param {(type: string) => [string, number][]} tasksOf the default tasks of a type (care.js)
 * @returns {import('./types.js').Plan}
 */
export function samplePlan(id, today, addDays, tasksOf) {
  /** @type {(nom: string, usage: import('./types.js').Usage, x: number, y: number, w: number, h: number) => import('./types.js').Room} */
  const R = (nom, usage, x, y, w, h) => ({ id: id(), nom, usage, x, y, w, h });
  const salon = R("Salon", "salon", 0, 0, 5.5, 4.2), cuis = R("Cuisine", "cuisine", 5.5, 0, 3, 3.2);
  const ch = R("Chambre", "chambre", 0, 4.2, 4, 3.6), bur = R("Bureau", "bureau", 5.5, 3.2, 3, 3);
  const sdb = R("Salle de bain", "sdb", 4, 4.2, 1.5, 3.6), ent = R("Entrée", "entree", 5.5, 6.2, 3, 1.6);
  /** @type {(r: import('./types.js').Room, mur: import('./types.js').Wall, pos: number, largeur: number) => import('./types.js').Window} */
  const W = (r, mur, pos, largeur) => ({ id: id(), roomId: r.id, mur, pos, largeur });
  /** @type {(r: import('./types.js').Room, nom: string, x: number, y: number) => import('./types.js').Zone} */
  const Z = (r, nom, x, y) => ({ id: id(), roomId: r.id, nom, x, y });
  /** @type {(r: import('./types.js').Room, type: string, nom: string, x: number, y: number, ago: number) => import('./types.js').Device} */
  const D = (r, type, nom, x, y, ago) => ({
    id: id(), roomId: r.id, type, nom, x, y,
    taches: tasksOf(type).map(([t, jours], i) => ({ id: id(), t, jours, dernier: addDays(today, -(ago + i * 10)) })),
  });
  return {
    rooms: [salon, cuis, ch, bur, sdb, ent],
    windows: [W(salon, "n", 0.3, 1.6), W(salon, "n", 0.75, 1.4), W(cuis, "e", 0.5, 1.2), W(ch, "s", 0.5, 1.4),
      W(ch, "w", 0.4, 1), W(bur, "e", 0.5, 1.4)],
    zones: [Z(salon, "Rebord fenêtre", 1.3, 0.5), Z(salon, "Coin canapé", 4.6, 3.4), Z(bur, "Étagère", 7.9, 4.4),
      Z(ch, "Commode", 1, 7.2)],
    devices: [D(salon, "radiateur", "Radiateur salon", 2.7, 4, 200), D(cuis, "hotte", "Hotte", 6.3, 0.4, 85),
      D(ent, "detecteur", "Détecteur de fumée", 7, 7, 370), D(sdb, "vmc", "Bouche VMC", 4.75, 4.6, 120),
      D(cuis, "chaudiere", "Chaudière", 8.1, 2.6, 300)],
  };
}
