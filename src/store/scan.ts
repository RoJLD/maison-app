// A LiDAR scan imported into the plan (SPEC §3.17, §5.4g, migration 0008): a part of the Store reached as store.scans.
// Its rooms come beside the plan's, or replace them only while the plan holds no zone, window, appliance or photo:
// rooms are never overwritten silently.
import { snap, walls } from "../core/plan.js";
import { bbox, type Pt } from "../core/polygon.js";
import type { Plan, Room } from "../core/types.js";
import { InputError, type ScanImport } from "../api/input.ts";
import type { SqlDb, Statement } from "@hub/web-kit/store";
import { formeText, type Household, NotFound, type Store } from "./store.ts";

/** The gap left between the plan and a scan added beside it (m). */
export const BESIDE = 1;

export class Scans {
  constructor(
    private readonly store: Store,
    private readonly db: SqlDb,
    private readonly newId: () => string,
  ) {}

  /**
   * Imports a scan: « ajouter » puts its rooms to the right of the plan's; « remplacer » takes the plan's rooms away
   * first, refused once the plan is started (a zone, a window, an appliance, a photo).
   */
  async import(h: Household, s: ScanImport): Promise<Plan> {
    const home = await this.store.home(h), plan = await this.store.plan(h);
    if (s.mode === "remplacer" && (await this.store.planStarted(h))) {
      throw new InputError("mode", "the plan is already started (zones, windows, appliances or photos): add the scan beside it, or empty the plan first");
    }
    const keep = s.mode === "ajouter" && plan.rooms.length;
    const dx = keep ? snap(Math.max(...plan.rooms.map((r) => r.x + r.w)) + BESIDE) : 0;
    const ord0 = keep ? ((await this.db.first<{ n: number }>("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM rooms WHERE home_id = ?", [home.id]))?.n ?? 0) : 0;
    const st: Statement[] = [];
    if (s.mode === "remplacer") st.push({ sql: "DELETE FROM rooms WHERE home_id = ?", params: [home.id] }, { sql: "UPDATE homes SET sample = 0, updated_at = ? WHERE id = ?", params: [this.store.instant().toISOString(), home.id] });
    const rooms: Room[] = s.scan.rooms.map((r, i) => {
      const forme = r.forme.map(([x, y]) => [snap(x + dx), y] as Pt);
      const b = bbox(forme);
      const room: Room = { id: this.newId(), nom: r.nom, usage: r.usage as Room["usage"], x: b.x, y: b.y, w: b.w, h: b.h, forme };
      st.push({ sql: "INSERT INTO rooms (id, home_id, nom, usage, x, y, w, h, forme, ord) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", params: [room.id, home.id, room.nom, room.usage, b.x, b.y, b.w, b.h, formeText(forme), ord0 + i] });
      return room;
    });
    const wallOn = (room: Room, arete: number, field: string) => {
      const w = walls(room)[arete];
      if (!w) throw new InputError(field, `the room has ${walls(room).length} walls, numbered from 0`);
      return w;
    };
    s.scan.windows.forEach((w, i) => {
      const room = rooms[w.room]!, wall = wallOn(room, w.arete, `scan.windows[${i}].arete`);
      st.push({ sql: "INSERT INTO windows (id, room_id, mur, pos, largeur, obstacles, arete) VALUES (?, ?, ?, ?, ?, NULL, ?)", params: [this.newId(), room.id, wall.mur, w.pos, w.largeur, w.arete] });
    });
    s.scan.doors.forEach((d, i) => {
      const room = rooms[d.room]!, wall = wallOn(room, d.arete, `scan.doors[${i}].arete`);
      st.push({ sql: "INSERT INTO doors (id, room_id, mur, arete, pos, largeur, kind) VALUES (?, ?, ?, ?, ?, ?, ?)", params: [this.newId(), room.id, wall.mur, d.arete, d.pos, d.largeur, d.kind] });
    });
    for (const f of s.scan.furniture) {
      const room = rooms[f.room]!;
      st.push({ sql: "INSERT INTO furniture (id, room_id, nom, categorie, x, y, w, d, h, angle) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", params: [this.newId(), room.id, f.nom, f.categorie, snap(f.x + dx), f.y, f.w, f.d, f.h, f.angle] });
    }
    await this.db.batch(st);
    return this.store.plan(h);
  }

  /** A piece of furniture removed (the caller's only). */
  async removeFurniture(h: Household, id: string): Promise<Plan> {
    if (!(await this.store.plan(h)).furniture?.some((f) => f.id === id)) throw new NotFound("no such piece of furniture");
    await this.db.run("DELETE FROM furniture WHERE id = ?", [id]);
    return this.store.plan(h);
  }

  /** A door removed (the caller's only). */
  async removeDoor(h: Household, id: string): Promise<Plan> {
    if (!(await this.store.plan(h)).doors?.some((d) => d.id === id)) throw new NotFound("no such door");
    await this.db.run("DELETE FROM doors WHERE id = ?", [id]);
    return this.store.plan(h);
  }
}
