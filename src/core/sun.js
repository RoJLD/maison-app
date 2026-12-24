// The sun and the windows (SPEC.md §3.1, §3.2): the brief's formulas, kept as written so the tests pin them, plus
// the clock's solar time (the home's longitude, the equation of time, daylight saving) and the window's obstacles.
import { DEFAULT_TIME_ZONE } from "./days.js";

const RAD = Math.PI / 180;

/** Each month's representative day of the year. */
export const MONTH_DAY = [17, 47, 75, 105, 135, 162, 198, 228, 258, 288, 318, 344];

/** The heading each wall faces when the plan's top points north. */
export const WALL_ANGLE = { n: 0, e: 90, s: 180, w: 270 };

/** The first and last hour the sun is looked for, and the step, in hours. */
export const DAY_START = 4;
export const DAY_END = 22;
export const STEP = 0.25;
/** The sun counts as direct above this altitude, within this angle of a window's axis (degrees). */
export const MIN_ALTITUDE = 4;
export const MAX_OFF_AXIS = 75;

/** Solar noon on the clock when the home has no longitude: v1's rule, Paris in winter. */
export const LEGACY_NOON = 13;
/**
 * The year whose calendar gives a time zone's offset on a month's representative day. The representative days lie
 * far from the daylight-saving changes (16 March, 15 October), so any year gives the same offsets in Europe and North
 * America; a fixed year keeps the rules pure.
 */
export const REF_YEAR = 2026;
/** The glass's height, from the sill to the lintel (§3.5: 2.1 − 0.9 m), which a balcony above shades. */
export const GLASS = 1.2;

/**
 * @typedef {{longitude?: number | null, timeZone?: string}} Place where the clock is read: without a longitude,
 *   solar noon is taken at 13:00
 * @typedef {import('./types.js').Obstacles} Obstacles
 */

/**
 * A month's representative day.
 * @param {number} month
 */
function dayOf(month) {
  const n = MONTH_DAY[month - 1];
  if (n === undefined) throw new RangeError(`not a month: ${month}`);
  return n;
}

/**
 * The sun's declination on day `n` of the year (degrees), Cooper's formula.
 * @param {number} n
 */
export function declination(n) {
  return 23.44 * Math.sin((2 * Math.PI * (284 + n)) / 365);
}

/**
 * The equation of time on day `n` (minutes): apparent solar time minus mean solar time. Spencer (1971), as NOAA's
 * « General Solar Position Calculations » gives it; about −14.2 min in mid-February, +16.4 min early in November.
 * @param {number} n
 */
export function equationOfTime(n) {
  const g = (2 * Math.PI * (n - 1)) / 365;
  return 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
}

/** @type {Map<string, number>} */
const offsets = new Map();

/**
 * A time zone's offset from UTC at noon on day `n` of the reference year (hours, daylight saving included), read
 * with `Intl`.
 * @param {string} timeZone
 * @param {number} n
 */
export function utcOffset(timeZone, n) {
  const key = `${timeZone}/${n}`;
  const hit = offsets.get(key);
  if (hit !== undefined) return hit;
  const at = Date.UTC(REF_YEAR, 0, n, 12);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric",
    day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(new Date(at));
  /** @param {string} type */
  const p = (type) => Number(parts.find((o) => o.type === type)?.value);
  const local = Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute"));
  const out = (local - at) / 3_600_000;
  offsets.set(key, out);
  return out;
}

/**
 * The solar time (hours, noon at 12) at a clock hour on day `n`: the clock less the zone's offset gives UTC, the
 * longitude moves it to local mean time, the equation of time to apparent solar time. Without a longitude, v1's
 * rule: solar noon at 13:00.
 * @param {number} hour the clock hour, decimal
 * @param {number} n the day of the year
 * @param {Place} [place]
 */
export function solarTime(hour, n, place) {
  if (place?.longitude === undefined || place.longitude === null) return hour - LEGACY_NOON + 12;
  return hour - utcOffset(place.timeZone ?? DEFAULT_TIME_ZONE, n) + place.longitude / 15 + equationOfTime(n) / 60;
}

/**
 * The clock hour of solar noon on day `n` (decimal hours).
 * @param {number} n
 * @param {Place} [place]
 */
export function solarNoonOnDay(n, place) {
  return 24 - solarTime(12, n, place);
}

/**
 * The clock hour of solar noon in a month, at its representative day (decimal hours).
 * @param {number} month
 * @param {Place} [place]
 */
export function solarNoon(month, place) {
  return solarNoonOnDay(dayOf(month), place);
}

/**
 * The sun's altitude and azimuth in a month, at its representative day (degrees; azimuth from north, clockwise, 0
 * to 360).
 * @param {number} latitude degrees, north positive
 * @param {number} month 1 to 12
 * @param {number} hour the clock hour, decimal
 * @param {Place} [place] the longitude and time zone; without a longitude solar noon is taken at 13:00
 * @returns {{alt: number, az: number}}
 */
export function sunAt(latitude, month, hour, place) {
  return sunOnDay(latitude, dayOf(month), hour, place);
}

/**
 * The sun's altitude and azimuth on day `n` of the year.
 * @param {number} latitude
 * @param {number} n 1 to 365
 * @param {number} hour the clock hour, decimal
 * @param {Place} [place]
 * @returns {{alt: number, az: number}}
 */
export function sunOnDay(latitude, n, hour, place) {
  const dec = declination(n) * RAD;
  const H = 15 * (solarTime(hour, n, place) - 12) * RAD;
  const ph = latitude * RAD;
  const alt = Math.asin(Math.sin(ph) * Math.sin(dec) + Math.cos(ph) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(ph) - Math.tan(dec) * Math.cos(ph)) / RAD + 180;
  return { alt: alt / RAD, az: ((az % 360) + 360) % 360 };
}

/**
 * A bearing brought into 0 to 360.
 * @param {number} deg
 */
export const norm = (deg) => ((deg % 360) + 360) % 360;

/**
 * The heading a window on `wall` faces, the plan's top pointing to `nord`.
 * @param {import('./types.js').Wall} wall
 * @param {number} nord
 */
export function facing(wall, nord) {
  return norm(WALL_ANGLE[wall] + nord);
}

/**
 * The smallest angle between two bearings (0 to 180).
 * @param {number} a
 * @param {number} b
 */
export function angleBetween(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

const CARDINALS = ["nord", "nord-est", "est", "sud-est", "sud", "sud-ouest", "ouest", "nord-ouest"];

/**
 * A bearing's name, in 8 sectors of 45°.
 * @param {number} bearing
 */
export function cardinal(bearing) {
  return /** @type {string} */ (CARDINALS[Math.round(norm(bearing) / 45) % 8]);
}

/**
 * « vers le sud », « vers l’est », « vers l’ouest »: a bearing as the French direction, its article elided before a
 * vowel.
 * @param {number} bearing
 */
export function toward(bearing) {
  const c = cardinal(bearing);
  return /^[aeiou]/.test(c) ? `vers l’${c}` : `vers le ${c}`;
}

/**
 * The band of sky a window sees in its own vertical plane (degrees above the horizon): a facing building raises its
 * floor to the building's angle, a balcony above lowers its top to where the balcony's edge hides the whole glass.
 * @param {Obstacles | null | undefined} o
 * @returns {{low: number, high: number}}
 */
export function skyBand(o) {
  const low = o?.visAVis ? Math.atan2(o.visAVis.hauteur, o.visAVis.distance) / RAD : 0;
  const high = o?.balcon ? Math.atan2(GLASS, o.balcon.profondeur) / RAD : 90;
  return { low, high: Math.max(low, high) };
}

/**
 * The sun's profile angle on a window: its altitude seen in the window's vertical plane (degrees). Meant for a sun
 * in front of the window (within 90° of its axis).
 * @param {number} alt
 * @param {number} az
 * @param {number} face
 */
export function profileAngle(alt, az, face) {
  return Math.atan(Math.tan(alt * RAD) / Math.cos(angleBetween(az, face) * RAD)) / RAD;
}

/**
 * Whether the sun shines on a window: above 4°, within 75° of its axis, and inside the band of sky its obstacles
 * leave.
 * @param {{alt: number, az: number}} s
 * @param {number} face
 * @param {{low: number, high: number}} band
 */
export function sunOnWindow(s, face, band) {
  if (s.alt <= MIN_ALTITUDE || angleBetween(s.az, face) >= MAX_OFF_AXIS) return false;
  const p = profileAngle(s.alt, s.az, face);
  return p > band.low && p < band.high;
}

/**
 * Hours of direct sun on a window facing `face` in `month`: the quarter hours from 4:00 to 22:00 when the sun is
 * above 4°, within 75° of the window's axis and not hidden by the window's obstacles.
 * @param {number} face the window's heading
 * @param {number} latitude
 * @param {number} month
 * @param {{place?: Place, obstacles?: Obstacles | null}} [opts]
 */
export function sunHours(face, latitude, month, opts = {}) {
  const band = skyBand(opts.obstacles);
  let h = 0;
  for (let t = DAY_START; t <= DAY_END; t += STEP) {
    if (sunOnWindow(sunAt(latitude, month, t, opts.place), face, band)) h += STEP;
  }
  return h;
}
