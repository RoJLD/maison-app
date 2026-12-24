// A LiDAR scan imported as a plan (SPEC.md §3.17): Apple RoomPlan's CapturedRoom JSON (what a free RoomPlan app
// such as RoomTrace exports) or a DXF drawing, turned into polygon rooms, windows and doors on their walls, furniture
// with its dimensions and each room's surface. Pure: the page parses the file it was given (nothing is uploaded before
// the preview) and the API checks what is imported. Plain ES module: the page and the API import this same file.
import { area, bbox, contains, isSimple, toSegment } from "./polygon.js";
import { MAX_VERTICES, MIN_AREA, snap } from "./plan.js";

/** @typedef {[number, number]} Pt */
/**
 * @typedef {{nom: string, usage: string, forme: Pt[], surface: number}} ScanRoom `surface`: the floor's area, m²
 * @typedef {{room: number, arete: number, pos: number, largeur: number}} ScanWindow `room`: the index in `rooms`
 * @typedef {{room: number, arete: number, pos: number, largeur: number, kind: "porte" | "ouverture"}} ScanDoor
 * @typedef {{room: number, nom: string, categorie: string, x: number, y: number, w: number, d: number, h: number,
 *   angle: number}} ScanFurniture centre x, y on the plan, width w and depth d on the floor, height h, angle in degrees
 * @typedef {{source: string, rooms: ScanRoom[], windows: ScanWindow[], doors: ScanDoor[], furniture: ScanFurniture[],
 *   warnings: string[]}} ScanPlan
 */

/** A file the importer cannot read: its message says why, in French. */
export class ScanError extends Error {}

/** RoomPlan's object categories, and their names on screen. */
export const FURNITURE_NAMES = {
  storage: "Rangement", refrigerator: "Réfrigérateur", stove: "Cuisinière", bed: "Lit", sink: "Évier",
  washerDryer: "Lave-linge", toilet: "WC", bathtub: "Baignoire", oven: "Four", dishwasher: "Lave-vaisselle",
  table: "Table", sofa: "Canapé", chair: "Chaise", fireplace: "Cheminée", television: "Télévision", stairs: "Escalier",
};

/** RoomPlan's section labels (iOS 17) as Maison's room uses. */
const SECTION_USAGE = { bedroom: "chambre", livingRoom: "salon", kitchen: "cuisine", bathroom: "sdb", diningRoom: "salon", unidentified: "autre" };
/** The use a room's objects suggest when the scan names no section. */
const OBJECT_USAGE = { bed: "chambre", toilet: "sdb", bathtub: "sdb", stove: "cuisine", oven: "cuisine", refrigerator: "cuisine", dishwasher: "cuisine", sofa: "salon", television: "salon" };
const USAGE_NAME = { salon: "Salon", cuisine: "Cuisine", chambre: "Chambre", bureau: "Bureau", sdb: "Salle de bain", entree: "Entrée", autre: "Pièce" };

const round2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Math.min(hi, Math.max(lo, v));

// --- geometry shared by the formats ---

/**
 * A ring cleaned for Maison: on the 10 cm grid, without repeated or aligned vertices, at most MAX_VERTICES; null when
 * nothing usable is left (under 1 m², crossing itself).
 * @param {Pt[]} pts
 * @returns {Pt[] | null}
 */
export function cleanRing(pts) {
  /** @type {Pt[]} */
  const ring = [];
  for (const p of pts) {
    const q = /** @type {Pt} */ ([snap(p[0]), snap(p[1])]);
    const last = ring[ring.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) ring.push(q);
  }
  const f = ring[0], l = ring[ring.length - 1];
  if (ring.length > 1 && f && l && f[0] === l[0] && f[1] === l[1]) ring.pop();
  // drop the vertices on a straight line between their neighbours, until none is left
  for (let changed = true; changed && ring.length > 3; ) {
    changed = false;
    for (let i = 0; i < ring.length && ring.length > 3; i++) {
      const a = /** @type {Pt} */ (ring[(i + ring.length - 1) % ring.length]), b = /** @type {Pt} */ (ring[i]), c = /** @type {Pt} */ (ring[(i + 1) % ring.length]);
      if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 0.02) { ring.splice(i, 1); changed = true; i--; }
    }
  }
  if (ring.length < 3 || ring.length > MAX_VERTICES || !isSimple(ring) || area(ring) < MIN_AREA) return null;
  return ring;
}

/**
 * Wall segments chained end to end into a ring: from the first, the nearest free end within `gap` metres each time.
 * Null when they do not close.
 * @param {[Pt, Pt][]} segs
 * @param {number} [gap]
 * @returns {Pt[] | null}
 */
export function chainWalls(segs, gap = 0.35) {
  if (segs.length < 3) return null;
  const left = segs.slice(1), first = /** @type {[Pt, Pt]} */ (segs[0]);
  /** @type {Pt[]} */
  const ring = [first[0], first[1]];
  const d = (/** @type {Pt} */ p, /** @type {Pt} */ q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  while (left.length) {
    const end = /** @type {Pt} */ (ring[ring.length - 1]);
    let best = -1, flip = false, bd = gap;
    left.forEach((s, i) => {
      if (d(s[0], end) < bd) { bd = d(s[0], end); best = i; flip = false; }
      if (d(s[1], end) < bd) { bd = d(s[1], end); best = i; flip = true; }
    });
    if (best < 0) break;
    const s = /** @type {[Pt, Pt]} */ (left.splice(best, 1)[0]);
    const [p, q] = flip ? [s[1], s[0]] : [s[0], s[1]];
    // two walls that meet: their corner is the middle of the two ends
    ring[ring.length - 1] = [(end[0] + p[0]) / 2, (end[1] + p[1]) / 2];
    ring.push(q);
  }
  const a = /** @type {Pt} */ (ring[0]), z = /** @type {Pt} */ (ring[ring.length - 1]);
  if (d(a, z) > gap) return null;
  ring[0] = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
  ring.pop();
  return ring;
}

/**
 * Where an opening stands: the edge of the ring nearest its centre, its position along it (0.1 to 0.9) and its width
 * on the grid (at most 80 % of the edge).
 * @param {Pt[]} ring
 * @param {Pt} c
 * @param {number} width
 */
export function onWall(ring, c, width) {
  let arete = 0, best = Infinity, t = 0.5;
  ring.forEach((a, i) => {
    const s = toSegment(c[0], c[1], a, /** @type {Pt} */ (ring[(i + 1) % ring.length]));
    if (s.d < best) { best = s.d; arete = i; t = s.t; }
  });
  const a = /** @type {Pt} */ (ring[arete]), b = /** @type {Pt} */ (ring[(arete + 1) % ring.length]);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { arete, pos: round2(clamp(t, 0.1, 0.9)), largeur: clamp(snap(width), 0.3, Math.max(0.3, snap(len * 0.8))), dist: best };
}

/** The room a point falls in, else the nearest one by its outline. @param {Pt[][]} rings @param {Pt} p */
export function roomOf(rings, p) {
  const inside = rings.findIndex((r) => contains(r, p[0], p[1]));
  if (inside >= 0) return inside;
  let best = 0, bd = Infinity;
  rings.forEach((r, i) => r.forEach((a, k) => {
    const dist = toSegment(p[0], p[1], a, /** @type {Pt} */ (r[(k + 1) % r.length])).d;
    if (dist < bd) { bd = dist; best = i; }
  }));
  return best;
}

/**
 * The scan moved so its rooms start at 0, 0 (snapped), every point with them (the photo plan uses it too).
 * @param {ScanPlan} s
 * @returns {ScanPlan}
 */
export function toOrigin(s) {
  if (!s.rooms.length) return s;
  const box = bbox(s.rooms.flatMap((r) => r.forme)), dx = -snap(box.x), dy = -snap(box.y);
  return {
    ...s,
    rooms: s.rooms.map((r) => ({ ...r, forme: r.forme.map(([x, y]) => /** @type {Pt} */ ([round2(x + dx), round2(y + dy)])) })),
    furniture: s.furniture.map((f) => ({ ...f, x: round2(f.x + dx), y: round2(f.y + dy) })),
  };
}

/** Names the rooms by their use, numbered when one repeats (« Chambre », « Chambre 2 »). @param {ScanRoom[]} rooms */
function nameRooms(rooms) {
  /** @type {Record<string, number>} */
  const seen = {};
  for (const r of rooms) {
    const n = (seen[r.usage] = (seen[r.usage] ?? 0) + 1);
    r.nom = `${USAGE_NAME[/** @type {keyof typeof USAGE_NAME} */ (r.usage)] ?? "Pièce"}${n > 1 ? ` ${n}` : ""}`;
  }
}

// --- Apple RoomPlan: CapturedRoom (iOS 16) and CapturedStructure (iOS 17), as Codable JSON ---

/** @typedef {Record<string, any>} Json */

/**
 * A 4×4 transform as 16 numbers in column order: RoomPlan writes simd_float4x4 as four columns of four, some tools
 * flatten it.
 * @param {unknown} t
 * @returns {number[] | null}
 */
export function matrix(t) {
  if (!Array.isArray(t)) return null;
  const flat = t.length === 4 && t.every((c) => Array.isArray(c) && c.length === 4) ? t.flat() : t;
  return flat.length === 16 && flat.every((v) => typeof v === "number" && Number.isFinite(v)) ? /** @type {number[]} */ (flat) : null;
}

/**
 * A local point through a transform, on the plan: the world's x and z (y is up in RoomPlan; seen from above, x to the
 * right and z towards the viewer, which is the plan's y pointing down).
 * @param {number[]} m
 * @param {number[]} p [x, y, z]
 * @returns {Pt}
 */
export function toPlan(m, p) {
  const [x = 0, y = 0, z = 0] = p, a = (/** @type {number} */ i) => m[i] ?? 0;
  return [a(0) * x + a(4) * y + a(8) * z + a(12), a(2) * x + a(6) * y + a(10) * z + a(14)];
}

/** A RoomPlan enum as Codable writes it: `{"wall": {}}`, `{"door": {"isOpen": true}}`, or a plain string. @param {unknown} c */
export function categoryOf(c) {
  if (typeof c === "string") return c;
  return c && typeof c === "object" ? Object.keys(c)[0] ?? "" : "";
}

/**
 * A surface's footprint on the plan: its polygon corners (iOS 17) or its rectangle, through its transform.
 * @param {Json} s
 * @returns {Pt[] | null}
 */
function footprint(s) {
  const m = matrix(s.transform), dim = Array.isArray(s.dimensions) ? s.dimensions : null;
  if (!m) return null;
  if (Array.isArray(s.polygonCorners) && s.polygonCorners.length >= 3) return s.polygonCorners.map((/** @type {number[]} */ p) => toPlan(m, p));
  if (!dim) return null;
  const w = Number(dim[0]) / 2, h = Number(dim[1]) / 2;
  return [toPlan(m, [-w, -h, 0]), toPlan(m, [w, -h, 0]), toPlan(m, [w, h, 0]), toPlan(m, [-w, h, 0])];
}

/** A wall's segment on the plan: its two ends along its local x axis. @param {Json} s @returns {[Pt, Pt] | null} */
function wallSegment(s) {
  const m = matrix(s.transform), w = Array.isArray(s.dimensions) ? Number(s.dimensions[0]) / 2 : NaN;
  return m && Number.isFinite(w) ? [toPlan(m, [-w, 0, 0]), toPlan(m, [w, 0, 0])] : null;
}

/** Whether a JSON is a RoomPlan capture: a room's walls, or a structure's rooms. @param {Json} j */
function isRoomPlan(j) {
  return Array.isArray(j.walls) || (Array.isArray(j.rooms) && j.rooms.some((/** @type {Json} */ r) => r && Array.isArray(r.walls)));
}

/** @param {Json} j @returns {ScanPlan} */
function parseRoomPlan(j) {
  /** @type {string[]} */
  const warnings = [];
  /** @type {Json[]} */
  const captured = Array.isArray(j.walls) ? [j] : j.rooms.filter((/** @type {Json} */ r) => r && Array.isArray(r.walls));
  /** @type {Pt[][]} */
  const rings = [];
  /** @type {Json[]} */
  const kept = [];
  captured.forEach((room, k) => {
    /** @type {[Pt, Pt][]} */
    const segs = room.walls.map(wallSegment).filter(Boolean);
    const floor = Array.isArray(room.floors) ? room.floors.map(footprint).find(Boolean) : null;
    const raw = floor ?? chainWalls(segs);
    let ring = raw ? cleanRing(raw) : null;
    if (!ring && segs.length) {
      // the walls do not close: their bounding box, said so
      const b = bbox(segs.flat());
      ring = cleanRing([[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]);
      if (ring) warnings.push(`Pièce ${k + 1} : les murs ne se referment pas, son contour est le rectangle qui les contient.`);
    }
    if (!ring) { warnings.push(`Pièce ${k + 1} : aucun contour utilisable, laissée de côté.`); return; }
    rings.push(ring);
    kept.push(room);
  });
  if (!rings.length) throw new ScanError("Le scan ne contient aucune pièce au contour utilisable (murs ou sol).");
  /** @type {ScanRoom[]} */
  const rooms = rings.map((r) => ({ nom: "", usage: "autre", forme: r, surface: round2(area(r)) }));
  // the uses: a section's label (iOS 17) inside the room, else what its objects suggest
  for (const sec of Array.isArray(j.sections) ? j.sections : []) {
    const c = Array.isArray(sec?.center) ? /** @type {Pt} */ ([Number(sec.center[0]), Number(sec.center[2])]) : null;
    const usage = SECTION_USAGE[/** @type {keyof typeof SECTION_USAGE} */ (categoryOf(sec?.label))];
    const r = c ? rooms[roomOf(rings, c)] : undefined;
    if (r && usage) r.usage = usage;
  }
  /** @type {ScanWindow[]} */
  const windows = [];
  /** @type {ScanDoor[]} */
  const doors = [];
  /** @type {ScanFurniture[]} */
  const furniture = [];
  kept.forEach((room, i) => {
    const ring = /** @type {Pt[]} */ (rings[i]);
    const opening = (/** @type {Json} */ s) => {
      const m = matrix(s.transform), w = Array.isArray(s.dimensions) ? Number(s.dimensions[0]) : NaN;
      return m && Number.isFinite(w) ? onWall(ring, toPlan(m, [0, 0, 0]), w) : null;
    };
    for (const s of Array.isArray(room.windows) ? room.windows : []) { const o = opening(s); if (o) windows.push({ room: i, arete: o.arete, pos: o.pos, largeur: o.largeur }); }
    for (const s of Array.isArray(room.doors) ? room.doors : []) { const o = opening(s); if (o) doors.push({ room: i, arete: o.arete, pos: o.pos, largeur: o.largeur, kind: "porte" }); }
    for (const s of Array.isArray(room.openings) ? room.openings : []) { const o = opening(s); if (o) doors.push({ room: i, arete: o.arete, pos: o.pos, largeur: o.largeur, kind: "ouverture" }); }
    for (const o of Array.isArray(room.objects) ? room.objects : []) {
      const m = matrix(o.transform), dim = Array.isArray(o.dimensions) ? o.dimensions.map(Number) : null;
      if (!m || !dim || dim.length < 3 || dim.some((/** @type {number} */ v) => !Number.isFinite(v))) continue;
      const cat = categoryOf(o.category), c = toPlan(m, [0, 0, 0]), into = roomOf(rings, c);
      furniture.push({
        room: into, categorie: cat, nom: FURNITURE_NAMES[/** @type {keyof typeof FURNITURE_NAMES} */ (cat)] ?? "Meuble",
        x: round2(c[0]), y: round2(c[1]), w: round2(dim[0]), d: round2(dim[2]), h: round2(dim[1]),
        angle: Math.round(((Math.atan2(m[2] ?? 0, m[0] ?? 1) * 180) / Math.PI + 360) % 360),
      });
      const u = OBJECT_USAGE[/** @type {keyof typeof OBJECT_USAGE} */ (cat)], r = rooms[into];
      if (u && r && r.usage === "autre") r.usage = u;
    }
  });
  nameRooms(rooms);
  return toOrigin({ source: "roomplan", rooms, windows, doors, furniture, warnings });
}

/**
 * The JSON formats the importer reads, tried in order. RoomTrace's own JSON, if it is not RoomPlan's, gets its adapter
 * here (wi-maison-room-scan-real-files): `detect` says whether a JSON is its, `parse` answers a ScanPlan.
 * @type {{name: string, detect: (j: Json) => boolean, parse: (j: Json) => ScanPlan}[]}
 */
export const ADAPTERS = [{ name: "roomplan", detect: isRoomPlan, parse: parseRoomPlan }];

// --- DXF (text): closed polylines and lines, in the file's units ---

/** The DXF's units as metres a unit, from $INSUNITS; null when it says none. @param {[number, string][]} pairs */
function dxfUnit(pairs) {
  const i = pairs.findIndex(([c, v]) => c === 9 && v === "$INSUNITS");
  const code = i >= 0 ? Number(pairs[i + 1]?.[1]) : 0;
  return /** @type {Record<number, number>} */ ({ 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1 })[code] ?? null;
}

/**
 * The entities of a DXF: each with its type, its layer and its points (an LWPOLYLINE's vertices, a LINE's two ends),
 * and whether it is closed.
 * @param {[number, string][]} pairs
 */
function dxfEntities(pairs) {
  const start = pairs.findIndex(([c, v], i) => c === 2 && v === "ENTITIES" && pairs[i - 1]?.[1] === "SECTION");
  /** @type {{type: string, layer: string, pts: Pt[], closed: boolean}[]} */
  const out = [];
  /** @type {{type: string, layer: string, pts: Pt[], closed: boolean} | null} */
  let cur = null;
  /** @type {number | null} */
  let x = null;
  for (let i = start + 1; start >= 0 && i < pairs.length; i++) {
    const [c, v] = /** @type {[number, string]} */ (pairs[i]);
    if (c === 0) {
      if (cur) out.push(cur);
      cur = v === "ENDSEC" ? null : { type: v, layer: "", pts: [], closed: false };
      if (!cur) break;
      continue;
    }
    if (!cur) continue;
    if (c === 8) cur.layer = v;
    else if (c === 70 && cur.type === "LWPOLYLINE") cur.closed = (Number(v) & 1) === 1;
    else if (c === 10 || c === 11) x = Number(v);
    else if ((c === 20 || c === 21) && x !== null) { cur.pts.push([x, Number(v)]); x = null; }
  }
  if (cur) out.push(cur);
  return out;
}

/** @param {string} text @returns {ScanPlan} */
export function parseDxf(text) {
  const lines = text.split(/\r?\n/);
  /** @type {[number, string][]} */
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number((lines[i] ?? "").trim()), (lines[i + 1] ?? "").trim()]);
  const ents = dxfEntities(pairs);
  /** @type {string[]} */
  const warnings = [];
  const all = ents.flatMap((e) => e.pts);
  if (!all.length) throw new ScanError("Le DXF ne contient ni polyligne ni ligne.");
  let unit = dxfUnit(pairs);
  if (unit === null) {
    const b = bbox(all);
    unit = Math.max(b.w, b.h) > 200 ? 0.001 : 1;
    warnings.push(`Le DXF ne dit pas son unité : ${unit === 1 ? "mètres" : "millimètres"} d’après sa taille.`);
  }
  const k = unit;
  // DXF's y points up, the plan's down
  const P = (/** @type {Pt} */ p) => /** @type {Pt} */ ([p[0] * k, -p[1] * k]);
  const isWin = (/** @type {string} */ l) => /window|fen[eê]tre/i.test(l), isDoor = (/** @type {string} */ l) => /door|porte/i.test(l);
  const isFurn = (/** @type {string} */ l) => /furniture|meuble|mobilier|object/i.test(l);
  const shapes = ents.filter((e) => e.type === "LWPOLYLINE" && e.closed && e.pts.length >= 3 && !isWin(e.layer) && !isDoor(e.layer))
    .map((e) => ({ e, pts: e.pts.map(P) })).sort((a, b) => area(b.pts) - area(a.pts));
  /** @type {Pt[][]} */
  const rings = [];
  /** @type {Pt[][]} */
  const furn = [];
  for (const s of shapes) {
    // a shape inside a room already kept, or on a furniture layer, is furniture
    if (isFurn(s.e.layer) || rings.some((r) => s.pts.every((p) => contains(r, p[0], p[1])))) { furn.push(s.pts); continue; }
    const ring = cleanRing(s.pts);
    if (ring) rings.push(ring);
  }
  if (!rings.length) {
    const segs = ents.filter((e) => (e.type === "LINE" || (e.type === "LWPOLYLINE" && !e.closed)) && !isWin(e.layer) && !isDoor(e.layer) && !isFurn(e.layer))
      .flatMap((e) => e.pts.slice(1).map((p, i) => /** @type {[Pt, Pt]} */ ([P(/** @type {Pt} */ (e.pts[i])), P(p)])));
    const chained = chainWalls(segs);
    const ring = chained ? cleanRing(chained) : null;
    if (ring) rings.push(ring);
  }
  if (!rings.length) throw new ScanError("Le DXF ne contient aucun contour fermé de pièce.");
  /** @type {ScanRoom[]} */
  const rooms = rings.map((r) => ({ nom: "", usage: "autre", forme: r, surface: round2(area(r)) }));
  /** @type {ScanWindow[]} */
  const windows = [];
  /** @type {ScanDoor[]} */
  const doors = [];
  for (const e of ents.filter((x) => (isWin(x.layer) || isDoor(x.layer)) && x.pts.length >= 2)) {
    const b = bbox(e.pts.map(P)), c = /** @type {Pt} */ ([b.x + b.w / 2, b.y + b.h / 2]);
    const room = roomOf(rings, c), o = onWall(/** @type {Pt[]} */ (rings[room]), c, Math.max(b.w, b.h));
    if (isWin(e.layer)) windows.push({ room, arete: o.arete, pos: o.pos, largeur: o.largeur });
    else doors.push({ room, arete: o.arete, pos: o.pos, largeur: o.largeur, kind: "porte" });
  }
  /** @type {ScanFurniture[]} */
  const furniture = furn.map((pts) => {
    const b = bbox(pts), c = /** @type {Pt} */ ([b.x + b.w / 2, b.y + b.h / 2]);
    return { room: roomOf(rings, c), categorie: "", nom: "Meuble", x: round2(c[0]), y: round2(c[1]), w: round2(b.w), d: round2(b.h), h: 0, angle: 0 };
  });
  nameRooms(rooms);
  return toOrigin({ source: "dxf", rooms, windows, doors, furniture, warnings });
}

/**
 * A scan file's text as a plan: a JSON one of the ADAPTERS reads, or a DXF. Refused with a ScanError that says why.
 * @param {string} text
 * @returns {ScanPlan}
 */
export function parseScan(text) {
  const t = text.replace(/^\uFEFF/, "").trimStart();
  if (t.startsWith("{") || t.startsWith("[")) {
    /** @type {unknown} */
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      throw new ScanError("Le fichier ressemble à du JSON mais ne se lit pas.");
    }
    const json = /** @type {Json} */ (j);
    const a = json && typeof json === "object" ? ADAPTERS.find((x) => x.detect(json)) : undefined;
    if (!a) throw new ScanError("JSON non reconnu : ni un CapturedRoom de RoomPlan, ni un format connu (son adaptateur reste à écrire).");
    return a.parse(json);
  }
  if (/^0\s*\r?\n\s*SECTION/.test(t)) return parseDxf(t);
  throw new ScanError("Format non reconnu : le JSON de RoomPlan (CapturedRoom) ou un DXF.");
}

/**
 * The scan's totals for its preview: rooms, surface, windows, doors, furniture.
 * @param {ScanPlan} s
 */
export function scanSummary(s) {
  return { pieces: s.rooms.length, surface: round2(s.rooms.reduce((t, r) => t + r.surface, 0)), fenetres: s.windows.length, portes: s.doors.length, meubles: s.furniture.length };
}
