// The outside world and presence (SPEC.md §3.19, wi-maison-presence-weather): the day's sunrise and sunset from the
// home's position, the outdoor weather and pollen as Open-Meteo answers them, the airing advice they give, and who is
// home from the phones the hub sees on the wifi. Pure: the server fetches and reads, decides here. Plain ES module:
// the page and the API import this same file.
import { sunOnDay } from "./sun.js";

/**
 * @typedef {{temperature: number, humidite: number, pluie: number, vent: number, code: number, at: string}} Weather
 *   °C, %, mm in the last hour, km/h, the WMO weather code, the instant Open-Meteo gave
 * @typedef {"aulne" | "bouleau" | "graminees" | "armoise" | "olivier" | "ambroisie"} PollenType
 * @typedef {{type: PollenType, valeur: number, niveau: "faible" | "moyen" | "eleve"}} Pollen the highest pollen now,
 *   grains/m³
 * @typedef {{meteo: Weather | null, pollen: Pollen | null}} Outdoor
 */

/** The sun's altitude at sunrise and sunset: its upper limb on the horizon, refraction included (degrees). */
export const HORIZON = -0.833;

/**
 * The clock hour, decimal, at which the sun crosses the horizon between two hours, by bisection; null when it does
 * not.
 * @param {(h: number) => number} alt
 * @param {number} a
 * @param {number} b
 */
function crossing(alt, a, b) {
  let fa = alt(a) - HORIZON;
  if (fa * (alt(b) - HORIZON) > 0) return null;
  for (let i = 0; i < 30; i++) {
    const m = (a + b) / 2, fm = alt(m) - HORIZON;
    if (fa * fm <= 0) b = m;
    else { a = m; fa = fm; }
  }
  return (a + b) / 2;
}

/** A decimal hour as HH:MM. @param {number} h */
export function hhmm(h) {
  const m = Math.round(h * 60), c = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
}

/**
 * A day's sunrise and sunset on the clock (HH:MM), or null for each when the sun stays up or down (far north).
 * @param {number} latitude
 * @param {string} day YYYY-MM-DD, the household's local day
 * @param {import('./sun.js').Place} place the longitude and time zone (without a longitude, solar noon at 13:00)
 * @returns {{lever: string | null, coucher: string | null}}
 */
export function sunEvents(latitude, day, place) {
  const d = new Date(`${day}T12:00:00Z`);
  const n = Math.round((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  const alt = (/** @type {number} */ h) => sunOnDay(latitude, n, h, place).alt;
  // solar noon within the day: the altitude's highest point, scanning by quarter hours
  let noon = 12, best = -Infinity;
  for (let h = 6; h <= 18; h += 0.25) { const a = alt(h); if (a > best) { best = a; noon = h; } }
  const up = crossing(alt, noon - 12, noon), down = crossing(alt, noon, noon + 12);
  return { lever: up === null ? null : hhmm(up), coucher: down === null ? null : hhmm(down) };
}

// --- Open-Meteo (open-meteo.com, free for non-commercial use, CC BY 4.0) ---

/** The forecast API's question: the current hour's weather at a position rounded to 0.1° (about 10 km). */
export const WEATHER_URL = "https://api.open-meteo.com/v1/forecast";
export const WEATHER_FIELDS = "temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,weather_code";
/** The air-quality API's question: the current pollen in Europe (CAMS). */
export const POLLEN_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";
export const POLLEN_FIELDS = { alder_pollen: "aulne", birch_pollen: "bouleau", grass_pollen: "graminees", mugwort_pollen: "armoise", olive_pollen: "olivier", ragweed_pollen: "ambroisie" };
/** The attribution Open-Meteo's licence asks for, shown wherever its data is. */
export const ATTRIBUTION = "Météo : Open-Meteo.com (CC BY 4.0)";

/** A coordinate rounded to 0.1°: what leaves the hub. @param {number} v */
export const rounded = (v) => Math.round(v * 10) / 10;

/**
 * The two questions for a home, at its position rounded to 0.1°, in its time zone.
 * @param {number} latitude
 * @param {number} longitude
 * @param {string} timeZone
 */
export function outdoorUrls(latitude, longitude, timeZone) {
  const q = `latitude=${rounded(latitude)}&longitude=${rounded(longitude)}&timezone=${encodeURIComponent(timeZone)}`;
  return { meteo: `${WEATHER_URL}?${q}&current=${WEATHER_FIELDS}`, pollen: `${POLLEN_URL}?${q}&current=${Object.keys(POLLEN_FIELDS).join(",")}` };
}

const num = (/** @type {unknown} */ v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The forecast's current hour as a Weather, or null when it is not there.
 * @param {unknown} json
 * @returns {Weather | null}
 */
export function parseWeather(json) {
  const c = json && typeof json === "object" ? /** @type {Record<string, any>} */ (json).current : null;
  if (!c || typeof c !== "object") return null;
  const t = num(c.temperature_2m), hu = num(c.relative_humidity_2m);
  if (t === null || hu === null) return null;
  return { temperature: t, humidite: hu, pluie: num(c.precipitation) ?? 0, vent: num(c.wind_speed_10m) ?? 0, code: num(c.weather_code) ?? 0, at: typeof c.time === "string" ? c.time : "" };
}

/**
 * A pollen count's level (grains/m³), on the thresholds most European pollen services use for tree and grass pollen:
 * under 10 faible, under 50 moyen, else élevé. Ragweed and mugwort, more allergenic, are élevé from 20.
 * @param {PollenType} type
 * @param {number} v
 * @returns {Pollen["niveau"]}
 */
export function pollenLevel(type, v) {
  const high = type === "ambroisie" || type === "armoise" ? 20 : 50;
  return v < 10 ? "faible" : v < high ? "moyen" : "eleve";
}

/**
 * The highest pollen now, or null (none measured: outside Europe, or out of season).
 * @param {unknown} json
 * @returns {Pollen | null}
 */
export function parsePollen(json) {
  const c = json && typeof json === "object" ? /** @type {Record<string, any>} */ (json).current : null;
  if (!c || typeof c !== "object") return null;
  /** @type {Pollen | null} */
  let top = null;
  for (const [field, type] of Object.entries(POLLEN_FIELDS)) {
    const v = num(c[field]);
    if (v === null) continue;
    const p = { type: /** @type {PollenType} */ (type), valeur: v, niveau: pollenLevel(/** @type {PollenType} */ (type), v) };
    const rank = { faible: 0, moyen: 1, eleve: 2 };
    if (!top || rank[p.niveau] > rank[top.niveau] || (p.niveau === top.niveau && v > top.valeur)) top = p;
  }
  return top;
}

const POLLEN_NAME = { aulne: "d’aulne", bouleau: "de bouleau", graminees: "de graminées", armoise: "d’armoise", olivier: "d’olivier", ambroisie: "d’ambroisie" };
const fmt = (/** @type {number} */ v) => String(Math.round(v * 10) / 10).replace(".", ",");

/** The outdoor weather in one line, for the morning card and the page. @param {Outdoor} o */
export function outdoorLine(o) {
  const parts = [];
  if (o.meteo) parts.push(`${fmt(o.meteo.temperature)} °C, ${Math.round(o.meteo.humidite)} %${o.meteo.pluie > 0 ? `, pluie ${fmt(o.meteo.pluie)} mm` : ""}`);
  if (o.pollen && o.pollen.niveau !== "faible") parts.push(`pollen ${POLLEN_NAME[o.pollen.type]} ${o.pollen.niveau === "eleve" ? "élevé" : "moyen"}`);
  return parts.length ? `Dehors : ${parts.join(", ")}.` : "";
}

/** Rain heavier than this in the last hour makes airing wait (mm). */
export const RAIN_MM = 0.5;
/** Outdoor air this much warmer than inside in summer makes airing wait for the evening (°C). */
export const WARMER = 3;

/**
 * Whether now is a good moment to air, from the outdoor weather and the room's last temperature: not in the rain, nor
 * in high pollen, nor when outside is much warmer than inside; a reason either way. Null without the weather.
 * @param {Outdoor} o
 * @param {number | null} inside the room's last temperature, °C
 * @returns {{ok: boolean, pourquoi: string} | null}
 */
export function airingAdvice(o, inside) {
  if (!o.meteo) return null;
  const m = o.meteo;
  if (m.pluie > RAIN_MM) return { ok: false, pourquoi: `Il pleut dehors (${fmt(m.pluie)} mm) : aère dès que ça se calme.` };
  if (o.pollen?.niveau === "eleve") return { ok: false, pourquoi: `Pollen ${POLLEN_NAME[o.pollen.type]} élevé dehors : aère brièvement, plutôt après une pluie ou tard le soir.` };
  if (inside !== null && m.temperature > inside + WARMER) return { ok: false, pourquoi: `Dehors ${fmt(m.temperature)} °C, plus chaud que dedans (${fmt(inside)} °C) : aère plutôt le soir ou tôt le matin.` };
  return { ok: true, pourquoi: `Dehors ${fmt(m.temperature)} °C, ${Math.round(m.humidite)} % : bon moment pour aérer.` };
}

// --- presence: the phones on the wifi ---

/** A phone not seen for this long has left (minutes): a phone asleep drops off the wifi for a while. */
export const AWAY_AFTER_MIN = 15;

/**
 * A MAC address as Maison keeps it (lowercase, colons), or null when it is not one.
 * @param {unknown} s
 */
export function normalizeMac(s) {
  if (typeof s !== "string") return null;
  const hex = s.trim().toLowerCase().replace(/[-:.]/g, "");
  return /^[0-9a-f]{12}$/.test(hex) ? (hex.match(/../g) ?? []).join(":") : null;
}

/**
 * The MAC addresses an ARP table lists: Windows' `arp -a` (`192.168.1.12   aa-bb-cc-dd-ee-ff   dynamique`) or
 * Linux's `ip neigh` (`192.168.1.12 dev wlan0 lladdr aa:bb:… REACHABLE`); broadcast and multicast left out, as are
 * the entries the system marks failed.
 * @param {string} text
 * @returns {Set<string>}
 */
export function parseArp(text) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (/FAILED|INCOMPLETE/i.test(line)) continue;
    const m = /([0-9a-f]{2}[-:]){5}[0-9a-f]{2}/i.exec(line);
    const mac = m ? normalizeMac(m[0]) : null;
    if (!mac || mac === "ff:ff:ff:ff:ff:ff" || mac.startsWith("01:00:5e") || mac.startsWith("33:33")) continue;
    out.add(mac);
  }
  return out;
}

/**
 * @typedef {{id: string, nom: string, mac: string, present: boolean, seenAt: string | null}} Phone
 * @typedef {{phones: Phone[], events: ("arrivee" | "depart")[]}} PresenceStep the phones' new states, and the
 *   household's arrival (the first phone back when none was home) or departure (the last one gone)
 */

/**
 * The phones' presence after one look at the ARP table: a phone seen is home; one unseen for AWAY_AFTER_MIN is away.
 * @param {Phone[]} phones
 * @param {Set<string>} seen
 * @param {string} now the UTC instant, ISO
 * @returns {PresenceStep}
 */
export function presenceStep(phones, seen, now) {
  const t = Date.parse(now), before = phones.some((p) => p.present);
  const next = phones.map((p) => {
    if (seen.has(p.mac)) return { ...p, present: true, seenAt: now };
    const away = !p.seenAt || t - Date.parse(p.seenAt) >= AWAY_AFTER_MIN * 60_000;
    return away ? { ...p, present: false } : p;
  });
  const after = next.some((p) => p.present);
  /** @type {("arrivee" | "depart")[]} */
  const events = !before && after ? ["arrivee"] : before && !after ? ["depart"] : [];
  return { phones: next, events };
}
