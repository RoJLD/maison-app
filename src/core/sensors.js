// Sensors (SPEC.md §3.16): what a Zigbee2MQTT device's message measures, when a value is worth keeping, the light
// category a measured lux gives, and the measurement's topic on the hub's bus. Plain ES module: the page and the API
// import this same file.
import { slug } from "./scenes.js";

/**
 * The fields of a Zigbee2MQTT state message Maison reads, the reading type each gives, and its unit. A device sends
 * the fields it has (a thermometer temperature and humidity, a light sensor illuminance…); the rest (battery,
 * linkquality) are not readings.
 */
export const Z2M_FIELDS = /** @type {const} */ ([
  ["temperature", "temp", "°C"],
  ["humidity", "humidite", "%"],
  ["illuminance_lux", "lux", "lx"],
  ["illuminance", "lux", "lx"],
  ["co2", "co2", "ppm"],
  ["noise", "bruit", "dB"],
]);

/** The plausible range of each type: a value outside is a sensor's glitch, never stored. */
export const RANGES = /** @type {Record<"temp" | "humidite" | "lux" | "co2" | "bruit", [number, number]>} */ ({ temp: [-40, 80], humidite: [0, 100], lux: [0, 200000], co2: [250, 10000], bruit: [0, 150] });

/** A value is kept when the last kept one is this old (minutes) or the value moved by more than CHANGE. */
export const KEEP_MINUTES = 15;
export const CHANGE = { temp: 0.5, humidite: 3, lux: 0.25, co2: 100, bruit: 6 };

/**
 * @typedef {"temp" | "humidite" | "lux" | "co2" | "bruit"} Mesure
 * @typedef {{type: Mesure, valeur: number, unite: string}} SensorValue
 */

/**
 * The readings a Zigbee2MQTT message carries: its known fields with a plausible number, each type once (the first
 * field that gives it). Anything that is not an object gives none.
 * @param {unknown} payload
 * @returns {SensorValue[]}
 */
export function z2mValues(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const p = /** @type {Record<string, unknown>} */ (payload);
  /** @type {SensorValue[]} */
  const out = [];
  for (const [field, type, unite] of Z2M_FIELDS) {
    const v = p[field];
    if (typeof v !== "number" || !Number.isFinite(v) || out.some((x) => x.type === type)) continue;
    const [lo, hi] = RANGES[type];
    if (v < lo || v > hi) continue;
    out.push({ type, valeur: Math.round(v * 10) / 10, unite });
  }
  return out;
}

/**
 * Whether a new value is worth keeping: none kept yet, the last one KEEP_MINUTES old, or a move past CHANGE (a ratio
 * for the light, which spans orders of magnitude).
 * @param {{valeur: number, at: number} | undefined} last the last kept value and its instant (ms)
 * @param {Mesure} type
 * @param {number} valeur
 * @param {number} now ms
 */
export function worthKeeping(last, type, valeur, now) {
  if (!last) return true;
  if (now - last.at >= KEEP_MINUTES * 60000) return true;
  if (type === "lux") return Math.abs(valeur - last.valeur) > CHANGE.lux * Math.max(last.valeur, 10);
  return Math.abs(valeur - last.valeur) > CHANGE[type];
}

/** The lux thresholds of the light categories, for a reading taken in daylight (§3.16). */
export const LUX_LOW = 1000;
export const LUX_HIGH = 5000;

/**
 * The light category a measured lux gives.
 * @param {number} lux
 * @returns {import('./types.js').Lumiere}
 */
export function luxCategory(lux) {
  return lux < LUX_LOW ? "faible" : lux < LUX_HIGH ? "moyenne" : "forte";
}

/**
 * A measurement's topic on the hub's bus, `maison/<piece>/<zone>/<mesure>`, from the room's and the zone's names as
 * segments (a sensor in a room without a zone: `maison/<piece>/piece/<mesure>`).
 * @param {{nom: string}} room
 * @param {{nom: string} | null | undefined} zone
 * @param {Mesure} type
 */
export function mesureTopic(room, zone, type) {
  return `maison/${slug(room.nom) || "piece"}/${(zone && slug(zone.nom)) || "piece"}/${type}`;
}

/**
 * Whether a text is a Zigbee2MQTT device's friendly name Maison can follow: one topic level, not the bridge's own.
 * @param {unknown} s
 * @returns {s is string}
 */
export function isDeviceName(s) {
  return typeof s === "string" && s.length > 0 && s.length <= 80 && !/[/#+]/.test(s) && s !== "bridge";
}
