// A zone's light (SPEC.md §3.3) and its summary for the other apps (§5.3). Always an estimate in v1: the source
// travels with every value, so the page and the zones API say what they show.
import { windowCenter, windowFacing } from "./plan.js";
import { facing, skyBand, sunHours } from "./sun.js";
import { sunEvents } from "./outside.js";
import { luxCategory } from "./sensors.js";

/** The category thresholds on the score: faible below the first, forte from the second. */
export const LOW = 1.2;
export const HIGH = 3;
/** Windows closer than this give the zone their direct sun (metres). */
export const SUN_REACH = 3;
/** The light a curtain lets through: a sheer drawn all day, a blackout curtain open by day but bunched at the sides. */
export const CURTAIN = { voilage: 0.6, occultant: 0.9 };
/** The least share of sky a window keeps, however close its obstacles. */
export const MIN_SKY = 0.1;

/**
 * The share of the sky a window sees in its vertical plane, from 1 (nothing in front) down to 0.1.
 * @param {import('./types.js').Obstacles | null | undefined} o
 */
export function skyShare(o) {
  const b = skyBand(o);
  return Math.max(MIN_SKY, (b.high - b.low) / 90);
}

/**
 * The window's light in a month, before the distance: its hours of direct sun and its weight in the score,
 * `largeur × rideau × (1.2 × ciel + 0.6 × heures)`.
 * @param {import('./types.js').Window} w
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @param {import('./types.js').Room} [room] the window's room, whose wall gives its facing (a polygon's edge may face
 *   any way); without it, its `mur`
 */
export function windowLight(w, home, month, room) {
  const o = w.obstacles ?? null;
  const face = room ? windowFacing(room, w, home.nord) : facing(w.mur, home.nord);
  const hours = sunHours(face, home.latitude, month, { place: home, obstacles: o });
  const curtain = o?.rideau ? CURTAIN[o.rideau] : 1;
  return { hours, weight: w.largeur * curtain * (1.2 * skyShare(o) + 0.6 * hours) };
}
/** The months of a zone's calendar. */
export const SEASONS = [1, 4, 7, 10];

/**
 * @typedef {{cat: import('./types.js').Lumiere, hours: number, score: number, source: "estimation", calee?: true,
 *   lux?: number}} ZoneLight `calee`: the score scaled by the home's calibration on lux readings, `lux` the daylight
 *   lux it stands for, its category the measured light's (§3.3b)
 */

/**
 * A score's category.
 * @param {number} score
 * @returns {import('./types.js').Lumiere}
 */
export function category(score) {
  return score < LOW ? "faible" : score < HIGH ? "moyenne" : "forte";
}

/**
 * @typedef {{c: {x: number, y: number}, hours: number, weight: number}} WindowShare a window's centre, hours and
 *   weight, worked out once for a room and a month
 */

/**
 * The windows of a room in a month, each with its centre, its hours and its weight (§3.3), so that the light at many
 * points of the room (a zone, a heat map's cells) costs one sun count per window.
 * @param {import('./types.js').Room} room
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @returns {WindowShare[]}
 */
export function roomLights(room, plan, home, month) {
  return plan.windows.filter((w) => w.roomId === room.id).map((w) => ({ c: windowCenter(room, w), ...windowLight(w, home, month, room) }));
}

/**
 * The score of §3.3 at a point: `Σ weight / (1 + 0.9 × d)`.
 * @param {WindowShare[]} shares
 * @param {number} x
 * @param {number} y
 */
export function scoreAt(shares, x, y) {
  let score = 0;
  for (const s of shares) score += s.weight / (1 + 0.9 * Math.hypot(x - s.c.x, y - s.c.y));
  return score;
}

/**
 * The light of a zone in a month, from the windows of its room.
 * @param {import('./types.js').Zone} zone
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {number} month
 * @returns {ZoneLight}
 */
export function zoneLight(zone, plan, home, month) {
  const room = plan.rooms.find((r) => r.id === zone.roomId);
  let score = 0, hours = 0;
  if (room) {
    const shares = roomLights(room, plan, home, month);
    score = scoreAt(shares, zone.x, zone.y);
    for (const s of shares) {
      const d = Math.hypot(zone.x - s.c.x, zone.y - s.c.y);
      if (d < SUN_REACH) hours = Math.max(hours, s.hours * (1 - (d / SUN_REACH) * 0.5));
    }
  }
  if (!home.calage) return { cat: category(score), hours: Math.round(hours * 2) / 2, score, source: "estimation" };
  // calibrated (§3.3b): the zone's lux estimated in daylight, categorized as a measurement is (§3.16), so the
  // estimate and a reading in the same zone use the same bounds
  score *= home.calage.facteur;
  const lux = Math.round(score * LUX_PER_SCORE);
  return { cat: luxCategory(lux), hours: Math.round(hours * 2) / 2, score, source: "estimation", calee: true, lux };
}

// --- the estimate calibrated on lux readings (SPEC §3.3b, wi-maison-light-calibration) ---

/**
 * The lux a score of 1 stands for in daylight, by convention (the score's bounds 1.2 and 3 at about 1,500 and 3,750
 * lux, within the measured light's 1,000 and 5,000): it turns the home's median ratio into its factor, and a
 * calibrated score back into lux.
 */
export const LUX_PER_SCORE = 1250;
/** The fewest daylight lux readings in zones that calibrate the home. */
export const MIN_MEASURES = 3;
/** A reading counts in daylight from this long after sunrise until this long before sunset (hours). */
export const DAYLIGHT_MARGIN = 1;
/** The factor stays within these bounds: a sensor in a dark corner or in the sun does not turn every zone over. */
export const FACTOR_MIN = 0.25;
export const FACTOR_MAX = 4;
/** A zone whose estimated score is under this sees too little window to say anything (no ratio from it). */
export const MIN_SCORE = 0.1;
/** The readings of the last this many days calibrate. */
export const CALIBRATION_DAYS = 90;

/** The local hour (decimal) of a UTC instant in a time zone. @param {string} iso @param {string} timeZone */
function localHour(iso, timeZone) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(iso));
  const v = (/** @type {string} */ t) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return v("hour") + v("minute") / 60;
}

/** The median of a non-empty list. @param {number[]} xs */
function median(xs) {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? /** @type {number} */ (s[m]) : (/** @type {number} */ (s[m - 1]) + /** @type {number} */ (s[m])) / 2;
}

/**
 * The home's light factor from its lux readings: each reading taken in a zone in daylight (an hour after sunrise to an
 * hour before sunset, on its day) against the zone's estimated score that month gives a ratio; the factor is their
 * median over LUX_PER_SCORE, kept within FACTOR_MIN and FACTOR_MAX. Null under MIN_MEASURES readings. One sensor
 * moved from zone to zone over a few days is enough (the design doc).
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home its latitude, longitude and time zone; any `calage` it has is ignored
 * @param {import('./types.js').Reading[]} readings
 * @param {string} today the local day
 * @returns {import('./types.js').Calage | null}
 */
export function calibration(plan, home, readings, today) {
  const raw = { ...home, calage: null }, tz = home.timeZone ?? "Europe/Paris";
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - CALIBRATION_DAYS * 86_400_000).toISOString().slice(0, 10);
  /** @type {Map<string, {lever: string | null, coucher: string | null}>} */
  const suns = new Map();
  const ratios = [], zones = new Set();
  for (const r of readings) {
    if (r.type !== "lux" || !r.zoneId || !r.recordedAt || r.date < since || r.date > today) continue;
    const zone = plan.zones.find((z) => z.id === r.zoneId);
    if (!zone) continue;
    let sun = suns.get(r.date);
    if (!sun) { sun = sunEvents(home.latitude, r.date, { longitude: home.longitude ?? null, timeZone: tz }); suns.set(r.date, sun); }
    if (!sun.lever || !sun.coucher) continue;
    const h = localHour(r.recordedAt, tz), hm = (/** @type {string} */ t) => Number(t.slice(0, 2)) + Number(t.slice(3, 5)) / 60;
    if (h < hm(sun.lever) + DAYLIGHT_MARGIN || h > hm(sun.coucher) - DAYLIGHT_MARGIN) continue;
    const score = zoneLight(zone, plan, raw, Number(r.date.slice(5, 7))).score;
    if (score < MIN_SCORE) continue;
    ratios.push(r.valeur / score);
    zones.add(zone.id);
  }
  if (ratios.length < MIN_MEASURES) return null;
  const f = Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, median(ratios) / LUX_PER_SCORE));
  return { facteur: Math.round(f * 100) / 100, mesures: ratios.length, zones: zones.size };
}

/**
 * The home with its calibration, for every light rule (§3.3b): the page and the API read the same calibrated home.
 * @template {import('./types.js').Home} H
 * @param {H} home
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Reading[]} readings
 * @param {string} today
 * @returns {H & {calage: import('./types.js').Calage | null}}
 */
export function calibrated(home, plan, readings, today) {
  return { ...home, calage: calibration(plan, home, readings, today) };
}

/**
 * The zone's light in January, April, July and October.
 * @param {import('./types.js').Zone} zone
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @returns {{month: number, light: ZoneLight}[]}
 */
export function zoneCalendar(zone, plan, home) {
  return SEASONS.map((month) => ({ month, light: zoneLight(zone, plan, home, month) }));
}

/**
 * The last reading of a type in a room, the latest day first, then the latest recorded.
 * @param {import('./types.js').Reading[]} readings
 * @param {string} roomId
 * @param {import('./types.js').Reading["type"]} type
 */
export function lastReading(readings, roomId, type) {
  /** @type {import('./types.js').Reading | undefined} */
  let best;
  for (const r of readings) {
    if (r.roomId !== roomId || r.type !== type) continue;
    if (!best || r.date > best.date || (r.date === best.date && (r.recordedAt ?? "") >= (best.recordedAt ?? ""))) best = r;
  }
  return best;
}

/**
 * @typedef {{zoneId: string, nom: string, piece: string, lumiere: import('./types.js').Lumiere, heuresSoleil: number,
 *   temp?: number, humidite?: number, source: "estimation",
 *   mesures: {temp?: {valeur: number, source: import('./types.js').Source, date: string},
 *     humidite?: {valeur: number, source: import('./types.js').Source, date: string}},
 *   maj: string}} ZoneSummary
 */

/**
 * The summary the zones API serves (ADR « the zones API »): the light this month, the room's last readings.
 * @param {import('./types.js').Zone} zone
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {import('./types.js').Reading[]} readings
 * @param {string} today the local day
 * @returns {ZoneSummary}
 */
export function zoneSummary(zone, plan, home, readings, today) {
  const month = Number(today.slice(5, 7));
  const l = zoneLight(zone, plan, home, month);
  const room = plan.rooms.find((r) => r.id === zone.roomId);
  /** @type {ZoneSummary} */
  const out = { zoneId: zone.id, nom: zone.nom, piece: room?.nom ?? "", lumiere: l.cat, heuresSoleil: l.hours,
    source: "estimation", mesures: {}, maj: today };
  for (const type of /** @type {const} */ (["temp", "humidite"])) {
    const r = lastReading(readings, zone.roomId, type);
    if (r) { out[type] = r.valeur; out.mesures[type] = { valeur: r.valeur, source: r.source, date: r.date }; }
  }
  return out;
}
