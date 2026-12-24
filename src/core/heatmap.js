// The plan's display layers (SPEC.md §3.11, wi-maison-heatmaps): the floor cut into cells, each valued by a layer —
// the month's light (§3.3 at every point), the direct sun at an hour (a ray from the floor to the sun through a
// window's glass, the 3D model's sill and lintel), the rooms' last temperature or humidity readings — and the colour
// scales that draw them. Pure functions: the page draws their cells as SVG, the tests read them without a browser.
import { HIGH, LOW, CURTAIN, lastReading, roomLights, scoreAt } from "./light.js";
import { LINTEL, SILL } from "./model3d.js";
import { inRoom, roomAt, walls, windowFacing } from "./plan.js";
import { norm, skyBand, sunAt, sunOnWindow } from "./sun.js";

/** A cell's side (metres). */
export const CELL = 0.25;
/** The layers, in the order the page offers them. */
export const LAYERS = /** @type {const} */ (["lumiere", "soleil", "temp", "humidite"]);

/**
 * @typedef {(typeof LAYERS)[number]} Layer
 * @typedef {{x: number, y: number, roomId: string, value: number | null}} Cell a cell's centre, its room and its
 *   value (null: nothing to show, a room without a reading)
 * @typedef {{roomId: string, valeur: number, date: string, source: import('./types.js').Source}} RoomReading
 * @typedef {{layer: Layer, cells: Cell[], step: number, source: string, readings?: RoomReading[],
 *   sun?: {alt: number, az: number, on: boolean}}} HeatLayer
 */

/**
 * The cells of the plan: the centres of a grid of `step` metres that fall in a room, each in the room drawn last
 * there (the room a zone placed there would take).
 * @param {import('./types.js').Plan} plan
 * @param {number} [step]
 * @returns {{x: number, y: number, roomId: string}[]}
 */
export function cells(plan, step = CELL) {
  /** @type {{x: number, y: number, roomId: string}[]} */
  const out = [];
  const r6 = (/** @type {number} */ v) => Math.round(v * 1e6) / 1e6;
  for (const r of plan.rooms) {
    for (let i = Math.floor(r.x / step); (i + 0.5) * step <= r.x + r.w; i++) {
      for (let j = Math.floor(r.y / step); (j + 0.5) * step <= r.y + r.h; j++) {
        const x = r6((i + 0.5) * step), y = r6((j + 0.5) * step);
        if (inRoom(r, x, y) && roomAt(plan.rooms, x, y)?.id === r.id) out.push({ x, y, roomId: r.id });
      }
    }
  }
  return out;
}

/**
 * The month's light at every cell: the score of §3.3 as if a zone stood there.
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @param {number} [step]
 * @returns {HeatLayer}
 */
export function lightLayer(plan, home, month, step = CELL) {
  const shares = new Map(plan.rooms.map((r) => [r.id, roomLights(r, plan, home, month)]));
  // the home's calibration on lux readings scales every cell as it scales the zones (§3.3b)
  const k = home.calage?.facteur ?? 1;
  const out = cells(plan, step).map((c) => ({ ...c, value: scoreAt(shares.get(c.roomId) ?? [], c.x, c.y) * k }));
  return { layer: "lumiere", cells: out, step, source: "estimation" };
}

/**
 * Whether the sun reaches a point of a room's floor (`z0` above it), and through which window: the ray from the
 * point towards the sun leaves the room through one wall; it is lit when it crosses that wall between the sill and
 * the lintel, within a window's width, and the sun shines on that window (§3.2: its axis, its obstacles). The value
 * is the light the window lets through: 1, or its curtain's factor.
 * @param {import('./types.js').Room} room
 * @param {import('./types.js').Window[]} windows the room's windows
 * @param {number} x
 * @param {number} y
 * @param {{alt: number, az: number}} sun its true bearing
 * @param {number} nord
 * @param {number} [z0] the height of the point (0: the floor)
 * @returns {{windowId: string, value: number} | null}
 */
export function sunlitAt(room, windows, x, y, sun, nord, z0 = 0) {
  if (sun.alt <= 0) return null;
  const b = (norm(sun.az - nord) * Math.PI) / 180, dx = Math.sin(b), dy = -Math.cos(b);
  let best = null, tBest = Infinity, uBest = 0;
  for (const wall of walls(room)) {
    // P + t·d = a + u·(b − a)
    const ex = wall.b[0] - wall.a[0], ey = wall.b[1] - wall.a[1], den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const qx = wall.a[0] - x, qy = wall.a[1] - y;
    const t = (qx * ey - qy * ex) / den, u = (qx * dy - qy * dx) / den;
    if (t > 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 && t < tBest) { tBest = t; best = wall; uBest = u; }
  }
  if (!best) return null;
  const z = z0 + tBest * Math.tan((sun.alt * Math.PI) / 180);
  if (z < SILL || z > LINTEL) return null;
  const at = uBest * best.len, poly = Array.isArray(room.forme) && room.forme.length >= 3;
  for (const w of windows) {
    const on = poly ? (w.arete ?? 0) === best.i : w.mur === best.mur;
    if (!on || Math.abs(at - w.pos * best.len) > w.largeur / 2) continue;
    if (!sunOnWindow(sun, windowFacing(room, w, nord), skyBand(w.obstacles))) continue;
    const r = w.obstacles?.rideau;
    return { windowId: w.id, value: r === "voilage" ? CURTAIN.voilage : 1 };
  }
  return null;
}

/**
 * The direct sun on the floor at an hour of the month (a sun patch), every cell 0 or the light its window lets
 * through.
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @param {number} hour the clock hour (§3.1)
 * @param {number} [step]
 * @returns {HeatLayer}
 */
export function sunLayer(plan, home, month, hour, step = CELL) {
  const s = sunAt(home.latitude, month, hour, home);
  const byRoom = new Map(plan.rooms.map((r) => [r.id, plan.windows.filter((w) => w.roomId === r.id)]));
  const rooms = new Map(plan.rooms.map((r) => [r.id, r]));
  const out = cells(plan, step).map((c) => {
    const room = /** @type {import('./types.js').Room} */ (rooms.get(c.roomId));
    return { ...c, value: sunlitAt(room, byRoom.get(c.roomId) ?? [], c.x, c.y, s, home.nord)?.value ?? 0 };
  });
  return { layer: "soleil", cells: out, step, source: "estimation", sun: { ...s, on: s.alt > 0 } };
}

/**
 * The rooms' last reading of a type, every cell of a room valued by it (null in a room without one).
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Reading[]} readings
 * @param {"temp" | "humidite"} type
 * @param {number} [step]
 * @returns {HeatLayer}
 */
export function readingLayer(plan, readings, type, step = CELL) {
  /** @type {RoomReading[]} */
  const last = [];
  for (const r of plan.rooms) {
    const o = lastReading(readings, r.id, type);
    if (o) last.push({ roomId: r.id, valeur: o.valeur, date: o.date, source: o.source });
  }
  const by = new Map(last.map((o) => [o.roomId, o.valeur]));
  const out = cells(plan, step).map((c) => ({ ...c, value: by.get(c.roomId) ?? null }));
  const sources = [...new Set(last.map((o) => o.source))];
  return { layer: type, cells: out, step, source: sources.length ? sources.join(", ") : "aucune mesure", readings: last };
}

/** Each layer's colour scale: [value, colour] stops, the value clamped to the first and last. */
export const SCALES = /** @type {Record<Layer, [number, string][]>} */ ({
  lumiere: [[0, "#c9ced8"], [LOW, "#f7d872"], [HIGH, "#f5b700"], [2 * HIGH, "#e07b00"]],
  soleil: [[0, "#d9dee7"], [1, "#ffc300"]],
  temp: [[16, "#3b82f6"], [19, "#22c55e"], [22, "#f59e0b"], [26, "#dc2626"]],
  humidite: [[30, "#f59e0b"], [45, "#22c55e"], [60, "#38bdf8"], [70, "#1d4ed8"]],
});

/** A cell without a value (a room without a reading): a neutral grey, so the room still reads. */
export const NO_VALUE = "#eceff4";

/**
 * A value's colour on a layer's scale (linear between its stops); the neutral grey for no value.
 * @param {Layer} layer
 * @param {number | null} value
 * @returns {string}
 */
export function heatColor(layer, value) {
  if (value === null) return NO_VALUE;
  const stops = SCALES[layer];
  const first = /** @type {[number, string]} */ (stops[0]), last = /** @type {[number, string]} */ (stops[stops.length - 1]);
  if (value <= first[0]) return first[1];
  if (value >= last[0]) return last[1];
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = /** @type {[number, string]} */ (stops[i]), [v0, c0] = /** @type {[number, string]} */ (stops[i - 1]);
    if (value <= v1) return mix(c0, c1, (value - v0) / (v1 - v0));
  }
  return last[1];
}

/**
 * Two colours mixed, `t` of the way from the first to the second.
 * @param {string} a #rrggbb
 * @param {string} b #rrggbb
 * @param {number} t
 */
export function mix(a, b, t) {
  const p = (/** @type {string} */ c, /** @type {number} */ i) => parseInt(c.slice(1 + 2 * i, 3 + 2 * i), 16);
  return `#${[0, 1, 2].map((i) => Math.round(p(a, i) + (p(b, i) - p(a, i)) * t).toString(16).padStart(2, "0")).join("")}`;
}
