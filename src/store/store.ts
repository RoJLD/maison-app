// Maison's store (SPEC §4): every read and write takes the household it acts in, so a user never reaches another
// household's rows. The plan's rules are the shared core's (src/core): the API applies them as the page does.
import { markDone, tasksOf } from "../core/care.js";
import { addDays, DEFAULT_TIME_ZONE, todayIn } from "../core/days.js";
import type { Item, ItemFile } from "../core/inventory.js";
import { inRoom, isPolygon, moveRoom, remapWindows, resize, roomAt, samplePlan, TEMPLATES, walls, withForme } from "../core/plan.js";
import type { Pt } from "../core/polygon.js";
import type { Device, Door, Furniture, Home as CoreHome, Obstacles, Plan, Reading, Room, Task, Window, Zone } from "../core/types.js";
import {
  GUIDE_FIELDS,
  InputError,
  parseForme,
  parseObstacles,
  type Absence,
  type DeviceFields,
  type Guide,
  type HomePatch,
  type ItemFields,
  type NewReading,
  type PointFields,
  type RoomFields,
  type SettingsPatch,
  type TaskFields,
  type WindowFields,
} from "../api/input.ts";
import type { SqlDb, SqlValue, Statement } from "@hub/web-kit/store";
import { type BlobStore, memoryBlobs } from "./blobs.ts";
import { Checklists, checklistSeed } from "./checklist.ts";
import { Comfort } from "./comfort.ts";
import { Rules } from "./rules.ts";
import { Scans } from "./scan.ts";
import { Outside } from "./outside.ts";
import { Sensors } from "./sensors.ts";

export type { ChecklistLine } from "./checklist.ts";

export interface EdlPhoto {
  id: string;
  roomId: string;
  date: string;
  phase: "entree" | "sortie";
  mime: string;
  bytes: number;
  width: number;
  height: number;
  note: string;
}

export interface NewEdl {
  roomId: string;
  date: string;
  phase: "entree" | "sortie";
  mime: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  note: string;
}


export interface NewItemFile {
  kind: ItemFile["kind"];
  nom: string;
  mime: "application/pdf" | "image/jpeg" | "image/png" | "image/webp";
}

export interface Household {
  id: string;
  name: string;
  timeZone: string;
  role: "owner" | "member";
  reminderTime: string;
}

export interface Home extends CoreHome {
  id: string;
  nom: string;
  longitude: number | null;
  /** The household's time zone, which reads the clock's solar time (SPEC §3.1). */
  timeZone: string;
  hauteur: number;
  sample: boolean;
}

export interface Feeling {
  id: string;
  roomId: string;
  date: string;
  texte: string;
}

/** A device that receives the reminder, as the page lists it (never its keys). */
export interface PushDevice {
  id: string;
  deviceLabel: string | null;
  createdAt: string;
  lastSentAt: string | null;
}

export interface NewPush {
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel: string | null;
}

export interface PushRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface Settings {
  householdName: string;
  timeZone: string;
  reminderTime: string;
}

/** The latitude a new home starts from (Paris), until its owner sets theirs (SPEC §1, « prise en main »). */
export const DEFAULT_LATITUDE = 48.85;

interface HomeRow {
  id: string;
  nom: string;
  latitude: number;
  longitude: number | null;
  nord: number;
  hauteur: number;
  sample: number;
}

/** A window's obstacles as the column keeps them: JSON of the known keys only, or null (ADR « window obstacles »). */
export function obstaclesText(o: Obstacles | null | undefined): string | null {
  return o ? JSON.stringify(o) : null;
}

/** The column read back: a value that no longer parses or checks is read as no obstacle, never a failed plan. */
export function readObstacles(t: string | null): Obstacles | null {
  if (!t) return null;
  try {
    return parseObstacles(JSON.parse(t));
  } catch {
    return null;
  }
}

/** A room's polygon as the column keeps it (ADR « polygon rooms »): JSON [[x, y], ...], or null for a rectangle. */
export function formeText(f: Pt[] | null | undefined): string | null {
  return f && f.length >= 3 ? JSON.stringify(f) : null;
}

/** The column read back: a polygon that no longer parses or checks is read as the rectangle of its bounding box. */
export function readForme(t: string | null): Pt[] | null {
  if (!t) return null;
  try {
    return parseForme(JSON.parse(t));
  } catch {
    return null;
  }
}

const toHome = (r: HomeRow, timeZone: string): Home => ({
  id: r.id,
  nom: r.nom,
  latitude: r.latitude,
  longitude: r.longitude,
  timeZone,
  nord: r.nord,
  hauteur: r.hauteur,
  sample: r.sample === 1,
});

const EMPTY_GUIDE: Guide = { wifi: "", chauffage: "", poubelles: "", plantes: "", urgences: "", divers: "" };

/** Refused: the row is not the caller's, or a place lies outside every room. */
export class NotFound extends Error {}

export class Store {
  constructor(
    private readonly db: SqlDb,
    private readonly now: () => Date = () => new Date(),
    private readonly newId: () => string = () => crypto.randomUUID(),
    /** Where the move-in photos live (files on Node); memory unless given. */
    private readonly blobs: BlobStore = memoryBlobs(),
  ) {}

  /** The photo files of the rooms a statement is about to delete, to remove after it. */
  private async blobKeys(where: string, params: SqlValue[]): Promise<string[]> {
    return (await this.db.all<{ blob_key: string }>(`SELECT blob_key FROM edl_photos WHERE room_id IN (SELECT id FROM rooms WHERE ${where})`, params)).map((r) => r.blob_key);
  }

  /** Removes photo files whose rows are gone (a file that fails to go stays, harmless, never a broken row). */
  private async dropBlobs(keys: string[]): Promise<void> {
    for (const k of keys) await this.blobs.delete(k).catch(() => {});
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private _rules: Rules | null = null;
  private _checklists: Checklists | null = null;
  /** The scenes and automations (src/store/rules.ts). */
  get rules(): Rules {
    return (this._rules ??= new Rules(this, this.db, this.newId));
  }
  /** The seasonal check-lists (src/store/checklist.ts). */
  get checklists(): Checklists {
    return (this._checklists ??= new Checklists(this, this.db, this.newId));
  }
  private _scans: Scans | null = null;
  /** A LiDAR scan imported as rooms, windows, doors and furniture (src/store/scan.ts). */
  private _sensors: Sensors | null = null;
  /** The sensors and their readings (src/store/sensors.ts). */
  get sensors(): Sensors {
    return (this._sensors ??= new Sensors(this, this.db, this.newId));
  }
  get scans(): Scans {
    return (this._scans ??= new Scans(this, this.db, this.newId));
  }
  private _comfort: Comfort | null = null;
  /** The last days' readings, for the alerts and the comfort score (src/store/comfort.ts). */
  get comfort(): Comfort {
    return (this._comfort ??= new Comfort(this, this.db));
  }
  private _outside: Outside | null = null;
  /** The weather's setting and the phones' presence (src/store/outside.ts). */
  get outside(): Outside {
    return (this._outside ??= new Outside(this, this.db, this.newId));
  }

  /** Whether the plan is started: a zone, a window or an appliance, or a room with move-in photos (a template or a scan then never replaces it). */
  async planStarted(h: Household): Promise<boolean> {
    const home = await this.home(h), plan = await this.plan(h);
    return Boolean(plan.zones.length || plan.windows.length || plan.devices.length || (await this.blobKeys("home_id = ?", [home.id])).length);
  }

  /** The store's clock (the tests' fixed one), for the jobs that read the household's local time. */
  instant(): Date {
    return this.now();
  }

  /** The household's today (its time zone's calendar day). */
  today(h: Household): string {
    return todayIn(h.timeZone, this.now());
  }

  // --- users and households ---

  async ensureUser(id: string, displayName: string): Promise<void> {
    await this.db.run("INSERT OR IGNORE INTO users (id, display_name, created_at) VALUES (?, ?, ?)", [id, displayName, this.iso()]);
  }

  async displayName(userId: string): Promise<string | null> {
    return (await this.db.first<{ display_name: string }>("SELECT display_name FROM users WHERE id = ?", [userId]))?.display_name ?? null;
  }

  async householdOf(userId: string): Promise<Household | null> {
    const r = await this.db.first<{ id: string; name: string; time_zone: string; role: Household["role"]; reminder_time: string }>(
      `SELECT h.id, h.name, h.time_zone, m.role, m.reminder_time FROM members m JOIN households h ON h.id = m.household_id
       WHERE m.user_id = ? ORDER BY m.created_at LIMIT 1`,
      [userId],
    );
    return r ? { id: r.id, name: r.name, timeZone: r.time_zone, role: r.role, reminderTime: r.reminder_time } : null;
  }

  /**
   * The user's household, made on first use with its home (the sample flat unless `samples` is false). With
   * `adoptFrom` (the network profile: the PC's local user), a user without a household takes that user's household
   * instead, once: the plan, care, readings and photos noted on the PC before sign-in go to the first account.
   */
  async householdFor(userId: string, { samples = true, adoptFrom }: { samples?: boolean; adoptFrom?: string } = {}): Promise<Household> {
    const found = await this.householdOf(userId);
    if (found) return found;
    if (adoptFrom && adoptFrom !== userId && (await this.adoptHousehold(adoptFrom, userId))) return (await this.householdOf(userId))!;
    const id = this.newId(), homeId = this.newId(), at = this.iso();
    const name = `Foyer de ${(await this.displayName(userId)) ?? "moi"}`;
    await this.db.batch([
      { sql: "INSERT INTO households (id, name, time_zone, created_at) VALUES (?, ?, ?, ?)", params: [id, name, DEFAULT_TIME_ZONE, at] },
      { sql: "INSERT INTO members (household_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)", params: [id, userId, at] },
      {
        sql: "INSERT INTO homes (id, household_id, nom, latitude, nord, sample, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        params: [homeId, id, "Mon appart", DEFAULT_LATITUDE, samples ? 15 : 0, samples ? 1 : 0, at, at],
      },
      ...checklistSeed(this.newId, homeId),
    ]);
    const h = (await this.householdOf(userId))!;
    if (samples) await this.seedSample(h, homeId);
    return h;
  }

  /**
   * The install's household, for another app's read token: v1 holds one per install (the local user's on the PC, the
   * first account's in the network profile), so the oldest household with an owner; null before any.
   */
  async installHousehold(): Promise<Household | null> {
    const r = await this.db.first<{ id: string; name: string; time_zone: string; role: Household["role"]; reminder_time: string }>(
      `SELECT h.id, h.name, h.time_zone, m.role, m.reminder_time FROM households h JOIN members m ON m.household_id = h.id
       WHERE m.role = 'owner' ORDER BY h.created_at, h.rowid LIMIT 1`,
    );
    return r ? { id: r.id, name: r.name, timeZone: r.time_zone, role: r.role, reminderTime: r.reminder_time } : null;
  }

  /**
   * Moves `from`'s household to `to` (its owner from now on, with `from`'s reminder time), and what `from` noted in it
   * (« Fait », readings, feelings, photos) to `to`; false when `from` has none.
   */
  async adoptHousehold(from: string, to: string): Promise<boolean> {
    const h = await this.householdOf(from);
    if (!h) return false;
    const inHome = "IN (SELECT r.id FROM rooms r JOIN homes o ON o.id = r.home_id WHERE o.household_id = ?)";
    await this.db.batch([
      { sql: "INSERT INTO members (household_id, user_id, role, reminder_time, created_at) VALUES (?, ?, 'owner', ?, ?)", params: [h.id, to, h.reminderTime, this.iso()] },
      { sql: "DELETE FROM members WHERE household_id = ? AND user_id = ?", params: [h.id, from] },
      // the PC's local subscriptions end with the local profile: their page's origin is no longer the app's
      { sql: "DELETE FROM push_subscriptions WHERE user_id = ?", params: [from] },
      { sql: `UPDATE readings SET user_id = ? WHERE user_id = ? AND room_id ${inHome}`, params: [to, from, h.id] },
      { sql: `UPDATE feelings SET user_id = ? WHERE user_id = ? AND room_id ${inHome}`, params: [to, from, h.id] },
      { sql: `UPDATE edl_photos SET user_id = ? WHERE user_id = ? AND room_id ${inHome}`, params: [to, from, h.id] },
      {
        sql: `UPDATE task_done SET user_id = ? WHERE user_id = ? AND task_id IN (SELECT t.id FROM tasks t JOIN devices d ON d.id = t.device_id WHERE d.room_id ${inHome})`,
        params: [to, from, h.id],
      },
    ]);
    return true;
  }

  private async seedSample(h: Household, homeId: string): Promise<void> {
    const p = samplePlan(this.newId, this.today(h), addDays, tasksOf);
    await this.db.batch(this.planStatements(homeId, p));
    await this.db.run("INSERT INTO guides (home_id, wifi, chauffage, poubelles, plantes) VALUES (?, ?, ?, ?, ?)", [
      homeId,
      "Réseau MonAppart, mot de passe sur l’étiquette de la box",
      "Thermostat dans l’entrée, 19 °C le jour",
      "Local au rez-de-chaussée ; jaune le mardi",
      "Voir l’app Plantes : tournée du jour",
    ]);
  }

  private planStatements(homeId: string, p: Plan): Statement[] {
    const s: Statement[] = [];
    p.rooms.forEach((r, i) => s.push({ sql: "INSERT INTO rooms (id, home_id, nom, usage, x, y, w, h, forme, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", params: [r.id, homeId, r.nom, r.usage, r.x, r.y, r.w, r.h, formeText(r.forme), i] }));
    for (const z of p.zones) s.push({ sql: "INSERT INTO zones (id, room_id, nom, x, y) VALUES (?, ?, ?, ?, ?)", params: [z.id, z.roomId, z.nom, z.x, z.y] });
    for (const w of p.windows) s.push({ sql: "INSERT INTO windows (id, room_id, mur, pos, largeur, obstacles, arete) VALUES (?, ?, ?, ?, ?, ?, ?)", params: [w.id, w.roomId, w.mur, w.pos, w.largeur, obstaclesText(w.obstacles), w.arete ?? null] });
    for (const d of p.devices) {
      s.push({ sql: "INSERT INTO devices (id, room_id, type, nom, x, y) VALUES (?, ?, ?, ?, ?, ?)", params: [d.id, d.roomId, d.type, d.nom, d.x, d.y] });
      d.taches.forEach((t, i) => s.push({ sql: "INSERT INTO tasks (id, device_id, t, jours, dernier, ord) VALUES (?, ?, ?, ?, ?, ?)", params: [t.id, d.id, t.t, t.jours, t.dernier, i] }));
    }
    return s;
  }

  // --- the home ---

  async home(h: Household): Promise<Home> {
    const r = await this.db.first<HomeRow>("SELECT * FROM homes WHERE household_id = ? ORDER BY created_at LIMIT 1", [h.id]);
    if (!r) throw new NotFound("no home");
    return toHome(r, h.timeZone);
  }

  async updateHome(h: Household, p: Partial<HomePatch>): Promise<Home> {
    const home = await this.home(h);
    const cols = Object.keys(p) as (keyof HomePatch)[];
    await this.db.run(
      `UPDATE homes SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
      [...cols.map((c) => p[c] as SqlValue), this.iso(), home.id],
    );
    return this.home(h);
  }

  // --- the plan ---

  async plan(h: Household): Promise<Plan> {
    const home = await this.home(h);
    const roomRows = await this.db.all<Omit<Room, "forme"> & { forme: string | null }>(
      "SELECT id, nom, usage, x, y, w, h, forme FROM rooms WHERE home_id = ? ORDER BY ord, id",
      [home.id],
    );
    const rooms: Room[] = roomRows.map((r) => ({ ...r, forme: readForme(r.forme) }));
    const inHome = "room_id IN (SELECT id FROM rooms WHERE home_id = ?)";
    const zones = await this.db.all<Zone>(`SELECT id, room_id AS roomId, nom, x, y FROM zones WHERE ${inHome} ORDER BY rowid`, [home.id]);
    const rows = await this.db.all<Omit<Window, "obstacles"> & { obstacles: string | null }>(
      `SELECT id, room_id AS roomId, mur, pos, largeur, obstacles, arete FROM windows WHERE ${inHome} ORDER BY rowid`,
      [home.id],
    );
    const windows: Window[] = rows.map((w) => ({ ...w, obstacles: readObstacles(w.obstacles) }));
    const devs = await this.db.all<Omit<Device, "taches"> & { zoneId: string | null }>(
      `SELECT id, room_id AS roomId, zone_id AS zoneId, type, nom, x, y, source_id AS sourceId FROM devices WHERE ${inHome} ORDER BY rowid`,
      [home.id],
    );
    const tasks = await this.db.all<Task & { deviceId: string }>(
      `SELECT id, device_id AS deviceId, t, jours, dernier FROM tasks WHERE device_id IN (SELECT id FROM devices WHERE ${inHome}) ORDER BY ord, rowid`,
      [home.id],
    );
    const devices = devs.map((d) => ({ ...d, taches: tasks.filter((t) => t.deviceId === d.id).map((t) => ({ id: t.id, t: t.t, jours: t.jours, dernier: t.dernier })) }));
    const doors = await this.db.all<Door>(`SELECT id, room_id AS roomId, mur, pos, largeur, arete, kind FROM doors WHERE ${inHome} ORDER BY rowid`, [home.id]);
    const furniture = await this.db.all<Furniture>(`SELECT id, room_id AS roomId, nom, categorie, x, y, w, d, h, angle FROM furniture WHERE ${inHome} ORDER BY rowid`, [home.id]);
    return { rooms, zones, windows, devices, doors, furniture };
  }

  private async own(h: Household, table: "rooms" | "zones" | "windows" | "devices" | "tasks", id: string): Promise<boolean> {
    const via =
      table === "rooms" ? "home_id IN (SELECT id FROM homes WHERE household_id = ?)"
      : table === "tasks" ? "device_id IN (SELECT d.id FROM devices d JOIN rooms r ON r.id = d.room_id JOIN homes o ON o.id = r.home_id WHERE o.household_id = ?)"
      : "room_id IN (SELECT r.id FROM rooms r JOIN homes o ON o.id = r.home_id WHERE o.household_id = ?)";
    return !!(await this.db.first(`SELECT 1 FROM ${table} WHERE id = ? AND ${via}`, [id, h.id]));
  }

  private async mustOwn(h: Household, table: "rooms" | "zones" | "windows" | "devices" | "tasks", id: string): Promise<void> {
    if (!(await this.own(h, table, id))) throw new NotFound(`no such ${table.slice(0, -1)}`);
  }

  /** The room a point falls in, or a refusal naming the field. */
  private async roomFor(h: Household, x: number, y: number): Promise<string> {
    const r = roomAt((await this.plan(h)).rooms, x, y);
    if (!r) throw new InputError("x", "the place must lie inside a room");
    return r.id;
  }

  async createRoom(h: Household, f: RoomFields): Promise<Plan> {
    const home = await this.home(h);
    const ord = (await this.db.first<{ n: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM rooms WHERE home_id = ?", [home.id]))!.n;
    await this.db.run("INSERT INTO rooms (id, home_id, nom, usage, x, y, w, h, forme, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      this.newId(), home.id, f.nom, f.usage, f.x, f.y, f.w, f.h, formeText(f.forme), ord,
    ]);
    return this.plan(h);
  }

  /**
   * A room's change. A move takes its polygon, zones and appliances with it (the core's moveRoom); a resize scales
   * a polygon; a new outline (`forme`, ADR « polygon rooms ») sets the windows on its walls again, and is refused
   * when a zone or an appliance would lie outside it.
   */
  async updateRoom(h: Household, id: string, p: Partial<RoomFields>): Promise<Plan> {
    await this.mustOwn(h, "rooms", id);
    const plan = await this.plan(h);
    const before = plan.rooms.find((r) => r.id === id)!;
    let room: Room = { ...before, nom: p.nom ?? before.nom, usage: p.usage ?? before.usage };
    if (p.forme !== undefined) room = withForme(room, p.forme);
    else if (p.w !== undefined || p.h !== undefined) room = resize(room, p.w ?? room.w, p.h ?? room.h);
    let next: Plan = { ...plan, rooms: plan.rooms.map((r) => (r.id === id ? room : r)) };
    if (p.forme === undefined && (p.x !== undefined || p.y !== undefined)) next = moveRoom(next, id, p.x ?? room.x, p.y ?? room.y);
    room = next.rooms.find((r) => r.id === id)!;
    const mine = <T extends { roomId: string }>(list: T[]) => list.filter((o) => o.roomId === id);
    const ws = mine(plan.windows);
    const windows = p.forme !== undefined ? remapWindows(before, room, ws) : ws;
    if (p.forme !== undefined) {
      const out = [...mine(next.zones), ...mine(next.devices)].find((o) => !inRoom(room, o.x, o.y));
      if (out) throw new InputError("forme", `« ${out.nom} » would lie outside the room: move it first`);
    }
    const s: Statement[] = [
      {
        sql: "UPDATE rooms SET nom = ?, usage = ?, x = ?, y = ?, w = ?, h = ?, forme = ? WHERE id = ?",
        params: [room.nom, room.usage, room.x, room.y, room.w, room.h, formeText(room.forme), id],
      },
    ];
    for (const z of mine(next.zones)) s.push({ sql: "UPDATE zones SET x = ?, y = ? WHERE id = ?", params: [z.x, z.y, z.id] });
    for (const d of mine(next.devices)) s.push({ sql: "UPDATE devices SET x = ?, y = ? WHERE id = ?", params: [d.x, d.y, d.id] });
    for (const w of windows) s.push({ sql: "UPDATE windows SET mur = ?, pos = ?, arete = ? WHERE id = ?", params: [w.mur, w.pos, w.arete ?? null, w.id] });
    await this.db.batch(s);
    return this.plan(h);
  }

  /**
   * A window's wall in its room: a polygon's edge (the first when none is named; refused past the last), whose nearest
   * cardinal goes in mur; a rectangle takes mur and refuses an edge.
   */
  private windowWall(room: Room, mur: Window["mur"], arete: number | null | undefined): { mur: Window["mur"]; arete: number | null } {
    if (!isPolygon(room)) {
      if (arete !== null && arete !== undefined) throw new InputError("arete", "a rectangle room's window names its wall with mur");
      return { mur, arete: null };
    }
    const ws = walls(room), i = arete ?? 0;
    if (i >= ws.length) throw new InputError("arete", `the room has ${ws.length} walls, numbered from 0`);
    return { mur: ws[i]!.mur, arete: i };
  }

  /** Deletes a room with its windows, zones, appliances, tasks, readings and photos (the foreign keys cascade). */
  async deleteRoom(h: Household, id: string): Promise<Plan> {
    await this.mustOwn(h, "rooms", id);
    const keys = await this.blobKeys("id = ?", [id]);
    await this.db.run("DELETE FROM rooms WHERE id = ?", [id]);
    await this.dropBlobs(keys);
    return this.plan(h);
  }

  async createZone(h: Household, f: PointFields): Promise<Plan> {
    const roomId = await this.roomFor(h, f.x, f.y);
    await this.db.run("INSERT INTO zones (id, room_id, nom, x, y) VALUES (?, ?, ?, ?, ?)", [this.newId(), roomId, f.nom, f.x, f.y]);
    return this.plan(h);
  }

  /** A zone's change; moved into another room, it belongs to that room. */
  async updateZone(h: Household, id: string, p: Partial<PointFields>): Promise<Plan> {
    await this.mustOwn(h, "zones", id);
    const z = (await this.plan(h)).zones.find((o) => o.id === id)!;
    const x = p.x ?? z.x, y = p.y ?? z.y;
    const roomId = p.x !== undefined || p.y !== undefined ? await this.roomFor(h, x, y) : z.roomId;
    await this.db.run("UPDATE zones SET nom = ?, x = ?, y = ?, room_id = ? WHERE id = ?", [p.nom ?? z.nom, x, y, roomId, id]);
    return this.plan(h);
  }

  async deleteZone(h: Household, id: string): Promise<Plan> {
    await this.mustOwn(h, "zones", id);
    await this.db.run("DELETE FROM zones WHERE id = ?", [id]);
    return this.plan(h);
  }

  async createWindow(h: Household, f: WindowFields): Promise<Plan> {
    if (!(await this.own(h, "rooms", f.roomId))) throw new InputError("roomId", "no such room");
    const room = (await this.plan(h)).rooms.find((r) => r.id === f.roomId)!;
    const wall = this.windowWall(room, f.mur, f.arete);
    await this.db.run("INSERT INTO windows (id, room_id, mur, pos, largeur, obstacles, arete) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      this.newId(), f.roomId, wall.mur, f.pos, f.largeur, obstaclesText(f.obstacles), wall.arete,
    ]);
    return this.plan(h);
  }

  async updateWindow(h: Household, id: string, p: Partial<Omit<WindowFields, "roomId">>): Promise<Plan> {
    await this.mustOwn(h, "windows", id);
    const plan = await this.plan(h);
    const w = plan.windows.find((o) => o.id === id)!, room = plan.rooms.find((r) => r.id === w.roomId)!;
    const wall = this.windowWall(room, p.mur ?? w.mur, p.arete === undefined ? w.arete : p.arete);
    const next = { ...w, ...p, ...wall };
    await this.db.run("UPDATE windows SET mur = ?, pos = ?, largeur = ?, obstacles = ?, arete = ? WHERE id = ?", [
      next.mur, next.pos, next.largeur, obstaclesText(next.obstacles), next.arete, id,
    ]);
    return this.plan(h);
  }

  async deleteWindow(h: Household, id: string): Promise<Plan> {
    await this.mustOwn(h, "windows", id);
    await this.db.run("DELETE FROM windows WHERE id = ?", [id]);
    return this.plan(h);
  }

  /** A new appliance with its type's default tasks, last done today. */
  async createDevice(h: Household, f: DeviceFields): Promise<Plan> {
    const roomId = await this.roomFor(h, f.x, f.y);
    const id = this.newId(), today = this.today(h);
    await this.db.batch([
      { sql: "INSERT INTO devices (id, room_id, type, nom, x, y) VALUES (?, ?, ?, ?, ?, ?)", params: [id, roomId, f.type, f.nom, f.x, f.y] },
      ...tasksOf(f.type).map(([t, jours], i) => ({ sql: "INSERT INTO tasks (id, device_id, t, jours, dernier, ord) VALUES (?, ?, ?, ?, ?, ?)", params: [this.newId(), id, t, jours, today, i] })),
    ]);
    return this.plan(h);
  }

  /** An appliance's change; its bus address (`sourceId`) is refused when another appliance of the home has it. */
  async updateDevice(h: Household, id: string, p: Partial<DeviceFields & { sourceId: string | null }>): Promise<Plan> {
    await this.mustOwn(h, "devices", id);
    const plan = await this.plan(h), d = plan.devices.find((o) => o.id === id)!;
    const x = p.x ?? d.x, y = p.y ?? d.y;
    const roomId = p.x !== undefined || p.y !== undefined ? await this.roomFor(h, x, y) : d.roomId;
    if (p.sourceId && plan.devices.some((o) => o.id !== id && o.sourceId === p.sourceId)) throw new InputError("sourceId", "another appliance already has this bus address");
    const sourceId = p.sourceId === undefined ? (d.sourceId ?? null) : p.sourceId;
    await this.db.run("UPDATE devices SET nom = ?, type = ?, x = ?, y = ?, room_id = ?, source_id = ? WHERE id = ?", [p.nom ?? d.nom, p.type ?? d.type, x, y, roomId, sourceId, id]);
    return this.plan(h);
  }

  async deleteDevice(h: Household, id: string): Promise<Plan> {
    await this.mustOwn(h, "devices", id);
    await this.db.run("DELETE FROM devices WHERE id = ?", [id]);
    return this.plan(h);
  }

  // --- care ---

  async createTask(h: Household, deviceId: string, f: TaskFields): Promise<Plan> {
    await this.mustOwn(h, "devices", deviceId);
    const ord = (await this.db.first<{ n: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM tasks WHERE device_id = ?", [deviceId]))!.n;
    await this.db.run("INSERT INTO tasks (id, device_id, t, jours, dernier, ord) VALUES (?, ?, ?, ?, ?, ?)", [this.newId(), deviceId, f.t, f.jours, f.dernier, ord]);
    return this.plan(h);
  }

  async updateTask(h: Household, deviceId: string, id: string, p: Partial<TaskFields>): Promise<Plan> {
    await this.mustOwn(h, "tasks", id);
    if (!(await this.db.first("SELECT 1 FROM tasks WHERE id = ? AND device_id = ?", [id, deviceId]))) throw new NotFound("no such task");
    const cols = Object.keys(p) as (keyof TaskFields)[];
    await this.db.run(`UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...cols.map((c) => p[c] as SqlValue), id]);
    return this.plan(h);
  }

  async deleteTask(h: Household, deviceId: string, id: string): Promise<Plan> {
    await this.mustOwn(h, "tasks", id);
    if (!(await this.db.run("DELETE FROM tasks WHERE id = ? AND device_id = ?", [id, deviceId])).changes) throw new NotFound("no such task");
    return this.plan(h);
  }

  /** « Fait »: the task restarts today, and the history keeps the day. */
  async taskDone(h: Household, userId: string, id: string): Promise<{ task: Task; history: string[] }> {
    await this.mustOwn(h, "tasks", id);
    const t = (await this.db.first<Task>("SELECT id, t, jours, dernier FROM tasks WHERE id = ?", [id]))!;
    const { task, done } = markDone(t, this.today(h));
    await this.db.batch([
      { sql: "UPDATE tasks SET dernier = ? WHERE id = ?", params: [task.dernier, id] },
      { sql: "INSERT INTO task_done (id, task_id, date, user_id, recorded_at) VALUES (?, ?, ?, ?, ?)", params: [this.newId(), id, done.date, userId, this.iso()] },
    ]);
    return { task, history: await this.taskHistory(id) };
  }

  /** The days a task was done, the latest first (the caller's tasks only). */
  async history(h: Household, taskId: string): Promise<string[]> {
    await this.mustOwn(h, "tasks", taskId);
    return this.taskHistory(taskId);
  }

  async taskHistory(taskId: string): Promise<string[]> {
    return (await this.db.all<{ date: string }>("SELECT date FROM task_done WHERE task_id = ? ORDER BY date DESC, recorded_at DESC", [taskId])).map((r) => r.date);
  }

  // --- readings and feelings ---

  async readings(h: Household, roomId?: string): Promise<{ readings: Reading[]; feelings: Feeling[] }> {
    const home = await this.home(h);
    const where = "room_id IN (SELECT id FROM rooms WHERE home_id = ?)" + (roomId ? " AND room_id = ?" : "");
    const params: SqlValue[] = roomId ? [home.id, roomId] : [home.id];
    const readings = await this.db.all<Reading>(
      `SELECT room_id AS roomId, zone_id AS zoneId, date, type, valeur, source, recorded_at AS recordedAt FROM readings WHERE ${where} ORDER BY date, recorded_at, rowid`,
      params,
    );
    const feelings = await this.db.all<Feeling>(`SELECT id, room_id AS roomId, date, texte FROM feelings WHERE ${where} ORDER BY date, recorded_at, rowid`, params);
    return { readings, feelings };
  }

  async addReading(h: Household, userId: string, r: NewReading): Promise<{ readings: Reading[]; feelings: Feeling[] }> {
    if (!(await this.own(h, "rooms", r.roomId))) throw new InputError("roomId", "no such room");
    if (r.zoneId !== undefined && !(await this.plan(h)).zones.some((z) => z.id === r.zoneId && z.roomId === r.roomId)) throw new InputError("zoneId", "no such zone in that room");
    const at = this.iso(), s: Statement[] = [], zone = r.zoneId ?? null;
    const ins = (type: string, valeur: number) =>
      s.push({ sql: "INSERT INTO readings (id, room_id, zone_id, date, type, valeur, source, user_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, 'manuel', ?, ?)", params: [this.newId(), r.roomId, zone, r.date, type, valeur, userId, at] });
    if (r.temp !== undefined) ins("temp", r.temp);
    if (r.humidite !== undefined) ins("humidite", r.humidite);
    if (r.lux !== undefined) ins("lux", r.lux);
    if (r.ressenti) s.push({ sql: "INSERT INTO feelings (id, room_id, date, texte, user_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?)", params: [this.newId(), r.roomId, r.date, r.ressenti, userId, at] });
    await this.db.batch(s);
    return this.readings(h, r.roomId);
  }

  // --- the guide and the absence ---

  async guide(h: Household): Promise<Guide> {
    const home = await this.home(h);
    const r = await this.db.first<Guide>(`SELECT ${GUIDE_FIELDS.join(", ")} FROM guides WHERE home_id = ?`, [home.id]);
    return { ...EMPTY_GUIDE, ...(r ?? {}) };
  }

  async putGuide(h: Household, g: Partial<Guide>): Promise<Guide> {
    const home = await this.home(h);
    const next = { ...(await this.guide(h)), ...g };
    await this.db.run(
      `INSERT INTO guides (home_id, ${GUIDE_FIELDS.join(", ")}) VALUES (?, ${GUIDE_FIELDS.map(() => "?").join(", ")})
       ON CONFLICT(home_id) DO UPDATE SET ${GUIDE_FIELDS.map((k) => `${k} = excluded.${k}`).join(", ")}`,
      [home.id, ...GUIDE_FIELDS.map((k) => next[k])],
    );
    return next;
  }

  async absence(h: Household): Promise<Absence> {
    const home = await this.home(h);
    const r = await this.db.first<{ actif: number; debut: string; fin: string | null }>("SELECT actif, debut, fin FROM absences WHERE home_id = ?", [home.id]);
    return r ? { actif: r.actif === 1, debut: r.debut, fin: r.fin } : { actif: false, debut: this.today(h), fin: null };
  }

  async putAbsence(h: Household, a: Absence): Promise<Absence> {
    const home = await this.home(h);
    await this.db.run(
      `INSERT INTO absences (home_id, actif, debut, fin, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(home_id) DO UPDATE SET actif = excluded.actif, debut = excluded.debut, fin = excluded.fin, updated_at = excluded.updated_at`,
      [home.id, a.actif ? 1 : 0, a.debut, a.fin, this.iso()],
    );
    return this.absence(h);
  }

  /**
   * The 10-minute setup: a template's rooms replace the plan's, refused once the plan holds a zone, a window or an
   * appliance (a plan started is never overwritten).
   */
  async applyTemplate(h: Household, key: keyof typeof TEMPLATES): Promise<Plan> {
    const home = await this.home(h), plan = await this.plan(h);
    if (plan.zones.length || plan.windows.length || plan.devices.length) {
      throw new InputError("gabarit", "the plan is already started: a template only replaces a plan without zones, windows or appliances");
    }
    if ((await this.blobKeys("home_id = ?", [home.id])).length) {
      throw new InputError("gabarit", "the plan is already started: its rooms hold move-in photos");
    }
    await this.db.batch([
      { sql: "DELETE FROM rooms WHERE home_id = ?", params: [home.id] },
      ...TEMPLATES[key].rooms.map((r, i) => ({
        sql: "INSERT INTO rooms (id, home_id, nom, usage, x, y, w, h, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params: [this.newId(), home.id, r.nom, r.usage, r.x, r.y, r.w, r.h, i] as SqlValue[],
      })),
      { sql: "UPDATE homes SET sample = 0, updated_at = ? WHERE id = ?", params: [this.iso(), home.id] },
    ]);
    return this.plan(h);
  }

  // --- samples, settings, export, erasure ---

  /** « Partir d'un plan vide »: the plan is cleared to one living room, the guide emptied, the home no longer a sample. */
  async clearSample(h: Household): Promise<Plan> {
    const home = await this.home(h);
    const keys = await this.blobKeys("home_id = ?", [home.id]);
    await this.db.batch([
      { sql: "DELETE FROM rooms WHERE home_id = ?", params: [home.id] },
      { sql: "DELETE FROM guides WHERE home_id = ?", params: [home.id] },
      { sql: "INSERT INTO rooms (id, home_id, nom, usage, x, y, w, h, ord) VALUES (?, ?, 'Salon', 'salon', 0, 0, 4, 4, 0)", params: [this.newId(), home.id] },
      { sql: "UPDATE homes SET sample = 0, nom = 'Mon appart', updated_at = ? WHERE id = ?", params: [this.iso(), home.id] },
    ]);
    await this.dropBlobs(keys);
    return this.plan(h);
  }

  // --- the move-in record ---

  async edl(h: Household): Promise<EdlPhoto[]> {
    const home = await this.home(h);
    return this.db.all<EdlPhoto>(
      `SELECT id, room_id AS roomId, date, phase, mime, bytes, width, height, note FROM edl_photos
       WHERE room_id IN (SELECT id FROM rooms WHERE home_id = ?) ORDER BY date, recorded_at, rowid`,
      [home.id],
    );
  }

  /** A photo of a room: its file first, then its row (a failed row removes the file). */
  async addEdl(h: Household, userId: string, p: NewEdl, bytes: Uint8Array): Promise<EdlPhoto[]> {
    if (!(await this.own(h, "rooms", p.roomId))) throw new InputError("room", "no such room");
    const id = this.newId(), key = `edl-${id}`;
    await this.blobs.put(key, bytes);
    try {
      await this.db.run(
        "INSERT INTO edl_photos (id, room_id, date, phase, blob_key, mime, bytes, width, height, note, user_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [id, p.roomId, p.date, p.phase, key, p.mime, bytes.length, p.width, p.height, p.note, userId, this.iso()],
      );
    } catch (e) {
      await this.dropBlobs([key]);
      throw e;
    }
    return this.edl(h);
  }

  private async edlRow(h: Household, id: string): Promise<{ blob_key: string; mime: string } | null> {
    return this.db.first<{ blob_key: string; mime: string }>(
      "SELECT e.blob_key, e.mime FROM edl_photos e JOIN rooms r ON r.id = e.room_id JOIN homes o ON o.id = r.home_id WHERE e.id = ? AND o.household_id = ?",
      [id, h.id],
    );
  }

  async patchEdl(h: Household, id: string, p: { note?: string; phase?: "entree" | "sortie" }): Promise<EdlPhoto[]> {
    if (!(await this.edlRow(h, id))) throw new NotFound("no such photo");
    const cols = (Object.keys(p) as (keyof typeof p)[]).filter((k) => p[k] !== undefined);
    await this.db.run(`UPDATE edl_photos SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...cols.map((c) => p[c] as SqlValue), id]);
    return this.edl(h);
  }

  async deleteEdl(h: Household, id: string): Promise<EdlPhoto[]> {
    const row = await this.edlRow(h, id);
    if (!row) throw new NotFound("no such photo");
    await this.db.run("DELETE FROM edl_photos WHERE id = ?", [id]);
    await this.dropBlobs([row.blob_key]);
    return this.edl(h);
  }

  /** The photo's bytes and type, or null when it is not the caller's or its file is gone. */
  async edlPhoto(h: Household, id: string): Promise<{ mime: string; bytes: Uint8Array } | null> {
    const row = await this.edlRow(h, id);
    if (!row) return null;
    const bytes = await this.blobs.get(row.blob_key);
    return bytes ? { mime: row.mime, bytes } : null;
  }

  // --- the inventory (SPEC §2 #15, §3.12) ---

  /** The home's objects, by name, each with its files; an object in a zone is in that zone's room. */
  async inventory(h: Household): Promise<Item[]> {
    const home = await this.home(h);
    const rows = await this.db.all<Omit<Item, "fichiers">>(
      `SELECT i.id, i.nom, i.categorie, COALESCE(z.room_id, i.room_id) AS roomId, i.zone_id AS zoneId, i.rangement, i.quantite,
         i.valeur, i.achat, i.garantie, i.marque, i.note
       FROM inventory_items i LEFT JOIN zones z ON z.id = i.zone_id WHERE i.home_id = ? ORDER BY i.nom COLLATE NOCASE, i.rowid`,
      [home.id],
    );
    const files = await this.db.all<ItemFile & { itemId: string }>(
      `SELECT f.id, f.item_id AS itemId, f.kind, f.nom, f.mime, f.bytes, substr(f.recorded_at, 1, 10) AS date FROM inventory_files f
       JOIN inventory_items i ON i.id = f.item_id WHERE i.home_id = ? ORDER BY f.recorded_at, f.rowid`,
      [home.id],
    );
    return rows.map((r) => ({ ...r, fichiers: files.filter((f) => f.itemId === r.id).map((f) => ({ id: f.id, kind: f.kind, nom: f.nom, mime: f.mime, bytes: f.bytes, date: f.date })) }));
  }

  /**
   * The place an object is kept, checked: a room and a zone of this household, the zone in that room. A zone alone
   * gives its room; a room alone keeps no zone.
   */
  private async itemPlace(h: Household, roomId: string | null, zoneId: string | null): Promise<{ roomId: string | null; zoneId: string | null }> {
    if (zoneId !== null) {
      if (!(await this.own(h, "zones", zoneId))) throw new InputError("zoneId", "no such zone");
      const z = (await this.db.first<{ room_id: string }>("SELECT room_id FROM zones WHERE id = ?", [zoneId]))!;
      if (roomId !== null && roomId !== z.room_id) throw new InputError("zoneId", "the zone is not in that room");
      return { roomId: z.room_id, zoneId };
    }
    if (roomId !== null && !(await this.own(h, "rooms", roomId))) throw new InputError("roomId", "no such room");
    return { roomId, zoneId: null };
  }

  private async mustOwnItem(h: Household, id: string): Promise<void> {
    if (!(await this.db.first("SELECT 1 FROM inventory_items WHERE id = ? AND home_id IN (SELECT id FROM homes WHERE household_id = ?)", [id, h.id]))) {
      throw new NotFound("no such object");
    }
  }

  async createItem(h: Household, f: ItemFields): Promise<Item[]> {
    const home = await this.home(h), place = await this.itemPlace(h, f.roomId, f.zoneId), at = this.iso();
    await this.db.run(
      `INSERT INTO inventory_items (id, home_id, nom, categorie, room_id, zone_id, rangement, quantite, valeur, achat, garantie, marque, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [this.newId(), home.id, f.nom, f.categorie, place.roomId, place.zoneId, f.rangement, f.quantite, f.valeur, f.achat, f.garantie, f.marque, f.note, at, at],
    );
    return this.inventory(h);
  }

  /** An object's change; a new zone alone takes the object to its room, a new room alone leaves the zone it was in. */
  async updateItem(h: Household, id: string, p: Partial<ItemFields>): Promise<Item[]> {
    await this.mustOwnItem(h, id);
    const before = (await this.inventory(h)).find((i) => i.id === id)!;
    const next = { ...before, ...p };
    if (p.zoneId && p.roomId === undefined) next.roomId = null;
    if (p.roomId !== undefined && p.zoneId === undefined && p.roomId !== before.roomId) next.zoneId = null;
    const place = await this.itemPlace(h, next.roomId, next.zoneId);
    await this.db.run(
      `UPDATE inventory_items SET nom = ?, categorie = ?, room_id = ?, zone_id = ?, rangement = ?, quantite = ?, valeur = ?, achat = ?,
         garantie = ?, marque = ?, note = ?, updated_at = ? WHERE id = ?`,
      [next.nom, next.categorie, place.roomId, place.zoneId, next.rangement, next.quantite, next.valeur, next.achat, next.garantie, next.marque, next.note, this.iso(), id],
    );
    return this.inventory(h);
  }

  /** Deletes an object with its files. */
  async deleteItem(h: Household, id: string): Promise<Item[]> {
    await this.mustOwnItem(h, id);
    const keys = (await this.db.all<{ blob_key: string }>("SELECT blob_key FROM inventory_files WHERE item_id = ?", [id])).map((r) => r.blob_key);
    await this.db.run("DELETE FROM inventory_items WHERE id = ?", [id]);
    await this.dropBlobs(keys);
    return this.inventory(h);
  }

  /** A file of an object (an invoice, a manual, a photo): its file first, then its row (a failed row removes the file). */
  async addItemFile(h: Household, itemId: string, f: NewItemFile, bytes: Uint8Array): Promise<Item[]> {
    await this.mustOwnItem(h, itemId);
    const id = this.newId(), key = `inv-${id}`;
    await this.blobs.put(key, bytes);
    try {
      await this.db.run("INSERT INTO inventory_files (id, item_id, kind, nom, blob_key, mime, bytes, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        id, itemId, f.kind, f.nom, key, f.mime, bytes.length, this.iso(),
      ]);
    } catch (e) {
      await this.dropBlobs([key]);
      throw e;
    }
    return this.inventory(h);
  }

  private async itemFileRow(h: Household, id: string): Promise<{ blob_key: string; mime: string; nom: string; kind: string } | null> {
    return this.db.first(
      `SELECT f.blob_key, f.mime, f.nom, f.kind FROM inventory_files f JOIN inventory_items i ON i.id = f.item_id JOIN homes o ON o.id = i.home_id
       WHERE f.id = ? AND o.household_id = ?`,
      [id, h.id],
    );
  }

  /** A file's bytes, type and name, or null when it is not the caller's or its file is gone. */
  async itemFile(h: Household, id: string): Promise<{ mime: string; nom: string; kind: string; bytes: Uint8Array } | null> {
    const row = await this.itemFileRow(h, id);
    if (!row) return null;
    const bytes = await this.blobs.get(row.blob_key);
    return bytes ? { mime: row.mime, nom: row.nom, kind: row.kind, bytes } : null;
  }

  async deleteItemFile(h: Household, id: string): Promise<Item[]> {
    const row = await this.itemFileRow(h, id);
    if (!row) throw new NotFound("no such file");
    await this.db.run("DELETE FROM inventory_files WHERE id = ?", [id]);
    await this.dropBlobs([row.blob_key]);
    return this.inventory(h);
  }

  // --- the daily reminder: each device's push subscription (SPEC §5.6) ---

  /** The user's devices that receive the reminder, without their keys. */
  async pushDevices(userId: string): Promise<PushDevice[]> {
    return this.db.all<PushDevice>(
      "SELECT id, device_label AS deviceLabel, created_at AS createdAt, last_sent_at AS lastSentAt FROM push_subscriptions WHERE user_id = ? ORDER BY created_at",
      [userId],
    );
  }

  /** A device's subscription; one already known (the same endpoint) is taken over, keys and owner renewed. */
  async addPush(userId: string, s: NewPush): Promise<PushDevice[]> {
    await this.db.run(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, device_label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
         device_label = excluded.device_label, created_at = excluded.created_at, last_sent_at = NULL`,
      [this.newId(), userId, s.endpoint, s.p256dh, s.auth, s.deviceLabel, this.iso()],
    );
    return this.pushDevices(userId);
  }

  /** The device stops receiving the reminder (its endpoint, the caller's only). */
  async removePush(userId: string, endpoint: string): Promise<PushDevice[]> {
    await this.db.run("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?", [userId, endpoint]);
    return this.pushDevices(userId);
  }

  /** The user's subscriptions with their keys, for sending. */
  async pushTargets(userId: string): Promise<PushRow[]> {
    return this.db.all<PushRow>("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY created_at", [userId]);
  }

  /** A push service's answer for one subscription: sent (its date kept), or gone (404, 410: the row removed). */
  async pushResult(id: string, gone: boolean): Promise<void> {
    if (gone) await this.db.run("DELETE FROM push_subscriptions WHERE id = ?", [id]);
    else await this.db.run("UPDATE push_subscriptions SET last_sent_at = ? WHERE id = ?", [this.iso(), id]);
  }

  /** Every member with at least one device subscribed: their household, hour and the day last handled. */
  async reminderMembers(): Promise<{ userId: string; household: Household; lastReminded: string | null }[]> {
    const rows = await this.db.all<{ user_id: string; id: string; name: string; time_zone: string; role: Household["role"]; reminder_time: string; last_reminded: string | null }>(
      `SELECT m.user_id, h.id, h.name, h.time_zone, m.role, m.reminder_time, m.last_reminded FROM members m JOIN households h ON h.id = m.household_id
       WHERE EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.user_id = m.user_id) ORDER BY h.created_at, m.created_at`,
    );
    return rows.map((r) => ({
      userId: r.user_id,
      household: { id: r.id, name: r.name, timeZone: r.time_zone, role: r.role, reminderTime: r.reminder_time },
      lastReminded: r.last_reminded,
    }));
  }

  /** The member's reminder of `day` is handled: sent, or nothing to say. */
  async reminded(h: Household, userId: string, day: string): Promise<void> {
    await this.db.run("UPDATE members SET last_reminded = ? WHERE household_id = ? AND user_id = ?", [day, h.id, userId]);
  }

  async settings(h: Household): Promise<Settings> {
    return { householdName: h.name, timeZone: h.timeZone, reminderTime: h.reminderTime };
  }

  async updateSettings(h: Household, userId: string, p: SettingsPatch): Promise<Settings> {
    const s: Statement[] = [];
    if (p.reminderTime !== undefined) s.push({ sql: "UPDATE members SET reminder_time = ? WHERE household_id = ? AND user_id = ?", params: [p.reminderTime, h.id, userId] });
    if (p.timeZone !== undefined) s.push({ sql: "UPDATE households SET time_zone = ? WHERE id = ?", params: [p.timeZone, h.id] });
    if (p.householdName !== undefined) s.push({ sql: "UPDATE households SET name = ? WHERE id = ?", params: [p.householdName, h.id] });
    await this.db.batch(s);
    return this.settings((await this.householdOf(userId))!);
  }

  async exportData(h: Household): Promise<Record<string, unknown>> {
    const home = await this.home(h);
    const { readings, feelings } = await this.readings(h);
    const done = await this.db.all(
      `SELECT task_id AS taskId, date FROM task_done WHERE task_id IN (SELECT t.id FROM tasks t JOIN devices d ON d.id = t.device_id JOIN rooms r ON r.id = d.room_id WHERE r.home_id = ?) ORDER BY date`,
      [home.id],
    );
    // the move-in photos' rows; their files stay on the host (the export is a JSON document)
    // the inventory's file rows likewise, without their bytes
    return {
      home, plan: await this.plan(h), taskDone: done, readings, feelings, edl: await this.edl(h), guide: await this.guide(h), absence: await this.absence(h),
      inventory: await this.inventory(h), checklist: await this.checklists.list(h), scenes: await this.rules.scenes(h), automations: await this.rules.automations(h),
      meteo: await this.outside.weatherOn(h), phones: await this.outside.phones(h),
    };
  }

  /** The user, and the households they alone belong to (homes and everything in them cascade, photo files too). */
  async deleteUser(userId: string): Promise<void> {
    const homes =
      "home_id IN (SELECT id FROM homes WHERE household_id IN (SELECT household_id FROM members WHERE user_id = ?) AND household_id NOT IN (SELECT household_id FROM members WHERE user_id <> ?))";
    const keys = [
      ...(await this.blobKeys(homes, [userId, userId])),
      ...(await this.db.all<{ blob_key: string }>(`SELECT blob_key FROM inventory_files WHERE item_id IN (SELECT id FROM inventory_items WHERE ${homes})`, [userId, userId])).map((r) => r.blob_key),
    ];
    await this.db.batch([
      {
        sql: "DELETE FROM households WHERE id IN (SELECT household_id FROM members WHERE user_id = ?) AND id NOT IN (SELECT household_id FROM members WHERE user_id <> ?)",
        params: [userId, userId],
      },
      { sql: "DELETE FROM users WHERE id = ?", params: [userId] },
    ]);
    await this.dropBlobs(keys);
  }
}
