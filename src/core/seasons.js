// The seasonal check-lists (SPEC.md §3.13): the meteorological seasons, which one a day falls in, when it started,
// and whether a line was done this season. Plain ES module: the page and the API import this same file.

/** The seasons in the year's order, and their names on screen. */
export const SAISONS = { printemps: "Printemps", ete: "Été", automne: "Automne", hiver: "Hiver" };

/** @typedef {"printemps" | "ete" | "automne" | "hiver"} Saison */

/** The lines a new home's check-lists start with: [season, text]. The same as migration 0006's. */
export const DEFAULT_CHECKLIST = /** @type {[Saison, string][]} */ ([
  ["automne", "Purger les radiateurs"],
  ["automne", "Faire réviser la chaudière"],
  ["automne", "Vérifier les joints des fenêtres"],
  ["hiver", "Tester les détecteurs de fumée"],
  ["hiver", "Aérer chaque jour contre la condensation"],
  ["printemps", "Vérifier les stores avant l’été"],
  ["printemps", "Nettoyer les grilles de la VMC"],
  ["ete", "Dégivrer le congélateur"],
  ["ete", "Nettoyer les moustiquaires"],
]);

/**
 * The season of a day (northern meteorological seasons: winter is December to February).
 * @param {string} day YYYY-MM-DD
 * @returns {Saison}
 */
export function seasonOf(day) {
  const m = Number(day.slice(5, 7));
  return m === 12 || m <= 2 ? "hiver" : m <= 5 ? "printemps" : m <= 8 ? "ete" : "automne";
}

/**
 * The first day of the season `day` falls in (a winter's January and February start the previous December).
 * @param {string} day
 * @returns {string}
 */
export function seasonStart(day) {
  return lastStartOf(seasonOf(day), day);
}

/**
 * Whether a line counts as done on `today`: done since its season last began (this season's line since the season's
 * first day; another season's line since the first day of that season's latest span, within the past year).
 * @param {{saison: Saison, dernier: string | null}} line
 * @param {string} today
 * @returns {boolean}
 */
export function doneThisSeason(line, today) {
  return !!line.dernier && line.dernier >= lastStartOf(line.saison, today);
}

/**
 * The first day of the latest span of `saison` that began on or before `today`.
 * @param {Saison} saison
 * @param {string} today
 * @returns {string}
 */
export function lastStartOf(saison, today) {
  const month = { printemps: 3, ete: 6, automne: 9, hiver: 12 }[saison];
  const y = Number(today.slice(0, 4));
  const thisYear = `${y}-${String(month).padStart(2, "0")}-01`;
  return thisYear <= today ? thisYear : `${y - 1}-${String(month).padStart(2, "0")}-01`;
}
