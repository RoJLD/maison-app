import { afterEach, describe, expect, it } from "vitest";
import type { Plan, Reading } from "../src/core/types.js";
import { isDeviceName, luxCategory, mesureTopic, worthKeeping, z2mValues } from "../src/core/sensors.js";
import { SensorIngest } from "../src/bus/sensors.ts";
import { connectMaisonBus } from "../src/bus/link.ts";
import type { Sensor } from "../src/store/sensors.ts";
import { measuredBox, sensorsHtml } from "../web/view.js";
import { ALICE, BOB, NOW, testApp, TODAY } from "./app-helpers.ts";
import { appClient, PASSWORD, publish, startBroker, until } from "./bus-helpers.ts";

describe("the sensors' rules (SPEC 3.16)", () => {
  it("reads a Zigbee2MQTT state's known fields, each type once, and leaves out implausible values", () => {
    expect(z2mValues({ temperature: 21.37, humidity: 48, battery: 90, linkquality: 120 })).toEqual([
      { type: "temp", valeur: 21.4, unite: "°C" },
      { type: "humidite", valeur: 48, unite: "%" },
    ]);
    expect(z2mValues({ illuminance_lux: 3200, illuminance: 12345, co2: 900 })).toEqual([{ type: "lux", valeur: 3200, unite: "lx" }, { type: "co2", valeur: 900, unite: "ppm" }]);
    expect(z2mValues({ temperature: -300, humidity: "48" })).toEqual([]);
    expect(z2mValues("ON")).toEqual([]);
    expect(z2mValues([1, 2])).toEqual([]);
  });

  it("keeps a value every 15 minutes or on a real change", () => {
    const t0 = 0, min = 60000;
    expect(worthKeeping(undefined, "temp", 20, t0)).toBe(true);
    expect(worthKeeping({ valeur: 20, at: t0 }, "temp", 20.3, 5 * min)).toBe(false);
    expect(worthKeeping({ valeur: 20, at: t0 }, "temp", 20.6, 5 * min)).toBe(true);
    expect(worthKeeping({ valeur: 20, at: t0 }, "temp", 20, 15 * min)).toBe(true);
    expect(worthKeeping({ valeur: 1000, at: t0 }, "lux", 1200, min)).toBe(false);
    expect(worthKeeping({ valeur: 1000, at: t0 }, "lux", 1300, min)).toBe(true);
  });

  it("names the light from lux, the measurement's topic from the room and zone", () => {
    expect([500, 1000, 4999, 5000].map(luxCategory)).toEqual(["faible", "moyenne", "moyenne", "forte"]);
    expect(mesureTopic({ nom: "Salle de bain" }, { nom: "Rebord fenêtre" }, "humidite")).toBe("maison/salle-de-bain/rebord-fenetre/humidite");
    expect(mesureTopic({ nom: "Salon" }, null, "temp")).toBe("maison/salon/piece/temp");
    expect(["salon_capteur", "0x00158d0001"].every(isDeviceName)).toBe(true);
    expect(["", "bridge", "a/b", "x#", "y+"].some(isDeviceName)).toBe(false);
  });
});

async function withZone() {
  const t = await testApp();
  await t.json("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 });
  const p = (await t.json<Plan>("POST", "/api/zones", ALICE, { nom: "Rebord", x: 1, y: 1 })).body;
  return { ...t, room: p.rooms[0]!.id, zone: p.zones[0]!.id };
}
type View = { capteurs: Sensor[]; detectes: unknown[] };

describe("the sensors' API (SPEC 5.1, 5.8)", () => {
  it("follows a sensor in a zone (its room with it), moves it, refuses a bad name or a second one, removes it", async () => {
    const { json, room, zone } = await withZone();
    const made = await json<View>("POST", "/api/sensors", ALICE, { source: "salon_capteur", zoneId: zone });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ capteurs: [{ id: expect.any(String), source: "salon_capteur", nom: "salon_capteur", roomId: room, zoneId: zone, lastSeen: null }], detectes: [] });
    const id = made.body.capteurs[0]!.id;
    expect((await json<View>("PATCH", `/api/sensors/${id}`, ALICE, { zoneId: null, nom: "Thermomètre" })).body.capteurs[0]).toMatchObject({ nom: "Thermomètre", roomId: room, zoneId: null });
    expect((await json("POST", "/api/sensors", ALICE, { source: "salon_capteur" })).body).toMatchObject({ field: "source" });
    expect((await json("POST", "/api/sensors", ALICE, { source: "a/b" })).body).toMatchObject({ field: "source" });
    expect((await json("POST", "/api/sensors", ALICE, { source: "x", zoneId: "nope" })).body).toMatchObject({ field: "zoneId" });
    expect((await json("PATCH", `/api/sensors/${id}`, ALICE, { source: "y" })).body).toMatchObject({ field: "source" });
    expect((await json("PATCH", `/api/sensors/${id}`, BOB, { nom: "Z" })).status).toBe(404);
    expect((await json<View>("DELETE", `/api/sensors/${id}`)).body.capteurs).toEqual([]);
  });
});

describe("the sensors' ingestion (SPEC 5.8)", () => {
  it("lists an unknown device as detected, then records a followed one's readings where it stands, and republishes them", async () => {
    const { json, store, zone } = await withZone();
    const sent: [string, string, Record<string, unknown>][] = [];
    let now = NOW;
    const ingest = new SensorIngest(store, { mesure: async (topic, type, data) => { sent.push([topic, type, data]); return true; } }, () => now);
    expect(await ingest.message("salon_capteur", { temperature: 21.4, humidity: 41, battery: 80 })).toBe(0);
    expect(ingest.detected()).toEqual([{ source: "salon_capteur", mesures: ["temp", "humidite"], vu: NOW.toISOString() }]);
    await json("POST", "/api/sensors", ALICE, { source: "salon_capteur", zoneId: zone });
    expect(ingest.detected(new Set(["salon_capteur"]))).toEqual([]);
    expect(await ingest.message("salon_capteur", { temperature: 21.4, humidity: 41 })).toBe(2);
    // a minute later, nothing moved: nothing kept; 20 minutes later, kept again
    now = new Date(NOW.getTime() + 60000);
    expect(await ingest.message("salon_capteur", { temperature: 21.5, humidity: 41 })).toBe(0);
    now = new Date(NOW.getTime() + 20 * 60000);
    expect(await ingest.message("salon_capteur", { temperature: 21.5 })).toBe(1);
    const readings = (await json<{ readings: Reading[] }>("GET", "/api/readings")).body.readings;
    expect(readings.map((r) => [r.type, r.valeur, r.source, r.zoneId, r.date])).toEqual([
      ["temp", 21.4, "capteur", zone, TODAY], ["humidite", 41, "capteur", zone, TODAY], ["temp", 21.5, "capteur", zone, TODAY],
    ]);
    expect(sent[0]).toEqual(["maison/salon/rebord/temp", "temp", { valeur: 21.4, unite: "°C", source: "capteur" }]);
    expect((await json<View>("GET", "/api/sensors")).body.capteurs[0]!.lastSeen).toBe(now.toISOString());
  });

  it("keeps no reading for a sensor that is not placed", async () => {
    const { json, store } = await withZone();
    await json("POST", "/api/sensors", ALICE, { source: "nulle_part" });
    const ingest = new SensorIngest(store, { mesure: async () => true });
    expect(await ingest.message("nulle_part", { temperature: 19 })).toBe(0);
    expect((await json<{ readings: Reading[] }>("GET", "/api/readings")).body.readings).toEqual([]);
  });
});

let cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const f of cleanup.reverse()) await f();
  cleanup = [];
});

describe("the sensors on a real broker", () => {
  it("hears Zigbee2MQTT's raw state and publishes a measurement, retained, in the contract's envelope", async () => {
    const broker = await startBroker();
    cleanup.push(broker.close);
    const link = await connectMaisonBus({ env: { HUB_BUS_URL: broker.url, HUB_BUS_PASSWORD: PASSWORD } });
    cleanup.push(() => link.close());
    await until(() => link.status().connected);
    const heard: [string, unknown][] = [];
    link.onZigbee((name, payload) => heard.push([name, payload]));
    const z2m = await appClient(broker.url, "zigbee2mqtt");
    cleanup.push(() => new Promise((ok) => z2m.end(false, {}, () => ok(null))));
    await new Promise((r) => setTimeout(r, 100));
    await publish(z2m, "zigbee2mqtt/bridge/state", '{"state":"online"}');
    await publish(z2m, "zigbee2mqtt/salon_capteur", '{"temperature":21.4,"humidity":41}', false);
    await until(() => heard.length > 0);
    expect(heard).toEqual([["salon_capteur", { temperature: 21.4, humidity: 41 }]]);
    const seen: { topic: string; retain: boolean; msg: Record<string, unknown> }[] = [];
    z2m.on("message", (topic, payload, packet) => seen.push({ topic, retain: packet.retain, msg: JSON.parse(String(payload)) }));
    expect(await link.mesure("maison/salon/rebord/temp", "temp", { valeur: 21.4, unite: "°C", source: "capteur" })).toBe(true);
    await new Promise((ok) => z2m.subscribe("maison/#", { qos: 1 }, ok));
    await until(() => seen.length > 0);
    expect(seen[0]).toMatchObject({ topic: "maison/salon/rebord/temp", retain: true, msg: { type: "temp", source: "maison", version: 1, data: { valeur: 21.4 } } });
    expect(broker.refused).toEqual([]);
  });
});

describe("the sensors' card and the zone's measured box", () => {
  const plan = { rooms: [{ id: "r", nom: "Salon" }], zones: [{ id: "z", roomId: "r", nom: "Rebord" }], devices: [] };
  it("shows what a zone's sensor measured last, the light's category from its lux", () => {
    const html = measuredBox([
      { zoneId: "z", type: "lux", valeur: 3200, date: "2026-12-07", source: "capteur", recordedAt: "a" },
      { zoneId: "z", type: "lux", valeur: 800, date: "2026-12-06", source: "capteur", recordedAt: "b" },
      { zoneId: "other", type: "temp", valeur: 19, date: "2026-12-07", source: "capteur" },
    ], "z");
    expect(html).toContain("3200 lx → <span class=\"chip l-moyenne\">moyenne</span>");
    expect(html).not.toContain("800");
    expect(measuredBox([], "z")).toBe("");
  });
  it("lists the sensors with their place, and the devices heard to follow", () => {
    const html = sensorsHtml({ capteurs: [{ id: "s", source: "salon_capteur", nom: "Thermo <x>", roomId: "r", zoneId: "z", lastSeen: null }], detectes: [{ source: "0xabc", mesures: ["temp"], vu: "x" }] }, plan);
    expect(html).toContain("Thermo &lt;x&gt;");
    expect(html).toContain("<code>zigbee2mqtt/salon_capteur</code>");
    expect(html).toContain('<option value="z" selected>Salon › Rebord</option>');
    expect(html).toContain('data-a="addSensor" data-src="0xabc"');
    expect(sensorsHtml(null, plan)).toContain("Aucun appareil Zigbee entendu");
  });
});
