// The sensors in the store (SPEC §2 #19, §3.16, migration 0008): a part of the Store reached as store.sensors. A sensor
// is a Zigbee2MQTT device placed in a room and a zone; its readings go to the readings table, source « capteur ».
import type { SensorValue } from "../core/sensors.js";
import { InputError, type SensorFields } from "../api/input.ts";
import type { SqlDb, Statement } from "@hub/web-kit/store";
import { type Household, NotFound, type Store } from "./store.ts";

export interface Sensor {
  id: string;
  source: string;
  nom: string;
  roomId: string | null;
  zoneId: string | null;
  lastSeen: string | null;
}

export class Sensors {
  constructor(
    private readonly store: Store,
    private readonly db: SqlDb,
    private readonly newId: () => string,
  ) {}

  async list(h: Household): Promise<Sensor[]> {
    const home = await this.store.home(h);
    return this.db.all<Sensor>(
      `SELECT s.id, s.source, s.nom, COALESCE(z.room_id, s.room_id) AS roomId, s.zone_id AS zoneId, s.last_seen AS lastSeen
       FROM sensors s LEFT JOIN zones z ON z.id = s.zone_id WHERE s.home_id = ? ORDER BY s.nom COLLATE NOCASE, s.rowid`,
      [home.id],
    );
  }

  /** A place checked: a zone gives its room; a room alone keeps no zone. */
  private async place(h: Household, roomId: string | null, zoneId: string | null): Promise<{ roomId: string | null; zoneId: string | null }> {
    const plan = await this.store.plan(h);
    if (zoneId !== null) {
      const z = plan.zones.find((x) => x.id === zoneId);
      if (!z) throw new InputError("zoneId", "no such zone");
      if (roomId !== null && roomId !== z.roomId) throw new InputError("zoneId", "the zone is not in that room");
      return { roomId: z.roomId, zoneId };
    }
    if (roomId !== null && !plan.rooms.some((r) => r.id === roomId)) throw new InputError("roomId", "no such room");
    return { roomId, zoneId: null };
  }

  async create(h: Household, f: SensorFields): Promise<Sensor[]> {
    const home = await this.store.home(h), p = await this.place(h, f.roomId, f.zoneId);
    if (await this.db.first("SELECT 1 FROM sensors WHERE home_id = ? AND source = ?", [home.id, f.source])) throw new InputError("source", "this sensor is already followed");
    await this.db.run("INSERT INTO sensors (id, home_id, source, nom, room_id, zone_id) VALUES (?, ?, ?, ?, ?, ?)", [this.newId(), home.id, f.source, f.nom, p.roomId, p.zoneId]);
    return this.list(h);
  }

  /** A sensor moved (a new zone or room) or renamed; its past readings stay where they were taken. */
  async update(h: Household, id: string, f: Partial<Omit<SensorFields, "source">>): Promise<Sensor[]> {
    const s = (await this.list(h)).find((x) => x.id === id);
    if (!s) throw new NotFound("no such sensor");
    let roomId = f.roomId === undefined ? s.roomId : f.roomId, zoneId = f.zoneId === undefined ? s.zoneId : f.zoneId;
    if (f.zoneId && f.roomId === undefined) roomId = null;
    if (f.roomId !== undefined && f.zoneId === undefined && f.roomId !== s.roomId) zoneId = null;
    const p = await this.place(h, roomId, zoneId);
    await this.db.run("UPDATE sensors SET nom = ?, room_id = ?, zone_id = ? WHERE id = ?", [f.nom ?? s.nom, p.roomId, p.zoneId, id]);
    return this.list(h);
  }

  async remove(h: Household, id: string): Promise<Sensor[]> {
    if (!(await this.list(h)).some((x) => x.id === id)) throw new NotFound("no such sensor");
    await this.db.run("DELETE FROM sensors WHERE id = ?", [id]);
    return this.list(h);
  }

  /** The sensors that follow a Zigbee2MQTT name, in every household (one per install today), with their household. */
  async bySource(source: string): Promise<{ household: Household; sensor: Sensor }[]> {
    const rows = await this.db.all<{ hid: string; name: string; time_zone: string; role: Household["role"]; reminder_time: string; id: string }>(
      `SELECT h.id AS hid, h.name, h.time_zone, m.role, m.reminder_time, s.id FROM sensors s JOIN homes o ON o.id = s.home_id
       JOIN households h ON h.id = o.household_id JOIN members m ON m.household_id = h.id AND m.role = 'owner'
       WHERE s.source = ? GROUP BY s.id`,
      [source],
    );
    const out: { household: Household; sensor: Sensor }[] = [];
    for (const r of rows) {
      const household: Household = { id: r.hid, name: r.name, timeZone: r.time_zone, role: r.role, reminderTime: r.reminder_time };
      const sensor = (await this.list(household)).find((s) => s.id === r.id);
      if (sensor) out.push({ household, sensor });
    }
    return out;
  }

  /** A sensor's message: when it was seen, and the values worth keeping as readings where it stands now. */
  async record(h: Household, sensor: Sensor, values: SensorValue[], when: Date = this.store.instant()): Promise<number> {
    const at = when.toISOString(), day = this.store.today(h);
    const s: Statement[] = [{ sql: "UPDATE sensors SET last_seen = ? WHERE id = ?", params: [at, sensor.id] }];
    if (sensor.roomId) {
      for (const v of values) {
        s.push({
          sql: "INSERT INTO readings (id, room_id, zone_id, date, type, valeur, source, user_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, 'capteur', NULL, ?)",
          params: [this.newId(), sensor.roomId, sensor.zoneId, day, v.type, v.valeur, at],
        });
      }
    }
    await this.db.batch(s);
    return sensor.roomId ? values.length : 0;
  }
}
