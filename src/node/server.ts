// Maison on Node: the API over a local SQLite store, and the page, on the hub kit's server (@hub/web-kit/server/node,
// hub-apps ADR-017): 127.0.0.1 only, the Host check, the page's guards, /auth/* rate limited.
//
//   pnpm dev                                  # http://127.0.0.1:8810/, one local user, data\maison.db
//   pnpm dev -- --port 8811                   # how the hub's launcher passes the machine's port
//   $env:MAISON_PORT = 8811; $env:MAISON_DB = 'data\other.db'; pnpm dev
//   $env:MAISON_AUTH = 'passkey'; pnpm dev    # passkey accounts at http://localhost:8810/ (WebAuthn refuses an IP)
//   $env:MAISON_ORIGIN = 'https://<name>'     # the page's origin behind an HTTPS proxy (Tailscale serve, an entry)
//   $env:MAISON_PUBLIC_ORIGIN = 'https://<name>'  # where the labels link to (a phone's address), whatever the mode
//   $env:MAISON_VAPID_PUBLIC_KEY, MAISON_VAPID_PRIVATE_KEY (pnpm vapid-keys), MAISON_VAPID_SUBJECT: the daily reminder
//   $env:MAISON_REMINDERS = 'off'             # the host's scheduler runs `pnpm reminders` instead of the server's timer
//   $env:MAISON_AUTOMATIONS = 'off'           # no scenes at their hour or on events, no automations (timer: every 5 minutes)
//   $env:HUB_BUS_URL = 'mqtt://127.0.0.1:1883'; $env:HUB_BUS_PASSWORD_MAISON = …   # the hub's bus, as the identity « maison »
//   $env:MAISON_PRESENCE = 'arp'             # presence from the phones on the wifi (the host's ARP table), off by default
//   ANTHROPIC_API_KEY (a host secret, never in the repo): the photo plan read by Claude; MAISON_PLAN_MODEL, MAISON_AI_DAILY_CAP
// data/profile.json (install.ps1 -Profile network) sets these for the network profile; the environment overrides it.
//   $env:MAISON_PROFILE = '<file>'            # another profile file (a missing one: local); the artifact face's sandbox
//                                             # record names one in its throwaway folder (kit.json artifact, hub-apps ADR-059)
import { serveStatic } from "@hono/node-server/serve-static";
import { cspWith, isApiPath } from "@hub/web-kit/server";
import { buildServer as kitServer, hostAllowed as kitHostAllowed, portFrom as kitPortFrom, startServer } from "@hub/web-kit/server/node";
import type { SqlDb } from "@hub/web-kit/store";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Hono } from "hono";
import { createMaison, type AuthMode } from "../api/maison.ts";
import { MIGRATIONS_DIR } from "../store/migrations.ts";
import { type BlobStore, fileBlobs } from "../store/blobs.ts";
import { envWithProfile, readProfile } from "./profile.ts";
import { parseZoneTokens, type ZoneTokens } from "../api/zones.ts";
import { startReminders } from "../push/reminders.ts";
import { sceneEvent, startAutomations } from "../bus/automations.ts";
import { SensorIngest } from "../bus/sensors.ts";
import { type BusLink, connectMaisonBus } from "../bus/link.ts";
import { type Vapid, vapidFrom } from "../push/webpush.ts";
import { type Household, Store } from "../store/store.ts";
import { aiFrom, type Ai } from "../claude/claude.ts";
import type { OutdoorOf } from "../api/outside.ts";
import { outdoorFor, presenceFrom, startPresence, systemArp, WeatherFeed } from "./outside.ts";

/** Radar's dev servers use 879x, the hub's bus 8795, Plantes 8800. */
export const DEFAULT_PORT = 8810;
export const LOCAL_USER = "local";
const REPO = join(import.meta.dirname, "..", "..");
export const WEB_ROOT = join(REPO, "web");
export const CORE_ROOT = join(REPO, "src", "core");
export const DEVKIT_ROOT = join(REPO, "devkit");
/** three.js, pinned in package.json, served by the app for the 3D view (ADR « runtime dependencies: three »). */
export const THREE_ROOT = join(REPO, "node_modules", "three", "build");
/** The only files of three.js the page loads: the module and the core it imports. */
export const THREE_FILES = new Set(["three.module.js", "three.core.js"]);

/** The page's policy: the kit's (its own origin only, inline styles for the devkit), with images from blobs (photos). */
export const CSP = cspWith({ "img-src": ["blob:"] });

export function localHostAllowed(host: string | undefined, port: number): boolean {
  return kitHostAllowed(host, port);
}

/**
 * The Host headers the server answers: its loopback names, and the passkey origin's host, with or without its port (an
 * HTTPS proxy such as Tailscale serve may pass the name it was reached at, with the port or not); in passkey mode also
 * `via`, the tailnet name Tailscale serve answers (MAISON_VIA_HOST), which an entry proxy must send as the Host since
 * Tailscale serve answers no other name.
 */
export function hostAllowed(host: string | undefined, port: number, auth: AuthMode = { mode: "local", userId: LOCAL_USER }, via?: string): boolean {
  return kitHostAllowed(host, port, allowedHostsFor(auth, via));
}

/** The Host headers besides the loopback names, for the kit's server: none in local mode. */
export function allowedHostsFor(auth: AuthMode, via?: string): string[] {
  if (auth.mode !== "passkey") return [];
  const u = new URL(auth.origin);
  return [...new Set([u.host, u.hostname, ...(via === undefined ? [] : [via])])];
}

/** The tailnet host an entry proxy reaches the server by (MAISON_VIA_HOST, `name:port`), or none. */
export function viaHostFrom(env: Record<string, string | undefined>): string | undefined {
  const v = env.MAISON_VIA_HOST;
  if (v === undefined || v === "") return undefined;
  if (!/^[a-z0-9.-]+:\d+$/i.test(v)) throw new Error(`maison: MAISON_VIA_HOST must be a host:port such as pc.tailnet.example:8810, not ${v}`);
  return v;
}

const ORIGIN = /^https?:\/\/[^/\s]+$/;

/** The auth mode from the environment: local by default; passkey with its origin (http://localhost:<port> unless set). */
export function authFrom(env: Record<string, string | undefined>, port: number = DEFAULT_PORT): AuthMode {
  const mode = env.MAISON_AUTH ?? "local";
  if (mode === "local") return { mode: "local", userId: LOCAL_USER, displayName: "Moi" };
  if (mode === "passkey") {
    const origin = env.MAISON_ORIGIN ?? `http://localhost:${port}`;
    if (!ORIGIN.test(origin)) throw new Error(`maison: MAISON_ORIGIN must be an origin such as https://host, not ${origin}`);
    const signup = env.MAISON_SIGNUP ?? "open";
    if (signup !== "open" && signup !== "first") throw new Error(`maison: MAISON_SIGNUP must be open or first, not ${signup}`);
    return { mode: "passkey", origin, signup };
  }
  throw new Error(`maison: MAISON_AUTH must be local or passkey, not ${mode}`);
}

/**
 * The origin the labels link to: MAISON_PUBLIC_ORIGIN (the address a phone reaches); in the local profile
 * MAISON_ORIGIN too (as before the accounts); else none (the passkey origin, or the request's).
 */
export function labelOriginFrom(env: Record<string, string | undefined>): string | undefined {
  const o = env.MAISON_PUBLIC_ORIGIN || ((env.MAISON_AUTH ?? "local") === "local" ? env.MAISON_ORIGIN : undefined);
  if (o === undefined || o === "") return undefined;
  if (!ORIGIN.test(o)) throw new Error(`maison: MAISON_PUBLIC_ORIGIN or MAISON_ORIGIN must be an origin such as https://host, not ${o}`);
  return o;
}

/**
 * The daily reminder's VAPID identity: MAISON_VAPID_PUBLIC_KEY and MAISON_VAPID_PRIVATE_KEY (pnpm vapid-keys), and a
 * contact, MAISON_VAPID_SUBJECT, else the app's https origin; none when no key is set (the reminders are off).
 */
export function vapidFromEnv(env: Record<string, string | undefined>, origin?: string): Vapid | undefined {
  const pub = env.MAISON_VAPID_PUBLIC_KEY, priv = env.MAISON_VAPID_PRIVATE_KEY;
  if (!pub && !priv) return undefined;
  if (!pub || !priv) throw new Error("maison: MAISON_VAPID_PUBLIC_KEY and MAISON_VAPID_PRIVATE_KEY go together (pnpm vapid-keys)");
  const subject = env.MAISON_VAPID_SUBJECT || (origin?.startsWith("https://") ? origin : "");
  if (!subject) throw new Error("maison: set MAISON_VAPID_SUBJECT (a mailto: or https: contact): the app has no https origin to name");
  try {
    return vapidFrom(pub, priv, subject);
  } catch (e) {
    throw new Error(`maison: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

/** Who runs the reminder's passes: the server every 15 minutes (MAISON_REMINDERS=timer, the default), or the host's scheduler (off). */
export function remindersFrom(env: Record<string, string | undefined>): "timer" | "off" {
  const v = env.MAISON_REMINDERS ?? "timer";
  if (v !== "timer" && v !== "off") throw new Error(`maison: MAISON_REMINDERS must be timer or off, not ${v}`);
  return v;
}

/** Whether the server runs the scenes' and automations' passes (MAISON_AUTOMATIONS=timer, the default) or not (off). */
export function automationsFrom(env: Record<string, string | undefined>): "timer" | "off" {
  const v = env.MAISON_AUTOMATIONS ?? "timer";
  if (v !== "timer" && v !== "off") throw new Error(`maison: MAISON_AUTOMATIONS must be timer or off, not ${v}`);
  return v;
}

/** serveStatic takes a root relative to the working directory: the server may start from anywhere. */
const rel = (dir: string) => relative(process.cwd(), dir) || ".";

export function buildServer({ db, auth, port, samples = true, webRoot = WEB_ROOT, origin, blobs, adoptFrom, viaHost, zoneTokens, vapid, bus, sensors, ai, outdoor, presence }: {
  db: SqlDb; auth: AuthMode; port: number; samples?: boolean; webRoot?: string; origin?: string; blobs?: BlobStore; adoptFrom?: string; viaHost?: string;
  zoneTokens?: ZoneTokens; vapid?: Vapid; bus?: BusLink; sensors?: SensorIngest; ai?: Ai; outdoor?: OutdoorOf; presence?: "arp" | "off";
}): Hono {
  // Maison's routes, which the kit's server mounts behind its Host check and its guards, before the static files.
  const routes = new Hono();
  // the page's own files are revalidated on each load, so an update shows at once (three.js, pinned, keeps a week)
  routes.use("*", async (c, next) => {
    await next();
    if (!isApiPath(c.req.path) && !c.req.path.startsWith("/vendor/")) c.header("Cache-Control", "no-cache");
  });
  routes.route("/", createMaison({ db, auth, samples, ...(origin && { origin }), ...(blobs && { blobs }), ...(adoptFrom && { adoptFrom }), ...(zoneTokens && { zoneTokens }), ...(vapid && { vapid }), ...(bus && { bus }), ...(sensors && { sensors }), ...(ai && { ai }), ...(outdoor && { outdoor }), ...(presence && { presence }) }));
  // A label's link, /a/<id>: the page itself, which opens that appliance's card.
  routes.get("/a/:id", serveStatic({ root: rel(webRoot), rewriteRequestPath: () => "/index.html" }));
  // three.js from its package, two named files only: nothing else of node_modules is reachable.
  routes.use("/vendor/three/*", async (c, next) => {
    if (!THREE_FILES.has(c.req.path.slice("/vendor/three/".length))) return c.json({ error: "not found" }, 404);
    c.header("Cache-Control", "public, max-age=604800");
    return next();
  });
  routes.use("/vendor/three/*", serveStatic({ root: rel(THREE_ROOT), rewriteRequestPath: (p) => p.replace(/^\/vendor\/three/, "") }));
  return kitServer({
    routes,
    port,
    webRoot,
    // The page imports the rules from the same files the API runs (ADR « architecture »).
    mounts: [{ prefix: "/core", dir: CORE_ROOT }, { prefix: "/devkit", dir: DEVKIT_ROOT }],
    allowedHosts: allowedHostsFor(auth, viaHost),
    csp: CSP,
  });
}

/** The port: `--port N` on the command line, else MAISON_PORT, else 8810 (the kit's reading). */
export function portFrom(argv: string[], env: Record<string, string | undefined>): number {
  return kitPortFrom(argv, env, { envVar: "MAISON_PORT", fallback: DEFAULT_PORT, name: "maison" });
}

export async function main(): Promise<void> {
  // The install's profile (data/profile.json, or MAISON_PROFILE) gives the defaults; the environment overrides them.
  const profile = readProfile(process.env.MAISON_PROFILE || undefined);
  const env = envWithProfile(process.env, profile);
  const port = portFrom(process.argv.slice(2), env);
  const auth = authFrom(env, port);
  const origin = labelOriginFrom(env);
  const adoptFrom = env.MAISON_ADOPT_LOCAL === "1" ? LOCAL_USER : undefined;
  const dbPath = resolve(env.MAISON_DB ?? "data/maison.db");
  mkdirSync(dirname(dbPath), { recursive: true });

  const sqlite = openSqlite(dbPath);
  const applied = migrate(sqlite, MIGRATIONS_DIR);
  const db = sqliteDb(sqlite);

  // the move-in photos: files in a « photos » folder next to the database (data\photos by default)
  const blobs = fileBlobs(join(dirname(dbPath), "photos"));
  const viaHost = viaHostFrom(env);
  // the other apps' read tokens for the zones API: their hashes only (tools/zones-token.mjs makes one)
  const zoneTokens = parseZoneTokens(env.MAISON_ZONES_TOKENS);
  // the daily reminder: its keys from the environment; the server's own passes unless the host's scheduler runs them
  const vapid = vapidFromEnv(env, origin ?? (auth.mode === "passkey" ? auth.origin : undefined));
  const reminders = remindersFrom(env);
  // the hub's bus: off without HUB_BUS_URL; Maison's own password in HUB_BUS_PASSWORD_MAISON, else HUB_BUS_PASSWORD
  const bus = await connectMaisonBus({ env, log: console.log });
  if (vapid && reminders === "timer") startReminders({ store: new Store(db, undefined, undefined, blobs), vapid, tournee: bus.tournee, log: console.log });
  // scenes and automations (wi-maison-scenes): a pass every 5 minutes, and the scenes that start on another app's event
  // the sensors (wi-maison-sensors): Zigbee2MQTT's messages as readings, once the broker lets Maison read zigbee2mqtt/#
  const sensors = new SensorIngest(new Store(db, undefined, undefined, blobs), bus);
  bus.onZigbee((name, payload) => void sensors.message(name, payload).catch((e: unknown) => console.log(`maison sensors: ${e instanceof Error ? e.message : String(e)}`)));
  // the outside world (wi-maison-presence-weather): Open-Meteo for the homes that turned it on, presence from the ARP table
  const feed = new WeatherFeed(undefined, undefined, console.log), outStore = new Store(db, undefined, undefined, blobs);
  const outdoor: OutdoorOf = (h) => outdoorFor(outStore, feed, h);
  const presence = presenceFrom(env);
  if (presence === "arp") startPresence({ store: outStore, bus, onAbsence: bus.publishAbsence, log: console.log, arp: systemArp });
  const automations = automationsFrom(env);
  if (automations === "timer") {
    const rules = { store: new Store(db, undefined, undefined, blobs), bus, onAbsence: bus.publishAbsence, log: console.log, outdoor: async (h: Household) => (await outdoor(h)).dehors };
    startAutomations(rules);
    bus.onEvent((topic) => void sceneEvent(rules, topic).catch((e: unknown) => console.log(`maison scenes: ${e instanceof Error ? e.message : String(e)}`)));
  }
  // the photo plan read by Claude (wi-maison-photo-plan): on with the host's ANTHROPIC_API_KEY, which only the SDK reads
  const ai = aiFrom(env);
  startServer({ fetch: buildServer({ db, auth, port, blobs, zoneTokens, bus, sensors, ai, outdoor, presence, ...(vapid && { vapid }), ...(origin && { origin }), ...(adoptFrom && { adoptFrom }), ...(viaHost && { viaHost }) }).fetch, port }, () => {
    console.log(`maison: profile ${profile.profile}; ${dbPath} (${applied.length ? `migrated ${applied.join(", ")}` : "schema current"})`);
    console.log(auth.mode === "local" ? `maison: http://127.0.0.1:${port}/  (one local user)` : `maison: ${auth.origin}/  (passkey accounts)`);
    const b = bus.status();
    console.log(`maison: bus ${b.enabled ? `on (${env.HUB_BUS_URL})` : `off (${b.why})`}`);
    console.log(`maison: daily reminder ${vapid ? (reminders === "timer" ? "on, every 15 minutes" : "on, run by the host's scheduler") : "off (no VAPID keys)"}`);
    console.log(`maison: scenes and automations ${automations === "timer" ? `on, every 5 minutes${b.enabled ? "" : " (decided only: no bus to command)"}` : "off (MAISON_AUTOMATIONS=off)"}`);
    console.log(`maison: presence ${presence === "arp" ? "on (the host's ARP table, every minute)" : "off (MAISON_PRESENCE=off)"}`);
    console.log(`maison: photo plan ${ai.ask ? `on (${ai.model}, ${ai.cap} readings a day per household)` : `off (${ai.why})`}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await main();
}
