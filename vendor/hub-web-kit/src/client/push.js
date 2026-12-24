// The page's side of Web Push (hub-apps ADR-038): whether this browser can receive the app's notifications, this
// device's subscription, and the subscription itself, asked only from a click (browsers refuse the permission
// otherwise). A browser module, plain JavaScript with its types in JSDoc, served as it is under /kit by the web
// template (`const push = await import("/kit/push.js")`). Plantes' web/push.js, with the server's routes of
// @hub/web-kit/push (`GET /api/push`, `POST /api/push/subscribe`, `/unsubscribe`, `/test`).
//
// The service worker (the template's web/sw.js) shows what arrives: its `push` and `notificationclick` handlers.

/**
 * What the helper reaches in the browser; the tests give their own.
 * @typedef {{
 *   fetch: typeof globalThis.fetch,
 *   serviceWorker?: ServiceWorkerContainer,
 *   Notification?: { permission: NotificationPermission, requestPermission(): Promise<NotificationPermission> },
 *   secure: boolean,
 *   hasPushManager: boolean,
 *   waitMs?: number,
 * }} PushEnv
 */

/** The server's answer to GET /api/push. @typedef {{ publicKey: string | null, sending: boolean, why?: string, devices: number }} PushState */

/** @returns {PushEnv} */
function browserEnv() {
  const g = /** @type {any} */ (globalThis);
  return {
    fetch: g.fetch.bind(g),
    serviceWorker: g.navigator?.serviceWorker,
    Notification: g.Notification,
    secure: !!g.isSecureContext,
    hasPushManager: "PushManager" in g,
  };
}

/** A refusal the page can show: its code says why (`unsupported`, `refused`, `no-worker`, `off`, `server`). */
export class PushError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "PushError";
    this.code = code;
  }
}

/**
 * Whether this browser can receive the notifications here: a secure page (https, or localhost), a service worker,
 * the push manager and notifications.
 * @param {PushEnv} [env]
 */
export function pushSupported(env = browserEnv()) {
  return env.secure && !!env.serviceWorker && env.hasPushManager && !!env.Notification;
}

/** The permission: "granted", "denied" or "default" (not asked yet). @param {PushEnv} [env] */
export function permission(env = browserEnv()) {
  return env.Notification ? env.Notification.permission : "denied";
}

/** @param {string} s base64url */
export function keyBytes(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/**
 * The service worker's registration, or null when there is none, or none active within 3 s.
 * @param {PushEnv} env @returns {Promise<ServiceWorkerRegistration | null>}
 */
async function registration(env) {
  const sw = env.serviceWorker;
  if (!sw || !(await sw.getRegistration())) return null;
  const late = new Promise((r) => setTimeout(() => r(null), env.waitMs ?? 3000));
  return /** @type {ServiceWorkerRegistration | null} */ (await Promise.race([sw.ready, late]));
}

/** This device's subscription, or null. @param {PushEnv} [env] */
export async function currentSubscription(env = browserEnv()) {
  if (!pushSupported(env)) return null;
  return (await (await registration(env))?.pushManager.getSubscription()) ?? null;
}

/**
 * A JSON call to the app's own server.
 * @param {PushEnv} env @param {string} url @param {unknown} [body]
 */
async function call(env, url, body) {
  const init = body === undefined ? { credentials: /** @type {RequestCredentials} */ ("same-origin") } : { method: "POST", credentials: /** @type {RequestCredentials} */ ("same-origin"), headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  let res;
  try {
    res = await env.fetch(url, init);
  } catch {
    throw new PushError("server", "the server did not answer");
  }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new PushError(res.status === 503 ? "off" : "server", out?.why || `the server answered ${res.status}`);
  return out;
}

/** The server's state: its public key (null: push is off there), whether it sends, this user's devices. @param {{ api?: string, env?: PushEnv }} [o] @returns {Promise<PushState>} */
export async function pushState({ api = "/api/push", env = browserEnv() } = {}) {
  return call(env, api);
}

/**
 * Asks the permission, subscribes this device with the server's key and gives the subscription to the server. A
 * subscription made with another key (the server's keys changed) is replaced. Call it from a click.
 * @param {{ api?: string, label?: string, env?: PushEnv }} [o]
 */
export async function subscribe({ api = "/api/push", label = "", env = browserEnv() } = {}) {
  if (!pushSupported(env)) throw new PushError("unsupported", "this browser cannot receive notifications here (https or localhost, a service worker)");
  const state = await call(env, api);
  if (!state.publicKey) throw new PushError("off", state.why || "push is off on this server");
  if ((await /** @type {NonNullable<PushEnv["Notification"]>} */ (env.Notification).requestPermission()) !== "granted") throw new PushError("refused", "the notifications are refused in this browser");
  const reg = await registration(env);
  if (!reg) throw new PushError("no-worker", "no service worker: the page registers /sw.js");
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(state.publicKey) });
  const j = sub.toJSON();
  await call(env, `${api}/subscribe`, { endpoint: j.endpoint, keys: j.keys, label });
  return sub;
}

/** This device stops receiving, at the server and in the browser; false when it was not subscribed. @param {{ api?: string, env?: PushEnv }} [o] */
export async function unsubscribe({ api = "/api/push", env = browserEnv() } = {}) {
  const sub = await currentSubscription(env);
  if (!sub) return false;
  await call(env, `${api}/unsubscribe`, { endpoint: sub.endpoint });
  await sub.unsubscribe();
  return true;
}

/** Asks the server to send its test message to this user's devices: { sent, gone, failed }. @param {{ api?: string, env?: PushEnv }} [o] */
export async function sendTest({ api = "/api/push", env = browserEnv() } = {}) {
  return call(env, `${api}/test`, {});
}
