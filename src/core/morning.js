// The morning indoor weather (SPEC.md §3.8): four lines, each from one rule, in French.
import { dueTasks } from "./care.js";
import { lastReading, zoneLight } from "./light.js";
import { outdoorLine, sunEvents } from "./outside.js";
import { idealBedroom } from "./comfort.js";

/** At or above this air humidity a room needs airing (%). */
export const HUMID = 65;

/**
 * @typedef {{key: "entretien" | "air" | "lumiere" | "plantes" | "dehors" | "nuit", label: string, text: string,
 *   source?: import('./types.js').Source}} Line
 * @typedef {{date: string, aVerifier: number}} Tournee the retained hub/plantes/etat/tournee's data
 */

const fmt = (/** @type {string} */ day) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(/** @type {number} */ (y), /** @type {number} */ (m) - 1, /** @type {number} */ (d)))
    .toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
};
const plural = (/** @type {number} */ n, /** @type {string} */ w) => `${n} ${w}${n > 1 ? "s" : ""}`;

/**
 * The card's four lines, « Dehors » when the home asks for its weather, and « Nuit » when a bedroom's last night was
 * measured (§3.20, given the instant `now`).
 * @param {{plan: import('./types.js').Plan, home: import('./types.js').Home & {timeZone?: string}, readings: import('./types.js').Reading[],
 *   today: string, tournee?: Tournee | null, dehors?: import('./outside.js').Outdoor | null, now?: Date}} input
 * @returns {Line[]}
 */
export function morningLines({ plan, home, readings, today, tournee, dehors, now }) {
  /** @type {Line[]} */
  const lines = [];

  const due = dueTasks(plan.devices, today), late = due.filter((x) => x.late);
  const first = late[0] ?? due[0];
  lines.push({ key: "entretien", label: "Entretien",
    text: late.length && first ? `${plural(late.length, "tâche")} à faire : ${first.task.t.toLowerCase()} (${first.device.nom})`
      : first ? `rien aujourd’hui, prochaine le ${fmt(first.next)}` : "aucun appareil suivi" });

  const humid = plan.rooms.filter((r) => (lastReading(readings, r.id, "humidite")?.valeur ?? 0) >= HUMID);
  /** @type {import('./types.js').Reading | undefined} */
  let latest;
  for (const r of readings) if (!latest || r.date > latest.date || (r.date === latest.date && (r.recordedAt ?? "") > (latest.recordedAt ?? ""))) latest = r;
  if (humid.length) {
    lines.push({ key: "air", label: "Air", text: `humide en ${humid.map((r) => r.nom).join(", ")} : aérer 10 minutes`, source: "manuel" });
  } else if (latest) {
    const room = plan.rooms.find((r) => r.id === latest.roomId);
    const unit = latest.type === "temp" ? " °C" : latest.type === "humidite" ? " %" : "";
    lines.push({ key: "air", label: "Air", text: `${room?.nom ?? "?"} ${latest.valeur}${unit} (saisi le ${fmt(latest.date)})`, source: latest.source });
  } else {
    lines.push({ key: "air", label: "Air", text: "aucune mesure saisie" });
  }

  const month = Number(today.slice(5, 7));
  /** @type {{nom: string, hours: number} | undefined} */
  let best;
  for (const z of plan.zones) {
    const l = zoneLight(z, plan, home, month);
    if (!best || l.hours > best.hours) best = { nom: z.nom, hours: l.hours };
  }
  lines.push({ key: "lumiere", label: "Lumière", source: "estimation",
    text: best ? `soleil direct ≈ ${String(best.hours).replace(".", ",")} h sur « ${best.nom} » ce mois-ci` : "pose une zone sur le plan" });

  lines.push({ key: "plantes", label: "Plantes",
    text: !tournee || tournee.date < today ? "Plantes n’est pas reliée (ou sa tournée n’est pas d’aujourd’hui)"
      : tournee.aVerifier > 0 ? `${plural(tournee.aVerifier, "plante")} à vérifier` : "rien à vérifier aujourd’hui" });

  // the outdoor weather, when the home asks Open-Meteo for it (SPEC §3.19), and the day's sun
  const outside = dehors ? outdoorLine(dehors).replace(/^Dehors : /, "").replace(/\.$/, "") : "";
  if (outside) {
    const sun = sunEvents(home.latitude, today, { longitude: home.longitude, timeZone: home.timeZone });
    lines.push({ key: "dehors", label: "Dehors", text: `${outside}${sun.lever && sun.coucher ? ` ; soleil ${sun.lever}–${sun.coucher}` : ""}` });
  }

  // the ideal bedroom: last night's temperature, CO2, darkness and noise in each bedroom measured (SPEC §3.20)
  if (now) {
    const nights = idealBedroom({ plan, readings, now, timeZone: home.timeZone ?? "Europe/Paris" }).flatMap((b) => (b.ligne ? [b.ligne] : []));
    if (nights.length) lines.push({ key: "nuit", label: "Nuit", text: nights.join(" · "), source: "capteur" });
  }
  return lines;
}
