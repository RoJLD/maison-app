// Local calendar days (SPEC.md §3.10; the same file as Plantes' src/core/days.js). A care date is a day `YYYY-MM-DD` in the household's time zone, never the date
// of a UTC instant: « today » is read from the clock in that zone, and day arithmetic is on the calendar, so a
// daylight-saving change does not move a check. Plain ES module: the page and the API import this same file.

/** The household's time zone when none is set. */
export const DEFAULT_TIME_ZONE = "Europe/Paris";

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Whether `value` is a real calendar day written `YYYY-MM-DD`.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isDay(value) {
  if (typeof value !== "string") return false;
  const m = DAY_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/**
 * The day it is in `timeZone` at the instant `now`.
 * @param {string} [timeZone]
 * @param {Date} [now]
 * @returns {string}
 */
export function todayIn(timeZone = DEFAULT_TIME_ZONE, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  /** @param {string} type */
  const part = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * A day's position on the calendar, counted in whole days. The UTC epoch is only a ruler here: a calendar day has no
 * time of day, so no zone can shift it.
 * @param {string} day
 * @returns {number}
 */
function ordinal(day) {
  if (!isDay(day)) throw new RangeError(`not a day: ${String(day)}`);
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(/** @type {number} */ (y), /** @type {number} */ (m) - 1, /** @type {number} */ (d)) / 864e5;
}

/**
 * The day `n` calendar days after `day` (before it when `n` is negative).
 * @param {string} day
 * @param {number} n
 * @returns {string}
 */
export function addDays(day, n) {
  if (!Number.isInteger(n)) throw new RangeError(`not a whole number of days: ${n}`);
  return new Date((ordinal(day) + n) * 864e5).toISOString().slice(0, 10);
}

/**
 * The number of calendar days from `from` to `to` (negative when `to` comes first).
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
export function daysBetween(from, to) {
  return ordinal(to) - ordinal(from);
}
