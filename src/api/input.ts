// What the user API accepts (SPEC §5.1): each parser takes the parsed JSON body and answers a checked value, or throws
// an InputError naming the field (the API answers 400 {error, field}). Lengths are snapped to the plan's 10 cm grid.
import { isFrequency } from "../core/care.js";
import { isDay } from "../core/days.js";
import { MAX_VERTICES, MIN_AREA, MIN_SIDE, snap } from "../core/plan.js";
import { area, bbox, isSimple, type Pt } from "../core/polygon.js";
import type { Lumiere, Obstacles, Rideau, Usage, Wall } from "../core/types.js";
import { CATEGORIES, FILE_KINDS } from "../core/inventory.js";
import { SAISONS } from "../core/seasons.js";
import { isAddress, isLocalEvent, isSceneEvent, LOCAL_EVENTS, type SceneAction } from "../core/scenes.js";
import { DEFAULTS, KINDS, type Kind } from "../core/automations.js";
import type { ScanPlan } from "../core/scan.js";
import { isDeviceName } from "../core/sensors.js";
import { isPushEndpoint, validKeys } from "../push/webpush.ts";
import type { NewPush } from "../store/store.ts";

export class InputError extends Error {
  constructor(
    public readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

export const USAGES: readonly Usage[] = ["salon", "cuisine", "chambre", "bureau", "sdb", "entree", "autre"];
export const WALLS: readonly Wall[] = ["n", "e", "s", "w"];
export const LIGHTS: readonly Lumiere[] = ["faible", "moyenne", "forte"];
export const DEVICE_TYPES = ["radiateur", "hotte", "detecteur", "vmc", "chaudiere", "lampe", "capteur", "humidificateur", "store", "ordinateur", "watercooling", "aio", "autre"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];
export const GUIDE_FIELDS = ["wifi", "chauffage", "poubelles", "plantes", "urgences", "divers"] as const;
export type Guide = Record<(typeof GUIDE_FIELDS)[number], string>;

/** How far from the plan's origin a point may lie (metres). */
export const PLAN_LIMIT = 200;

type Obj = Record<string, unknown>;

export function asObject(v: unknown, field = "body"): Obj {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Obj;
  throw new InputError(field, `${field} must be a JSON object`);
}

function nonEmpty(o: Obj): Obj {
  if (!Object.keys(o).length) throw new InputError("body", "body must change at least one field");
  return o;
}

function text(v: unknown, field: string, max: number, { required = false } = {}): string | undefined {
  if (v === undefined || v === null) {
    if (required) throw new InputError(field, `${field} is required`);
    return undefined;
  }
  if (typeof v !== "string" || v.trim().length > max) throw new InputError(field, `${field} must be text of ${max} characters at most`);
  const t = v.trim();
  if (required && !t) throw new InputError(field, `${field} is required`);
  return t;
}

function oneOf<T extends string>(v: unknown, field: string, values: readonly T[]): T {
  if (typeof v === "string" && (values as readonly string[]).includes(v)) return v as T;
  throw new InputError(field, `${field} must be one of ${values.join(", ")}`);
}

function num(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new InputError(field, `${field} must be a number from ${min} to ${max}`);
  return v;
}

const coord = (v: unknown, field: string) => snap(num(v, field, -PLAN_LIMIT, PLAN_LIMIT));
const side = (v: unknown, field: string) => Math.max(MIN_SIDE, snap(num(v, field, MIN_SIDE, PLAN_LIMIT)));

function day(v: unknown, field: string): string {
  if (!isDay(v)) throw new InputError(field, `${field} must be a day YYYY-MM-DD`);
  return v;
}

/** Copies the keys present in the body, each through its parser. */
function pick<T>(b: Obj, parsers: { [K in keyof T]: (v: unknown, field: string) => T[K] }): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(parsers) as (keyof T & string)[]) {
    if (b[k] !== undefined) out[k] = parsers[k](b[k], k);
  }
  return out;
}

// --- the home ---

export interface HomePatch {
  nom: string;
  latitude: number;
  longitude: number | null;
  nord: number;
  hauteur: number;
}

export function parseHomePatch(body: unknown): Partial<HomePatch> {
  return pick<HomePatch>(nonEmpty(asObject(body)), {
    nom: (v, f) => text(v, f, 60, { required: true })!,
    latitude: (v, f) => num(v, f, -90, 90),
    longitude: (v, f) => (v === null ? null : num(v, f, -180, 180)),
    nord: (v, f) => Math.round(num(v, f, 0, 360)) % 360,
    hauteur: (v, f) => Math.round(num(v, f, 1.8, 6) * 100) / 100,
  });
}

// --- the plan ---

export interface RoomFields {
  nom: string;
  usage: Usage;
  x: number;
  y: number;
  w: number;
  h: number;
  forme: Pt[] | null;
}

/**
 * A room's polygon (SPEC §3.4, ADR « polygon rooms »): null (a rectangle) or 3 to 40 vertices [x, y] on the grid,
 * the ring's repeated vertices dropped, a simple polygon of at least 1 m² whose bounding box is at least 1 m a side.
 */
export function parseForme(v: unknown, field = "forme"): Pt[] | null {
  if (v === null) return null;
  if (!Array.isArray(v)) throw new InputError(field, `${field} must be null or a list of vertices [x, y]`);
  const pts: Pt[] = [];
  v.forEach((p, i) => {
    if (!Array.isArray(p) || p.length !== 2) throw new InputError(`${field}.${i}`, "a vertex is [x, y]");
    const q: Pt = [coord(p[0], `${field}.${i}`), coord(p[1], `${field}.${i}`)];
    const last = pts[pts.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);
  });
  const first = pts[0], last = pts[pts.length - 1];
  if (pts.length > 1 && first && last && first[0] === last[0] && first[1] === last[1]) pts.pop();
  if (pts.length < 3 || pts.length > MAX_VERTICES) throw new InputError(field, `${field} takes 3 to ${MAX_VERTICES} vertices`);
  if (!isSimple(pts)) throw new InputError(field, `${field} must not cross itself`);
  const box = bbox(pts);
  if (area(pts) < MIN_AREA || box.w < MIN_SIDE || box.h < MIN_SIDE) throw new InputError(field, `${field} must cover at least ${MIN_AREA} m², ${MIN_SIDE} m a side`);
  return pts;
}

const roomParsers = {
  nom: (v: unknown, f: string) => text(v, f, 40, { required: true })!,
  usage: (v: unknown, f: string) => oneOf(v, f, USAGES),
  x: coord,
  y: coord,
  w: side,
  h: side,
  forme: (v: unknown, f: string) => parseForme(v, f),
};

/** A new room: a rectangle, or a polygon whose bounding box gives x, y, w, h. */
export function parseNewRoom(body: unknown): RoomFields {
  const b = asObject(body);
  const forme = b.forme === undefined ? null : parseForme(b.forme);
  return {
    nom: text(b.nom, "nom", 40) || "Nouvelle pièce",
    usage: b.usage === undefined ? "autre" : oneOf(b.usage, "usage", USAGES),
    ...(forme ? bbox(forme) : { x: coord(b.x, "x"), y: coord(b.y, "y"), w: side(b.w ?? 3, "w"), h: side(b.h ?? 3, "h") }),
    forme,
  };
}

/** A room's change; with `forme`, the polygon decides the box and x, y, w, h are not taken. */
export function parseRoomPatch(body: unknown): Partial<RoomFields> {
  const p = pick<RoomFields>(nonEmpty(asObject(body)), roomParsers);
  if (p.forme !== undefined) for (const k of ["x", "y", "w", "h"] as const) delete p[k];
  return p;
}

export interface PointFields {
  nom: string;
  x: number;
  y: number;
}

export function parseNewZone(body: unknown): PointFields {
  const b = asObject(body);
  return { nom: text(b.nom, "nom", 40) || "Nouvelle zone", x: coord(b.x, "x"), y: coord(b.y, "y") };
}

export function parseZonePatch(body: unknown): Partial<PointFields> {
  return pick<PointFields>(nonEmpty(asObject(body)), { nom: (v, f) => text(v, f, 40, { required: true })!, x: coord, y: coord });
}

export interface WindowFields {
  roomId: string;
  mur: Wall;
  pos: number;
  largeur: number;
  obstacles: Obstacles | null;
  /** A polygon room's edge (ADR « polygon rooms »); null in a rectangle room, where mur names the wall. */
  arete: number | null;
}

export const RIDEAUX: readonly Rideau[] = ["voilage", "occultant"];
const OBSTACLE_KEYS = ["visAVis", "balcon", "rideau"];

/**
 * A window's obstacles (SPEC §3.3, ADR « window obstacles »): null or an object with only known keys, each optional;
 * an object left empty is null. Lengths are rounded to the decimetre.
 */
export function parseObstacles(v: unknown, field = "obstacles"): Obstacles | null {
  if (v === null) return null;
  const b = asObject(v, field);
  const extra = Object.keys(b).find((k) => !OBSTACLE_KEYS.includes(k));
  if (extra) throw new InputError(`${field}.${extra}`, `${field} takes only ${OBSTACLE_KEYS.join(", ")}`);
  const out: Obstacles = {};
  if (b.visAVis !== undefined && b.visAVis !== null) {
    const f = asObject(b.visAVis, `${field}.visAVis`);
    out.visAVis = {
      distance: snap(num(f.distance, `${field}.visAVis.distance`, 1, 500)),
      hauteur: snap(num(f.hauteur, `${field}.visAVis.hauteur`, 0, 200)),
    };
  }
  if (b.balcon !== undefined && b.balcon !== null) {
    const f = asObject(b.balcon, `${field}.balcon`);
    out.balcon = { profondeur: snap(num(f.profondeur, `${field}.balcon.profondeur`, 0.2, 5)) };
  }
  if (b.rideau !== undefined && b.rideau !== null) out.rideau = oneOf(b.rideau, `${field}.rideau`, RIDEAUX);
  return Object.keys(out).length ? out : null;
}

const windowParsers = {
  mur: (v: unknown, f: string) => oneOf(v, f, WALLS),
  pos: (v: unknown, f: string) => Math.round(num(v, f, 0.05, 0.95) * 100) / 100,
  largeur: (v: unknown, f: string) => snap(num(v, f, 0.3, 20)),
  obstacles: (v: unknown, f: string) => parseObstacles(v, f),
  // a polygon room's edge; the store checks it against the room (null in a rectangle)
  arete: (v: unknown, f: string) => (v === null ? null : int(v, f, 0, MAX_VERTICES - 1)),
};

function int(v: unknown, field: string, min: number, max: number): number {
  if (!Number.isInteger(v)) throw new InputError(field, `${field} must be a whole number from ${min} to ${max}`);
  return num(v, field, min, max);
}

export function parseNewWindow(body: unknown): WindowFields {
  const b = asObject(body);
  return {
    roomId: text(b.roomId, "roomId", 64, { required: true })!,
    mur: b.mur === undefined ? "n" : windowParsers.mur(b.mur, "mur"),
    pos: b.pos === undefined ? 0.5 : windowParsers.pos(b.pos, "pos"),
    largeur: b.largeur === undefined ? 1.2 : windowParsers.largeur(b.largeur, "largeur"),
    obstacles: b.obstacles === undefined ? null : parseObstacles(b.obstacles),
    arete: b.arete === undefined ? null : windowParsers.arete(b.arete, "arete"),
  };
}

export function parseWindowPatch(body: unknown): Partial<Omit<WindowFields, "roomId">> {
  return pick<Omit<WindowFields, "roomId">>(nonEmpty(asObject(body)), windowParsers);
}

export interface DeviceFields extends PointFields {
  type: DeviceType;
}

export function parseNewDevice(body: unknown): DeviceFields {
  const b = asObject(body);
  const type = b.type === undefined ? "autre" : oneOf(b.type, "type", DEVICE_TYPES);
  return { type, nom: text(b.nom, "nom", 60) || "Nouvel appareil", x: coord(b.x, "x"), y: coord(b.y, "y") };
}

/** An appliance's change; `sourceId` is its bus address `<piece>/<appareil>` (null or "" to take it off the bus). */
export function parseDevicePatch(body: unknown): Partial<DeviceFields & { sourceId: string | null }> {
  return pick<DeviceFields & { sourceId: string | null }>(nonEmpty(asObject(body)), {
    nom: (v, f) => text(v, f, 60, { required: true })!,
    type: (v, f) => oneOf(v, f, DEVICE_TYPES),
    x: coord,
    y: coord,
    sourceId: (v, f) => {
      if (v === null || v === "") return null;
      if (!isAddress(v)) throw new InputError(f, `${f} must be a bus address <piece>/<appareil>: lowercase letters, digits, - and _`);
      return v;
    },
  });
}

// --- care ---

export interface TaskFields {
  t: string;
  jours: number;
  dernier: string;
}

const taskParsers = {
  t: (v: unknown, f: string) => text(v, f, 80, { required: true })!,
  jours: (v: unknown, f: string) => {
    if (!isFrequency(v)) throw new InputError(f, `${f} must be a whole number of days, 1 to 3650`);
    return v;
  },
  dernier: day,
};

export function parseNewTask(body: unknown, today: string): TaskFields {
  const b = asObject(body);
  return {
    t: taskParsers.t(b.t, "t"),
    jours: taskParsers.jours(b.jours, "jours"),
    dernier: b.dernier === undefined ? today : day(b.dernier, "dernier"),
  };
}

export function parseTaskPatch(body: unknown): Partial<TaskFields> {
  return pick<TaskFields>(nonEmpty(asObject(body)), taskParsers);
}

// --- readings and feelings ---

export interface NewReading {
  roomId: string;
  date: string;
  temp?: number;
  humidite?: number;
  ressenti?: string;
  /** a light reading by hand (a phone's light meter), lux, taken in a zone (§3.3b) */
  lux?: number;
  zoneId?: string;
}

/** The most lux a reading takes: full sun outdoors is about 100,000. */
export const MAX_LUX = 150_000;

export function parseReading(body: unknown, today: string): NewReading {
  const b = asObject(body);
  const r: NewReading = { roomId: text(b.roomId, "roomId", 64, { required: true })!, date: b.date === undefined ? today : day(b.date, "date") };
  if (b.temp !== undefined && b.temp !== null) r.temp = Math.round(num(b.temp, "temp", -30, 60) * 10) / 10;
  if (b.humidite !== undefined && b.humidite !== null) r.humidite = Math.round(num(b.humidite, "humidite", 0, 100));
  if (b.lux !== undefined && b.lux !== null) r.lux = Math.round(num(b.lux, "lux", 0, MAX_LUX));
  if (b.zoneId !== undefined && b.zoneId !== null) r.zoneId = text(b.zoneId, "zoneId", 64, { required: true })!;
  if (r.lux !== undefined && r.zoneId === undefined) throw new InputError("zoneId", "a light reading is taken in a zone");
  const ressenti = text(b.ressenti, "ressenti", 200);
  if (ressenti) r.ressenti = ressenti;
  if (r.temp === undefined && r.humidite === undefined && r.ressenti === undefined && r.lux === undefined) {
    throw new InputError("body", "give a temperature, a humidity, a light reading or a feeling");
  }
  return r;
}

// --- the guide, the absence, the settings ---

export function parseGuide(body: unknown): Partial<Guide> {
  const b = asObject(body);
  const out: Partial<Guide> = {};
  for (const k of GUIDE_FIELDS) if (b[k] !== undefined) out[k] = text(b[k], k, 2000) ?? "";
  return out;
}

export interface Absence {
  actif: boolean;
  debut: string;
  fin: string | null;
}

export function parseAbsence(body: unknown): Absence {
  const b = asObject(body);
  if (typeof b.actif !== "boolean") throw new InputError("actif", "actif must be true or false");
  const debut = day(b.debut, "debut");
  const fin = b.fin === undefined || b.fin === null ? null : day(b.fin, "fin");
  if (fin && fin < debut) throw new InputError("fin", "fin must not come before debut");
  return { actif: b.actif, debut, fin };
}

export interface SettingsPatch {
  householdName?: string;
  timeZone?: string;
  reminderTime?: string;
}

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseSettingsPatch(body: unknown): SettingsPatch {
  const b = nonEmpty(asObject(body));
  const p: SettingsPatch = {};
  if (b.householdName !== undefined) p.householdName = text(b.householdName, "householdName", 60, { required: true })!;
  if (b.timeZone !== undefined) {
    if (typeof b.timeZone !== "string" || !isTimeZone(b.timeZone)) throw new InputError("timeZone", "timeZone must be an IANA zone such as Europe/Paris");
    p.timeZone = b.timeZone;
  }
  if (b.reminderTime !== undefined) {
    if (typeof b.reminderTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.reminderTime)) throw new InputError("reminderTime", "reminderTime must be HH:MM");
    p.reminderTime = b.reminderTime;
  }
  return p;
}

// --- the daily reminder's subscriptions ---

/** A device's subscription, as the page sends PushSubscription.toJSON() and a device name. */
export function parsePushSubscription(body: unknown): NewPush {
  const b = asObject(body);
  const endpoint = parseEndpoint(b);
  const keys = asObject(b.keys, "keys");
  if (typeof keys.p256dh !== "string" || typeof keys.auth !== "string" || !validKeys(keys.p256dh, keys.auth)) {
    throw new InputError("keys", "keys must hold p256dh (a P-256 point) and auth (16 bytes), base64url");
  }
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth, deviceLabel: text(b.deviceLabel, "deviceLabel", 60) || null };
}

/** The endpoint of a subscription: an https URL on a known push service (the server posts to it). */
export function parseEndpoint(body: unknown): string {
  const b = asObject(body);
  if (typeof b.endpoint !== "string" || b.endpoint.length > 1000 || !isPushEndpoint(b.endpoint)) {
    throw new InputError("endpoint", "endpoint must be an https URL of a known push service");
  }
  return b.endpoint;
}

// --- the move-in record ---

/** A photo's largest size: the page resizes it to about 1600 px, far under this. */
export const MAX_PHOTO_BYTES = 3_000_000;
export const PHASES = ["entree", "sortie"] as const;

export interface EdlQuery {
  roomId: string;
  phase: (typeof PHASES)[number];
  date: string;
  width: number;
  height: number;
  note: string;
}

/** The photo's description, from the query string of POST /api/edl (the body is the image itself). */
export function parseEdlQuery(q: Record<string, string | undefined>, today: string): EdlQuery {
  const int = (k: string) => {
    const n = Number(q[k]);
    if (!Number.isInteger(n) || n < 1 || n > 8000) throw new InputError(k, `${k} must be a whole number of pixels, 1 to 8000`);
    return n;
  };
  return {
    roomId: text(q.room, "room", 64, { required: true })!,
    phase: oneOf(q.phase ?? "entree", "phase", PHASES),
    date: q.date === undefined ? today : day(q.date, "date"),
    width: int("w"),
    height: int("h"),
    note: text(q.note, "note", 300) ?? "",
  };
}

export function parseEdlPatch(body: unknown): { note?: string; phase?: (typeof PHASES)[number] } {
  const b = nonEmpty(asObject(body));
  const out: { note?: string; phase?: (typeof PHASES)[number] } = {};
  if (b.note !== undefined) out.note = text(b.note, "note", 300) ?? "";
  if (b.phase !== undefined) out.phase = oneOf(b.phase, "phase", PHASES);
  if (!Object.keys(out).length) throw new InputError("body", "body must change note or phase");
  return out;
}

export function parseTemplate(body: unknown): "T1" | "T2" | "T3" {
  return oneOf(asObject(body).gabarit, "gabarit", ["T1", "T2", "T3"] as const);
}

// --- placement (a query string) ---

export interface PlacementQuery {
  lumiere: Lumiere;
  temp?: { min?: number; max?: number };
  humidite?: { min?: number; max?: number };
  month?: number;
}

export function parsePlacement(q: Record<string, string | undefined>): PlacementQuery {
  const out: PlacementQuery = { lumiere: oneOf(q.lumiere, "lumiere", LIGHTS) };
  const n = (k: string, min: number, max: number) => (q[k] === undefined ? undefined : num(Number(q[k]), k, min, max));
  const range = (lo: number | undefined, hi: number | undefined) => (lo === undefined && hi === undefined ? undefined : { ...(lo !== undefined && { min: lo }), ...(hi !== undefined && { max: hi }) });
  const t = range(n("tempMin", -30, 60), n("tempMax", -30, 60));
  const h = range(n("humiditeMin", 0, 100), n("humiditeMax", 0, 100));
  if (t) out.temp = t;
  if (h) out.humidite = h;
  const m = n("mois", 1, 12);
  if (m !== undefined) out.month = Math.round(m);
  return out;
}

// --- the inventory and the seasonal check-lists (wi-maison-inventory) ---

export const CATEGORY_KEYS = Object.keys(CATEGORIES) as (keyof typeof CATEGORIES)[];
export const FILE_KIND_KEYS = Object.keys(FILE_KINDS) as (keyof typeof FILE_KINDS)[];
export const SAISON_KEYS = Object.keys(SAISONS) as (keyof typeof SAISONS)[];

/** The heaviest invoice or manual (a PDF as it is; an image is resized by the page first). */
export const MAX_FILE_BYTES = 10_000_000;

export interface ItemFields {
  nom: string;
  categorie: (typeof CATEGORY_KEYS)[number];
  roomId: string | null;
  zoneId: string | null;
  rangement: string;
  quantite: number;
  valeur: number | null;
  achat: string | null;
  garantie: string | null;
  marque: string;
  note: string;
}

/** A parser that also takes null (or an empty text) to clear the field. */
const orNull =
  <T>(p: (v: unknown, f: string) => T) =>
  (v: unknown, f: string): T | null =>
    v === null || v === "" ? null : p(v, f);

const itemParsers: { [K in keyof ItemFields]: (v: unknown, f: string) => ItemFields[K] } = {
  nom: (v, f) => text(v, f, 80, { required: true })!,
  categorie: (v, f) => oneOf(v, f, CATEGORY_KEYS),
  roomId: orNull((v, f) => text(v, f, 64, { required: true })!),
  zoneId: orNull((v, f) => text(v, f, 64, { required: true })!),
  rangement: (v, f) => text(v, f, 120) ?? "",
  quantite: (v, f) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100000) throw new InputError(f, `${f} must be a whole number from 0 to 100000`);
    return v;
  },
  valeur: orNull((v, f) => Math.round(num(v, f, 0, 10_000_000) * 100) / 100),
  achat: orNull(day),
  garantie: orNull(day),
  marque: (v, f) => text(v, f, 80) ?? "",
  note: (v, f) => text(v, f, 500) ?? "",
};

export function parseNewItem(body: unknown): ItemFields {
  const p = pick<ItemFields>(asObject(body), itemParsers);
  if (p.nom === undefined) throw new InputError("nom", "nom is required");
  return { categorie: "autre", roomId: null, zoneId: null, rangement: "", quantite: 1, valeur: null, achat: null, garantie: null, marque: "", note: "", ...p, nom: p.nom };
}

export function parseItemPatch(body: unknown): Partial<ItemFields> {
  return pick<ItemFields>(nonEmpty(asObject(body)), itemParsers);
}

/** An attached file's description, from the query string (its bytes are the body). */
export function parseItemFileQuery(q: Record<string, string | undefined>): { kind: (typeof FILE_KIND_KEYS)[number]; nom: string } {
  // eslint-disable-next-line no-control-regex
  return { kind: oneOf(q.kind, "kind", FILE_KIND_KEYS), nom: (text(q.nom, "nom", 120) ?? "").replace(/[\\/\u0000-\u001f"]/g, "_") };
}

export interface ChecklistFields {
  saison: (typeof SAISON_KEYS)[number];
  texte: string;
}

const checklistParsers = {
  saison: (v: unknown, f: string) => oneOf(v, f, SAISON_KEYS),
  texte: (v: unknown, f: string) => text(v, f, 120, { required: true })!,
};

export function parseChecklistLine(body: unknown): ChecklistFields {
  const b = asObject(body);
  return { saison: checklistParsers.saison(b.saison, "saison"), texte: checklistParsers.texte(b.texte, "texte") };
}

export function parseChecklistPatch(body: unknown): Partial<ChecklistFields> {
  return pick<ChecklistFields>(nonEmpty(asObject(body)), checklistParsers);
}

// --- scenes and automations (wi-maison-scenes) ---

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
function hhmm(v: unknown, field: string): string {
  if (typeof v !== "string" || !HHMM.test(v)) throw new InputError(field, `${field} must be HH:MM`);
  return v;
}

/** The most actions a scene holds. */
export const MAX_ACTIONS = 40;

function sceneAction(v: unknown, i: number): SceneAction {
  const f = `actions[${i}]`, o = asObject(v, f);
  const a: SceneAction = { deviceId: text(o.deviceId, `${f}.deviceId`, 64, { required: true })! };
  if (o.etat !== undefined) a.etat = oneOf(o.etat, `${f}.etat`, ["on", "off"] as const);
  if (o.niveau !== undefined) a.niveau = Math.round(num(o.niveau, `${f}.niveau`, 0, 100));
  if (o.transition !== undefined) a.transition = Math.round(num(o.transition, `${f}.transition`, 0, 3600));
  if (a.etat === undefined && a.niveau === undefined) throw new InputError(f, `${f} must set etat or niveau`);
  return a;
}

export interface SceneFields {
  nom: string;
  actions: SceneAction[];
  absence: boolean | null;
  heure: string | null;
  evenement: string | null;
}

const sceneParsers: { [K in keyof SceneFields]: (v: unknown, f: string) => SceneFields[K] } = {
  nom: (v, f) => text(v, f, 60, { required: true })!,
  actions: (v, f) => {
    if (!Array.isArray(v) || v.length > MAX_ACTIONS) throw new InputError(f, `${f} must be a list of ${MAX_ACTIONS} actions at most`);
    return v.map(sceneAction);
  },
  absence: (v, f) => {
    if (v === null || typeof v === "boolean") return v;
    throw new InputError(f, `${f} must be true, false or null`);
  },
  heure: orNull(hhmm),
  evenement: orNull((v, f) => {
    if (!isSceneEvent(v) && !isLocalEvent(v)) throw new InputError(f, `${f} must be a hub event topic hub/<app>/<evenement> of another app, or one of Maison's own: ${Object.keys(LOCAL_EVENTS).join(", ")}`);
    return v;
  }),
};

export function parseNewScene(body: unknown): SceneFields {
  const p = pick<SceneFields>(asObject(body), sceneParsers);
  if (p.nom === undefined) throw new InputError("nom", "nom is required");
  return { actions: [], absence: null, heure: null, evenement: null, ...p, nom: p.nom };
}

export function parseScenePatch(body: unknown): Partial<SceneFields> {
  return pick<SceneFields>(nonEmpty(asObject(body)), sceneParsers);
}

export const AUTOMATION_KINDS = Object.keys(KINDS) as Kind[];

export interface AutomationFields {
  kind: Kind;
  deviceId: string | null;
  zoneId: string | null;
  roomId: string | null;
  params: Record<string, number | string>;
  actif: boolean;
}

/** A kind's settings: only its own keys, each checked (hours HH:MM, months 1 to 12, a humidity 20 to 80 %, CO2 400 to 5000 ppm). */
export function parseAutomationParams(kind: Kind, v: unknown, field = "params"): Record<string, number | string> {
  const o = asObject(v, field), out: Record<string, number | string> = {};
  for (const k of Object.keys(o)) if (!(k in DEFAULTS[kind])) throw new InputError(`${field}.${k}`, `${k} is not a setting of ${kind}`);
  const n = (k: string, min: number, max: number) => { if (o[k] !== undefined) out[k] = Math.round(num(o[k], `${field}.${k}`, min, max)); };
  if (kind === "croissance") for (const k of ["debut", "fin"]) if (o[k] !== undefined) out[k] = hhmm(o[k], `${field}.${k}`);
  if (kind === "humidite") n("seuil", 20, 80);
  if (kind === "store") { n("moisDebut", 1, 12); n("moisFin", 1, 12); }
  if (kind === "aeration") n("seuil", 400, 5000);
  return out;
}

const ref = orNull((v, f) => text(v, f, 64, { required: true })!);

export function parseNewAutomation(body: unknown): AutomationFields {
  const b = asObject(body);
  const kind = oneOf(b.kind, "kind", AUTOMATION_KINDS);
  return {
    kind,
    deviceId: b.deviceId === undefined ? null : ref(b.deviceId, "deviceId"),
    zoneId: b.zoneId === undefined ? null : ref(b.zoneId, "zoneId"),
    roomId: b.roomId === undefined ? null : ref(b.roomId, "roomId"),
    params: b.params === undefined ? {} : parseAutomationParams(kind, b.params),
    actif: b.actif === undefined ? true : bool(b.actif, "actif"),
  };
}

function bool(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw new InputError(field, `${field} must be true or false`);
  return v;
}

/** An automation's change (its kind stays); its params are checked against its kind by the store. */
export function parseAutomationPatch(body: unknown): Partial<Omit<AutomationFields, "kind" | "params">> & { params?: unknown } {
  const b = nonEmpty(asObject(body));
  const out: Partial<Omit<AutomationFields, "kind" | "params">> & { params?: unknown } = pick<Omit<AutomationFields, "kind" | "params">>(b, {
    deviceId: ref, zoneId: ref, roomId: ref, actif: bool,
  });
  if (b.params !== undefined) out.params = b.params;
  if (b.kind !== undefined) throw new InputError("kind", "an automation's kind does not change: delete it and add another");
  return out;
}

// --- a LiDAR scan imported (wi-maison-room-scan) ---

/** The most rooms, and the most windows, doors or pieces of furniture, a scan brings. */
export const SCAN_MAX_ROOMS = 30;
export const SCAN_MAX_ITEMS = 400;

export interface ScanImport {
  mode: "ajouter" | "remplacer";
  scan: Omit<ScanPlan, "warnings" | "source"> & { source: string };
}

function list(v: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new InputError(field, `${field} must be a list of ${max} at most`);
  return v;
}

/**
 * A scan to import, as the page parsed it (src/core/scan.js) and the person previewed it: every room a polygon that
 * checks (parseForme), every window, door and piece of furniture on one of its rooms.
 */
export function parseScanImport(body: unknown): ScanImport {
  const b = asObject(body), s = asObject(b.scan, "scan");
  const mode = oneOf(b.mode, "mode", ["ajouter", "remplacer"] as const);
  const rooms = list(s.rooms, "scan.rooms", SCAN_MAX_ROOMS).map((v, i) => {
    const o = asObject(v, `scan.rooms[${i}]`), f = `scan.rooms[${i}]`;
    const forme = parseForme(o.forme, `${f}.forme`);
    if (!forme) throw new InputError(`${f}.forme`, "a scanned room is a polygon");
    return { nom: text(o.nom, `${f}.nom`, 40) || "Pièce", usage: o.usage === undefined ? "autre" : oneOf(o.usage, `${f}.usage`, USAGES), forme, surface: area(forme) };
  });
  if (!rooms.length) throw new InputError("scan.rooms", "the scan holds no room");
  const room = (v: unknown, f: string) => int(v, f, 0, rooms.length - 1);
  const opening = (v: unknown, i: number, what: string) => {
    const o = asObject(v, `scan.${what}[${i}]`), f = `scan.${what}[${i}]`;
    return { room: room(o.room, `${f}.room`), arete: int(o.arete, `${f}.arete`, 0, MAX_VERTICES - 1), pos: windowParsers.pos(o.pos, `${f}.pos`), largeur: windowParsers.largeur(o.largeur, `${f}.largeur`) };
  };
  const windows = list(s.windows ?? [], "scan.windows", SCAN_MAX_ITEMS).map((v, i) => opening(v, i, "windows"));
  const doors = list(s.doors ?? [], "scan.doors", SCAN_MAX_ITEMS).map((v, i) => ({
    ...opening(v, i, "doors"),
    kind: oneOf(asObject(v).kind ?? "porte", `scan.doors[${i}].kind`, ["porte", "ouverture"] as const),
  }));
  const furniture = list(s.furniture ?? [], "scan.furniture", SCAN_MAX_ITEMS).map((v, i) => {
    const o = asObject(v, `scan.furniture[${i}]`), f = `scan.furniture[${i}]`;
    return {
      room: room(o.room, `${f}.room`), nom: text(o.nom, `${f}.nom`, 40) || "Meuble", categorie: text(o.categorie, `${f}.categorie`, 30) ?? "",
      x: num(o.x, `${f}.x`, -PLAN_LIMIT, PLAN_LIMIT), y: num(o.y, `${f}.y`, -PLAN_LIMIT, PLAN_LIMIT),
      w: num(o.w, `${f}.w`, 0.05, 20), d: num(o.d, `${f}.d`, 0.05, 20), h: num(o.h ?? 0, `${f}.h`, 0, 6), angle: num(o.angle ?? 0, `${f}.angle`, 0, 360),
    };
  });
  return { mode, scan: { source: text(s.source, "scan.source", 30) ?? "", rooms, windows, doors, furniture } };
}

// --- sensors (wi-maison-sensors) ---

export interface SensorFields {
  /** the Zigbee2MQTT friendly name: its topic zigbee2mqtt/<source> */
  source: string;
  nom: string;
  roomId: string | null;
  zoneId: string | null;
}

const sensorRef = orNull((v, f) => text(v, f, 64, { required: true })!);

export function parseNewSensor(body: unknown): SensorFields {
  const b = asObject(body);
  if (!isDeviceName(b.source)) throw new InputError("source", "source must be a Zigbee2MQTT device's name: one topic level, 80 characters at most");
  return {
    source: b.source,
    nom: text(b.nom, "nom", 60) || b.source,
    roomId: b.roomId === undefined ? null : sensorRef(b.roomId, "roomId"),
    zoneId: b.zoneId === undefined ? null : sensorRef(b.zoneId, "zoneId"),
  };
}

export function parseSensorPatch(body: unknown): Partial<Omit<SensorFields, "source">> {
  const b = nonEmpty(asObject(body));
  if (b.source !== undefined) throw new InputError("source", "a sensor's Zigbee2MQTT name does not change: delete it and add it again");
  return pick<Omit<SensorFields, "source">>(b, { nom: (v, f) => text(v, f, 60, { required: true })!, roomId: sensorRef, zoneId: sensorRef });
}
