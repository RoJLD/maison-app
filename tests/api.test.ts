import { describe, expect, it } from "vitest";
import { DEVICE_TYPES as CORE_TYPES } from "../src/core/care.js";
import { DEVICE_TYPES } from "../src/api/input.ts";
import type { Plan } from "../src/core/types.js";
import { ALICE, BOB, localApp, testApp, TODAY } from "./app-helpers.ts";

type PlanView = Plan & { month: number; light: Record<string, { cat: string; hours: number; source: string }> };

/** A plan with one 4 × 4 m living room and its id. */
async function withRoom() {
  const t = await testApp();
  const plan = (await t.json<Plan>("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 })).body;
  return { ...t, roomId: plan.rooms[0]!.id };
}

describe("the user API: access", () => {
  it("answers its health without a user, and 401 to everything else when signed out", async () => {
    const { call } = await testApp();
    expect(await (await call("GET", "/api/health", null)).json()).toEqual({ ok: true });
    for (const p of ["/api/plan", "/api/home", "/api/morning", "/api/guide"]) expect((await call("GET", p, null)).status).toBe(401);
    expect((await call("POST", "/api/rooms", null, { x: 0, y: 0 })).status).toBe(401);
  });

  it("keeps each household to itself: another user's room answers 404", async () => {
    const { json, roomId } = await withRoom();
    expect((await json("PATCH", `/api/rooms/${roomId}`, BOB, { nom: "Volé" })).status).toBe(404);
    expect((await json("DELETE", `/api/rooms/${roomId}`, BOB)).status).toBe(404);
    expect((await json("POST", "/api/windows", BOB, { roomId })).body).toMatchObject({ field: "roomId" });
    expect((await json<Plan>("GET", "/api/plan", BOB)).body.rooms).toEqual([]);
    expect((await json<Plan>("GET", "/api/plan", ALICE)).body.rooms).toHaveLength(1);
  });

  it("answers 404 as JSON for an unknown route, in the local profile", async () => {
    const app = localApp();
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no such route" });
    expect(await (await app.request("/auth/me")).json()).toEqual({ mode: "local", user: { id: "local", displayName: "Moi" }, passkeys: [] });
    expect((await app.request("/api/account", { method: "DELETE" })).status).toBe(400);
  });
});

describe("the home and the plan", () => {
  it("makes a household with a home at Paris' latitude on first use", async () => {
    const { json } = await testApp();
    expect((await json("GET", "/api/home")).body).toMatchObject({ nom: "Mon appart", latitude: 48.85, nord: 0, hauteur: 2.5, sample: false });
    expect((await json("PATCH", "/api/home", ALICE, { nord: 359.6, latitude: 45.76, hauteur: 2.7 })).body).toMatchObject({ nord: 0, latitude: 45.76, hauteur: 2.7 });
    expect((await json("PATCH", "/api/home", ALICE, { latitude: 91 })).body).toMatchObject({ field: "latitude" });
    expect((await json("PATCH", "/api/home", ALICE, {})).body).toMatchObject({ field: "body" });
  });

  it("seeds the sample flat when asked, and clears it to one living room", async () => {
    const { json } = await testApp({ samples: true });
    const plan = (await json<PlanView>("GET", "/api/plan")).body;
    expect([plan.rooms.length, plan.windows.length, plan.zones.length, plan.devices.length]).toEqual([6, 6, 4, 5]);
    expect((await json("GET", "/api/home")).body).toMatchObject({ sample: true, nord: 15 });
    expect((await json<{ wifi: string }>("GET", "/api/guide")).body.wifi).toMatch(/MonAppart/);
    const cleared = (await json<Plan>("POST", "/api/sample/clear")).body;
    expect(cleared.rooms.map((r) => r.nom)).toEqual(["Salon"]);
    expect([cleared.windows.length, cleared.zones.length, cleared.devices.length]).toEqual([0, 0, 0]);
    expect((await json("GET", "/api/home")).body).toMatchObject({ sample: false });
    expect((await json<{ wifi: string }>("GET", "/api/guide")).body.wifi).toBe("");
  });

  it("lays out a template on a plan not started, and refuses it once the plan holds a zone", async () => {
    const { json } = await testApp({ samples: true });
    expect((await json("POST", "/api/plan/template", ALICE, { gabarit: "T2" })).body).toMatchObject({ field: "gabarit" });
    await json("POST", "/api/sample/clear");
    const p = (await json<Plan>("POST", "/api/plan/template", ALICE, { gabarit: "T2" })).body;
    expect(p.rooms.map((r) => r.nom)).toEqual(["Salon", "Cuisine", "Entrée", "Chambre", "Salle de bain"]);
    expect((await json<Plan>("POST", "/api/plan/template", ALICE, { gabarit: "T3" })).body.rooms).toHaveLength(6);
    expect((await json("POST", "/api/plan/template", ALICE, { gabarit: "T9" })).body).toMatchObject({ field: "gabarit" });
  });

  it("snaps rooms to 10 cm and refuses a side under 1 m", async () => {
    const { json } = await testApp();
    const p = (await json<Plan>("POST", "/api/rooms", ALICE, { x: 0.04, y: 1.26, w: 3.33, h: 2.01 })).body;
    expect(p.rooms[0]).toMatchObject({ nom: "Nouvelle pièce", usage: "autre", x: 0, y: 1.3, w: 3.3, h: 2 });
    expect((await json("POST", "/api/rooms", ALICE, { x: 0, y: 0, w: 0.5 })).body).toMatchObject({ field: "w" });
    expect((await json("POST", "/api/rooms", ALICE, { x: 0, y: 0, usage: "grenier" })).body).toMatchObject({ field: "usage" });
    expect((await json("POST", "/api/rooms", ALICE, "pas du JSON")).body).toMatchObject({ field: "body" });
  });

  it("moves a room with its zones and appliances", async () => {
    const { json, roomId } = await withRoom();
    await json("POST", "/api/zones", ALICE, { nom: "Rebord", x: 2, y: 0.5 });
    await json("POST", "/api/devices", ALICE, { type: "radiateur", x: 3, y: 3 });
    const p = (await json<Plan>("PATCH", `/api/rooms/${roomId}`, ALICE, { x: 1, y: 2 })).body;
    expect(p.rooms[0]).toMatchObject({ x: 1, y: 2, w: 4, h: 4 });
    expect(p.zones[0]).toMatchObject({ x: 3, y: 2.5 });
    expect(p.devices[0]).toMatchObject({ x: 4, y: 5 });
  });

  it("places zones and appliances only inside a room, and moves them between rooms", async () => {
    const { json } = await withRoom();
    const two = (await json<Plan>("POST", "/api/rooms", ALICE, { nom: "Chambre", x: 4, y: 0, w: 3, h: 3 })).body;
    const chambre = two.rooms.find((r) => r.nom === "Chambre")!.id;
    expect((await json("POST", "/api/zones", ALICE, { x: 20, y: 20 })).body).toMatchObject({ field: "x" });
    const z = (await json<Plan>("POST", "/api/zones", ALICE, { x: 1, y: 1 })).body.zones[0]!;
    expect(z.nom).toBe("Nouvelle zone");
    const moved = (await json<Plan>("PATCH", `/api/zones/${z.id}`, ALICE, { x: 5, y: 1 })).body.zones[0]!;
    expect(moved.roomId).toBe(chambre);
    expect((await json("PATCH", `/api/zones/${z.id}`, ALICE, { x: 50 })).body).toMatchObject({ field: "x" });
    expect((await json<Plan>("DELETE", `/api/zones/${z.id}`)).body.zones).toEqual([]);
  });

  it("adds windows and gives each zone its light of the month, as an estimate", async () => {
    const { json, roomId } = await withRoom();
    const w = (await json<Plan>("POST", "/api/windows", ALICE, { roomId, mur: "s", pos: 0.5, largeur: 2 })).body.windows[0]!;
    expect(w).toMatchObject({ mur: "s", pos: 0.5, largeur: 2 });
    await json("POST", "/api/zones", ALICE, { nom: "Rebord", x: 2, y: 3.6 });
    const plan = (await json<PlanView>("GET", "/api/plan")).body;
    expect(plan.month).toBe(12);
    expect(Object.values(plan.light)[0]).toMatchObject({ source: "estimation" });
    expect(Object.values(plan.light)[0]!.hours).toBeGreaterThan(0);
    expect((await json<PlanView>("GET", "/api/plan?mois=6")).body.month).toBe(6);
    expect((await json("GET", "/api/plan?mois=13")).body).toMatchObject({ field: "mois" });
    expect((await json("PATCH", `/api/windows/${w.id}`, ALICE, { pos: 2 })).body).toMatchObject({ field: "pos" });
    expect((await json<Plan>("PATCH", `/api/windows/${w.id}`, ALICE, { mur: "e" })).body.windows[0]!.mur).toBe("e");
    expect((await json<Plan>("DELETE", `/api/windows/${w.id}`)).body.windows).toEqual([]);
  });

  it("keeps a window's obstacles, darkens its zone with them, and refuses an unknown one", async () => {
    const { json, roomId, db } = await withRoom();
    const obstacles = { visAVis: { distance: 12, hauteur: 15 }, balcon: { profondeur: 1.04 }, rideau: "voilage" };
    const w = (await json<Plan>("POST", "/api/windows", ALICE, { roomId, mur: "s", largeur: 2, obstacles })).body.windows[0]!;
    expect(w.obstacles).toEqual({ ...obstacles, balcon: { profondeur: 1 } });
    await json("POST", "/api/zones", ALICE, { nom: "Rebord", x: 2, y: 3.6 });
    const dark = Object.values((await json<PlanView>("GET", "/api/plan")).body.light)[0]!;
    expect(dark.hours).toBe(0);
    const bare = (await json<Plan>("PATCH", `/api/windows/${w.id}`, ALICE, { obstacles: { rideau: null } })).body.windows[0]!;
    expect(bare.obstacles).toBeNull();
    expect(Object.values((await json<PlanView>("GET", "/api/plan")).body.light)[0]!.hours).toBeGreaterThan(0);
    for (const [bad, field] of [
      [{ store: true }, "obstacles.store"],
      [{ rideau: "velours" }, "obstacles.rideau"],
      [{ visAVis: { distance: 0.5, hauteur: 3 } }, "obstacles.visAVis.distance"],
      [{ balcon: {} }, "obstacles.balcon.profondeur"],
      [[1], "obstacles"],
    ] as const) {
      expect((await json("PATCH", `/api/windows/${w.id}`, ALICE, { obstacles: bad })).body).toMatchObject({ field });
    }
    // a column that no longer reads as obstacles is read as none, never a failed plan
    db.prepare("UPDATE windows SET obstacles = ? WHERE id = ?").run("{not json", w.id);
    expect((await json<Plan>("GET", "/api/plan")).body.windows[0]!.obstacles).toBeNull();
  });

  it("gives the home its household's time zone, which reads the clock's solar time", async () => {
    const { json } = await testApp();
    expect((await json("GET", "/api/home")).body).toMatchObject({ longitude: null, timeZone: "Europe/Paris" });
    expect((await json("PATCH", "/api/home", ALICE, { longitude: 2.35 })).body).toMatchObject({ longitude: 2.35, timeZone: "Europe/Paris" });
    await json("PATCH", "/api/settings", ALICE, { timeZone: "America/New_York" });
    expect((await json("GET", "/api/home")).body).toMatchObject({ timeZone: "America/New_York" });
  });

  it("turns a room into a polygon, its box following, its windows on the same walls, and back", async () => {
    const { json, roomId } = await withRoom();
    const south = (await json<Plan>("POST", "/api/windows", ALICE, { roomId, mur: "s", pos: 0.25, largeur: 1 })).body.windows[0]!;
    expect(south.arete).toBeNull();
    // an L: the 4 × 4 room with its top right 2 × 2 m cut, the closing vertex repeated and a point snapped
    const forme = [[0, 0], [2, 0], [2, 2.04], [4, 2], [4, 4], [0, 4], [0, 0]];
    const p = (await json<Plan>("PATCH", `/api/rooms/${roomId}`, ALICE, { forme, x: 9, w: 9 })).body;
    expect(p.rooms[0]).toMatchObject({ forme: [[0, 0], [2, 0], [2, 2], [4, 2], [4, 4], [0, 4]], x: 0, y: 0, w: 4, h: 4 });
    // the south window sat at x = 1 on the bottom wall: now edge 4, from (4, 4) to (0, 4)
    expect(p.windows[0]).toMatchObject({ arete: 4, mur: "s", pos: 0.75 });
    // a zone in the cut corner is not in the room any more; one in the L is
    expect((await json("POST", "/api/zones", ALICE, { x: 3, y: 1 })).body).toMatchObject({ field: "x" });
    await json("POST", "/api/zones", ALICE, { nom: "Coin", x: 3, y: 3 });
    // moving the room moves its vertices; resizing scales them
    const moved = (await json<Plan>("PATCH", `/api/rooms/${roomId}`, ALICE, { x: 1, y: 1 })).body;
    expect(moved.rooms[0]!.forme![3]).toEqual([5, 3]);
    expect(moved.zones[0]).toMatchObject({ x: 4, y: 4 });
    // a window on another edge, by its index; past the last edge, refused
    const two = (await json<Plan>("POST", "/api/windows", ALICE, { roomId, arete: 3, largeur: 1 })).body.windows[1]!;
    expect(two).toMatchObject({ arete: 3, mur: "e" });
    expect((await json("PATCH", `/api/windows/${two.id}`, ALICE, { arete: 6 })).body).toMatchObject({ field: "arete" });
    expect((await json<Plan>("PATCH", `/api/windows/${two.id}`, ALICE, { arete: 2 })).body.windows[1]).toMatchObject({ arete: 2, mur: "n" });
    // an outline leaving the zone outside is refused; back to the rectangle of its box
    expect((await json("PATCH", `/api/rooms/${roomId}`, ALICE, { forme: [[1, 1], [3, 1], [3, 3], [1, 3]] })).body).toMatchObject({ field: "forme" });
    const back = (await json<Plan>("PATCH", `/api/rooms/${roomId}`, ALICE, { forme: null })).body;
    expect(back.rooms[0]).toMatchObject({ forme: null, x: 1, y: 1, w: 4, h: 4 });
    // the inner edge's window, at (4, 3), goes to the box's nearest wall: the east one, 1 m away
    expect(back.windows.map((w) => [w.arete, w.mur])).toEqual([[null, "s"], [null, "e"]]);
    // a rectangle's window names no edge
    expect((await json("PATCH", `/api/windows/${two.id}`, ALICE, { arete: 1 })).body).toMatchObject({ field: "arete" });
  });

  it("creates a polygon room from its vertices, and refuses a polygon that cannot be a room", async () => {
    const { json } = await testApp();
    const p = (await json<Plan>("POST", "/api/rooms", ALICE, { nom: "Triangle", forme: [[0, 0], [3, 0], [0, 3]] })).body;
    expect(p.rooms[0]).toMatchObject({ x: 0, y: 0, w: 3, h: 3, forme: [[0, 0], [3, 0], [0, 3]] });
    for (const [forme, field] of [
      [[[0, 0], [2, 2], [2, 0], [0, 2]], "forme"], // crosses itself
      [[[0, 0], [1, 0]], "forme"],
      [[[0, 0], [0.5, 0], [0.5, 3], [0, 3]], "forme"], // under 1 m a side
      [[[0, 0], [3, 0], ["a", 1]], "forme.2"],
      [[[0, 0], [3, 0], [3]], "forme.2"],
      ["carré", "forme"],
      [Array.from({ length: 41 }, (_, i) => [Math.cos(i / 6.5) * 9, Math.sin(i / 6.5) * 9]), "forme"],
    ] as const) {
      expect((await json("POST", "/api/rooms", ALICE, { forme })).body).toMatchObject({ field });
    }
  });

  it("reads a polygon that no longer checks as the rectangle of its box", async () => {
    const { json, roomId, db } = await withRoom();
    db.prepare("UPDATE rooms SET forme = ? WHERE id = ?").run("[[0,0],[1", roomId);
    expect((await json<Plan>("GET", "/api/plan")).body.rooms[0]).toMatchObject({ forme: null, w: 4, h: 4 });
  });

  it("deletes a room with everything in it", async () => {
    const { json, roomId } = await withRoom();
    await json("POST", "/api/windows", ALICE, { roomId });
    await json("POST", "/api/zones", ALICE, { x: 1, y: 1 });
    await json("POST", "/api/devices", ALICE, { type: "hotte", x: 1, y: 1 });
    await json("POST", "/api/readings", ALICE, { roomId, temp: 19 });
    const p = (await json<Plan>("DELETE", `/api/rooms/${roomId}`)).body;
    expect(p).toEqual({ rooms: [], zones: [], windows: [], devices: [], doors: [], furniture: [] });
    expect((await json<{ readings: unknown[] }>("GET", "/api/readings")).body.readings).toEqual([]);
  });
});

describe("care", () => {
  it("gives a new appliance its type's tasks, last done today", async () => {
    const { json } = await withRoom();
    const d = (await json<Plan>("POST", "/api/devices", ALICE, { type: "hotte", nom: "Hotte", x: 1, y: 1 })).body.devices[0]!;
    expect(d.taches).toEqual([{ id: expect.any(String), t: "Nettoyer ou changer le filtre", jours: 90, dernier: TODAY }]);
    expect((await json<Plan>("POST", "/api/devices", ALICE, { type: "lampe", x: 1, y: 1 })).body.devices[1]!.taches).toEqual([]);
    expect((await json("POST", "/api/devices", ALICE, { type: "grille-pain", x: 1, y: 1 })).body).toMatchObject({ field: "type" });
    expect([...DEVICE_TYPES].sort()).toEqual(Object.keys(CORE_TYPES).sort());
  });

  it("adds, changes and deletes tasks, and « Fait » restarts one with its history", async () => {
    const { json } = await withRoom();
    const dev = (await json<Plan>("POST", "/api/devices", ALICE, { type: "autre", nom: "Machine", x: 1, y: 1 })).body.devices[0]!;
    const task = (await json<Plan>("POST", `/api/devices/${dev.id}/tasks`, ALICE, { t: "Détartrer", jours: 30, dernier: "2026-10-01" })).body.devices[0]!.taches[0]!;
    const care = (await json<{ task: { id: string }; next: string; late: boolean }[]>("GET", "/api/care")).body;
    expect(care).toEqual([{ deviceId: dev.id, appareil: "Machine", task, next: "2026-10-31", late: true }]);
    const done = (await json<{ task: { dernier: string }; history: string[] }>("POST", `/api/tasks/${task.id}/done`)).body;
    expect(done).toEqual({ task: { ...task, dernier: TODAY }, history: [TODAY] });
    expect((await json<Plan>("PATCH", `/api/devices/${dev.id}/tasks/${task.id}`, ALICE, { jours: 60 })).body.devices[0]!.taches[0]!.jours).toBe(60);
    expect((await json("PATCH", `/api/devices/${dev.id}/tasks/${task.id}`, ALICE, { jours: 0 })).body).toMatchObject({ field: "jours" });
    expect((await json("POST", `/api/devices/${dev.id}/tasks`, ALICE, { t: "x", jours: 10, dernier: "hier" })).body).toMatchObject({ field: "dernier" });
    expect((await json("POST", `/api/tasks/${task.id}/done`, BOB)).status).toBe(404);
    expect((await json<Plan>("DELETE", `/api/devices/${dev.id}/tasks/${task.id}`)).body.devices[0]!.taches).toEqual([]);
    expect((await json("DELETE", `/api/devices/${dev.id}/tasks/${task.id}`)).status).toBe(404);
  });
});

describe("labels and history", () => {
  it("makes an appliance's QR label as SVG, and refuses another household's", async () => {
    const { call, json } = await withRoom();
    const d = (await json<Plan>("POST", "/api/devices", ALICE, { type: "ordinateur", nom: "PC", x: 1, y: 1 })).body.devices[0]!;
    expect(d.taches.map((t) => [t.t, t.jours])).toEqual([["Dépoussiérer les filtres et les ventilateurs", 90], ["Changer la pâte thermique", 1095]]);
    const res = await call("GET", `/api/devices/${d.id}/label.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(await res.text()).toMatch(/^<svg[^>]*viewBox/);
    expect((await call("GET", `/api/devices/${d.id}/label.svg`, BOB)).status).toBe(404);
  });

  it("keeps the days a task was done, the latest first", async () => {
    const { json } = await withRoom();
    const d = (await json<Plan>("POST", "/api/devices", ALICE, { type: "aio", x: 1, y: 1 })).body.devices[0]!;
    const t = d.taches[0]!;
    await json("POST", `/api/tasks/${t.id}/done`);
    expect((await json("GET", `/api/tasks/${t.id}/history`)).body).toEqual([TODAY]);
    expect((await json("GET", `/api/tasks/${t.id}/history`, BOB)).status).toBe(404);
  });
});

describe("readings, guide, absence, morning, placement, settings, export", () => {
  it("notes temperature, humidity and feeling per room, dated today and manual", async () => {
    const { json, roomId } = await withRoom();
    const r = (await json<{ readings: { type: string; valeur: number; source: string; date: string }[]; feelings: { texte: string }[] }>("POST", "/api/readings", ALICE, { roomId, temp: 19.46, humidite: 62.4, ressenti: " Un peu froid le matin " })).body;
    expect(r.readings.map((x) => [x.type, x.valeur, x.source, x.date])).toEqual([["temp", 19.5, "manuel", TODAY], ["humidite", 62, "manuel", TODAY]]);
    expect(r.feelings.map((f) => f.texte)).toEqual(["Un peu froid le matin"]);
    expect((await json("POST", "/api/readings", ALICE, { roomId })).body).toMatchObject({ field: "body" });
    expect((await json("POST", "/api/readings", ALICE, { roomId, humidite: 140 })).body).toMatchObject({ field: "humidite" });
    expect((await json("POST", "/api/readings", ALICE, { roomId: "nope", temp: 19 })).body).toMatchObject({ field: "roomId" });
  });

  it("keeps the guide's fields, and an absence with its days", async () => {
    const { json } = await testApp();
    expect((await json("PUT", "/api/guide", ALICE, { wifi: "Box au salon", urgences: "112" })).body).toMatchObject({ wifi: "Box au salon", urgences: "112", poubelles: "" });
    expect((await json("PUT", "/api/guide", ALICE, { chauffage: "19 °C" })).body).toMatchObject({ wifi: "Box au salon", chauffage: "19 °C" });
    expect((await json("GET", "/api/absence")).body).toEqual({ actif: false, debut: TODAY, fin: null });
    expect((await json("PUT", "/api/absence", ALICE, { actif: true, debut: "2026-12-20", fin: "2027-01-03" })).body).toEqual({ actif: true, debut: "2026-12-20", fin: "2027-01-03" });
    expect((await json("PUT", "/api/absence", ALICE, { actif: true, debut: "2026-12-20", fin: "2026-12-01" })).body).toMatchObject({ field: "fin" });
  });

  it("serves the morning card, with Plantes' round when there is one", async () => {
    const { json } = await testApp({ samples: true, tournee: async () => ({ date: TODAY, aVerifier: 2 }) });
    const lines = (await json<{ key: string; text: string }[]>("GET", "/api/morning")).body;
    expect(lines.map((l) => l.key)).toEqual(["entretien", "air", "lumiere", "plantes"]);
    expect(lines[0]!.text).toMatch(/tâches? à faire/);
    expect(lines[3]!.text).toBe("2 plantes à vérifier");
    const alone = await testApp();
    expect((await alone.json<{ text: string }[]>("GET", "/api/morning")).body[3]!.text).toMatch(/n’est pas reliée/);
  });

  it("suggests zones for a plant's light need, and sets aside those out of its range", async () => {
    const { json } = await testApp({ samples: true });
    const r = (await json<{ fits: { fit: string; lumiere: string; source: string }[]; aside: unknown[] }>("GET", "/api/placement?lumiere=forte&mois=6")).body;
    expect(r.fits.length).toBeGreaterThan(0);
    expect(r.fits.every((f) => (f.fit === "oui" ? f.lumiere === "forte" : f.lumiere === "moyenne") && f.source === "estimation")).toBe(true);
    expect((await json("GET", "/api/placement?lumiere=soleil")).body).toMatchObject({ field: "lumiere" });
    expect((await json("GET", "/api/placement?lumiere=forte&tempMin=abc")).body).toMatchObject({ field: "tempMin" });
  });

  it("changes the settings, and exports the household's data", async () => {
    const { json } = await testApp({ samples: true });
    expect((await json("PATCH", "/api/settings", ALICE, { reminderTime: "07:30", timeZone: "Europe/Brussels" })).body).toMatchObject({ reminderTime: "07:30", timeZone: "Europe/Brussels" });
    expect((await json("PATCH", "/api/settings", ALICE, { timeZone: "Mars/Olympus" })).body).toMatchObject({ field: "timeZone" });
    expect((await json("PATCH", "/api/settings", ALICE, { reminderTime: "25:00" })).body).toMatchObject({ field: "reminderTime" });
    const ex = (await json<{ format: string; plan: Plan; guide: object; home: object }>("GET", "/api/account/export")).body;
    expect(ex.format).toBe("maison-export/1");
    expect(ex.plan.rooms).toHaveLength(6);
    expect(ex).toHaveProperty("guide");
    expect(ex).toHaveProperty("absence");
  });
});
