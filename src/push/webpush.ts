// Web Push on node:crypto alone (ADR « Web Push without a library »): the message encrypted for one subscription
// (RFC 8291, aes128gcm of RFC 8188), the server's VAPID signature (RFC 8292), and one POST to the push service. The
// keys come from the environment (tools/vapid-keys.mjs makes them); none is ever in the repo.
import { createECDH, createHmac, createCipheriv, createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";

/** A device's subscription, as the browser's PushSubscription gives it (base64url keys). */
export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** The server's VAPID identity: its P-256 key pair and a contact (mailto: or https:). */
export interface Vapid {
  publicKey: string;
  subject: string;
  key: KeyObject;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");
const hmac = (key: Uint8Array, ...data: Uint8Array[]) => {
  const h = createHmac("sha256", key);
  for (const d of data) h.update(d);
  return h.digest();
};

/** The record size the header announces: one record holds the whole message (a reminder is far under it). */
const RECORD_SIZE = 4096;
/** The largest plaintext one record carries: the record size less the padding delimiter and GCM's tag. */
export const MAX_PAYLOAD = RECORD_SIZE - 1 - 16 - 86;

/**
 * The push services a subscription may point at: Chrome and Android (FCM), Safari (Apple), Firefox (Mozilla), Edge
 * (Windows). The server POSTs to the endpoint, so any other host is refused: a member cannot make it call elsewhere.
 */
export const PUSH_DOMAINS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

/** Whether an endpoint is an https URL on a known push service. */
export function isPushEndpoint(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  return PUSH_DOMAINS.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`));
}

/** Whether a subscription's keys have their sizes: an uncompressed P-256 point, a 16-byte secret. */
export function validKeys(p256dh: string, auth: string): boolean {
  if (!/^[A-Za-z0-9_-]+$/.test(p256dh) || !/^[A-Za-z0-9_-]+$/.test(auth)) return false;
  const pub = unb64(p256dh);
  return pub.length === 65 && pub[0] === 4 && unb64(auth).length === 16;
}

/**
 * The message's body for one subscription (RFC 8291 §3, RFC 8188): the 86-byte header (salt, record size, the
 * server's one-time public key) then one AES-128-GCM record. `salt` and `serverPrivate` are fixed only by the tests.
 */
export function encrypt(plaintext: Uint8Array, to: Pick<PushTarget, "p256dh" | "auth">, fixed: { salt?: Uint8Array; serverPrivate?: Uint8Array } = {}): Uint8Array {
  if (plaintext.length > MAX_PAYLOAD) throw new RangeError(`push payload over ${MAX_PAYLOAD} bytes`);
  const uaPublic = unb64(to.p256dh), authSecret = unb64(to.auth);
  const ecdh = createECDH("prime256v1");
  if (fixed.serverPrivate) ecdh.setPrivateKey(fixed.serverPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fixed.salt ?? randomBytes(16);

  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, ecdhSecret);
  const ikm = hmac(prkKey, Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1])).subarray(0, 12);

  const header = Buffer.alloc(16 + 4 + 1 + 65);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(65, 20);
  asPublic.copy(header, 21);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([header, body]);
}

/**
 * The server's VAPID identity from its two keys (base64url: the 65-byte public point, the 32-byte private scalar) and
 * its contact; throws when they do not form a pair.
 */
export function vapidFrom(publicKey: string, privateKey: string, subject: string): Vapid {
  const pub = unb64(publicKey), priv = unb64(privateKey);
  if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) throw new Error("the VAPID keys must be a P-256 pair: 65-byte public, 32-byte private (base64url)");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(priv);
  if (!ecdh.getPublicKey().equals(pub)) throw new Error("the VAPID public key is not the private key's");
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s/]+)/.test(subject)) throw new Error("the VAPID subject must be a mailto: or https: contact");
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: b64(priv), x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } });
  return { publicKey, subject, key };
}

/**
 * A P-256 private key as its 32 bytes: Node gives the scalar without its leading zero bytes (about one key in 256 is
 * 31 bytes), which the VAPID check and the JWK refuse.
 */
export function privateKey32(k: Buffer): Buffer {
  return k.length >= 32 ? k : Buffer.concat([Buffer.alloc(32 - k.length), k]);
}

/** A fresh VAPID key pair (base64url), for tools/vapid-keys.mjs. */
export function newVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64(ecdh.getPublicKey()), privateKey: b64(privateKey32(ecdh.getPrivateKey())) };
}

/** The Authorization header for one push service (RFC 8292): a JWT for its origin, valid 12 hours. */
export function vapidAuthorization(endpoint: string, vapid: Vapid, now: Date = new Date()): string {
  const enc = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: vapid.subject };
  const signing = `${enc({ typ: "JWT", alg: "ES256" })}.${enc(claims)}`;
  const sig = sign("sha256", Buffer.from(signing), { key: vapid.key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${signing}.${b64(sig)}, k=${vapid.publicKey}`;
}

export type Fetch = (url: string, init: RequestInit) => Promise<{ status: number }>;

/**
 * Sends one message to one device; answers the push service's status (201 sent; 404 and 410 a dead subscription).
 * Throws on a network failure. The message lives a day at the service, the reminder's own life.
 */
export async function sendPush(to: PushTarget, payload: string, vapid: Vapid, { fetch = globalThis.fetch as Fetch, now = new Date() }: { fetch?: Fetch; now?: Date } = {}): Promise<number> {
  if (!isPushEndpoint(to.endpoint)) throw new Error("not a push service's endpoint");
  const body = encrypt(Buffer.from(payload, "utf8"), to);
  const res = await fetch(to.endpoint, {
    method: "POST",
    headers: {
      authorization: vapidAuthorization(to.endpoint, vapid, now),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
      urgency: "normal",
    },
    body: body as unknown as BodyInit,
    signal: AbortSignal.timeout(15_000),
  });
  return res.status;
}
