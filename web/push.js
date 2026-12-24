// The daily reminder on this device (SPEC §5.6): whether it can receive notifications, its subscription, and asking
// for the permission, only from the « Activer » button.

/** Whether this browser can receive the reminder here: a secure page (https, or localhost) with push and notifications. */
export function pushSupported() {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** The permission: 'granted', 'denied' or 'default' (not asked yet). */
export function permission() {
  return 'Notification' in globalThis ? Notification.permission : 'denied';
}

/** The service worker's registration, or null when there is none, or none active within 3 s. */
async function registration() {
  if (!(await navigator.serviceWorker.getRegistration())) return null;
  const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 3000))]);
  return /** @type {ServiceWorkerRegistration | null} */ (reg);
}

/** This device's subscription, or null. */
export async function currentSubscription() {
  if (!pushSupported()) return null;
  return (await registration())?.pushManager.getSubscription() ?? null;
}

/** @param {string} s base64url */
function bytes(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/**
 * Asks the permission, subscribes this device with the server's key and gives the subscription to the server.
 * @param {{addPush: (b: object) => Promise<any>}} api @param {string} publicKey @param {string} deviceLabel
 */
export async function subscribe(api, publicKey, deviceLabel) {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('refused');
  const reg = await registration();
  if (!reg) throw new Error('no service worker');
  // a subscription made with another key (the server's keys changed) cannot be reused
  const old = await reg.pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
  const j = sub.toJSON();
  return api.addPush({ endpoint: j.endpoint, keys: j.keys, deviceLabel });
}

/** This device stops receiving the reminder, at the server and in the browser. @param {{removePush: (e: string) => Promise<any>}} api */
export async function unsubscribe(api) {
  const sub = await currentSubscription();
  if (!sub) return null;
  const r = await api.removePush(sub.endpoint);
  await sub.unsubscribe();
  return r;
}
