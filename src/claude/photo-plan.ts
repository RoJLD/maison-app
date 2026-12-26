// The rooms Claude finds on a photo of a plan (SPEC §3.18, wi-maison-photo-plan): an image file of an agency plan or a sketch
// (never the live camera) goes, with its sender's consent, to the Claude API, which proposes rooms, windows and doors
// in metres. Its answer is checked and cleaned here into the same ScanPlan a LiDAR scan gives, so the page previews it
// and nothing is saved before the person confirms (the scan's « Ajouter au plan »).
import type Anthropic from "@anthropic-ai/sdk";
import { area } from "../core/polygon.js";
import { cleanRing, onWall, roomOf, ScanError, toOrigin } from "../core/scan.js";
import type { ScanDoor, ScanPlan, ScanRoom, ScanWindow } from "../core/scan.js";
import { SCAN_MAX_ITEMS, SCAN_MAX_ROOMS, USAGES } from "../api/input.ts";
import type { Usage } from "../core/types.js";
import type { ClaudeRequest } from "./claude.ts";

type Pt = [number, number];

/** The source a photo plan's ScanPlan carries (the preview names it, the import keeps it). */
export const PHOTO_SOURCE = "photo";

/** The prompt, in French as the app. */
export const PHOTO_PLAN_PROMPT = `L'image jointe est le plan d'un logement : un plan d'agence, un plan d'architecte ou un croquis à main levée, vu de dessus.
Propose ses pièces, ses fenêtres et ses portes en mètres, dans un repère dont l'origine est le coin en haut à gauche du plan, x vers la droite, y vers le bas.
- pieces : chaque pièce par les coins de son contour intérieur, dans l'ordre (sens des aiguilles d'une montre), au plus 24 coins ; un rectangle a 4 coins. Les pièces voisines partagent leurs murs : leurs coins se rejoignent.
- usage : salon, cuisine, chambre, bureau, sdb (salle de bain, salle d'eau, WC), entree (entrée, couloir, dégagement) ou autre.
- nom : le nom écrit sur le plan s'il y en a un, sinon le nom de l'usage (« Chambre 2 » pour la deuxième).
- fenetres et portes : le milieu de l'ouverture (x, y, sur le mur) et sa largeur en mètres ; type « ouverture » pour un passage sans porte.
- echelle : « cotes » si tu as lu des cotes ou des surfaces sur le plan et que les mètres en viennent ; « estimee » sinon (une porte fait environ 0,8 m, un lit double 1,4 x 1,9 m).
- remarques : au plus 3 phrases courtes en français sur ce qui reste incertain (une pièce coupée, une cote illisible).
Si l'image n'est pas un plan de logement, renvoie des listes vides et dis-le dans les remarques.`;

const point = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false };

/** The same contract as a JSON schema, for structured outputs. */
export const PHOTO_PLAN_SCHEMA = {
  type: "object",
  properties: {
    pieces: {
      type: "array",
      items: {
        type: "object",
        properties: { nom: { type: "string" }, usage: { type: "string", enum: [...USAGES] }, points: { type: "array", items: point } },
        required: ["nom", "usage", "points"],
        additionalProperties: false,
      },
    },
    fenetres: {
      type: "array",
      items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, largeur: { type: "number" } }, required: ["x", "y", "largeur"], additionalProperties: false },
    },
    portes: {
      type: "array",
      items: {
        type: "object",
        properties: { x: { type: "number" }, y: { type: "number" }, largeur: { type: "number" }, type: { type: "string", enum: ["porte", "ouverture"] } },
        required: ["x", "y", "largeur", "type"],
        additionalProperties: false,
      },
    },
    echelle: { type: "string", enum: ["cotes", "estimee"] },
    remarques: { type: "array", items: { type: "string" } },
  },
  required: ["pieces", "fenetres", "portes", "echelle", "remarques"],
  additionalProperties: false,
} as const;

/** The request for one image. */
export function photoPlanRequest(model: string, image: Anthropic.Beta.BetaImageBlockParam): ClaudeRequest {
  return {
    model,
    system: "Tu aides à dessiner le plan d'un logement pour une application de maison. Tu réponds en français.",
    messages: [{ role: "user", content: [image, { type: "text", text: PHOTO_PLAN_PROMPT }] }],
    schema: PHOTO_PLAN_SCHEMA,
    // reading a plan's geometry and its dimensions is a careful look, not a long reasoning: medium
    effort: "medium",
    maxTokens: 16000,
  };
}

/** The farthest a plan's point may lie from its origin (m): a flat, not a city. */
export const MAX_EXTENT = 200;
/** How far an opening may stand from the nearest wall of its room and still be kept (m). */
export const MAX_WALL_GAP = 1;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_EXTENT ? v : null);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Claude's answer as a ScanPlan: rooms cleaned as a scan's are (10 cm grid, simple, at least 1 m²), windows and doors
 * put on the nearest wall of the room they fall in (dropped farther than a metre), the plan moved to 0, 0; the
 * warnings say the scale was estimated and carry Claude's remarks. A ScanError when no room is usable.
 */
export function parsePhotoPlan(text: string): ScanPlan {
  let raw: unknown;
  try {
    // a fenced or wrapped answer: the JSON object it holds
    const m = /\{[\s\S]*\}/.exec(text);
    raw = m ? JSON.parse(m[0]) : null;
  } catch {
    raw = null;
  }
  const o = obj(raw);
  const warnings: string[] = [];
  if (o.echelle !== "cotes") warnings.push("Échelle estimée (aucune cote lue sur le plan) : vérifie les dimensions avant d’enregistrer.");
  for (const r of arr(o.remarques).slice(0, 3)) {
    const s = str(r, 200);
    if (s) warnings.push(`Claude : ${s}`);
  }
  const rooms: ScanRoom[] = [];
  arr(o.pieces).slice(0, SCAN_MAX_ROOMS).forEach((v, i) => {
    const p = obj(v);
    const nom = str(p.nom, 40);
    const pts = arr(p.points).flatMap((q) => {
      const x = num(obj(q).x), y = num(obj(q).y);
      return x === null || y === null ? [] : [[x, y] as Pt];
    });
    const ring = pts.length >= 3 ? (cleanRing(pts) as Pt[] | null) : null;
    if (!ring) {
      warnings.push(`Pièce ${nom ? `« ${nom} »` : i + 1} : contour inutilisable, laissée de côté.`);
      return;
    }
    const usage = (USAGES as readonly string[]).includes(String(p.usage)) ? (p.usage as Usage) : "autre";
    rooms.push({ nom: nom || "Pièce", usage, forme: ring, surface: Math.round(area(ring) * 100) / 100 });
  });
  if (!rooms.length) {
    const why = warnings.find((w) => w.startsWith("Claude : "));
    throw new ScanError(`Claude n’a trouvé aucune pièce utilisable sur cette image${why ? ` (${why.slice(9)})` : ""}.`);
  }
  const rings = rooms.map((r) => r.forme as Pt[]);
  let far = 0;
  const place = (v: unknown) => {
    const p = obj(v), x = num(p.x), y = num(p.y), w = num(p.largeur);
    if (x === null || y === null || w === null || w <= 0) return null;
    const room = roomOf(rings, [x, y]), at = onWall(rings[room] as Pt[], [x, y], w);
    if (at.dist > MAX_WALL_GAP) { far++; return null; }
    return { room, arete: at.arete, pos: at.pos, largeur: at.largeur };
  };
  const windows: ScanWindow[] = arr(o.fenetres).slice(0, SCAN_MAX_ITEMS).flatMap((v) => {
    const w = place(v);
    return w ? [w] : [];
  });
  const doors: ScanDoor[] = arr(o.portes).slice(0, SCAN_MAX_ITEMS).flatMap((v) => {
    const d = place(v);
    return d ? [{ ...d, kind: obj(v).type === "ouverture" ? ("ouverture" as const) : ("porte" as const) }] : [];
  });
  if (far) warnings.push(`${far} ouverture${far > 1 ? "s" : ""} loin de tout mur, laissée${far > 1 ? "s" : ""} de côté.`);
  return toOrigin({ source: PHOTO_SOURCE, rooms, windows, doors, furniture: [], warnings });
}
