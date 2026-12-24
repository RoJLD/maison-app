import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADAPTERS, categoryOf, chainWalls, cleanRing, matrix, onWall, parseScan, ScanError, scanSummary, toPlan, type ScanPlan } from "../src/core/scan.js";
import type { Plan } from "../src/core/types.js";
import { ALICE, testApp } from "./app-helpers.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "..", "fixtures", "scan", name), "utf8");
/** An opening's centre on its room's ring. */
const at = (s: ScanPlan, o: { room: number; arete: number; pos: number }) => {
  const r = s.rooms[o.room]!.forme, a = r[o.arete]!, b = r[(o.arete + 1) % r.length]!;
  return [Math.round((a[0] + o.pos * (b[0] - a[0])) * 10) / 10, Math.round((a[1] + o.pos * (b[1] - a[1])) * 10) / 10];
};
const sorted = (pts: [number, number][]) => [...pts].sort((p, q) => p[0] - q[0] || p[1] - q[1]);

describe("the scan's geometry (SPEC 3.17)", () => {
  it("reads RoomPlan's transforms, nested by column or flat, and its enums", () => {
    const m = matrix([[0, 0, 1, 0], [0, 1, 0, 0], [-1, 0, 0, 0], [2, 1.25, 0, 1]])!;
    expect(m).toHaveLength(16);
    expect(matrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3, 0, 4, 1])).toHaveLength(16);
    expect(matrix([[1, 2]])).toBeNull();
    // a wall turned a quarter: its local x runs along the world's z, which is the plan's y
    expect(toPlan(m, [1.5, 0, 0])).toEqual([2, 1.5]);
    expect(categoryOf({ door: { isOpen: true } })).toBe("door");
    expect(categoryOf("bedroom")).toBe("bedroom");
  });

  it("cleans a ring to the grid, without aligned vertices, and refuses a crossed or tiny one", () => {
    expect(cleanRing([[0, 0], [2, 0], [4.04, 0], [4, 3], [0, 3], [0, 0]])).toEqual([[0, 0], [4, 0], [4, 3], [0, 3]]);
    expect(cleanRing([[0, 0], [2, 2], [2, 0], [0, 2]])).toBeNull();
    expect(cleanRing([[0, 0], [0.5, 0], [0.5, 0.5]])).toBeNull();
  });

  it("chains walls into a room, and gives up when they do not close", () => {
    const ring = chainWalls([[[0, 0], [4, 0]], [[0, 3], [0, 0.05]], [[4, 0], [4, 3]], [[4, 3.02], [0, 3]]]);
    expect(cleanRing(ring!)).toEqual([[0, 0], [4, 0], [4, 3], [0, 3]]);
    expect(chainWalls([[[0, 0], [4, 0]], [[4, 0], [4, 3]], [[9, 9], [10, 10]]])).toBeNull();
  });

  it("puts an opening on its nearest wall, within 0.1 to 0.9 of it", () => {
    expect(onWall([[0, 0], [4, 0], [4, 3], [0, 3]], [2.5, 0.05], 1.2)).toMatchObject({ arete: 0, pos: 0.63, largeur: 1.2 });
    expect(onWall([[0, 0], [4, 0], [4, 3], [0, 3]], [4, 0.1], 9)).toMatchObject({ arete: 1, pos: 0.1, largeur: 2.4 });
  });
});

describe("a RoomPlan capture (CapturedRoom, iOS 16)", () => {
  const s = parseScan(fixture("roomplan-room.json"));
  it("makes one room from its walls, with its surface, its use from its bed", () => {
    expect(s.source).toBe("roomplan");
    expect(s.rooms).toHaveLength(1);
    expect(s.rooms[0]).toMatchObject({ nom: "Chambre", usage: "chambre", surface: 12 });
    expect(sorted(s.rooms[0]!.forme)).toEqual([[0, 0], [0, 3], [4, 0], [4, 3]]);
    expect(s.warnings).toEqual([]);
  });
  it("puts the window and the door on their walls", () => {
    expect(s.windows).toHaveLength(1);
    expect(at(s, s.windows[0]!)).toEqual([2.5, 0]);
    expect(s.windows[0]!.largeur).toBe(1.2);
    expect(s.doors).toEqual([expect.objectContaining({ kind: "porte", largeur: 0.9 })]);
    expect(at(s, s.doors[0]!)).toEqual([0, 2]);
  });
  it("keeps the furniture with its dimensions and turn", () => {
    expect(s.furniture).toEqual([
      { room: 0, categorie: "bed", nom: "Lit", x: 2.8, y: 1.8, w: 2, d: 1.6, h: 0.6, angle: 90 },
      { room: 0, categorie: "storage", nom: "Rangement", x: 0.5, y: 0.3, w: 0.8, d: 0.4, h: 1, angle: 0 },
    ]);
    expect(scanSummary(s)).toEqual({ pieces: 1, surface: 12, fenetres: 1, portes: 1, meubles: 2 });
  });
});

describe("a RoomPlan structure (CapturedStructure, iOS 17)", () => {
  const s = parseScan(fixture("roomplan-structure.json"));
  it("makes a room per captured room, the floor's outline first, named by its section", () => {
    expect(s.rooms.map((r) => [r.nom, r.usage, r.surface])).toEqual([["Chambre", "chambre", 12], ["Salon", "salon", 9]]);
    expect(sorted(s.rooms[1]!.forme)).toEqual([[4, 0], [4, 3], [7, 0], [7, 3]]);
  });
  it("puts each room's window, opening and sofa in it", () => {
    expect(s.windows.map((w) => [w.room, at(s, w)])).toEqual([[1, [7, 1.5]]]);
    expect(s.doors).toEqual([expect.objectContaining({ room: 1, kind: "ouverture", largeur: 1 })]);
    expect(at(s, s.doors[0]!)).toEqual([4, 0.7]);
    expect(s.furniture).toEqual([expect.objectContaining({ room: 1, nom: "Canapé", x: 5.5, y: 2.5, w: 2.1, d: 0.9 })]);
  });
});

describe("a DXF drawing", () => {
  const s = parseScan(fixture("plan-mm.dxf"));
  it("reads its closed polylines as rooms in its units, y turned down, a shape inside a room as furniture", () => {
    expect(s.source).toBe("dxf");
    expect(s.rooms.map((r) => r.surface)).toEqual([20, 12]);
    expect(sorted(s.rooms[0]!.forme)).toEqual([[0, 0], [0, 4], [5, 0], [5, 4]]);
    expect(s.furniture).toEqual([expect.objectContaining({ room: 0, x: 1.5, y: 3.05, w: 2, d: 0.9 })]);
    expect(s.warnings).toEqual([]);
  });
  it("puts the windows' and doors' layers on their walls", () => {
    expect(s.windows.map((w) => [w.room, at(s, w), w.largeur])).toEqual([[0, [1.6, 0], 1.2]]);
    expect(s.doors.map((d) => at(s, d))).toEqual([[5, 2.6]]);
  });
  it("guesses millimetres from the size when the file names no unit", () => {
    const g = parseScan(fixture("plan-mm.dxf").replace("$INSUNITS\n70\n4", "$ACADVER\n1\nAC1015"));
    expect(g.rooms[0]!.surface).toBe(20);
    expect(g.warnings[0]).toMatch(/millimètres/);
  });
});

describe("what the importer refuses", () => {
  it("says why, in French", () => {
    expect(() => parseScan("{ nope")).toThrow(ScanError);
    expect(() => parseScan('{"rooms": []}')).toThrow(/JSON non reconnu/);
    expect(() => parseScan("PK\u0003\u0004 a USDZ")).toThrow(/Format non reconnu/);
    expect(() => parseScan('{"walls": []}')).toThrow(/aucune pièce/);
    expect(ADAPTERS.map((a) => a.name)).toEqual(["roomplan"]);
  });
});

describe("the scan's import (SPEC 5.1)", () => {
  const scan = parseScan(fixture("roomplan-structure.json"));
  const body = (mode: string) => ({ mode, scan });

  it("replaces an empty plan's rooms with the scan's: rooms, windows, doors, furniture", async () => {
    const { json } = await testApp();
    await json("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 });
    expect((await json("GET", "/api/scan")).body).toEqual({ remplacer: true });
    const res = await json<Plan>("POST", "/api/scan/import", ALICE, body("remplacer"));
    expect(res.status).toBe(201);
    const p = res.body;
    expect(p.rooms.map((r) => r.nom)).toEqual(["Chambre", "Salon"]);
    expect(p.rooms[1]!.forme).toHaveLength(4);
    expect(p.windows).toEqual([expect.objectContaining({ roomId: p.rooms[1]!.id, mur: "e", largeur: 1.4 })]);
    expect(p.doors).toEqual([expect.objectContaining({ roomId: p.rooms[1]!.id, mur: "w", kind: "ouverture" })]);
    expect(p.furniture).toEqual([expect.objectContaining({ nom: "Canapé", categorie: "sofa", w: 2.1, d: 0.9 })]);
  });

  it("adds the scan beside a started plan, and refuses to replace it", async () => {
    const { json } = await testApp();
    await json("POST", "/api/rooms", ALICE, { nom: "Entrée", usage: "entree", x: 0, y: 0, w: 3, h: 3 });
    await json("POST", "/api/zones", ALICE, { nom: "Console", x: 1, y: 1 });
    expect((await json("GET", "/api/scan")).body).toEqual({ remplacer: false });
    expect((await json("POST", "/api/scan/import", ALICE, body("remplacer"))).body).toMatchObject({ field: "mode" });
    const p = (await json<Plan>("POST", "/api/scan/import", ALICE, body("ajouter"))).body;
    expect(p.rooms.map((r) => r.nom)).toEqual(["Entrée", "Chambre", "Salon"]);
    expect(Math.min(...p.rooms[1]!.forme!.map((v) => v[0]))).toBe(4);
    expect(p.zones).toHaveLength(1);
  });

  it("checks what it imports, and removes a door or a piece of furniture", async () => {
    const { json } = await testApp();
    const bad = (patch: object) => json("POST", "/api/scan/import", ALICE, { mode: "ajouter", scan: { ...scan, ...patch } });
    expect((await bad({ rooms: [{ nom: "X", forme: [[0, 0], [1, 1], [1, 0], [0, 1]] }] })).body).toMatchObject({ field: "scan.rooms[0].forme" });
    expect((await bad({ windows: [{ room: 5, arete: 0, pos: 0.5, largeur: 1 }] })).body).toMatchObject({ field: "scan.windows[0].room" });
    expect((await bad({ doors: [{ room: 0, arete: 9, pos: 0.5, largeur: 1 }] })).body).toMatchObject({ field: "scan.doors[0].arete" });
    expect((await json("POST", "/api/scan/import", ALICE, { mode: "fusionner", scan })).body).toMatchObject({ field: "mode" });
    const p = (await json<Plan>("POST", "/api/scan/import", ALICE, body("ajouter"))).body;
    expect((await json<Plan>("DELETE", `/api/furniture/${p.furniture![0]!.id}`)).body.furniture).toEqual([]);
    expect((await json<Plan>("DELETE", `/api/doors/${p.doors![0]!.id}`)).body.doors).toEqual([]);
    expect((await json("DELETE", `/api/doors/${p.doors![0]!.id}`)).status).toBe(404);
  });
});
