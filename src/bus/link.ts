// Maison on the hub's bus (SPEC §5.5, hub-apps docs/bus.md) through the kit's client (bus/node.js), as the identity
// « maison »: it publishes hub/maison/absence when the absence changes, and keeps Plantes' retained round of the day
// (hub/plantes/etat/tournee) for the morning card and the reminder. Without HUB_BUS_URL, or while the broker is away,
// Maison works as before: the card says Plantes is not linked, and the absence stays noted in Maison.
import type { Absence } from "../api/input.ts";
import { isDay } from "../core/days.js";
import type { Tournee } from "../core/morning.js";

/** The kit's client as Maison uses it (bus/node.js, kit 0.5.0), typed here: the kit's files are the kit's, untouched. */
interface KitBus {
  enabled: boolean;
  why: string;
  connected?: boolean;
  publish(evenement: string, data?: Record<string, unknown>): Promise<boolean>;
  /** A full message on any topic the app holds (Maison: maison/#); false when off. */
  send(topic: string, msg: Record<string, unknown>): Promise<boolean>;
  subscribe(filter: string, fn: (m: { topic: string; msg: { data?: unknown; source?: unknown } | null; ok: boolean; errors: string[]; retained: boolean }) => void): () => void;
  close(): Promise<void>;
}

/** The part of the link that commands the appliances and tells the hub (scenes and automations, wi-maison-scenes). */
export interface Commander {
  /** maison/<address>/set, a command (not retained); true once the broker took it. */
  command(address: string, data: Record<string, unknown>): Promise<boolean>;
  /** hub/maison/<name>, an event of Maison's. */
  event(name: string, data: Record<string, unknown>): Promise<boolean>;
  status(): BusStatus;
}

/** No bus: nothing goes out, and the page says why. */
export const NO_BUS: Commander = {
  command: async () => false,
  event: async () => false,
  status: () => ({ enabled: false, connected: false, why: "HUB_BUS_URL is not set", tournee: null }),
};

/** A command's message on an appliance's topic: the contract's envelope, type `set`, source maison. */
export function commandMessage(data: Record<string, unknown>, now = new Date()): Record<string, unknown> {
  return { type: "set", source: "maison", ts: now.toISOString(), version: 1, data };
}
type ConnectBus = (opts: Record<string, unknown>) => Promise<KitBus>;

/** Loaded by its URL, so the type check does not walk the kit's plain JS. */
async function kitConnect(): Promise<ConnectBus> {
  return ((await import(new URL("../../bus/node.js", import.meta.url).href)) as { connectBus: ConnectBus }).connectBus;
}

export const TOURNEE_TOPIC = "hub/plantes/etat/tournee";

/** What the page and the log say about the link. */
export interface BusStatus {
  enabled: boolean;
  connected: boolean;
  /** why the link is off (no HUB_BUS_URL…), empty when on */
  why: string;
  /** the day of the last round received from Plantes, or null */
  tournee: string | null;
}

export interface BusLink extends Commander {
  status(): BusStatus;
  /** Calls fn with the topic of each event another app publishes (hub/<app>/<evenement>), for the scenes on events. */
  onEvent(fn: (topic: string) => void): void;
  /** Plantes' last round, or null before any (or once Plantes cleared it). */
  tournee(): Promise<Tournee | null>;
  /** Publishes hub/maison/absence; resolves once the broker took it (QoS 1), at once with false when off. */
  publishAbsence(a: Absence): Promise<boolean>;
  /**
   * Calls fn with each Zigbee2MQTT device's name and state message (zigbee2mqtt/<name>, raw JSON outside the
   * contract), for the sensors (wi-maison-sensors). The broker must let Maison read zigbee2mqtt/# (its manifest's
   * bus.reads, hub-apps): until then nothing comes.
   */
  onZigbee(fn: (name: string, payload: unknown) => void): void;
  /** A measurement on maison/<piece>/<zone>/<mesure>, retained, in the contract's envelope. */
  mesure(topic: string, type: string, data: Record<string, unknown>): Promise<boolean>;
  close(): Promise<void>;
}

/** The Zigbee2MQTT topics Maison listens to: one level under its base topic (not zigbee2mqtt/bridge/…). */
export const ZIGBEE_FILTER = "zigbee2mqtt/+";

/** A round from its message's data, or null when it is not one (the contract's fields, a day, a count). */
export function roundOf(data: unknown): Tournee | null {
  if (data === null || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.date !== "string" || !isDay(d.date)) return null;
  if (!Number.isInteger(d.aVerifier) || (d.aVerifier as number) < 0) return null;
  return { date: d.date, aVerifier: d.aVerifier as number };
}

/** The absence as the catalogue's `maison/absence` v1 data: actif, debut, and fin when there is one. */
export function absenceData(a: Absence): Record<string, unknown> {
  return { actif: a.actif, debut: a.debut, ...(a.fin && { fin: a.fin }) };
}

/**
 * The variable Maison's own password is read from first: HUB_BUS_PASSWORD_<ID>, the identity upper-cased with `-` as
 * `_` (hub-apps kit 0.18.0's passwordVar). HUB_BUS_PASSWORD, read after it, is also the hub-bus bridge's variable.
 */
export const passwordVar = (identity: string) => `HUB_BUS_PASSWORD_${identity.toUpperCase().replace(/-/g, "_")}`;

/**
 * Connects Maison to the bus: HUB_BUS_URL and Maison's own password (HUB_BUS_PASSWORD_MAISON, else HUB_BUS_PASSWORD)
 * from `env`; `mqtt` is the module, for the tests. Off, every call does nothing.
 */
export async function connectMaisonBus({ env = process.env, mqtt, log = () => {} }: {
  env?: Record<string, string | undefined>;
  mqtt?: { connect: (...args: unknown[]) => unknown };
  log?: (line: string) => void;
} = {}): Promise<BusLink> {
  const password = env[passwordVar(env.HUB_BUS_USER || "maison")] || env.HUB_BUS_PASSWORD;
  const bus = await (await kitConnect())({
    app: "maison",
    grants: ["maison/#"],
    ...(env.HUB_BUS_URL && { url: env.HUB_BUS_URL }),
    ...(env.HUB_BUS_USER && { username: env.HUB_BUS_USER }),
    ...(password && { password }),
    ...(mqtt && { mqtt }),
    log,
  });
  let round: Tournee | null = null;
  if (bus.enabled) {
    bus.subscribe(TOURNEE_TOPIC, ({ msg, ok, errors }) => {
      // an empty retained message is Plantes clearing its round
      if (msg === null) round = null;
      else if (ok && roundOf(msg.data)) round = roundOf(msg.data);
      else log(`maison bus: a round set aside (${errors.join("; ") || "not a round"})`);
    });
  }
  return {
    status: () => ({ enabled: bus.enabled, connected: bus.enabled && Boolean(bus.connected), why: bus.why, tournee: round?.date ?? null }),
    tournee: async () => round,
    publishAbsence: (a) => bus.publish("absence", absenceData(a)),
    command: (address, data) => bus.send(`maison/${address}/set`, commandMessage(data)),
    mesure: (topic, type, data) => bus.send(topic, { type, source: "maison", ts: new Date().toISOString(), version: 1, data }),
    onZigbee(fn) {
      if (!bus.enabled) return;
      bus.subscribe(ZIGBEE_FILTER, ({ topic, msg }) => {
        // Zigbee2MQTT's state is raw JSON, not the contract's envelope: the kit hands it over parsed, marked not ok
        if (msg && typeof msg === "object") fn(topic.slice("zigbee2mqtt/".length), msg);
      });
    },
    event: (name, data) => bus.publish(name, data),
    onEvent(fn) {
      if (!bus.enabled) return;
      // events only (three segments, never a state), never Maison's own: a scene must not start itself
      bus.subscribe("hub/+/+", ({ topic, msg, ok }) => {
        if (ok && msg && !topic.startsWith("hub/maison/")) fn(topic);
      });
    },
    close: () => bus.close(),
  };
}
