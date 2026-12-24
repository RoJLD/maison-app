// Scenes (SPEC.md §3.14): a named set of commands to the appliances on the hub's bus (concentration, nuit, absence,
// réveil), each appliance reached at its bus address `<piece>/<appareil>` (its topic maison/<piece>/<appareil>/set,
// hub-apps docs/bus.md). Plain ES module: the page and the API import this same file.

/** The appliance types a scene or an automation can command, and what their command sets. */
export const CONTROLLABLE = { lampe: "allumée ou éteinte, intensité", humidificateur: "en marche ou arrêté", store: "ouverture", autre: "en marche ou arrêté" };

/** The hub events a scene can start on (`hub/<app>/<evenement>`), and their names on screen. Any other event of the contract is accepted too. */
export const SCENE_EVENTS = {
  "hub/focus/session_debut": "Une session Focus commence",
  "hub/focus/session_fin": "Une session Focus se termine",
  "hub/plantes/soif": "Une plante a soif",
};

/**
 * Maison's own moments a scene can start on (SPEC §3.19): the household's arrival and departure (the phones on the
 * wifi) and the day's sunrise and sunset. Not bus topics: Maison decides them itself.
 */
export const LOCAL_EVENTS = {
  "maison/arrivee": "Quelqu’un rentre (le premier téléphone revient)",
  "maison/depart": "Tout le monde est parti",
  "maison/lever": "Lever du soleil",
  "maison/coucher": "Coucher du soleil",
};

/**
 * Whether a text is one of Maison's own moments.
 * @param {unknown} s
 * @returns {s is keyof typeof LOCAL_EVENTS}
 */
export const isLocalEvent = (s) => typeof s === "string" && Object.hasOwn(LOCAL_EVENTS, s);

/** How long after its hour a timed scene still runs (a PC switched on at 22:00 does not wake the house at 7:00). */
export const LATE_MINUTES = 60;

// The kit's topic segment (hub-apps bus/bus.js isSegment): lowercase letters, digits, `-` and `_`, at most 64.
const SEG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Whether a text is one segment of a bus topic.
 * @param {unknown} s
 * @returns {s is string}
 */
export const isSegment = (s) => typeof s === "string" && SEG.test(s);

/**
 * A readable name as a segment, as the kit's slug: « Salle de bain » → `salle-de-bain`.
 * @param {string} text
 */
export function slug(text) {
  return String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
}

/**
 * Whether a text is an appliance's bus address, `<piece>/<appareil>`.
 * @param {unknown} s
 * @returns {s is string}
 */
export function isAddress(s) {
  if (typeof s !== "string") return false;
  const p = s.split("/");
  return p.length === 2 && p.every(isSegment);
}

/**
 * The address an appliance is offered by default: its room's name and its own, as segments (« salon/lampe-du-salon »).
 * @param {{nom: string}} room
 * @param {{nom: string}} device
 */
export function suggestAddress(room, device) {
  return `${slug(room.nom) || "piece"}/${slug(device.nom) || "appareil"}`;
}

/**
 * Whether a text is a hub event's topic a scene can start on: `hub/<app>/<evenement>`, never Maison's own (a scene
 * would start itself) and never a state.
 * @param {unknown} s
 * @returns {s is string}
 */
export function isSceneEvent(s) {
  if (typeof s !== "string") return false;
  const p = s.split("/");
  return p.length === 3 && p[0] === "hub" && isSegment(p[1]) && isSegment(p[2]) && p[1] !== "maison" && p[2] !== "etat";
}

/**
 * @typedef {{deviceId: string, etat?: "on" | "off", niveau?: number, transition?: number}} SceneAction
 *   `niveau` 0 to 100 (a lamp's intensity, a blind's opening); `transition` the seconds a lamp takes to get there
 * @typedef {{id: string, nom: string, actions: SceneAction[], absence: boolean | null, heure: string | null,
 *   evenement: string | null, lastRun?: string | null}} Scene
 */

/**
 * The command a scene action sends: its fields, without the appliance.
 * @param {SceneAction} a
 * @returns {Record<string, unknown>}
 */
export function commandOf(a) {
  return { ...(a.etat && { etat: a.etat }), ...(a.niveau !== undefined && { niveau: a.niveau }), ...(a.transition !== undefined && { transition: a.transition }) };
}

/**
 * What running a scene sends: each action's appliance, its bus address (null when it has none: nothing goes out for
 * it) and its command. An action whose appliance is gone is left out.
 * @param {Scene} scene
 * @param {{devices: {id: string, nom: string, sourceId?: string | null}[]}} plan
 */
export function sceneCommands(scene, plan) {
  return scene.actions.flatMap((a) => {
    const d = plan.devices.find((x) => x.id === a.deviceId);
    return d ? [{ device: d, address: d.sourceId ?? null, data: commandOf(a) }] : [];
  });
}

/**
 * Whether a timed scene runs now: its hour has come today, at most LATE_MINUTES ago, and it has not run today.
 * @param {{heure: string | null, lastRun?: string | null}} scene
 * @param {string} today
 * @param {string} time the household's local time HH:MM
 */
export function sceneDue(scene, today, time) {
  if (!scene.heure || scene.lastRun === today || time < scene.heure) return false;
  const min = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return min(time) - min(scene.heure) <= LATE_MINUTES;
}

/**
 * The hour a scene runs at today: its own, or the day's sunrise or sunset when it starts on one (null on a day the
 * sun does not rise or set).
 * @param {{heure: string | null, evenement?: string | null}} scene
 * @param {{lever: string | null, coucher: string | null}} sun
 */
export function sceneHour(scene, sun) {
  if (scene.evenement === "maison/lever") return sun.lever;
  if (scene.evenement === "maison/coucher") return sun.coucher;
  return scene.heure;
}

/**
 * The scenes the plan suggests, from its appliances and the rooms' uses: concentration (the study's lamps full, on
 * a Focus session), nuit (every lamp off, every blind down), absence (lamps and humidifiers off, blinds down, the
 * absence on), réveil (the bedrooms' lamps up over 15 minutes and their blinds open, at 7:00). A scene with no
 * appliance is left out.
 * @param {{rooms: {id: string, usage: string}[], devices: {id: string, roomId: string, type: string}[]}} plan
 * @returns {Omit<Scene, "id">[]}
 */
export function suggestScenes(plan) {
  const usage = new Map(plan.rooms.map((r) => [r.id, r.usage]));
  const of = (/** @type {string} */ type, /** @type {string | null} */ use = null) => plan.devices.filter((d) => d.type === type && (!use || usage.get(d.roomId) === use));
  const off = (/** @type {{id: string}} */ d) => ({ deviceId: d.id, etat: /** @type {const} */ ("off") });
  const down = (/** @type {{id: string}} */ d) => ({ deviceId: d.id, niveau: 0 });
  /** @type {Omit<Scene, "id">[]} */
  const out = [
    { nom: "Concentration", actions: of("lampe", "bureau").map((d) => ({ deviceId: d.id, etat: /** @type {const} */ ("on"), niveau: 100 })), absence: null, heure: null, evenement: "hub/focus/session_debut" },
    { nom: "Nuit", actions: [...of("lampe").map(off), ...of("store").map(down)], absence: null, heure: null, evenement: null },
    { nom: "Absence", actions: [...of("lampe").map(off), ...of("humidificateur").map(off), ...of("store").map(down)], absence: true, heure: null, evenement: null },
    {
      nom: "Réveil",
      actions: [...of("lampe", "chambre").map((d) => ({ deviceId: d.id, etat: /** @type {const} */ ("on"), niveau: 100, transition: 900 })), ...of("store", "chambre").map((d) => ({ deviceId: d.id, niveau: 100 }))],
      absence: null, heure: "07:00", evenement: null,
    },
  ];
  return out.filter((s) => s.actions.length);
}
