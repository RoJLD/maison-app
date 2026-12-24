// Scenes and automations on a real MQTT broker (in memory): Maison commands an appliance on maison/<address>/set
// with the contract's envelope, and a scene starts on another app's event, never on Maison's own.
import { afterEach, describe, expect, it } from "vitest";
import { connectMaisonBus, type BusLink } from "../src/bus/link.ts";
import { appClient, PASSWORD, publish, startBroker, until } from "./bus-helpers.ts";

let cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const f of cleanup.reverse()) await f();
  cleanup = [];
});

async function setup() {
  const broker = await startBroker();
  cleanup.push(broker.close);
  const link: BusLink = await connectMaisonBus({ env: { HUB_BUS_URL: broker.url, HUB_BUS_PASSWORD: PASSWORD } });
  cleanup.push(() => link.close());
  await until(() => link.status().connected);
  return { broker, link };
}

describe("scenes on the hub's bus (SPEC 5.7)", () => {
  it("sends a command on the appliance's topic, not retained, with the contract's envelope", async () => {
    const { broker, link } = await setup();
    const device = await appClient(broker.url, "plantes"); // any identity reads maison/#
    cleanup.push(() => new Promise((ok) => device.end(false, {}, () => ok(null))));
    const seen: { topic: string; msg: Record<string, unknown>; retain: boolean }[] = [];
    device.on("message", (topic, payload, packet) => seen.push({ topic, msg: JSON.parse(String(payload)), retain: packet.retain }));
    await new Promise((ok) => device.subscribe("maison/#", { qos: 1 }, ok));
    expect(await link.command("salon/lampe-croissance", { etat: "on", niveau: 80 })).toBe(true);
    await until(() => seen.length > 0);
    expect(seen[0]).toMatchObject({ topic: "maison/salon/lampe-croissance/set", retain: false, msg: { type: "set", source: "maison", version: 1, data: { etat: "on", niveau: 80 } } });
    expect(broker.refused).toEqual([]);
    // an address outside the contract is refused before it leaves
    await expect(link.command("salon/+", { etat: "on" })).rejects.toThrow();
  });

  it("hears another app's events, never a state nor Maison's own", async () => {
    const { broker, link } = await setup();
    const heard: string[] = [];
    link.onEvent((t) => heard.push(t));
    const focus = await appClient(broker.url, "focus");
    cleanup.push(() => new Promise((ok) => focus.end(false, {}, () => ok(null))));
    await new Promise((r) => setTimeout(r, 100));
    const msg = (type: string, source: string) => JSON.stringify({ type, source, ts: new Date().toISOString(), version: 1, data: {} });
    await link.event("scene", { sceneId: "s", nom: "Nuit" });
    await publish(focus, "hub/focus/etat/session", msg("etat/session", "focus"));
    await publish(focus, "hub/focus/session_debut", msg("session_debut", "focus"), false);
    await until(() => heard.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(heard).toEqual(["hub/focus/session_debut"]);
  });

  it("does nothing without the bus", async () => {
    const off = await connectMaisonBus({ env: {} });
    expect(await off.command("salon/lampe", { etat: "on" })).toBe(false);
    expect(await off.event("scene", {})).toBe(false);
    off.onEvent(() => { throw new Error("never"); });
  });
});
