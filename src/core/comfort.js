// Crossed alerts, explained anomalies, the comfort score per room and the ideal bedroom (SPEC.md §3.20,
// wi-maison-crossed-alerts). Every alert says its measurement, its threshold and what set it off (the design doc:
// « chaque alerte s'explique »). Pure: the API gives the readings, the plan, the outdoor weather and the clock. Plain
// ES module: the page and the API import this same file.
import { addDays } from "./days.js";
import { zoneLight } from "./light.js";

/** The night, in local hours: from NIGHT_FROM to NIGHT_TO the next morning. */
export const NIGHT_FROM = 22;
export const NIGHT_TO = 7;
/** An alert reads the readings of the last this many hours: what the room is now, not what it was. */
export const RECENT_HOURS = 2;
/**
 * Two readings this close (minutes) make a fast change, once at least MIN_GAP apart: two readings noted by hand a
 * moment apart are a correction, not a change.
 */
export const FAST_MINUTES = 30;
export const MIN_GAP = 5;

/** A window open with the heating on: the temperature falls by this much (°C) within FAST_MINUTES, from a heated room. */
export const DROP = 1.5;
export const HEATED = 17;
/** The heating is taken as on under this outdoor temperature (°C); without the weather, in these months. */
export const HEATING_OUTSIDE = 15;
export const HEATING_MONTHS = [10, 11, 12, 1, 2, 3, 4];

/** A bedroom is too warm to sleep above this (°C); a good night stays within BEDROOM. */
export const BEDROOM_HOT = 20;
export const BEDROOM = { min: 16, max: 19 };
/** CO2 at night in a bedroom (ppm): above CO2_NIGHT the air is stale. */
export const CO2_NIGHT = 1000;
/** A dark bedroom stays at or under this light (lx); a quiet one under this noise (dB). */
export const DARK_LUX = 5;
export const QUIET_DB = 35;

/** Humidity rising fast: this many points within FAST_MINUTES (a shower without airing, a leak). */
export const HUMID_RISE = 10;
/** Condensation without the weather: at or above this humidity (%) the cold surfaces sweat. */
export const HUMID_CONDENSATION = 70;
/**
 * A window's inner glass sits this share of the way from the room's temperature to the outside's: ordinary double
 * glazing (U ≈ 2.8 W/m²K times the inner surface resistance 0.13 m²K/W); a wall, for a room without a window, 0.2.
 */
export const GLASS_SHARE = 0.36;
export const WALL_SHARE = 0.2;
/** Condensation is a risk once the dew point comes within this of the surface (°C). */
export const DEW_MARGIN = 1;

/** The comfort score's bands per part (SPEC §3.20): full marks inside, fewer outside. */
export const TEMP_BAND = /** @type {Record<string, [number, number]>} */ ({ chambre: [16, 19], sdb: [20, 23], default: [19, 21] });
export const HUMID_BAND = /** @type {[number, number]} */ ([40, 60]);
export const CO2_GOOD = 800;
export const CO2_BAD = 1500;
export const NOISE_GOOD = { chambre: 35, default: 45 };
/** A reading counts in the comfort score for this many days. */
export const COMFORT_DAYS = 7;

/**
 * @typedef {import('./types.js').Reading} Reading
 * @typedef {import('./types.js').Room} Room
 * @typedef {"fenetre-chauffage" | "chambre-chaude" | "condensation" | "humidite-monte" | "co2-nuit"} AlertKey
 * @typedef {{cle: AlertKey, roomId: string, piece: string, zoneId: string | null, titre: string, mesure: string,
 *   seuil: string, declencheur: string, conseil: string, at: string, source: import('./types.js').Source}} Alert
 *   what set it off (`declencheur`) beside the measurement and the threshold; `at`, the instant of its last reading
 * @typedef {{temperature: number, humidite: number}} OutdoorNow
 * @typedef {{cle: "temperature" | "humidite" | "air" | "bruit" | "lumiere", label: string, score: number,
 *   valeur: string, cible: string, source: import('./types.js').Source, date: string}} ComfortPart
 * @typedef {{roomId: string, piece: string, score: number | null, parts: ComfortPart[]}} RoomComfort
 * @typedef {{cle: "temperature" | "co2" | "obscurite" | "bruit", label: string, valeur: string, cible: string,
 *   ok: boolean, texte: string}} NightCriterion
 * @typedef {{roomId: string, piece: string, nuit: string, enCours: boolean, criteres: NightCriterion[],
 *   ligne: string | null}} Bedroom `nuit`: the day the night starts; `ligne`: the morning card's words, null when
 *   nothing was measured
 */

const n1 = (/** @type {number} */ v) => String(Math.round(v * 10) / 10).replace(".", ",");
const n0 = (/** @type {number} */ v) => Math.round(v).toLocaleString("fr-FR").replace(/\s/g, " ");
const clamp = (/** @type {number} */ v) => Math.max(0, Math.min(100, Math.round(v)));

/**
 * A UTC instant's local day and clock time in a time zone.
 * @param {string} iso
 * @param {string} timeZone
 */
export function localTime(iso, timeZone) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso));
  const v = (/** @type {string} */ t) => p.find((x) => x.type === t)?.value ?? "00";
  return { day: `${v("year")}-${v("month")}-${v("day")}`, hour: Number(v("hour")) + Number(v("minute")) / 60, hm: `${v("hour")}:${v("minute")}` };
}

/**
 * The dew point (°C) of air at a temperature and a relative humidity, by the Magnus formula (within 0.4 °C from −45 to
 * 60 °C).
 * @param {number} t °C
 * @param {number} rh %
 */
export function dewPoint(t, rh) {
  const a = 17.62, b = 243.12, g = Math.log(Math.max(rh, 1) / 100) + (a * t) / (b + t);
  return (b * g) / (a - g);
}

/**
 * The readings that tell what a room is now: those with an instant, taken on the day they are dated (a reading noted
 * for an earlier day is history), within the last RECENT_HOURS, oldest first.
 * @param {Reading[]} readings
 * @param {number} nowMs
 * @param {string} timeZone
 */
function recent(readings, nowMs, timeZone) {
  const from = nowMs - RECENT_HOURS * 3_600_000;
  return readings
    .filter((r) => {
      if (!r.recordedAt) return false;
      const t = Date.parse(r.recordedAt);
      return t >= from && t <= nowMs && localTime(r.recordedAt, timeZone).day === r.date;
    })
    .sort((a, b) => Date.parse(/** @type {string} */ (a.recordedAt)) - Date.parse(/** @type {string} */ (b.recordedAt)));
}

/** The series of one type, each sensor (room and zone) apart, so two sensors in a room never make a false jump. */
function series(/** @type {Reading[]} */ rs, /** @type {Reading["type"]} */ type) {
  /** @type {Map<string, Reading[]>} */
  const out = new Map();
  for (const r of rs) {
    if (r.type !== type) continue;
    const k = `${r.roomId}|${r.zoneId ?? ""}|${r.source}`;
    out.set(k, [...(out.get(k) ?? []), r]);
  }
  return [...out.values()];
}

/**
 * The largest change between two readings of a series MIN_GAP to FAST_MINUTES apart, in the sense asked (+1 a rise,
 * −1 a fall), with its two readings; null when none.
 * @param {Reading[]} s oldest first
 * @param {1 | -1} sense
 */
function fastest(s, sense) {
  /** @type {{a: Reading, b: Reading, d: number} | null} */
  let best = null;
  for (let j = 1; j < s.length; j++) {
    const b = /** @type {Reading} */ (s[j]), tb = Date.parse(/** @type {string} */ (b.recordedAt));
    for (let i = j - 1; i >= 0; i--) {
      const a = /** @type {Reading} */ (s[i]);
      const gap = tb - Date.parse(/** @type {string} */ (a.recordedAt));
      if (gap > FAST_MINUTES * 60000) break;
      if (gap < MIN_GAP * 60000) continue;
      const d = (b.valeur - a.valeur) * sense;
      if (!best || d > best.d) best = { a, b, d };
    }
  }
  return best;
}

/** Whether the local hour is in the night. @param {number} hour */
export function isNight(hour) {
  return hour >= NIGHT_FROM || hour < NIGHT_TO;
}

/**
 * The crossed alerts, now (SPEC §3.20): each from the room's readings of the last RECENT_HOURS, explained.
 * @param {{plan: import('./types.js').Plan, readings: Reading[], now: Date, timeZone: string,
 *   dehors?: OutdoorNow | null}} input `dehors`: the outdoor weather, when the household turned it on (§3.19)
 * @returns {Alert[]}
 */
export function crossedAlerts({ plan, readings, now, timeZone, dehors = null }) {
  const nowMs = now.getTime(), rs = recent(readings, nowMs, timeZone), here = localTime(now.toISOString(), timeZone);
  const roomOf = (/** @type {string} */ id) => plan.rooms.find((r) => r.id === id);
  const hm = (/** @type {Reading} */ r) => localTime(/** @type {string} */ (r.recordedAt), timeZone).hm;
  const minutes = (/** @type {Reading} */ a, /** @type {Reading} */ b) => Math.round((Date.parse(/** @type {string} */ (b.recordedAt)) - Date.parse(/** @type {string} */ (a.recordedAt))) / 60000);
  /** @type {Alert[]} */
  const out = [];
  const push = (/** @type {Room} */ room, /** @type {Reading} */ r, /** @type {Omit<Alert, "roomId" | "piece" | "zoneId" | "at" | "source">} */ a) =>
    out.push({ ...a, roomId: room.id, piece: room.nom, zoneId: r.zoneId ?? null, at: /** @type {string} */ (r.recordedAt), source: r.source });

  // a window open with the heating on: a fast fall from a heated room, while the heating is taken as on
  const month = Number(here.day.slice(5, 7));
  const heating = dehors ? dehors.temperature < HEATING_OUTSIDE : HEATING_MONTHS.includes(month);
  if (heating) {
    for (const s of series(rs, "temp")) {
      const f = fastest(s, -1), room = f && roomOf(f.a.roomId);
      if (!f || !room || f.d < DROP || f.a.valeur < HEATED) continue;
      const radiator = plan.devices.find((d) => d.roomId === room.id && (d.type === "radiateur" || d.type === "chaudiere"));
      push(room, f.b, {
        cle: "fenetre-chauffage", titre: `Fenêtre ouverte avec le chauffage ? (${room.nom})`,
        mesure: `${n1(f.a.valeur)} → ${n1(f.b.valeur)} °C entre ${hm(f.a)} et ${hm(f.b)} (−${n1(f.d)} °C en ${minutes(f.a, f.b)} min)`,
        seuil: `une baisse d’au moins ${n1(DROP)} °C en ${FAST_MINUTES} min dans une pièce chauffée (≥ ${HEATED} °C)`,
        declencheur: dehors ? `chauffage supposé allumé : ${n1(dehors.temperature)} °C dehors` : `chauffage supposé allumé : saison de chauffe (météo extérieure désactivée)`,
        conseil: radiator ? `Fermer la fenêtre, ou couper ${radiator.nom} le temps d’aérer.` : "Fermer la fenêtre, ou couper le chauffage le temps d’aérer.",
      });
    }
  }

  // humidity rising fast: a shower without airing, cooking without the hood, a leak
  for (const s of series(rs, "humidite")) {
    const f = fastest(s, 1), room = f && roomOf(f.a.roomId);
    if (!f || !room || f.d < HUMID_RISE) continue;
    push(room, f.b, {
      cle: "humidite-monte", titre: `L’humidité grimpe vite (${room.nom})`,
      mesure: `${n0(f.a.valeur)} → ${n0(f.b.valeur)} % entre ${hm(f.a)} et ${hm(f.b)} (+${n0(f.d)} points en ${minutes(f.a, f.b)} min)`,
      seuil: `une hausse d’au moins ${HUMID_RISE} points en ${FAST_MINUTES} min`,
      declencheur: room.usage === "sdb" ? "une douche sans aération ?" : room.usage === "cuisine" ? "une cuisson sans la hotte ?" : "du linge qui sèche, une fuite ?",
      conseil: room.usage === "sdb" || room.usage === "cuisine" ? "Aérer ou lancer la VMC (la hotte en cuisine)." : "Aérer, et chercher une fuite si rien ne l’explique.",
    });
  }

  // the room's latest of each type, now
  /** @type {Map<string, Map<string, Reading>>} */
  const last = new Map();
  for (const r of rs) {
    const m = last.get(r.roomId) ?? new Map();
    m.set(r.type, r);
    last.set(r.roomId, m);
  }
  const night = isNight(here.hour);
  for (const room of plan.rooms) {
    const m = last.get(room.id);
    if (!m) continue;
    const t = m.get("temp"), h = m.get("humidite"), co2 = m.get("co2");

    // condensation: the dew point near the cold surfaces (the glass with the weather), else the humidity alone
    if (t && h) {
      const dew = dewPoint(t.valeur, h.valeur), latest = Date.parse(/** @type {string} */ (t.recordedAt)) >= Date.parse(/** @type {string} */ (h.recordedAt)) ? t : h;
      const glass = plan.windows.some((w) => w.roomId === room.id);
      if (dehors && dehors.temperature < t.valeur) {
        const share = glass ? GLASS_SHARE : WALL_SHARE, surface = t.valeur - share * (t.valeur - dehors.temperature);
        if (dew >= surface - DEW_MARGIN) {
          push(room, latest, {
            cle: "condensation", titre: `Risque de condensation (${room.nom})`,
            mesure: `${n1(t.valeur)} °C et ${n0(h.valeur)} % : point de rosée ${n1(dew)} °C ; ${glass ? "vitres" : "murs"} vers ${n1(surface)} °C`,
            seuil: `un point de rosée à moins de ${DEW_MARGIN} °C de la surface froide`,
            declencheur: `${n1(dehors.temperature)} °C dehors refroidissent ${glass ? "les vitres (double vitrage courant)" : "les murs"}`,
            conseil: "Aérer 5 à 10 minutes, essuyer les vitres, ne pas sécher le linge dans la pièce.",
          });
        }
      } else if (!dehors && h.valeur >= HUMID_CONDENSATION) {
        push(room, latest, {
          cle: "condensation", titre: `Risque de condensation (${room.nom})`,
          mesure: `${n0(h.valeur)} % d’humidité à ${n1(t.valeur)} °C (point de rosée ${n1(dew)} °C)`,
          seuil: `${HUMID_CONDENSATION} % d’humidité ou plus`,
          declencheur: "l’humidité seule : sans la météo extérieure, la température des vitres n’est pas connue",
          conseil: "Aérer 5 à 10 minutes ; activer la météo extérieure (Domotique) pour un calcul sur les vitres.",
        });
      }
    }

    if (room.usage !== "chambre" || !night) continue;
    // a bedroom too warm to sleep, at night
    if (t && t.valeur > BEDROOM_HOT) {
      push(room, t, {
        cle: "chambre-chaude", titre: `Chambre trop chaude pour bien dormir (${room.nom})`,
        mesure: `${n1(t.valeur)} °C à ${hm(t)}`, seuil: `plus de ${BEDROOM_HOT} °C la nuit (idéal ${BEDROOM.min}–${BEDROOM.max} °C)`,
        declencheur: `la nuit (${NIGHT_FROM} h – ${NIGHT_TO} h)`,
        conseil: "Baisser le chauffage de la chambre, ou entrouvrir la fenêtre avant de dormir.",
      });
    }
    // CO2 at night in a bedroom
    if (co2 && co2.valeur > CO2_NIGHT) {
      push(room, co2, {
        cle: "co2-nuit", titre: `CO2 élevé dans la chambre (${room.nom})`,
        mesure: `${n0(co2.valeur)} ppm à ${hm(co2)}`, seuil: `plus de ${n0(CO2_NIGHT)} ppm la nuit`,
        declencheur: `la nuit (${NIGHT_FROM} h – ${NIGHT_TO} h), porte et fenêtre fermées ?`,
        conseil: "Entrouvrir la porte ou la fenêtre ; aérer 10 minutes avant de dormir.",
      });
    }
  }
  return out;
}

/** A score from a value and a band: full inside, `per` points less per unit outside. */
function bandScore(/** @type {number} */ v, /** @type {[number, number]} */ [lo, hi], /** @type {number} */ per) {
  return clamp(100 - per * Math.max(0, lo - v, v - hi));
}

/**
 * The comfort score of each room (SPEC §3.20): temperature, humidity, air (CO2), noise and light, each from 0 to 100,
 * the room's score their mean; a part comes from the room's latest reading of its type of the last COMFORT_DAYS
 * days (the light, from the room's brightest zone's estimate this month); null with nothing to read.
 * @param {{plan: import('./types.js').Plan, home: import('./types.js').Home, readings: Reading[], today: string}} input
 * @returns {RoomComfort[]}
 */
export function comfortScores({ plan, home, readings, today }) {
  const since = addDays(today, -(COMFORT_DAYS - 1)), month = Number(today.slice(5, 7));
  return plan.rooms.map((room) => {
    /** @type {Map<string, Reading>} */
    const last = new Map();
    for (const r of readings) {
      if (r.roomId !== room.id || r.date < since || r.date > today) continue;
      const b = last.get(r.type);
      if (!b || r.date > b.date || (r.date === b.date && (r.recordedAt ?? "") >= (b.recordedAt ?? ""))) last.set(r.type, r);
    }
    /** @type {ComfortPart[]} */
    const parts = [];
    const of = (/** @type {Reading} */ r) => ({ source: r.source, date: r.date });
    const t = last.get("temp"), h = last.get("humidite"), co2 = last.get("co2"), db = last.get("bruit");
    if (t) {
      const band = TEMP_BAND[room.usage] ?? /** @type {[number, number]} */ (TEMP_BAND.default);
      parts.push({ cle: "temperature", label: "Température", score: bandScore(t.valeur, band, 20), valeur: `${n1(t.valeur)} °C`, cible: `${band[0]}–${band[1]} °C`, ...of(t) });
    }
    if (h) parts.push({ cle: "humidite", label: "Humidité", score: bandScore(h.valeur, HUMID_BAND, 5), valeur: `${n0(h.valeur)} %`, cible: `${HUMID_BAND[0]}–${HUMID_BAND[1]} %`, ...of(h) });
    if (co2) {
      parts.push({ cle: "air", label: "Air", score: clamp(100 - (100 * Math.max(0, co2.valeur - CO2_GOOD)) / (CO2_BAD - CO2_GOOD)),
        valeur: `${n0(co2.valeur)} ppm de CO2`, cible: `≤ ${n0(CO2_GOOD)} ppm`, ...of(co2) });
    }
    if (db) {
      const good = room.usage === "chambre" ? NOISE_GOOD.chambre : NOISE_GOOD.default;
      parts.push({ cle: "bruit", label: "Bruit", score: clamp(100 - 5 * Math.max(0, db.valeur - good)), valeur: `${n0(db.valeur)} dB`, cible: `≤ ${good} dB`, ...of(db) });
    }
    const zones = plan.zones.filter((z) => z.roomId === room.id);
    if (zones.length) {
      const lights = zones.map((z) => zoneLight(z, plan, home, month));
      const best = lights.reduce((a, b) => (b.score > a.score ? b : a));
      const score = best.cat === "forte" ? 100 : best.cat === "moyenne" ? 75 : 40;
      parts.push({ cle: "lumiere", label: "Lumière", score, valeur: `${best.cat}${best.lux ? ` (≈ ${n0(best.lux)} lx le jour)` : ""}`, cible: "moyenne ou forte", source: "estimation", date: today });
    }
    const score = parts.length ? Math.round(parts.reduce((s, p) => s + p.score, 0) / parts.length) : null;
    return { roomId: room.id, piece: room.nom, score, parts };
  });
}

/**
 * The ideal bedroom (SPEC §3.20): each bedroom's last night, from NIGHT_FROM to NIGHT_TO (the night in progress after
 * NIGHT_FROM), its temperature, CO2, darkness and noise against what a good night asks, and the morning card's line.
 * @param {{plan: import('./types.js').Plan, readings: Reading[], now: Date, timeZone: string}} input
 * @returns {Bedroom[]}
 */
export function idealBedroom({ plan, readings, now, timeZone }) {
  const here = localTime(now.toISOString(), timeZone);
  const start = here.hour >= NIGHT_FROM ? here.day : addDays(here.day, -1), end = addDays(start, 1);
  const enCours = here.hour >= NIGHT_FROM || here.hour < NIGHT_TO;
  return plan.rooms.filter((r) => r.usage === "chambre").map((room) => {
    /** @type {Record<string, number[]>} */
    const v = { temp: [], co2: [], lux: [], bruit: [] };
    for (const r of readings) {
      if (r.roomId !== room.id || !r.recordedAt || !(r.type in v) || Date.parse(r.recordedAt) > now.getTime()) continue;
      const l = localTime(r.recordedAt, timeZone);
      if (l.day !== r.date) continue;
      if ((l.day === start && l.hour >= NIGHT_FROM) || (l.day === end && l.hour < NIGHT_TO)) /** @type {number[]} */ (v[r.type]).push(r.valeur);
    }
    /** @type {NightCriterion[]} */
    const criteres = [];
    const max = (/** @type {number[]} */ xs) => Math.max(...xs), min = (/** @type {number[]} */ xs) => Math.min(...xs);
    const temp = /** @type {number[]} */ (v.temp), co2 = /** @type {number[]} */ (v.co2), lux = /** @type {number[]} */ (v.lux), db = /** @type {number[]} */ (v.bruit);
    if (temp.length) {
      const lo = min(temp), hi = max(temp), ok = lo >= BEDROOM.min && hi <= BEDROOM.max;
      const valeur = lo === hi ? `${n1(lo)} °C` : `${n1(lo)}–${n1(hi)} °C`;
      criteres.push({ cle: "temperature", label: "Température", valeur, cible: `${BEDROOM.min}–${BEDROOM.max} °C`, ok,
        texte: ok ? valeur : hi > BEDROOM.max ? `jusqu’à ${n1(hi)} °C (trop chaud)` : `descendue à ${n1(lo)} °C (trop froid)` });
    }
    if (co2.length) {
      const hi = max(co2), ok = hi <= CO2_NIGHT;
      criteres.push({ cle: "co2", label: "CO2", valeur: `jusqu’à ${n0(hi)} ppm`, cible: `≤ ${n0(CO2_NIGHT)} ppm`, ok,
        texte: ok ? "air sain" : `CO2 jusqu’à ${n0(hi)} ppm (aérer avant de dormir)` });
    }
    if (lux.length) {
      const hi = max(lux), ok = hi <= DARK_LUX;
      criteres.push({ cle: "obscurite", label: "Obscurité", valeur: `jusqu’à ${n0(hi)} lx`, cible: `≤ ${DARK_LUX} lx`, ok, texte: ok ? "sombre" : `lumière jusqu’à ${n0(hi)} lx` });
    }
    if (db.length) {
      const hi = max(db), ok = hi <= QUIET_DB;
      criteres.push({ cle: "bruit", label: "Bruit", valeur: `jusqu’à ${n0(hi)} dB`, cible: `≤ ${QUIET_DB} dB`, ok, texte: ok ? "calme" : `bruit jusqu’à ${n0(hi)} dB` });
    }
    const ligne = criteres.length ? `${room.nom} : ${criteres.map((c) => c.texte).join(", ")}` : null;
    return { roomId: room.id, piece: room.nom, nuit: start, enCours, criteres, ligne };
  });
}
