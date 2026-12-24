import { describe, expect, it } from "vitest";
import { bounds, EMPTY, MARGIN, moveRoom, overlaps, resize, roomAt, samplePlan, snap, TEMPLATES, windowCenter } from "../src/core/plan.js";
import { tasksOf } from "../src/core/care.js";
import { addDays } from "../src/core/days.js";
import { device, ids, plan, room, win, zone } from "./helpers.js";

describe("snap and resize (SPEC 3.4)", () => {
  it("rounds to 10 cm without floating-point dust", () => {
    expect(snap(0.1 + 0.2)).toBe(0.3);
    expect(snap(1.26)).toBe(1.3);
    expect(snap(1.24)).toBe(1.2);
    expect(snap(-0.06)).toBe(-0.1);
  });

  it("never makes a side under 1 m", () => {
    expect(resize(room("r", 0, 0, 3, 3), 0.4, 2.47)).toMatchObject({ w: 1, h: 2.5 });
  });
});

describe("bounds (SPEC 3.4)", () => {
  it("is the empty 8 × 6 m frame padded by 1.2 m when there is no room", () => {
    expect(bounds([])).toEqual({ x0: -MARGIN, y0: -MARGIN, x1: EMPTY.w + MARGIN, y1: EMPTY.h + MARGIN });
  });

  it("grows with the rooms, negative positions included", () => {
    expect(bounds([room("a", -2, 1, 3, 3), room("b", 5, 5, 6, 4)])).toEqual({ x0: -3.2, y0: -1.2, x1: 12.2, y1: 10.2 });
  });
});

describe("windowCenter (SPEC 3.4)", () => {
  const r = room("r", 1, 2, 4, 3);
  it("sits on each wall at its position", () => {
    expect(windowCenter(r, win("n", "r", "n", 0.25, 1))).toEqual({ x: 2, y: 2 });
    expect(windowCenter(r, win("s", "r", "s", 0.5, 1))).toEqual({ x: 3, y: 5 });
    expect(windowCenter(r, win("w", "r", "w", 0.5, 1))).toEqual({ x: 1, y: 3.5 });
    expect(windowCenter(r, win("e", "r", "e", 0.5, 1))).toEqual({ x: 5, y: 3.5 });
  });
});

describe("roomAt (SPEC 3.4)", () => {
  const rooms = [room("a", 0, 0, 4, 4), room("b", 3, 3, 2, 2)];
  it("finds the room under a point, its edges included, the last drawn first", () => {
    expect(roomAt(rooms, 1, 1)?.id).toBe("a");
    expect(roomAt(rooms, 4, 0)?.id).toBe("a");
    expect(roomAt(rooms, 3.5, 3.5)?.id).toBe("b");
    expect(roomAt(rooms, 9, 9)).toBeUndefined();
  });
});

describe("moveRoom (SPEC 3.4)", () => {
  it("moves the room on the grid with its zones and appliances, not the others", () => {
    const p = plan({
      rooms: [room("a", 0, 0, 3, 3), room("b", 3, 0, 3, 3)],
      zones: [zone("za", "a", 1, 1), zone("zb", "b", 4, 1)],
      devices: [{ ...device("da", "a", "Radiateur"), x: 2, y: 2 }],
    });
    const q = moveRoom(p, "a", 0.52, 1.04);
    expect(q.rooms[0]).toMatchObject({ x: 0.5, y: 1 });
    expect(q.zones[0]).toMatchObject({ x: 1.5, y: 2 });
    expect(q.devices[0]).toMatchObject({ x: 2.5, y: 3 });
    expect(q.rooms[1]).toBe(p.rooms[1]);
    expect(q.zones[1]).toBe(p.zones[1]);
    expect(moveRoom(p, "nope", 1, 1)).toBe(p);
  });
});

describe("samplePlan", () => {
  it("is the prototype's flat: 6 rooms, 6 windows, 4 zones, 5 appliances with their default tasks", () => {
    const p = samplePlan(ids(), "2026-12-07", addDays, tasksOf);
    expect([p.rooms.length, p.windows.length, p.zones.length, p.devices.length]).toEqual([6, 6, 4, 5]);
    expect(p.rooms.map((r) => r.nom)).toContain("Salle de bain");
    const hotte = p.devices.find((d) => d.type === "hotte")!;
    expect(hotte.taches).toEqual([{ id: expect.any(String), t: "Nettoyer ou changer le filtre", jours: 90, dernier: "2026-09-13" }]);
    // every zone and appliance lies in its room
    for (const o of [...p.zones, ...p.devices]) {
      const r = p.rooms.find((x) => x.id === o.roomId)!;
      expect(o.x).toBeGreaterThanOrEqual(r.x);
      expect(o.x).toBeLessThanOrEqual(r.x + r.w);
      expect(o.y).toBeGreaterThanOrEqual(r.y);
      expect(o.y).toBeLessThanOrEqual(r.y + r.h);
    }
    expect(new Set([...p.rooms, ...p.windows, ...p.zones, ...p.devices].map((o) => o.id)).size).toBe(21);
  });
});

describe("TEMPLATES (SPEC 2, the 10-minute setup)", () => {
  it("lays out each template's rooms without overlap, on the grid, at least 1 m a side", () => {
    for (const [key, t] of Object.entries(TEMPLATES)) {
      expect(t.rooms.length, key).toBeGreaterThan(2);
      t.rooms.forEach((a, i) => {
        expect([a.x, a.y, a.w, a.h].every((v) => snap(v) === v)).toBe(true);
        expect(Math.min(a.w, a.h)).toBeGreaterThanOrEqual(1);
        t.rooms.slice(i + 1).forEach((b) => expect(overlaps(a, b), `${key}: ${a.nom} / ${b.nom}`).toBe(false));
      });
    }
    expect(TEMPLATES.T3.rooms.filter((r) => r.usage === "chambre")).toHaveLength(2);
  });

  it("tells overlapping rooms from rooms sharing a wall", () => {
    expect(overlaps({ x: 0, y: 0, w: 2, h: 2 }, { x: 2, y: 0, w: 2, h: 2 })).toBe(false);
    expect(overlaps({ x: 0, y: 0, w: 2, h: 2 }, { x: 1.9, y: 1, w: 2, h: 2 })).toBe(true);
  });
});
