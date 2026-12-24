// Placement (SPEC.md §3.9): « où mettre cette plante ? ». The zones whose light this month matches a plant's need,
// the closest to it first; with temperature or humidity needs, a zone whose room reads out of range is set aside.
import { HIGH, LOW, lastReading, zoneLight } from "./light.js";

/**
 * @typedef {{lumiere: import('./types.js').Lumiere, temp?: {min?: number, max?: number},
 *   humidite?: {min?: number, max?: number}}} Need
 * @typedef {{zone: import('./types.js').Zone, cat: import('./types.js').Lumiere, score: number, hours: number,
 *   fit: "oui" | "possible"}} Fit
 * @typedef {{zone: import('./types.js').Zone, reason: string}} Aside
 */

/** The score each need aims at: the middle of moyenne; faible and forte aim at their far ends. */
const TARGET = { faible: 0, moyenne: (LOW + HIGH) / 2, forte: Infinity };

/**
 * @param {{min?: number, max?: number} | undefined} range
 * @param {number} v
 */
const outOf = (range, v) => !!range && ((range.min !== undefined && v < range.min) || (range.max !== undefined && v > range.max));

/**
 * The compatible zones and those set aside.
 * @param {import('./types.js').Plan} plan
 * @param {import('./types.js').Home} home
 * @param {import('./types.js').Reading[]} readings
 * @param {Need} need
 * @param {number} month
 * @returns {{fits: Fit[], aside: Aside[]}}
 */
export function placement(plan, home, readings, need, month) {
  /** @type {Fit[]} */
  const fits = [];
  /** @type {Aside[]} */
  const aside = [];
  for (const zone of plan.zones) {
    const l = zoneLight(zone, plan, home, month);
    const fit = l.cat === need.lumiere ? "oui" : need.lumiere === "forte" && l.cat === "moyenne" ? "possible" : null;
    if (!fit) continue;
    const t = lastReading(readings, zone.roomId, "temp"), h = lastReading(readings, zone.roomId, "humidite");
    if (t && outOf(need.temp, t.valeur)) { aside.push({ zone, reason: `${t.valeur} °C relevé dans la pièce` }); continue; }
    if (h && outOf(need.humidite, h.valeur)) { aside.push({ zone, reason: `${h.valeur} % d’humidité relevé dans la pièce` }); continue; }
    fits.push({ zone, cat: l.cat, score: l.score, hours: l.hours, fit });
  }
  const target = TARGET[need.lumiere];
  const gap = (/** @type {Fit} */ f) => (target === Infinity ? -f.score : Math.abs(f.score - target));
  fits.sort((a, b) => (a.fit === b.fit ? gap(a) - gap(b) : a.fit === "oui" ? -1 : 1));
  return { fits, aside };
}
