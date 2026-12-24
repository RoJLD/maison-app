// Appliance care (SPEC.md §3.7): each task's next date, lateness, « Fait », the tasks a new appliance gets.
import { addDays, isDay } from "./days.js";

/** The appliance types, and their names on screen. */
export const DEVICE_TYPES = {
  radiateur: "Radiateur", hotte: "Hotte", detecteur: "Détecteur de fumée", vmc: "VMC", chaudiere: "Chaudière",
  lampe: "Lampe", capteur: "Capteur", humidificateur: "Humidificateur", store: "Store",
  ordinateur: "Ordinateur", watercooling: "Watercooling (boucle)", aio: "Watercooling AIO", autre: "Autre",
};

/** @type {Record<string, [string, number][]>} The tasks a new appliance gets: [text, every N days]. */
export const DEFAULT_TASKS = {
  radiateur: [["Purger", 365]],
  hotte: [["Nettoyer ou changer le filtre", 90]],
  detecteur: [["Tester et changer les piles", 365]],
  vmc: [["Nettoyer les bouches", 180]],
  chaudiere: [["Révision annuelle", 365]],
  capteur: [["Changer la pile", 365]],
  // A computer: dust clogs the filters and fans within months; the thermal paste dries out over the years.
  ordinateur: [["Dépoussiérer les filtres et les ventilateurs", 90], ["Changer la pâte thermique", 1095]],
  // A custom loop: its coolant is drained and renewed each year; an all-in-one (AIO) is sealed, only its radiator.
  watercooling: [["Vidanger et remplacer le liquide", 365], ["Dépoussiérer le radiateur", 90]],
  aio: [["Dépoussiérer le radiateur", 90]],
};

/** A task's frequency bounds (days). */
export const MIN_DAYS = 1;
export const MAX_DAYS = 3650;

/**
 * The tasks of a type (none for lamps, humidifiers, blinds and the rest).
 * @param {string} type
 * @returns {[string, number][]}
 */
export function tasksOf(type) {
  return DEFAULT_TASKS[type] ?? [];
}

/**
 * Whether a frequency is allowed: a whole number of days from 1 to 3650.
 * @param {unknown} n
 * @returns {n is number}
 */
export function isFrequency(n) {
  return Number.isInteger(n) && /** @type {number} */ (n) >= MIN_DAYS && /** @type {number} */ (n) <= MAX_DAYS;
}

/**
 * A task's next date.
 * @param {import('./types.js').Task} t
 */
export function nextDate(t) {
  return addDays(t.dernier, t.jours);
}

/**
 * Whether a task is late: its next date is today or before.
 * @param {import('./types.js').Task} t
 * @param {string} today
 */
export function isLate(t, today) {
  return nextDate(t) <= today;
}

/**
 * « Fait »: the task restarts today; the record for its history.
 * @param {import('./types.js').Task} t
 * @param {string} today
 * @returns {{task: import('./types.js').Task, done: {taskId: string, date: string}}}
 */
export function markDone(t, today) {
  if (!isDay(today)) throw new RangeError(`not a day: ${today}`);
  return { task: { ...t, dernier: today }, done: { taskId: t.id, date: today } };
}

/**
 * Every task of every appliance with its next date, the soonest first, then by appliance name.
 * @param {import('./types.js').Device[]} devices
 * @param {string} today
 * @returns {{device: import('./types.js').Device, task: import('./types.js').Task, next: string, late: boolean}[]}
 */
export function dueTasks(devices, today) {
  const out = [];
  for (const device of devices) for (const task of device.taches) {
    const next = nextDate(task);
    out.push({ device, task, next, late: next <= today });
  }
  return out.sort((a, b) => (a.next < b.next ? -1 : a.next > b.next ? 1 : a.device.nom.localeCompare(b.device.nom, "fr")));
}
