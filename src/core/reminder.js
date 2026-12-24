// The daily reminder (SPEC.md §5.6): when a member's is due, and what it says. One notification a day, none when there
// is nothing to do.

/**
 * The local time `HH:MM` (24 h) in a time zone.
 * @param {string} timeZone
 * @param {Date} [now]
 */
export function timeIn(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (/** @type {string} */ t) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

/**
 * Whether a member's reminder is due: their hour has come today, and today's was not handled yet (sent, or nothing to
 * send). A PC switched on after the hour still sends it, once.
 * @param {{reminderTime: string, lastReminded: string | null, today: string, time: string}} m
 */
export function reminderDue({ reminderTime, lastReminded, today, time }) {
  return time >= reminderTime && lastReminded !== today;
}

/** @typedef {{title: string, body: string, url: string, tag: string}} ReminderMessage */

const plural = (/** @type {number} */ n, /** @type {string} */ w) => `${n} ${w}${n > 1 ? "s" : ""}`;

/**
 * The notification: the first task due (today or late) and how many more, then the plants to check; null when both are
 * zero. For example « Nettoyer ou changer le filtre (Hotte) · 2 plantes à vérifier ».
 * @param {{due: {task: {t: string}, device: {nom: string}}[], plantes: number}} input
 * @returns {ReminderMessage | null}
 */
export function reminderMessage({ due, plantes }) {
  const parts = [];
  const first = due[0];
  if (first) {
    const more = due.length - 1;
    parts.push(`${first.task.t} (${first.device.nom})${more === 1 ? " et 1 autre tâche" : more > 1 ? ` et ${more} autres tâches` : ""}`);
  }
  if (plantes > 0) parts.push(`${plural(plantes, "plante")} à vérifier`);
  if (!parts.length) return null;
  return { title: "Maison", body: parts.join(" · "), url: first ? "/#entretien" : "/", tag: "maison-rappel" };
}
