// The seasonal check-lists in the store (SPEC §2 #16, §3.13, migration 0006): a part of the Store reached as
// store.checklists. Every read and write takes the household it acts in.
import { DEFAULT_CHECKLIST, doneThisSeason, type Saison } from "../core/seasons.js";
import type { ChecklistFields } from "../api/input.ts";
import type { SqlDb, SqlValue, Statement } from "@hub/web-kit/store";
import { type Household, NotFound, type Store } from "./store.ts";

/** A line of the seasonal check-lists, with whether it counts as done today (SPEC §3.13). */
export interface ChecklistLine {
  id: string;
  saison: Saison;
  texte: string;
  dernier: string | null;
  fait: boolean;
}

/** The default lines of a new home (DEFAULT_CHECKLIST), as statements for its first batch. */
export function checklistSeed(newId: () => string, homeId: string): Statement[] {
  return DEFAULT_CHECKLIST.map(([saison, texte], i) => ({ sql: "INSERT INTO checklist (id, home_id, saison, texte, ord) VALUES (?, ?, ?, ?, ?)", params: [newId(), homeId, saison, texte, i] }));
}

export class Checklists {
  constructor(
    private readonly store: Store,
    private readonly db: SqlDb,
    private readonly newId: () => string,
  ) {}

  /** Every line, in the seasons' order, each saying whether it is done since its season last began. */
  async list(h: Household): Promise<ChecklistLine[]> {
    const home = await this.store.home(h), today = this.store.today(h);
    const rows = await this.db.all<Omit<ChecklistLine, "fait">>(
      `SELECT id, saison, texte, dernier FROM checklist WHERE home_id = ?
       ORDER BY CASE saison WHEN 'printemps' THEN 0 WHEN 'ete' THEN 1 WHEN 'automne' THEN 2 ELSE 3 END, ord, rowid`,
      [home.id],
    );
    return rows.map((r) => ({ ...r, fait: doneThisSeason(r, today) }));
  }

  private async mustOwnLine(h: Household, id: string): Promise<void> {
    if (!(await this.db.first("SELECT 1 FROM checklist WHERE id = ? AND home_id IN (SELECT id FROM homes WHERE household_id = ?)", [id, h.id]))) {
      throw new NotFound("no such line");
    }
  }

  async add(h: Household, f: ChecklistFields): Promise<ChecklistLine[]> {
    const home = await this.store.home(h);
    const ord = (await this.db.first<{ n: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM checklist WHERE home_id = ?", [home.id]))!.n;
    await this.db.run("INSERT INTO checklist (id, home_id, saison, texte, ord) VALUES (?, ?, ?, ?, ?)", [this.newId(), home.id, f.saison, f.texte, ord]);
    return this.list(h);
  }

  async update(h: Household, id: string, p: Partial<ChecklistFields>): Promise<ChecklistLine[]> {
    await this.mustOwnLine(h, id);
    const cols = Object.keys(p) as (keyof ChecklistFields)[];
    await this.db.run(`UPDATE checklist SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...cols.map((c) => p[c] as SqlValue), id]);
    return this.list(h);
  }

  /** « Fait » (today) or undone (no day). */
  async done(h: Household, id: string, done: boolean): Promise<ChecklistLine[]> {
    await this.mustOwnLine(h, id);
    await this.db.run("UPDATE checklist SET dernier = ? WHERE id = ?", [done ? this.store.today(h) : null, id]);
    return this.list(h);
  }

  async remove(h: Household, id: string): Promise<ChecklistLine[]> {
    await this.mustOwnLine(h, id);
    await this.db.run("DELETE FROM checklist WHERE id = ?", [id]);
    return this.list(h);
  }
}
