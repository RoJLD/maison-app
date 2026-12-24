import { describe, expect, it } from "vitest";
import type { Plan, Reading } from "../src/core/types.js";
import { commandOf, isAddress, isSceneEvent, sceneCommands, sceneDue, slug, suggestAddress, suggestScenes, type Scene } from "../src/core/scenes.js";
import { automationCommand, decide, type Automation } from "../src/core/automations.js";
import { automationPass, sceneEvent } from "../src/bus/automations.ts";
import type { Commander } from "../src/bus/link.ts";
import { ALICE, BOB, recordingBus, testApp, TODAY } from "./app-helpers.ts";

const home = { latitude: 48.85, nord: 0, hauteur: 2.5, longitude: null, timeZone: "Europe/Paris" };
/** A study without a window, a living room with a south window, a bedroom; each with its appliances. */
const plan: Plan = {
  rooms: [
    { id: "bureau", nom: "Bureau", usage: "bureau", x: 0, y: 0, w: 3, h: 3 },
    { id: "salon", nom: "Salon", usage: "salon", x: 3, y: 0, w: 4, h: 4 },
    { id: "chambre", nom: "Chambre", usage: "chambre", x: 7, y: 0, w: 3, h: 3 },
  ],
  zones: [
    { id: "z-bureau", roomId: "bureau", nom: "Étagère", x: 1.5, y: 1.5 },
    { id: "z-salon", roomId: "salon", nom: "Rebord", x: 5, y: 3.3 },
  ],
  windows: [{ id: "w", roomId: "salon", mur: "s", pos: 0.5, largeur: 1.2, obstacles: null }],
  devices: [
    { id: "lampe-bureau", roomId: "bureau", type: "lampe", nom: "Lampe du bureau", x: 1, y: 1, taches: [], sourceId: "bureau/lampe" },
    { id: "lampe-chambre", roomId: "chambre", type: "lampe", nom: "Chevet", x: 8, y: 1, taches: [] },
    { id: "store-chambre", roomId: "chambre", type: "store", nom: "Store", x: 8, y: 2, taches: [] },
    { id: "humi", roomId: "salon", type: "humidificateur", nom: "Humidificateur", x: 4, y: 1, taches: [] },
  ],
};
const reading = (roomId: string, type: Reading["type"], valeur: number, date = TODAY): Reading => ({ roomId, type, valeur, date, source: "capteur" });
const ctx = (o: { today?: string; time?: string; readings?: Reading[] } = {}) => ({ plan, home, readings: o.readings ?? [], today: o.today ?? TODAY, time: o.time ?? "10:00" });
const auto = (o: Partial<Automation>): Automation => ({ id: "a", kind: "croissance", deviceId: null, zoneId: null, roomId: null, params: {}, actif: true, etat: null, ...o });

describe("scenes' rules (SPEC 3.14)", () => {
  it("names an appliance on the bus as the kit does", async () => {
    // the kit's own slug, loaded by its URL so the type check does not walk the kit's plain JS
    const kit = (await import(new URL("../bus/bus.js", import.meta.url).href)) as { slug: (s: string) => string; isSegment: (s: string) => boolean };
    for (const s of ["Salle de bain", "Cœur d’Œillet", "  Lampe -- n°2 ", "Été", "x".repeat(80)]) expect(slug(s)).toBe(kit.slug(s));
    expect(suggestAddress({ nom: "Salle de bain" }, { nom: "Lampe miroir" })).toBe("salle-de-bain/lampe-miroir");
    expect(suggestAddress({ nom: "!!" }, { nom: "" })).toBe("piece/appareil");
    expect(isAddress("salon/lampe-croissance")).toBe(true);
    for (const bad of ["salon", "salon/lampe/set", "Salon/lampe", "salon/+", "salon/#", 3]) expect(isAddress(bad)).toBe(false);
  });

  it("accepts another app's event as a trigger, never Maison's own nor a state", () => {
    expect(isSceneEvent("hub/focus/session_debut")).toBe(true);
    expect(isSceneEvent("hub/plantes/soif")).toBe(true);
    for (const bad of ["hub/maison/absence", "hub/plantes/etat", "hub/plantes/etat/tournee", "maison/salon/lampe/set", "hub/focus/+"]) expect(isSceneEvent(bad)).toBe(false);
  });

  it("runs a timed scene once a day, within an hour of its time", () => {
    const s = { heure: "07:00", lastRun: null };
    expect(sceneDue(s, TODAY, "06:59")).toBe(false);
    expect(sceneDue(s, TODAY, "07:00")).toBe(true);
    expect(sceneDue(s, TODAY, "08:00")).toBe(true);
    expect(sceneDue(s, TODAY, "08:01")).toBe(false);
    expect(sceneDue({ ...s, lastRun: TODAY }, TODAY, "07:05")).toBe(false);
    expect(sceneDue({ heure: null }, TODAY, "07:05")).toBe(false);
  });

  it("turns a scene into commands: an address each, none for an appliance without one", () => {
    const scene: Scene = { id: "s", nom: "Nuit", actions: [{ deviceId: "lampe-bureau", etat: "off" }, { deviceId: "store-chambre", niveau: 0 }, { deviceId: "gone", etat: "off" }], absence: null, heure: null, evenement: null };
    expect(sceneCommands(scene, plan).map((c) => [c.device.id, c.address, c.data])).toEqual([
      ["lampe-bureau", "bureau/lampe", { etat: "off" }],
      ["store-chambre", null, { niveau: 0 }],
    ]);
    expect(commandOf({ deviceId: "x", etat: "on", niveau: 100, transition: 900 })).toEqual({ etat: "on", niveau: 100, transition: 900 });
  });

  it("suggests concentration, night, absence and wake-up from the plan's appliances", () => {
    const s = suggestScenes(plan);
    expect(s.map((x) => x.nom)).toEqual(["Concentration", "Nuit", "Absence", "Réveil"]);
    expect(s[0]).toMatchObject({ actions: [{ deviceId: "lampe-bureau", etat: "on", niveau: 100 }], evenement: "hub/focus/session_debut" });
    expect(s[2]!.absence).toBe(true);
    expect(s[3]).toMatchObject({ heure: "07:00", actions: [{ deviceId: "lampe-chambre", etat: "on", niveau: 100, transition: 900 }, { deviceId: "store-chambre", niveau: 100 }] });
    expect(suggestScenes({ rooms: [], devices: [] })).toEqual([]);
  });
});

describe("automations' rules, each decision explained (SPEC 3.15)", () => {
  it("lights the grow lamp in its hours when the zone's light is low", () => {
    const a = auto({ kind: "croissance", deviceId: "lampe-bureau", zoneId: "z-bureau" });
    expect(decide(a, ctx({ time: "10:00" }))).toMatchObject({ etat: "on", pourquoi: expect.stringContaining("Lumière faible estimée sur « Étagère »") });
    expect(decide(a, ctx({ time: "07:59" }))).toMatchObject({ etat: "off", pourquoi: "Hors des heures d’éclairage (08:00–20:00)." });
    expect(decide({ ...a, params: { debut: "06:00", fin: "08:00" } }, ctx({ time: "07:00" })).etat).toBe("on");
    expect(decide({ ...a, zoneId: "z-salon" }, ctx({ today: "2026-07-07", time: "10:00" }))).toMatchObject({ etat: "off", pourquoi: expect.stringContaining("la lampe n’est pas utile") });
    expect(decide({ ...a, zoneId: null }, ctx()).etat).toBeNull();
  });

  it("runs the humidifier under its threshold, stops it 5 points above, keeps it between, and reads no stale value", () => {
    const a = auto({ kind: "humidite", deviceId: "humi" });
    expect(decide(a, ctx({ readings: [reading("salon", "humidite", 38)] }))).toMatchObject({ etat: "on", pourquoi: "Air à 38 % dans « Salon » (capteur), sous le seuil de 45 %." });
    expect(decide(a, ctx({ readings: [reading("salon", "humidite", 50)] })).etat).toBe("off");
    expect(decide({ ...a, etat: "on" }, ctx({ readings: [reading("salon", "humidite", 47)] })).etat).toBe("on");
    expect(decide({ ...a, etat: "off" }, ctx({ readings: [reading("salon", "humidite", 47)] })).etat).toBe("off");
    expect(decide(a, ctx({ readings: [reading("salon", "humidite", 30, "2026-12-01")] }))).toMatchObject({ etat: null, pourquoi: expect.stringContaining("Aucune mesure d’humidité récente") });
  });

  it("lowers the blind when the summer sun reaches its zone, and only in the hot season", () => {
    const a = auto({ kind: "store", deviceId: "store-chambre", zoneId: "z-salon" });
    // 13:00 in July without a longitude is solar noon: the sun due south, high, through the south window onto the sill zone
    expect(decide(a, ctx({ today: "2026-07-07", time: "13:00" }))).toMatchObject({ etat: "on", pourquoi: "Soleil direct sur « Rebord » à 13:00 (estimation) : store baissé." });
    expect(decide(a, ctx({ today: "2026-07-07", time: "21:30" })).etat).toBe("off");
    expect(decide(a, ctx({ today: "2026-12-07", time: "13:00" }))).toMatchObject({ etat: "off", pourquoi: expect.stringContaining("Hors de la saison chaude") });
  });

  it("asks to air a room when its CO2 rises, until it falls 200 ppm under", () => {
    const a = auto({ kind: "aeration", roomId: "bureau" });
    expect(decide(a, ctx({ readings: [reading("bureau", "co2", 1400)] }))).toMatchObject({ etat: "on", pourquoi: "CO2 à 1400 ppm dans « Bureau », au-dessus de 1000 : aère." });
    expect(decide({ ...a, etat: "on" }, ctx({ readings: [reading("bureau", "co2", 900)] })).etat).toBe("on");
    expect(decide({ ...a, etat: "on" }, ctx({ readings: [reading("bureau", "co2", 750)] })).etat).toBe("off");
    expect(decide(a, ctx()).etat).toBeNull();
  });

  it("commands a lamp or a humidifier on and off, a blind by its opening, and nothing for an alert", () => {
    expect(automationCommand("croissance", "on")).toEqual({ etat: "on" });
    expect(automationCommand("store", "on")).toEqual({ niveau: 0 });
    expect(automationCommand("store", "off")).toEqual({ niveau: 100 });
    expect(automationCommand("aeration", "on")).toBeNull();
  });
});

/** A plan of one study with a lamp, through the API. */
async function withLamp(commander?: Commander) {
  const t = await testApp(commander ? { commander } : {});
  await t.json("POST", "/api/rooms", ALICE, { nom: "Bureau", usage: "bureau", x: 0, y: 0, w: 3, h: 3 });
  await t.json("POST", "/api/zones", ALICE, { nom: "Étagère", x: 1.5, y: 1.5 });
  const p = (await t.json<Plan>("POST", "/api/devices", ALICE, { type: "lampe", nom: "Lampe", x: 1, y: 1 })).body;
  return { ...t, lampe: p.devices[0]!.id, zone: p.zones[0]!.id, room: p.rooms[0]!.id };
}

describe("the scenes' and automations' API (SPEC 5.7)", () => {
  it("sets an appliance's bus address, refuses a bad one or one already taken", async () => {
    const { json, lampe } = await withLamp();
    expect((await json<Plan>("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "bureau/lampe" })).body.devices[0]).toMatchObject({ sourceId: "bureau/lampe" });
    expect((await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "Bureau/Lampe" })).body).toMatchObject({ field: "sourceId" });
    const p = (await json<Plan>("POST", "/api/devices", ALICE, { type: "lampe", nom: "Autre", x: 2, y: 2 })).body;
    expect((await json("PATCH", `/api/devices/${p.devices[1]!.id}`, ALICE, { sourceId: "bureau/lampe" })).body).toMatchObject({ field: "sourceId" });
    expect((await json<Plan>("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: null })).body.devices[0]!.sourceId).toBeNull();
  });

  it("keeps scenes, refuses a foreign appliance or a bad trigger, and suggests from the plan", async () => {
    const { json, lampe } = await withLamp();
    const made = await json<Scene[]>("POST", "/api/scenes", ALICE, { nom: "Concentration", actions: [{ deviceId: lampe, etat: "on", niveau: 100 }], evenement: "hub/focus/session_debut" });
    expect(made.status).toBe(201);
    expect(made.body).toEqual([{ id: expect.any(String), nom: "Concentration", actions: [{ deviceId: lampe, etat: "on", niveau: 100 }], absence: null, heure: null, evenement: "hub/focus/session_debut", lastRun: null }]);
    const id = made.body[0]!.id;
    expect((await json<Scene[]>("PATCH", `/api/scenes/${id}`, ALICE, { heure: "07:30", evenement: null })).body[0]).toMatchObject({ heure: "07:30", evenement: null });
    expect((await json("POST", "/api/scenes", ALICE, { nom: "X", actions: [{ deviceId: "nope", etat: "on" }] })).body).toMatchObject({ field: "actions[0].deviceId" });
    expect((await json("POST", "/api/scenes", ALICE, { nom: "X", actions: [{ deviceId: lampe }] })).body).toMatchObject({ field: "actions[0]" });
    expect((await json("POST", "/api/scenes", ALICE, { nom: "X", evenement: "hub/maison/absence" })).body).toMatchObject({ field: "evenement" });
    expect((await json("POST", "/api/scenes", ALICE, { nom: "X", heure: "7h" })).body).toMatchObject({ field: "heure" });
    expect((await json("PATCH", `/api/scenes/${id}`, BOB, { nom: "Y" })).status).toBe(404);
    expect((await json<{ nom: string }[]>("GET", "/api/scenes/suggestions")).body.map((s) => s.nom)).toEqual(["Concentration", "Nuit", "Absence"]);
    expect((await json<Scene[]>("DELETE", `/api/scenes/${id}`)).body).toEqual([]);
  });

  it("runs a scene on the bus: a command per appliance with an address, the absence, the event", async () => {
    const { bus, commands, events } = recordingBus();
    const { json, lampe } = await withLamp(bus);
    await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "bureau/lampe" });
    const [s] = (await json<Scene[]>("POST", "/api/scenes", ALICE, { nom: "Absence", actions: [{ deviceId: lampe, etat: "off" }], absence: true })).body;
    expect((await json("POST", `/api/scenes/${s!.id}/run`)).body).toEqual({ sent: 1, sansAdresse: [], echecs: 0, absence: { actif: true, debut: TODAY, fin: null } });
    expect(commands).toEqual([["bureau/lampe", { etat: "off" }]]);
    expect(events).toEqual([["scene", { sceneId: s!.id, nom: "Absence" }]]);
    expect((await json("GET", "/api/absence")).body).toMatchObject({ actif: true });
  });

  it("says what did not go out: an appliance without an address, the bus away", async () => {
    const { bus } = recordingBus(false);
    const { json, lampe } = await withLamp(bus);
    const [s] = (await json<Scene[]>("POST", "/api/scenes", ALICE, { nom: "Nuit", actions: [{ deviceId: lampe, etat: "off" }] })).body;
    expect((await json("POST", `/api/scenes/${s!.id}/run`)).body).toMatchObject({ sent: 0, sansAdresse: ["Lampe"], echecs: 0 });
    await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "bureau/lampe" });
    expect((await json("POST", `/api/scenes/${s!.id}/run`)).body).toMatchObject({ sent: 0, sansAdresse: [], echecs: 1 });
  });

  it("keeps automations checked against their kind, decides them on demand and commands on a change only", async () => {
    const { bus, commands } = recordingBus();
    const { json, lampe, zone, room } = await withLamp(bus);
    await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "bureau/lampe" });
    expect((await json("POST", "/api/automations", ALICE, { kind: "croissance", deviceId: lampe })).body).toMatchObject({ field: "zoneId" });
    expect((await json("POST", "/api/automations", ALICE, { kind: "humidite", deviceId: lampe })).body).toMatchObject({ field: "deviceId" });
    expect((await json("POST", "/api/automations", ALICE, { kind: "aeration", roomId: room, params: { seuil: 50 } })).body).toMatchObject({ field: "params.seuil" });
    expect((await json("POST", "/api/automations", ALICE, { kind: "croissance", deviceId: lampe, zoneId: zone, params: { seuil: 3 } })).body).toMatchObject({ field: "params.seuil" });
    const made = await json<Automation[]>("POST", "/api/automations", ALICE, { kind: "croissance", deviceId: lampe, zoneId: zone, params: { debut: "08:00", fin: "20:00" } });
    expect(made.status).toBe(201);
    // 11:00 in Paris, a study without a window: the lamp goes on, once
    const [a] = (await json<(Automation & { pourquoi: string })[]>("POST", "/api/automations/check")).body;
    expect(a).toMatchObject({ etat: "on", pourquoi: expect.stringContaining("Lumière faible") });
    await json("POST", "/api/automations/check");
    expect(commands).toEqual([["bureau/lampe", { etat: "on" }]]);
    // a change of settings starts its decisions again
    expect((await json<Automation[]>("PATCH", `/api/automations/${a!.id}`, ALICE, { params: { fin: "10:30" } })).body[0]).toMatchObject({ etat: null, params: { debut: "08:00", fin: "10:30" } });
    await json("POST", "/api/automations/check");
    expect(commands).toEqual([["bureau/lampe", { etat: "on" }], ["bureau/lampe", { etat: "off" }]]);
    expect((await json("PATCH", `/api/automations/${a!.id}`, ALICE, { kind: "store" })).body).toMatchObject({ field: "kind" });
    expect((await json("DELETE", `/api/automations/${a!.id}`, BOB)).status).toBe(404);
    expect((await json<Automation[]>("DELETE", `/api/automations/${a!.id}`)).body).toEqual([]);
  });

  it("keeps a decision unsent when the bus is away, and sends it at the next pass", async () => {
    const rec = recordingBus(false);
    const { json, lampe, zone, store } = await withLamp(rec.bus);
    await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "bureau/lampe" });
    await json("POST", "/api/automations", ALICE, { kind: "croissance", deviceId: lampe, zoneId: zone });
    const [a] = (await json<(Automation & { pourquoi: string })[]>("POST", "/api/automations/check")).body;
    expect(a).toMatchObject({ etat: null, pourquoi: expect.stringContaining("Non envoyé : le bus ne répond pas") });
    rec.bus.up = true;
    expect(await automationPass({ store, bus: rec.bus })).toEqual({ decided: 1, sent: 1, scenes: 0 });
    expect(rec.commands).toEqual([["bureau/lampe", { etat: "on" }]]);
  });

  it("runs a timed scene in the job's pass once a day, and a scene on another app's event", async () => {
    const rec = recordingBus();
    const { json, lampe, store } = await withLamp(rec.bus);
    await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "bureau/lampe" });
    // 11:00 in Paris: a 10:30 scene is due, a 12:00 one is not
    await json("POST", "/api/scenes", ALICE, { nom: "Matin", actions: [{ deviceId: lampe, etat: "on" }], heure: "10:30" });
    await json("POST", "/api/scenes", ALICE, { nom: "Midi", actions: [{ deviceId: lampe, etat: "off" }], heure: "12:00" });
    await json("POST", "/api/scenes", ALICE, { nom: "Focus", actions: [{ deviceId: lampe, niveau: 100 }], evenement: "hub/focus/session_debut" });
    expect((await automationPass({ store, bus: rec.bus })).scenes).toBe(1);
    expect((await automationPass({ store, bus: rec.bus })).scenes).toBe(0);
    expect(await sceneEvent({ store, bus: rec.bus }, "hub/focus/session_debut")).toBe(1);
    expect(await sceneEvent({ store, bus: rec.bus }, "hub/plantes/soif")).toBe(0);
    expect(rec.commands).toEqual([["bureau/lampe", { etat: "on" }], ["bureau/lampe", { niveau: 100 }]]);
  });

  it("puts the scenes and automations in the account's export", async () => {
    const { json, lampe, zone } = await withLamp();
    await json("POST", "/api/scenes", ALICE, { nom: "Nuit", actions: [{ deviceId: lampe, etat: "off" }] });
    await json("POST", "/api/automations", ALICE, { kind: "croissance", deviceId: lampe, zoneId: zone });
    const ex = (await json<{ scenes: Scene[]; automations: Automation[] }>("GET", "/api/account/export")).body;
    expect(ex.scenes.map((s) => s.nom)).toEqual(["Nuit"]);
    expect(ex.automations.map((a) => a.kind)).toEqual(["croissance"]);
  });
});
