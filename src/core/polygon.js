// Polygon geometry for the rooms (SPEC.md §3.4): area, inside, distance to an edge, simplicity, bounding box. Pure
// functions on vertex lists in plan metres, y pointing down; shared by the API and the page.

/** @typedef {[number, number]} Pt a vertex, [x, y] */

const EPS = 1e-9;

/**
 * The signed area (shoelace): positive when the vertices turn clockwise on the screen (y down).
 * @param {Pt[]} pts
 */
export function signedArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = /** @type {Pt} */ (pts[i]), [x1, y1] = /** @type {Pt} */ (pts[(i + 1) % pts.length]);
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

/**
 * The area, whatever the winding.
 * @param {Pt[]} pts
 */
export function area(pts) {
  return Math.abs(signedArea(pts));
}

/**
 * The centroid of the polygon's surface (its vertices' mean when the area is null).
 * @param {Pt[]} pts
 * @returns {{x: number, y: number}}
 */
export function centroid(pts) {
  const a = signedArea(pts);
  if (Math.abs(a) < EPS) {
    return { x: pts.reduce((s, p) => s + p[0], 0) / pts.length, y: pts.reduce((s, p) => s + p[1], 0) / pts.length };
  }
  let cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = /** @type {Pt} */ (pts[i]), [x1, y1] = /** @type {Pt} */ (pts[(i + 1) % pts.length]);
    const k = x0 * y1 - x1 * y0;
    cx += (x0 + x1) * k;
    cy += (y0 + y1) * k;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

/**
 * The closest point of segment a–b to p: its distance and its parameter t along the segment (0 at a, 1 at b).
 * @param {number} px
 * @param {number} py
 * @param {Pt} a
 * @param {Pt} b
 * @returns {{d: number, t: number}}
 */
export function toSegment(px, py, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
  const t = len2 < EPS ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len2));
  return { d: Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy)), t };
}

/**
 * Whether a point lies in the polygon, its edges included (an even-odd ray cast, the edges tested first).
 * @param {Pt[]} pts
 * @param {number} x
 * @param {number} y
 */
export function contains(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = /** @type {Pt} */ (pts[j]), b = /** @type {Pt} */ (pts[i]);
    if (toSegment(x, y, a, b).d < 1e-6) return true;
    if ((b[1] > y) !== (a[1] > y) && x < ((a[0] - b[0]) * (y - b[1])) / (a[1] - b[1]) + b[0]) inside = !inside;
  }
  return inside;
}

/**
 * The orientation of the turn a → b → c: 1 clockwise on the screen, −1 the other way, 0 aligned.
 * @param {Pt} a
 * @param {Pt} b
 * @param {Pt} c
 */
function turn(a, b, c) {
  const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return Math.abs(v) < EPS ? 0 : v > 0 ? 1 : -1;
}

/**
 * Whether segments p1–p2 and q1–q2 meet, touching included.
 * @param {Pt} p1
 * @param {Pt} p2
 * @param {Pt} q1
 * @param {Pt} q2
 */
export function segmentsMeet(p1, p2, q1, q2) {
  const d1 = turn(q1, q2, p1), d2 = turn(q1, q2, p2), d3 = turn(p1, p2, q1), d4 = turn(p1, p2, q2);
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  /** @param {Pt} a @param {Pt} b @param {Pt} c */
  const on = (a, b, c) => toSegment(c[0], c[1], a, b).d < 1e-6;
  return (d1 === 0 && on(q1, q2, p1)) || (d2 === 0 && on(q1, q2, p2)) || (d3 === 0 && on(p1, p2, q1)) || (d4 === 0 && on(p1, p2, q2));
}

/**
 * Whether the polygon is simple: no edge of zero length, no two edges meeting except neighbours at their shared
 * vertex.
 * @param {Pt[]} pts
 */
export function isSimple(pts) {
  const n = pts.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = /** @type {Pt} */ (pts[i]), b = /** @type {Pt} */ (pts[(i + 1) % n]);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < EPS) return false;
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsMeet(a, b, /** @type {Pt} */ (pts[j]), /** @type {Pt} */ (pts[(j + 1) % n]))) return false;
    }
  }
  // neighbours folding back onto each other overlap along a line
  for (let i = 0; i < n; i++) {
    const a = /** @type {Pt} */ (pts[(i + n - 1) % n]), b = /** @type {Pt} */ (pts[i]), c = /** @type {Pt} */ (pts[(i + 1) % n]);
    if (turn(a, b, c) === 0 && (c[0] - b[0]) * (a[0] - b[0]) + (c[1] - b[1]) * (a[1] - b[1]) > 0) return false;
  }
  return true;
}

/**
 * The bounding box.
 * @param {Pt[]} pts
 * @returns {{x: number, y: number, w: number, h: number}}
 */
export function bbox(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
