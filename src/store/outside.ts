// The outside world and presence in the store (SPEC §3.19, §5.9, migration 0010): a part of the Store reached as
// store.outside. Whether the home asks for its weather (off by default), and the household's phones with their
// presence.
import type { Phone } from "../core/outside.js";
import { InputError } from "../api/input.ts";
import type { SqlDb, Statement } from "@hub/web-kit/store";
import { type Household, NotFound, type Store } from "./store.ts";

interface PhoneRow {
  id: string;
  nom: string;
  mac: string;
  present: number;
  seen_at: string | null;
}

const phone = (r: PhoneRow): Phone => ({ id: r.id, nom: r.nom, mac: r.mac, present: r.present === 1, seenAt: r.seen_at });

export class Outside {
  constructor(
    private readonly store: Store,
    private readonly db: SqlDb,
    private readonly newId: () => string,
  ) {}

  /** Whether the home asks Open-Meteo for its weather and pollen. */
  async weatherOn(h: Household): Promise<boolean> {
    const home = await this.store.home(h);
    return (await this.db.first<{ meteo: number }>("SELECT meteo FROM homes WHERE id = ?", [home.id]))?.meteo === 1;
  }

  async setWeather(h: Household, on: boolean): Promise<boolean> {
    const home = await this.store.home(h);
    await this.db.run("UPDATE homes SET meteo = ? WHERE id = ?", [on ? 1 : 0, home.id]);
    return on;
  }

  async phones(h: Household): Promise<Phone[]> {
    const home = await this.store.home(h);
    return (await this.db.all<PhoneRow>("SELECT id, nom, mac, present, seen_at FROM phones WHERE home_id = ? ORDER BY nom COLLATE NOCASE, rowid", [home.id])).map(phone);
  }

  /** A phone followed by its wifi address; the same address twice in a home is refused. */
  async addPhone(h: Household, p: { nom: string; mac: string }): Promise<Phone[]> {
    const home = await this.store.home(h);
    if (await this.db.first("SELECT 1 FROM phones WHERE home_id = ? AND mac = ?", [home.id, p.mac])) throw new InputError("mac", "this address is already followed");
    await this.db.run("INSERT INTO phones (id, home_id, nom, mac) VALUES (?, ?, ?, ?)", [this.newId(), home.id, p.nom, p.mac]);
    return this.phones(h);
  }

  async removePhone(h: Household, id: string): Promise<Phone[]> {
    if (!(await this.phones(h)).some((p) => p.id === id)) throw new NotFound("no such phone");
    await this.db.run("DELETE FROM phones WHERE id = ?", [id]);
    return this.phones(h);
  }

  /** The phones' new presence, as presenceStep decided it. */
  async savePresence(phones: Phone[]): Promise<void> {
    const st: Statement[] = phones.map((p) => ({ sql: "UPDATE phones SET present = ?, seen_at = ? WHERE id = ?", params: [p.present ? 1 : 0, p.seenAt, p.id] }));
    if (st.length) await this.db.batch(st);
  }

  /** The households that follow at least one phone (the presence pass looks at those only). */
  async presenceHouseholds(): Promise<Household[]> {
    const rows = await this.db.all<{ id: string; name: string; time_zone: string; role: Household["role"]; reminder_time: string }>(
      `SELECT h.id, h.name, h.time_zone, m.role, m.reminder_time FROM households h JOIN members m ON m.household_id = h.id AND m.role = 'owner'
       WHERE EXISTS (SELECT 1 FROM homes o JOIN phones p ON p.home_id = o.id WHERE o.household_id = h.id)
       GROUP BY h.id ORDER BY h.created_at`,
    );
    return rows.map((r) => ({ id: r.id, name: r.name, timeZone: r.time_zone, role: r.role, reminderTime: r.reminder_time }));
  }
}
