// @hub/web-kit/push: the app server's Web Push piece (hub-apps ADR-038), the server side of Plantes' daily reminder
// made generic. The devices' subscriptions in the app's store (SqlDb, the table of PUSH_MIGRATION), the routes the
// page's helper calls (`/kit/push.js`), and `notify`, which sends one message to a user's devices and drops the ones
// the push service says are gone. The sender is a parameter: `nodeSender` (./push/node, RFC 8291 and RFC 8292 on
// node:crypto) on the Node server.
//
//   const push = createPush({ db: sqliteDb(raw), publicKey: keys.publicKey, send: nodeSender(keys.vapid) });
//   routes.route("/", push.routes);
//   await push.notify("local", { title: "Garden", body: "Water the tomatoes", url: "/" });
//
// No Node import here: a Workers bundle takes this file alone.
import { Hono } from "hono";
import type { SqlDb } from "../store/db.ts";

/** The table of the devices' subscriptions: the app's migration (`migrations/0001_push.sql` in the web template). */
export const PUSH_MIGRATION = `-- The devices that receive this app's notifications (Web Push, hub-apps ADR-038): one row per browser
-- subscription, its push service's endpoint as the key, the user it belongs to, and the two keys the message is
-- encrypted for. Removed when the device unsubscribes or the push service answers 404 or 410.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  last_sent_at TEXT
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user);
`;

/** A device's subscription, as the browser's PushSubscription gives it (base64url keys). */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** A stored subscription. */
export interface PushSubscriptionRow extends PushTarget {
  user: string;
  label: string | null;
  created_at: string;
  last_sent_at: string | null;
}

/** What the service worker shows (the template's `web/sw.js`): a title, a body, the page a tap opens, a tag. */
export interface PushMessage {
  title: string;
  body?: string;
  url?: string;
  tag?: string;
}

/** Sends one payload to one device and answers the push service's status (201 sent, 404 and 410 gone). */
export type PushSend = (to: PushTarget, payload: string) => Promise<number>;

/**
 * The push services a subscription may point at: Chrome and Android (FCM), Safari (Apple), Firefox (Mozilla), Edge
 * (Windows). The server POSTs to the endpoint, so any other host is refused: a page cannot make it call elsewhere.
 */
export const PUSH_DOMAINS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

/** Whether an endpoint is an https URL on a known push service, on its default port, with no credentials. */
export function isPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  return PUSH_DOMAINS.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`));
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** The bytes of a base64url text (no Buffer: Workers too). */
export function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** Whether a subscription's keys have their sizes: an uncompressed P-256 point (65 bytes), a 16-byte secret. */
export function validKeys(p256dh: string, auth: string): boolean {
  if (!B64URL.test(p256dh) || !B64URL.test(auth) || p256dh.length > 100 || auth.length > 30) return false;
  const pub = fromB64url(p256dh);
  return pub.length === 65 && pub[0] === 4 && fromB64url(auth).length === 16;
}

/** The most devices one user keeps: past it, the oldest subscription goes. */
export const MAX_DEVICES = 20;
const MAX_ENDPOINT = 2048;
const MAX_LABEL = 60;

/** The subscriptions in the app's store, on the table of PUSH_MIGRATION. */
export interface PushStore {
  /** Keeps a device for a user (a known endpoint moves to this user and takes the new keys). */
  save(user: string, target: PushTarget, label: string | null, at: string): Promise<void>;
  /** Removes a user's device; answers how many rows went (0 or 1). */
  remove(user: string, endpoint: string): Promise<number>;
  /** A user's devices, oldest first; every device for null. */
  list(user: string | null): Promise<PushSubscriptionRow[]>;
  /** Removes a device whatever its user (the push service said it is gone). */
  drop(endpoint: string): Promise<void>;
  /** Records a message delivered to a device. */
  sent(endpoint: string, at: string): Promise<void>;
}

export function pushStore(db: SqlDb, maxDevices = MAX_DEVICES): PushStore {
  return {
    async save(user, t, label, at) {
      await db.batch([
        {
          sql: "INSERT INTO push_subscriptions (endpoint, user, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET user = excluded.user, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label",
          params: [t.endpoint, user, t.p256dh, t.auth, label, at],
        },
        {
          // the user's oldest devices past the cap
          sql: "DELETE FROM push_subscriptions WHERE user = ? AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)",
          params: [user, user, maxDevices],
        },
      ]);
    },
    async remove(user, endpoint) {
      return (await db.run("DELETE FROM push_subscriptions WHERE user = ? AND endpoint = ?", [user, endpoint])).changes;
    },
    async list(user) {
      const cols = "endpoint, user, p256dh, auth, label, created_at, last_sent_at";
      return user === null
        ? db.all<PushSubscriptionRow>(`SELECT ${cols} FROM push_subscriptions ORDER BY created_at, rowid`)
        : db.all<PushSubscriptionRow>(`SELECT ${cols} FROM push_subscriptions WHERE user = ? ORDER BY created_at, rowid`, [user]);
    },
    async drop(endpoint) {
      await db.run("DELETE FROM push_subscriptions WHERE endpoint = ?", [endpoint]);
    },
    async sent(endpoint, at) {
      await db.run("UPDATE push_subscriptions SET last_sent_at = ? WHERE endpoint = ?", [at, endpoint]);
    },
  };
}

/** What one `notify` did: delivered, the devices dropped as gone, and the failures (another status, a network error). */
export interface PushReport {
  sent: number;
  gone: number;
  failed: { endpoint: string; why: string }[];
}

export interface PushOptions {
  db: SqlDb;
  /** The server's VAPID public key (base64url), which the page subscribes with; null: push is off on this server. */
  publicKey: string | null;
  /** The sender; null: the page may subscribe but nothing is sent (no private key, no contact yet). */
  send: PushSend | null;
  /** Why the sender is off, for the page and the logs (never a key). */
  offReason?: string;
  /** The user of a request (the app's session); null refuses it. Default: one local user. */
  userOf?: (request: Request) => string | null | Promise<string | null>;
  /** Which endpoints a subscription may name. Default: the known push services (isPushEndpoint). */
  accept?: (endpoint: string) => boolean;
  /** The message `POST /api/push/test` sends. */
  testMessage?: PushMessage;
  /** For the tests: the time. */
  now?: () => Date;
}

export interface Push {
  readonly store: PushStore;
  /** GET /api/push, POST /api/push/subscribe, /unsubscribe and /test: a Hono app to mount beside the app's routes. */
  readonly routes: Hono;
  /** Sends one message to a user's devices (every device for null); drops those the push service says are gone. */
  notify(user: string | null, message: PushMessage): Promise<PushReport>;
}

/** The base of the routes. */
export const PUSH_PATH = "/api/push";

/**
 * Whether a write may come from this request: a JSON body (so a page of another site needs a preflight, which this
 * server never grants) and, when the browser says, not sent by another site.
 */
export function pushWriteAllowed(request: Request): boolean {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return false;
  const site = request.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A subscription read from the page's body, or why not. */
export function targetOf(body: unknown, accept: (endpoint: string) => boolean = isPushEndpoint): { target: PushTarget; label: string | null } | string {
  if (!body || typeof body !== "object") return "a JSON object: {endpoint, keys: {p256dh, auth}, label?}";
  const b = body as Record<string, unknown>;
  const endpoint = str(b.endpoint);
  const keys = (b.keys && typeof b.keys === "object" ? b.keys : {}) as Record<string, unknown>;
  const p256dh = str(keys.p256dh), auth = str(keys.auth);
  if (!endpoint || endpoint.length > MAX_ENDPOINT || !accept(endpoint)) return "endpoint: an https URL of a known push service";
  if (!validKeys(p256dh, auth)) return "keys: a P-256 public key (p256dh) and a 16-byte secret (auth), base64url";
  const rawLabel = str(b.label).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, MAX_LABEL);
  return { target: { endpoint, p256dh, auth }, label: rawLabel || null };
}

export function createPush(options: PushOptions): Push {
  const { db, publicKey, send } = options;
  const store = pushStore(db);
  const userOf = options.userOf ?? (() => "local");
  const accept = options.accept ?? isPushEndpoint;
  const now = options.now ?? (() => new Date());
  const offReason = options.offReason ?? (publicKey ? "no sender on this server" : "no VAPID keys on this server");
  const testMessage = options.testMessage ?? { title: "Notifications", body: "Elles arrivent sur cet appareil.", url: "/", tag: "push-test" };

  async function notify(user: string | null, message: PushMessage): Promise<PushReport> {
    if (!send) throw new Error(`push is off: ${offReason}`);
    const payload = JSON.stringify(message);
    const report: PushReport = { sent: 0, gone: 0, failed: [] };
    for (const d of await store.list(user)) {
      try {
        const status = await send(d, payload);
        if (status === 404 || status === 410) {
          await store.drop(d.endpoint);
          report.gone++;
        } else if (status >= 200 && status < 300) {
          await store.sent(d.endpoint, now().toISOString());
          report.sent++;
        } else {
          report.failed.push({ endpoint: d.endpoint, why: `the push service answered ${status}` });
        }
      } catch (e) {
        report.failed.push({ endpoint: d.endpoint, why: (e as Error)?.message ?? String(e) });
      }
    }
    return report;
  }

  const app = new Hono();
  const who = async (request: Request) => userOf(request);
  const readBody = async (request: Request): Promise<unknown> => {
    const raw = await request.text();
    if (raw.length > 8192) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  app.get(PUSH_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    const user = await who(c.req.raw);
    const devices = user ? (await store.list(user)).length : 0;
    return c.json({ publicKey, sending: !!send, ...(send ? {} : { why: offReason }), devices });
  });

  app.post(`${PUSH_PATH}/:verb{subscribe|unsubscribe|test}`, async (c) => {
    c.header("Cache-Control", "no-store");
    if (!pushWriteAllowed(c.req.raw)) return c.json({ ok: false, why: "a JSON body from this app's own page" }, 403);
    const user = await who(c.req.raw);
    if (!user) return c.json({ ok: false, why: "no user: sign in" }, 401);
    const verb = c.req.param("verb");
    if (verb === "test") {
      if (!send) return c.json({ ok: false, why: offReason }, 503);
      return c.json({ ok: true, ...(await notify(user, testMessage)) });
    }
    const body = await readBody(c.req.raw);
    if (verb === "unsubscribe") {
      const endpoint = str((body as Record<string, unknown> | null)?.endpoint);
      if (!endpoint) return c.json({ ok: false, why: "a JSON object: {endpoint}" }, 400);
      return c.json({ ok: true, removed: await store.remove(user, endpoint) });
    }
    if (!publicKey) return c.json({ ok: false, why: offReason }, 503);
    const t = targetOf(body, accept);
    if (typeof t === "string") return c.json({ ok: false, why: t }, 400);
    await store.save(user, t.target, t.label, now().toISOString());
    return c.json({ ok: true }, 201);
  });

  return { store, routes: app, notify };
}
