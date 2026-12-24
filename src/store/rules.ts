// Scenes and automations in the store (SPEC §4, §3.14, §3.15, migration 0007): a part of the Store reached as
// store.rules, so the store's file stays one module per concern. Every read and write takes the household it acts in.
import type { Scene, SceneAction } from "../core/scenes.js";
import { KINDS, type Automation, type Kind } from "../core/automations.js";
import { InputError, parseAutomationParams, type AutomationFields, type SceneFields } from "../api/input.ts";
import type { SqlDb } from "@hub/web-kit/store";
import { type Household, NotFound, type Store } from "./store.ts";

export class Rules {
  constructor(
    private readonly store: Store,
    private readonly db: SqlDb,
    private readonly newId: () => string,
  ) {}

  // --- scenes (SPEC §2 #17, §3.14) ---

  private sceneOf(r: { id: string; nom: string; actions: string; absence: number | null; heure: string | null; evenement: string | null; last_run: string | null }): Scene {
    let actions: SceneAction[] = [];
    try {
      const a: unknown = JSON.parse(r.actions);
      if (Array.isArray(a)) actions = a as SceneAction[];
    } catch {
      /* a column that no longer parses reads as no action */
    }
    return { id: r.id, nom: r.nom, actions, absence: r.absence === null ? null : r.absence === 1, heure: r.heure, evenement: r.evenement, lastRun: r.last_run };
  }

  async scenes(h: Household): Promise<Scene[]> {
    const home = await this.store.home(h);
    const rows = await this.db.all<Parameters<Rules["sceneOf"]>[0]>("SELECT id, nom, actions, absence, heure, evenement, last_run FROM scenes WHERE home_id = ? ORDER BY ord, rowid", [home.id]);
    return rows.map((r) => this.sceneOf(r));
  }

  async scene(h: Household, id: string): Promise<Scene> {
    const s = (await this.scenes(h)).find((x) => x.id === id);
    if (!s) throw new NotFound("no such scene");
    return s;
  }

  /** Every action's appliance must be the home's. */
  private async checkActions(h: Household, actions: SceneAction[]): Promise<void> {
    const ids = new Set((await this.store.plan(h)).devices.map((d) => d.id));
    actions.forEach((a, i) => { if (!ids.has(a.deviceId)) throw new InputError(`actions[${i}].deviceId`, "no such appliance"); });
  }

  async createScene(h: Household, f: SceneFields): Promise<Scene[]> {
    const home = await this.store.home(h);
    await this.checkActions(h, f.actions);
    const ord = (await this.db.first<{ n: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM scenes WHERE home_id = ?", [home.id]))!.n;
    await this.db.run("INSERT INTO scenes (id, home_id, nom, actions, absence, heure, evenement, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      this.newId(), home.id, f.nom, JSON.stringify(f.actions), f.absence === null ? null : f.absence ? 1 : 0, f.heure, f.evenement, ord,
    ]);
    return this.scenes(h);
  }

  async updateScene(h: Household, id: string, p: Partial<SceneFields>): Promise<Scene[]> {
    const s = { ...(await this.scene(h, id)), ...p };
    if (p.actions) await this.checkActions(h, p.actions);
    await this.db.run("UPDATE scenes SET nom = ?, actions = ?, absence = ?, heure = ?, evenement = ? WHERE id = ?", [
      s.nom, JSON.stringify(s.actions), s.absence === null ? null : s.absence ? 1 : 0, s.heure, s.evenement, id,
    ]);
    return this.scenes(h);
  }

  async deleteScene(h: Household, id: string): Promise<Scene[]> {
    await this.scene(h, id);
    await this.db.run("DELETE FROM scenes WHERE id = ?", [id]);
    return this.scenes(h);
  }

  /** A timed scene ran today. */
  async sceneRan(id: string, day: string): Promise<void> {
    await this.db.run("UPDATE scenes SET last_run = ? WHERE id = ?", [day, id]);
  }

  // --- automations (SPEC §2 #18, §3.15) ---

  async automations(h: Household): Promise<(Automation & { pourquoi: string; maj: string | null })[]> {
    const home = await this.store.home(h);
    const rows = await this.db.all<{ id: string; kind: Kind; deviceId: string | null; zoneId: string | null; roomId: string | null; params: string; actif: number; etat: "on" | "off" | null; pourquoi: string; maj: string | null }>(
      "SELECT id, kind, device_id AS deviceId, zone_id AS zoneId, room_id AS roomId, params, actif, etat, pourquoi, maj FROM automations WHERE home_id = ? ORDER BY rowid",
      [home.id],
    );
    return rows.map((r) => {
      let params: Record<string, number | string> = {};
      try {
        params = parseAutomationParams(r.kind, JSON.parse(r.params));
      } catch {
        /* settings that no longer check read as the kind's defaults */
      }
      return { ...r, params, actif: r.actif === 1 };
    });
  }

  /** An automation's appliance (of its kind's type), zone and room, checked as the home's. */
  private async automationRefs(h: Household, kind: Kind, f: { deviceId: string | null; zoneId: string | null; roomId: string | null }): Promise<void> {
    const plan = await this.store.plan(h), type = KINDS[kind].type;
    if (type) {
      const d = plan.devices.find((x) => x.id === f.deviceId);
      if (!d) throw new InputError("deviceId", `a ${KINDS[kind].nom.toLowerCase()} needs its appliance`);
      if (d.type !== type && d.type !== "autre") throw new InputError("deviceId", `the appliance must be of type ${type}`);
    } else if (f.deviceId !== null) throw new InputError("deviceId", "an airing reminder commands no appliance");
    if (f.zoneId !== null && !plan.zones.some((z) => z.id === f.zoneId)) throw new InputError("zoneId", "no such zone");
    if (f.roomId !== null && !plan.rooms.some((r) => r.id === f.roomId)) throw new InputError("roomId", "no such room");
    if ((kind === "croissance" || kind === "store") && f.zoneId === null) throw new InputError("zoneId", "this automation needs the zone it serves");
    if (kind === "aeration" && f.roomId === null) throw new InputError("roomId", "an airing reminder needs its room");
  }

  async createAutomation(h: Household, f: AutomationFields): Promise<Awaited<ReturnType<Rules["automations"]>>> {
    const home = await this.store.home(h);
    await this.automationRefs(h, f.kind, f);
    await this.db.run("INSERT INTO automations (id, home_id, kind, device_id, zone_id, room_id, params, actif) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      this.newId(), home.id, f.kind, f.deviceId, f.zoneId, f.roomId, JSON.stringify(f.params), f.actif ? 1 : 0,
    ]);
    return this.automations(h);
  }

  async updateAutomation(h: Household, id: string, p: Partial<Omit<AutomationFields, "kind" | "params">> & { params?: unknown }): Promise<Awaited<ReturnType<Rules["automations"]>>> {
    const a = (await this.automations(h)).find((x) => x.id === id);
    if (!a) throw new NotFound("no such automation");
    const next = { deviceId: p.deviceId === undefined ? a.deviceId : p.deviceId, zoneId: p.zoneId === undefined ? a.zoneId : p.zoneId, roomId: p.roomId === undefined ? a.roomId : p.roomId };
    await this.automationRefs(h, a.kind, next);
    const params = p.params === undefined ? a.params : { ...a.params, ...parseAutomationParams(a.kind, p.params) };
    const actif = p.actif ?? a.actif;
    // a change of what it reads or how starts its decisions again
    await this.db.run("UPDATE automations SET device_id = ?, zone_id = ?, room_id = ?, params = ?, actif = ?, etat = NULL, pourquoi = '', maj = NULL WHERE id = ?", [
      next.deviceId, next.zoneId, next.roomId, JSON.stringify(params), actif ? 1 : 0, id,
    ]);
    return this.automations(h);
  }

  async deleteAutomation(h: Household, id: string): Promise<Awaited<ReturnType<Rules["automations"]>>> {
    if (!(await this.automations(h)).some((x) => x.id === id)) throw new NotFound("no such automation");
    await this.db.run("DELETE FROM automations WHERE id = ?", [id]);
    return this.automations(h);
  }

  /** An automation's decision: its state (kept when null) and why, now. */
  async decided(id: string, etat: "on" | "off" | null, pourquoi: string): Promise<void> {
    await this.db.run("UPDATE automations SET etat = COALESCE(?, etat), pourquoi = ?, maj = ? WHERE id = ?", [etat, pourquoi, this.store.instant().toISOString(), id]);
  }

  /** The households the automations' job serves: those with an automation on, a timed scene or a scene on an event. */
  async ruleHouseholds(): Promise<Household[]> {
    const rows = await this.db.all<{ id: string; name: string; time_zone: string; role: Household["role"]; reminder_time: string }>(
      `SELECT h.id, h.name, h.time_zone, m.role, m.reminder_time FROM households h JOIN members m ON m.household_id = h.id AND m.role = 'owner'
       WHERE EXISTS (SELECT 1 FROM homes o WHERE o.household_id = h.id AND (
         EXISTS (SELECT 1 FROM automations a WHERE a.home_id = o.id AND a.actif = 1)
         OR EXISTS (SELECT 1 FROM scenes s WHERE s.home_id = o.id AND (s.heure IS NOT NULL OR s.evenement IS NOT NULL))))
       GROUP BY h.id ORDER BY h.created_at`,
    );
    return rows.map((r) => ({ id: r.id, name: r.name, timeZone: r.time_zone, role: r.role, reminderTime: r.reminder_time }));
  }
}
