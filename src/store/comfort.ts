// The readings the comfort rules read (SPEC §3.20, wi-maison-crossed-alerts): a part of the Store reached as
// store.comfort. The alerts, the score and the ideal bedroom need only the last days, not the whole history a sensor
// builds (one reading of each type every 15 minutes at least), so this asks for those days alone.
import { addDays } from "../core/days.js";
import type { Reading } from "../core/types.js";
import type { SqlDb } from "@hub/web-kit/store";
import type { Household, Store } from "./store.ts";

export class Comfort {
  constructor(
    private readonly store: Store,
    private readonly db: SqlDb,
  ) {}

  /** The home's readings dated within the last `days` days (today included) and not after today, oldest first. */
  async recent(h: Household, days: number): Promise<Reading[]> {
    const home = await this.store.home(h), today = this.store.today(h);
    return this.db.all<Reading>(
      `SELECT room_id AS roomId, zone_id AS zoneId, date, type, valeur, source, recorded_at AS recordedAt FROM readings
       WHERE room_id IN (SELECT id FROM rooms WHERE home_id = ?) AND date >= ? AND date <= ? ORDER BY date, recorded_at, rowid`,
      [home.id, addDays(today, -(days - 1)), today],
    );
  }
}
