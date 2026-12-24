// Maison on the hub's bus against an in-memory MQTT broker (aedes) that, like the hub's Mosquitto, admits only the
// apps' identities with their password and lets each publish under its own grants (hub-apps docs/bus.md).
import type { MqttClient } from "mqtt";
import { afterEach, describe, expect, it } from "vitest";
import { createMaison } from "../src/api/maison.ts";
import { absenceData, connectMaisonBus, passwordVar, roundOf, TOURNEE_TOPIC, type BusLink } from "../src/bus/link.ts";
import { todayIn } from "../src/core/days.js";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { absenceHtml } from "../web/view.js";
import { memoryDb } from "./app-helpers.ts";
import { appClient, PASSWORD, publish, startBroker, until } from "./bus-helpers.ts";

/** Plantes' side: a plain MQTT client as the identity « plantes ». */
const plantes = (url: string): Promise<MqttClient> => appClient(url, "plantes");
const round = (date: string, aVerifier: number) =>
  JSON.stringify({ type: "etat/tournee", source: "plantes", ts: new Date().toISOString(), version: 1, data: { date, aVerifier, plantes: [] } });

const env = (url: string, password = PASSWORD) => ({ HUB_BUS_URL: url, HUB_BUS_PASSWORD: password });
const TODAY = todayIn("Europe/Paris");

let cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const f of cleanup.reverse()) await f();
  cleanup = [];
});
async function link(url: string, password = PASSWORD): Promise<BusLink> {
  const l = await connectMaisonBus({ env: env(url, password) });
  cleanup.push(() => l.close());
  return l;
}

describe("Maison without the bus", () => {
  it("is off without HUB_BUS_URL, and says why; every call does nothing", async () => {
    const l = await connectMaisonBus({ env: {} });
    expect(l.status()).toEqual({ enabled: false, connected: false, why: "HUB_BUS_URL is not set", tournee: null });
    expect(await l.publishAbsence({ actif: true, debut: TODAY, fin: null })).toBe(false);
    expect(await l.tournee()).toBeNull();
  });

  it("reads its own HUB_BUS_PASSWORD_MAISON before HUB_BUS_PASSWORD, which is the bridge's", async () => {
    const b = await startBroker();
    cleanup.push(b.close);
    const own = await connectMaisonBus({ env: { HUB_BUS_URL: b.url, HUB_BUS_PASSWORD_MAISON: PASSWORD, HUB_BUS_PASSWORD: "the-bridge-one" } }); // gitleaks:allow (a made-up value)
    cleanup.push(() => own.close());
    await until(() => own.status().connected);
    const shared = await link(b.url);
    await until(() => shared.status().connected);
    expect(passwordVar("maison")).toBe("HUB_BUS_PASSWORD_MAISON");
    expect(passwordVar("deep-work")).toBe("HUB_BUS_PASSWORD_DEEP_WORK");
  });

  it("keeps working when the broker refuses it (no password yet)", async () => {
    const b = await startBroker();
    cleanup.push(b.close);
    const l = await link(b.url, "not-the-password");
    await new Promise((r) => setTimeout(r, 200));
    expect(l.status()).toMatchObject({ enabled: true, connected: false });
    expect(await l.tournee()).toBeNull();
  });
});

describe("Maison on the bus", () => {
  it("gets Plantes' retained round when it connects, and the next ones, and forgets it when Plantes clears it", async () => {
    const b = await startBroker();
    cleanup.push(b.close);
    const p = await plantes(b.url);
    cleanup.push(() => p.endAsync());
    await publish(p, TOURNEE_TOPIC, round("2026-12-06", 2));
    const l = await link(b.url);
    await until(() => l.status().tournee === "2026-12-06");
    expect(l.status()).toMatchObject({ enabled: true, connected: true, why: "" });
    await publish(p, TOURNEE_TOPIC, round(TODAY, 3));
    await until(async () => (await l.tournee())?.aVerifier === 3);
    expect(await l.tournee()).toEqual({ date: TODAY, aVerifier: 3 });
    // a message that is not a round is set aside, the last good one kept
    await publish(p, TOURNEE_TOPIC, JSON.stringify({ type: "etat/tournee", source: "plantes", ts: new Date().toISOString(), version: 1, data: { date: TODAY } }));
    await new Promise((r) => setTimeout(r, 150));
    expect((await l.tournee())?.aVerifier).toBe(3);
    await publish(p, TOURNEE_TOPIC, "");
    await until(async () => (await l.tournee()) === null);
  });

  it("puts the round on the morning card, and publishes the absence when it changes, as its own identity", async () => {
    const b = await startBroker();
    cleanup.push(b.close);
    const p = await plantes(b.url);
    cleanup.push(() => p.endAsync());
    const heard: { topic: string; msg: { type: string; source: string; version: number; data: unknown } }[] = [];
    p.on("message", (topic, payload) => heard.push({ topic, msg: JSON.parse(payload.toString()) }));
    await p.subscribeAsync("hub/maison/#", { qos: 1 });
    await publish(p, TOURNEE_TOPIC, round(TODAY, 3));

    const l = await link(b.url);
    await until(() => l.status().tournee === TODAY);
    const app = createMaison({ db: sqliteDb(memoryDb()), auth: { mode: "local", userId: "local" }, samples: false, bus: l });
    const card = (await (await app.request("/api/morning")).json()) as { key: string; text: string }[];
    expect(card.find((x) => x.key === "plantes")?.text).toBe("3 plantes à vérifier");
    expect(await (await app.request("/api/bus")).json()).toEqual({ enabled: true, connected: true, why: "", tournee: TODAY });

    const put = (a: object) => app.request("/api/absence", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(a) });
    expect((await put({ actif: true, debut: TODAY, fin: "2026-12-31" })).status).toBe(200);
    await until(() => heard.length === 1);
    expect(heard[0]!.topic).toBe("hub/maison/absence");
    expect(heard[0]!.msg).toMatchObject({ type: "absence", source: "maison", version: 1, data: { actif: true, debut: TODAY, fin: "2026-12-31" } });
    await put({ actif: true, debut: TODAY, fin: "2026-12-31" }); // the same: nothing published
    await put({ actif: false, debut: TODAY });
    await until(() => heard.length === 2);
    await new Promise((r) => setTimeout(r, 150));
    expect(heard.map((h) => h.msg.data)).toEqual([{ actif: true, debut: TODAY, fin: "2026-12-31" }, { actif: false, debut: TODAY }]);
    expect(b.refused).toEqual([]);
  });
});

describe("the bus link's pieces", () => {
  it("reads a round only with a day and a count", () => {
    expect(roundOf({ date: "2026-12-07", aVerifier: 0, plantes: [] })).toEqual({ date: "2026-12-07", aVerifier: 0 });
    for (const bad of [null, "x", { date: "07/12/2026", aVerifier: 1 }, { date: "2026-12-07", aVerifier: -1 }, { date: "2026-12-07", aVerifier: 1.5 }, { date: "2026-12-07" }]) {
      expect(roundOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("sends the absence as the catalogue's maison/absence v1 data", () => {
    expect(absenceData({ actif: true, debut: "2026-12-20", fin: null })).toEqual({ actif: true, debut: "2026-12-20" });
    expect(absenceData({ actif: true, debut: "2026-12-20", fin: "2027-01-03" })).toEqual({ actif: true, debut: "2026-12-20", fin: "2027-01-03" });
  });

  it("answers the bus' state on a server without the bus, and the page says what happens to the absence", async () => {
    const app = createMaison({ db: sqliteDb(memoryDb()), auth: { mode: "local", userId: "local" }, samples: false });
    expect(await (await app.request("/api/bus")).json()).toMatchObject({ enabled: false, connected: false });
    const a = { actif: true, debut: "2026-12-20", fin: null };
    expect(absenceHtml(a, null)).toContain("n’est pas relié");
    expect(absenceHtml(a, { enabled: true, connected: false })).toContain("partira à son retour");
    expect(absenceHtml(a, { enabled: true, connected: true })).toContain("Relié au bus du hub");
    expect(absenceHtml(a, null)).toContain('id="abs-actif" checked');
    expect(absenceHtml({ actif: false, debut: "2026-12-20", fin: "2026-12-31" }, null)).toContain('id="abs-fin" type="date" value="2026-12-31"');
  });
});
