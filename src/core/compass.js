// The phone's compass (SPEC.md §3.6): a heading from a DeviceOrientation event, proposed as `nord` when the phone
// points the way the plan's top wall faces. The page reads the event; this module only turns it into a bearing.
// And the compass rose (§3.6, wi-maison-compass-rose): where true north lies on the 2D plan and on the 3D view's
// screen, from the home's `nord`.
import { norm } from "./sun.js";

/**
 * True north in the plan's frame, as a unit vector (x right, y down): the plan's top points to `nord`, so north lies
 * `nord` degrees anticlockwise from the top.
 * @param {number} nord
 * @returns {{x: number, y: number}}
 */
export function northInPlan(nord) {
  const a = (nord * Math.PI) / 180;
  return { x: -Math.sin(a), y: -Math.cos(a) };
}

/**
 * The 2D rose's turn: an SVG rotation (degrees, clockwise on the screen) that brings its N from the plan's top to
 * true north.
 * @param {number} nord
 */
export function planRoseTurn(nord) {
  const t = norm(-nord);
  return t > 180 ? t - 360 : t;
}

/**
 * The 3D view's rose: the clockwise turn (degrees) that points its N to true north on the screen, for an orbit
 * camera turned by `th` (radians; the camera sits at (sin th, cos th) from the plan's centre and looks back at it,
 * so th = 0 looks towards the plan's top). Seen from above, north lies at `th − nord` from the screen's up.
 * @param {number} th
 * @param {number} nord
 */
export function screenNorth(th, nord) {
  return norm((th * 180) / Math.PI - nord);
}

/**
 * The heading the phone points to (0 to 360, clockwise from north), or null when the event cannot tell it.
 * iOS gives `webkitCompassHeading`; elsewhere an absolute `alpha` (counter-clockwise) gives `360 − alpha`.
 * @param {{alpha?: number | null, absolute?: boolean, webkitCompassHeading?: number | null}} e
 * @returns {number | null}
 */
export function headingOf(e) {
  if (typeof e.webkitCompassHeading === "number" && Number.isFinite(e.webkitCompassHeading)) return norm(e.webkitCompassHeading);
  if (e.absolute && typeof e.alpha === "number" && Number.isFinite(e.alpha)) return norm(360 - e.alpha);
  return null;
}

/**
 * The `nord` the plan should take: the phone held flat, pointing out of the room through the wall drawn at the
 * plan's top; that wall faces `heading`, so the plan's top points to it. Rounded to the degree.
 * @param {number} heading
 */
export function nordFromHeading(heading) {
  return Math.round(norm(heading)) % 360;
}

/**
 * The average of a few headings (they wrap at 360: 359 and 1 average to 0), to steady a shaking hand.
 * @param {number[]} headings
 * @returns {number | null}
 */
export function meanHeading(headings) {
  if (!headings.length) return null;
  let sx = 0, sy = 0;
  for (const h of headings) { sx += Math.cos((h * Math.PI) / 180); sy += Math.sin((h * Math.PI) / 180); }
  if (Math.hypot(sx, sy) < 1e-9) return null;
  return norm((Math.atan2(sy, sx) * 180) / Math.PI);
}
