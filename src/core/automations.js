// Automations (SPEC.md §3.15): rules that keep an appliance in the state its zone or room calls for, each decision
// with the reason it gives (« chaque alerte s'explique »): the grow lamp, the humidifier, the blinds, the airing
// reminder. Pure: the job (src/bus/automations.ts) reads the state, decides here, and sends what changed. Plain ES
// module: the page and the API import this same file.
import { daysBetween } from "./days.js";
import { sunlitAt } from "./heatmap.js";
import { lastReading, zoneLight } from "./light.js";
import { airingAdvice } from "./outside.js";
import { sunAt } from "./sun.js";

/** The kinds of automation, their names on screen, and the appliance type each commands (none: an alert). */
export const KINDS = {
  croissance: { nom: "Lampe de croissance", type: "lampe" },
  humidite: { nom: "Humidificateur", type: "humidificateur" },
  store: { nom: "Store contre le soleil", type: "store" },
  aeration: { nom: "Rappel d’aération", type: null },
};

/** A kind's default settings. */
export const DEFAULTS = {
  croissance: { debut: "08:00", fin: "20:00" },
  humidite: { seuil: 45 },
  store: { moisDebut: 5, moisFin: 9 },
  aeration: { seuil: 1000 },
};

/** The humidifier stops this many points above its threshold, so it does not start and stop on every reading. */
export const HYSTERESIS = 5;
/** The CO2 alert ends this many ppm under its threshold. */
export const CO2_HYSTERESIS = 200;
/** A reading older than this many days decides nothing (a sensor's are minutes old; a note by hand is a day's). */
export const MAX_AGE_DAYS = 1;

/**
 * @typedef {"croissance" | "humidite" | "store" | "aeration"} Kind
 * @typedef {{id: string, kind: Kind, deviceId: string | null, zoneId: string | null, roomId: string | null,
 *   params: Record<string, number | string>, actif: boolean, etat: "on" | "off" | null}} Automation
 *   `etat`: the last state decided (on: the lamp lit, the humidifier running, the blind lowered, the room to air)
 * @typedef {{plan: import('./types.js').Plan, home: import('./types.js').Home, readings: import('./types.js').Reading[],
 *   today: string, time: string, dehors?: import('./outside.js').Outdoor | null}} Context the household's day and
 *   local time HH:MM, and the outdoor weather when the home asks for it
 * @typedef {{etat: "on" | "off" | null, pourquoi: string}} Decision `etat` null: nothing to decide, the state is kept
 */

const fmt = (/** @type {number} */ v) => String(v).replace(".", ",");

/**
 * A recent reading of a type in a room, or null (none, or older than MAX_AGE_DAYS).
 * @param {Context} ctx
 * @param {string} roomId
 * @param {import('./types.js').Reading["type"]} type
 */
function recent(ctx, roomId, type) {
  const r = lastReading(ctx.readings, roomId, type);
  return r && daysBetween(r.date, ctx.today) <= MAX_AGE_DAYS ? r : null;
}

/**
 * What an automation calls for now, and why.
 * @param {Automation} a
 * @param {Context} ctx
 * @returns {Decision}
 */
export function decide(a, ctx) {
  const month = Number(ctx.today.slice(5, 7));
  /** @type {Record<string, number | string>} */
  const p = { ...DEFAULTS[a.kind], ...a.params };
  if (a.kind === "croissance") {
    const zone = ctx.plan.zones.find((z) => z.id === a.zoneId);
    if (!zone) return { etat: null, pourquoi: "Aucune zone choisie : la lampe n’est pas commandée." };
    const debut = String(p.debut), fin = String(p.fin);
    if (ctx.time < debut || ctx.time >= fin) return { etat: "off", pourquoi: `Hors des heures d’éclairage (${debut}–${fin}).` };
    const l = zoneLight(zone, ctx.plan, ctx.home, month);
    if (l.cat === "faible") return { etat: "on", pourquoi: `Lumière faible estimée sur « ${zone.nom} » ce mois-ci (${fmt(l.hours)} h de soleil direct) : allumée de ${debut} à ${fin}.` };
    return { etat: "off", pourquoi: `Lumière ${l.cat} estimée sur « ${zone.nom} » ce mois-ci : la lampe n’est pas utile.` };
  }
  if (a.kind === "humidite") {
    const device = ctx.plan.devices.find((d) => d.id === a.deviceId);
    const roomId = a.roomId ?? device?.roomId;
    const room = ctx.plan.rooms.find((r) => r.id === roomId);
    if (!room) return { etat: null, pourquoi: "Aucune pièce : l’humidificateur n’est pas commandé." };
    const r = recent(ctx, room.id, "humidite"), seuil = Number(p.seuil);
    if (!r) return { etat: null, pourquoi: `Aucune mesure d’humidité récente dans « ${room.nom} » : l’état est gardé.` };
    if (r.valeur < seuil) return { etat: "on", pourquoi: `Air à ${fmt(r.valeur)} % dans « ${room.nom} » (${r.source}), sous le seuil de ${seuil} %.` };
    if (r.valeur >= seuil + HYSTERESIS) return { etat: "off", pourquoi: `Air à ${fmt(r.valeur)} % dans « ${room.nom} » (${r.source}), au-dessus de ${seuil + HYSTERESIS} %.` };
    return { etat: a.etat ?? "off", pourquoi: `Air à ${fmt(r.valeur)} % dans « ${room.nom} », entre ${seuil} et ${seuil + HYSTERESIS} % : l’état est gardé.` };
  }
  if (a.kind === "store") {
    const zone = ctx.plan.zones.find((z) => z.id === a.zoneId);
    if (!zone) return { etat: null, pourquoi: "Aucune zone à protéger : le store n’est pas commandé." };
    const from = Number(p.moisDebut), to = Number(p.moisFin);
    if (month < from || month > to) return { etat: "off", pourquoi: `Hors de la saison chaude (mois ${from} à ${to}) : le store reste levé.` };
    const room = ctx.plan.rooms.find((r) => r.id === zone.roomId);
    const hour = Number(ctx.time.slice(0, 2)) + Number(ctx.time.slice(3, 5)) / 60;
    const sun = sunAt(ctx.home.latitude, month, hour, ctx.home);
    const lit = room ? sunlitAt(room, ctx.plan.windows.filter((w) => w.roomId === room.id), zone.x, zone.y, sun, ctx.home.nord) : null;
    if (lit) return { etat: "on", pourquoi: `Soleil direct sur « ${zone.nom} » à ${ctx.time} (estimation) : store baissé.` };
    return { etat: "off", pourquoi: `Pas de soleil direct sur « ${zone.nom} » à ${ctx.time} (estimation) : store levé.` };
  }
  // aeration
  const room = ctx.plan.rooms.find((r) => r.id === a.roomId);
  if (!room) return { etat: null, pourquoi: "Aucune pièce choisie." };
  const r = recent(ctx, room.id, "co2"), seuil = Number(p.seuil);
  if (!r) return { etat: null, pourquoi: `Aucune mesure de CO2 récente dans « ${room.nom} » (un capteur la donnera).` };
  if (r.valeur > seuil) {
    // the outdoor weather, when the home asks for it, says whether now is a good moment (SPEC §3.19)
    const advice = ctx.dehors ? airingAdvice(ctx.dehors, recent(ctx, room.id, "temp")?.valeur ?? null) : null;
    return { etat: "on", pourquoi: `CO2 à ${fmt(r.valeur)} ppm dans « ${room.nom} », au-dessus de ${seuil} : aère.${advice ? ` ${advice.pourquoi}` : ""}` };
  }
  if (r.valeur <= seuil - CO2_HYSTERESIS) return { etat: "off", pourquoi: `CO2 à ${fmt(r.valeur)} ppm dans « ${room.nom} » : l’air est bon.` };
  return { etat: a.etat ?? "off", pourquoi: `CO2 à ${fmt(r.valeur)} ppm dans « ${room.nom} » : l’état est gardé.` };
}

/**
 * The command a decision sends to the appliance (its topic's `set`), or null for an alert (airing: an event, no
 * appliance). A blind lowered is opened at 0, raised at 100.
 * @param {Kind} kind
 * @param {"on" | "off"} etat
 * @returns {Record<string, unknown> | null}
 */
export function automationCommand(kind, etat) {
  if (kind === "aeration") return null;
  if (kind === "store") return { niveau: etat === "on" ? 0 : 100 };
  return { etat };
}
