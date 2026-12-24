// An in-memory MQTT broker (aedes) that, like the hub's Mosquitto, admits only the apps' identities with their password
// and lets each publish under its own grants (hub-apps docs/bus.md); and another app's side, a plain MQTT client.
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:net";
import { Aedes } from "aedes";
import mqtt, { type MqttClient } from "mqtt";

/** A fresh value per run, for the in-memory broker only. */
export const PASSWORD = randomBytes(12).toString("hex"); // gitleaks:allow
/** The identities' publish grants, as the hub generates them from the manifests (Maison's maison/#). */
export const GRANTS: Record<string, string[]> = { maison: ["hub/maison/#", "maison/#"], plantes: ["hub/plantes/#"], focus: ["hub/focus/#"], zigbee2mqtt: ["zigbee2mqtt/#"] };

const match = (filter: string, topic: string) => {
  const f = filter.split("/"), t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (f[i] !== "+" && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
};

export async function startBroker() {
  const refused: string[] = [];
  const broker = await Aedes.createBroker({
    authenticate: (client, username, password, done) => {
      const ok = Boolean(username && GRANTS[username]) && String(password ?? "") === PASSWORD;
      if (ok) (client as unknown as { user: string }).user = username!;
      done(null, ok);
    },
    authorizePublish: (client, packet, done) => {
      const user = (client as unknown as { user?: string } | null)?.user ?? "";
      if ((GRANTS[user] ?? []).some((g) => match(g, packet.topic))) return done(null);
      refused.push(`${user} ${packet.topic}`);
      return done(new Error("acl"));
    },
  });
  const server: Server = createServer(broker.handle as never);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `mqtt://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url, refused, close: () => new Promise<void>((ok) => broker.close(() => server.close(() => ok()))) };
}

export const until = async (fn: () => boolean | Promise<boolean>, ms = 3000) => {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** Another app's side: a plain MQTT client as its identity. */
export async function appClient(url: string, app: string): Promise<MqttClient> {
  const c = mqtt.connect(url, { username: app, password: PASSWORD, clientId: `${app}-${randomBytes(4).toString("hex")}` });
  await new Promise<void>((ok, ko) => { c.once("connect", () => ok()); c.once("error", ko); });
  return c;
}

export const publish = (c: MqttClient, topic: string, payload: string, retain = true) =>
  new Promise<void>((ok) => c.publish(topic, payload, { qos: 1, retain }, () => ok()));
