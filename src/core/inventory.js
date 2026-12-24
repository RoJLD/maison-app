// The inventory (SPEC.md §3.12): what a thing is worth, its warranty, finding it (« où sont les piles ? ») and the
// insurance's list. Plain ES module: the page and the API import this same file.
import { daysBetween } from "./days.js";

/** The categories of an object, and their names on screen. */
export const CATEGORIES = {
  electromenager: "Électroménager", electronique: "Électronique", meuble: "Meuble", outil: "Outil",
  consommable: "Consommable", document: "Papiers", decoration: "Décoration", linge: "Linge et vêtements",
  sport: "Sport et loisirs", autre: "Autre",
};

/** The kinds of a file attached to an object, and their names on screen. */
export const FILE_KINDS = { facture: "Facture", notice: "Notice", photo: "Photo" };

/** How many days before its end a warranty is said to end soon. */
export const WARRANTY_SOON = 60;

/**
 * @typedef {{id: string, kind: "facture" | "notice" | "photo", nom: string, mime: string, bytes: number, date: string}} ItemFile
 * @typedef {{id: string, nom: string, categorie: string, roomId: string | null, zoneId: string | null, rangement: string,
 *   quantite: number, valeur: number | null, achat: string | null, garantie: string | null, marque: string, note: string,
 *   fichiers: ItemFile[]}} Item
 */

/**
 * A warranty's state on `today`: none without an end day, `active`, `bientot` (it ends within WARRANTY_SOON days,
 * today included) or `expiree`, with the days left (negative once past).
 * @param {{garantie: string | null}} item
 * @param {string} today
 * @returns {{state: "active" | "bientot" | "expiree", days: number} | null}
 */
export function warranty(item, today) {
  if (!item.garantie) return null;
  const days = daysBetween(today, item.garantie);
  return { state: days < 0 ? "expiree" : days <= WARRANTY_SOON ? "bientot" : "active", days };
}

/**
 * The value of everything (a unit's value times the quantity), and how many objects have no value yet.
 * @param {{quantite: number, valeur: number | null}[]} items
 * @returns {{total: number, sansValeur: number}}
 */
export function inventoryTotal(items) {
  let total = 0, sansValeur = 0;
  for (const i of items) {
    if (i.valeur === null) sansValeur++;
    else total += i.valeur * i.quantite;
  }
  return { total: Math.round(total * 100) / 100, sansValeur };
}

/**
 * Text folded for a search: lower case, without accents.
 * @param {string} s
 */
export function fold(s) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Words a question carries that say nothing of the thing looked for. */
const STOP = new Set(["ou", "sont", "est", "les", "le", "la", "l", "des", "de", "du", "d", "un", "une", "mes", "mon", "ma", "rangé", "range", "ranges", "rangee", "rangees"]);

/**
 * The objects a search finds: every word of the query (« où sont les piles ? » keeps « piles ») is found in the
 * object's name, brand, category, storage place, note or room; a plural matches its singular. An empty query finds all.
 * @template {Pick<Item, "nom" | "marque" | "categorie" | "rangement" | "note" | "roomId">} T
 * @param {T[]} items
 * @param {{id: string, nom: string}[]} rooms
 * @param {string} query
 * @returns {T[]}
 */
export function searchItems(items, rooms, query) {
  const words = fold(query).split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
  if (!words.length) return items;
  const roomName = new Map(rooms.map((r) => [r.id, r.nom]));
  return items.filter((i) => {
    const hay = fold([i.nom, i.marque, CATEGORIES[/** @type {keyof typeof CATEGORIES} */ (i.categorie)] ?? "", i.rangement, i.note, (i.roomId && roomName.get(i.roomId)) || ""].join(" "));
    return words.every((w) => hay.includes(w) || (w.length > 3 && /[sx]$/.test(w) && hay.includes(w.slice(0, -1))));
  });
}

/**
 * A cell of the insurance's list: quoted when it holds the separator, a quote or a line; a formula is defused.
 * @param {string | number | null | undefined} v
 */
function cell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A number in French: a decimal comma, two decimals when it has cents. */
const euros = (/** @type {number} */ v) => (Number.isInteger(v) ? String(v) : v.toFixed(2)).replace(".", ",");

/**
 * The insurance's list (« Assurance »): one line per object with its place, value, purchase and warranty, and the
 * total, as CSV for a spreadsheet in French (`;` between cells, a decimal comma, a byte-order mark).
 * @param {Item[]} items
 * @param {{id: string, nom: string}[]} rooms
 * @param {{id: string, nom: string}[]} zones
 * @returns {string}
 */
export function inventoryCsv(items, rooms, zones) {
  const room = new Map(rooms.map((r) => [r.id, r.nom])), zone = new Map(zones.map((z) => [z.id, z.nom]));
  const head = ["Objet", "Catégorie", "Marque et modèle", "Pièce", "Zone", "Rangement", "Quantité", "Valeur unitaire (€)", "Valeur totale (€)", "Achat", "Fin de garantie", "Facture", "Note"];
  const lines = items.map((i) => [
    i.nom, CATEGORIES[/** @type {keyof typeof CATEGORIES} */ (i.categorie)] ?? i.categorie, i.marque,
    (i.roomId && room.get(i.roomId)) || "", (i.zoneId && zone.get(i.zoneId)) || "", i.rangement, i.quantite,
    i.valeur === null ? "" : euros(i.valeur), i.valeur === null ? "" : euros(Math.round(i.valeur * i.quantite * 100) / 100),
    i.achat ?? "", i.garantie ?? "", i.fichiers.some((f) => f.kind === "facture") ? "oui" : "non", i.note,
  ]);
  const { total } = inventoryTotal(items);
  lines.push(["Total", "", "", "", "", "", "", "", euros(total), "", "", "", ""]);
  return "﻿" + [head, ...lines].map((l) => l.map(cell).join(";")).join("\r\n") + "\r\n";
}
