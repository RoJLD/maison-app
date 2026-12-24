// @hub/web-kit/push/node: Web Push on node:crypto alone (hub-apps ADR-038), taken from Plantes' (RoJLD/plantes
// src/push/webpush.ts, checked byte for byte against RFC 8291's appendix A): the message encrypted for one device
// (RFC 8291, aes128gcm of RFC 8188), the server's VAPID signature (RFC 8292), one POST to the push service. And the
// app's keys: the public one in the app's push.json, the private one in the brain's secrets store, never in git and
// never printed; `writeVapidKeys` makes the pair (the template's tools/push-keys.ts, install.ps1's step `push`).
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isPushEndpoint, type PushSend, type PushTarget } from "./index.ts";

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

/** The record size the header announces: one record holds the whole message. */
const RECORD_SIZE = 4096;
/** The largest plaintext one record carries: the record size less the padding delimiter, GCM's tag and the header. */
export const MAX_PAYLOAD = RECORD_SIZE - 1 - 16 - 86;

/**
 * The message's body for one device (RFC 8291 §3, RFC 8188): the 86-byte header (salt, record size, the server's
 * one-time public key) then one AES-128-GCM record. `salt` and `serverPrivate` are fixed only by the tests.
 */
export function encrypt(plaintext: Uint8Array, to: Pick<PushTarget, "p256dh" | "auth">, fixed: { salt?: Uint8Array; serverPrivate?: Uint8Array } = {}): Uint8Array {
  if (plaintext.length > MAX_PAYLOAD) throw new RangeError(`push payload over ${MAX_PAYLOAD} bytes`);
  const uaPublic = unb64(to.p256dh), authSecret = unb64(to.auth);
  const ecdh = createECDH("prime256v1");
  if (fixed.serverPrivate) ecdh.setPrivateKey(fixed.serverPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fixed.salt ?? randomBytes(16);

  const prkKey = hmac(authSecret, ecdh.computeSecret(uaPublic));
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

/** A contact the push services accept in the VAPID claims: `mailto:` an address, or an `https:` origin. */
export const SUBJECT = /^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s/]+)/;

/**
 * The server's VAPID identity from its two keys (base64url: the 65-byte public point, the 32-byte private scalar)
 * and its contact; throws when they do not form a pair (the message names no key).
 */
export function vapidFrom(publicKey: string, privateKey: string, subject: string): Vapid {
  const pub = unb64(publicKey), priv = unb64(privateKey);
  if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) throw new Error("the VAPID keys must be a P-256 pair: 65-byte public, 32-byte private (base64url)");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(priv);
  if (!ecdh.getPublicKey().equals(pub)) throw new Error("the VAPID public key is not the private key's");
  if (!SUBJECT.test(subject)) throw new Error("the VAPID subject must be a mailto: or https: contact");
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: b64(priv), x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } });
  return { publicKey, subject, key };
}

/** A fresh VAPID key pair (base64url). */
export function newVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64(ecdh.getPublicKey()), privateKey: b64(ecdh.getPrivateKey()) };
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

export interface SendOptions {
  fetch?: Fetch;
  now?: () => Date;
  /** Which endpoints may be posted to. Default: the known push services (a fake one in the tests only). */
  accept?: (endpoint: string) => boolean;
  /** How long the push service keeps an undelivered message, in seconds (default a day). */
  ttl?: number;
}

/**
 * The sender over node:crypto and fetch: one POST per device, answering the push service's status (201 sent; 404
 * and 410 a dead subscription). Throws on a network failure or an endpoint it does not accept.
 */
export function nodeSender(vapid: Vapid, options: SendOptions = {}): PushSend {
  const fetch = options.fetch ?? (globalThis.fetch as Fetch);
  const now = options.now ?? (() => new Date());
  const accept = options.accept ?? isPushEndpoint;
  const ttl = String(options.ttl ?? 86_400);
  return async (to, payload) => {
    if (!accept(to.endpoint)) throw new Error("not a push service's endpoint");
    const body = encrypt(Buffer.from(payload, "utf8"), to);
    const res = await fetch(to.endpoint, {
      method: "POST",
      headers: {
        authorization: vapidAuthorization(to.endpoint, vapid, now()),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl,
        urgency: "normal",
      },
      body: body as unknown as BodyInit,
      signal: AbortSignal.timeout(15_000),
    });
    return res.status;
  };
}

// --- The app's keys -----------------------------------------------------------------------------------------------

/** The app's push.json: the public key, the contact, the name of the private key's secret. */
export interface PushConfig {
  publicKey: string | null;
  subject: string | null;
  secret: string;
}

/** A secret's name: lower-case letters, digits and dashes (it names a file and an environment variable). */
const SECRET_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The secret's environment variable, the path that overrides the store's: `BRAIN_SECRET_HUB_GARDEN_VAPID`. */
export const secretEnvVar = (name: string) => `BRAIN_SECRET_${name.toUpperCase().replace(/-/g, "_")}`;

/**
 * Where a secret lives (the brain's secrets store, as its Grafana password, brain's sovereign-stack runbook):
 * the path in `BRAIN_SECRET_<NAME>` when set, else `<BRAIN_HOME>/secrets/<name>`, BRAIN_HOME defaulting to `~/.brain`.
 */
export function secretPath(name: string, env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  if (!SECRET_NAME.test(name)) throw new Error(`not a secret's name: ${name}`);
  return env[secretEnvVar(name)] || join(env.BRAIN_HOME || join(home, ".brain"), "secrets", name);
}

/** The app's push.json, or the default one (no key yet) when it is missing. */
export function readPushConfig(root: string, fallbackSecret = "hub-app-vapid"): PushConfig {
  const file = join(root, "push.json");
  if (!existsSync(file)) return { publicKey: null, subject: null, secret: fallbackSecret };
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<PushConfig>;
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { publicKey: s(raw.publicKey), subject: s(raw.subject), secret: s(raw.secret) ?? fallbackSecret };
}

/** The keys' state, as the server and the key step read it. Never holds the private key outside `vapid`. */
export type PushKeys =
  | { state: "ready"; publicKey: string; vapid: Vapid; secretFile: string }
  | { state: "off" | "no-subject" | "broken"; publicKey: string | null; why: string; secretFile: string };

/**
 * Reads the app's keys: push.json's public key and contact, the private key from its secret. `off` (no key yet:
 * install.ps1 -Apply makes them), `no-subject` (the keys are there; the contact the push services ask for is not),
 * `broken` (a key missing or not a pair: the message names the file, never a key), or `ready`.
 */
export function loadPushKeys(root: string, env: Record<string, string | undefined> = process.env, home?: string): PushKeys {
  const cfg = readPushConfig(root);
  const secretFile = secretPath(cfg.secret, env, home);
  const has = existsSync(secretFile);
  if (!cfg.publicKey && !has) return { state: "off", publicKey: null, why: "no VAPID keys yet (install.ps1 -Apply, step push)", secretFile };
  if (!cfg.publicKey) return { state: "broken", publicKey: null, why: `push.json has no publicKey, but its secret ${secretFile} exists: run the step push again`, secretFile };
  if (!has) return { state: "broken", publicKey: cfg.publicKey, why: `the private key is missing at ${secretFile} (install.ps1 -Apply makes a new pair; every device subscribes again)`, secretFile };
  const priv = readFileSync(secretFile, "utf8").trim();
  try {
    vapidFrom(cfg.publicKey, priv, "https://check.invalid");
  } catch (e) {
    return { state: "broken", publicKey: cfg.publicKey, why: `${(e as Error).message} (push.json and ${secretFile})`, secretFile };
  }
  if (!cfg.subject || !SUBJECT.test(cfg.subject)) return { state: "no-subject", publicKey: cfg.publicKey, why: "push.json has no subject: a contact of yours, mailto:<address> or https://<origin>, which the push services ask for", secretFile };
  return { state: "ready", publicKey: cfg.publicKey, vapid: vapidFrom(cfg.publicKey, priv, cfg.subject), secretFile };
}

/**
 * Makes the app's key pair: the private key written to its secret (a file of its own, `0600` where the system has
 * modes; under Windows the user profile's rights), the public key into push.json. Refuses to replace a pair that
 * exists unless `replace` (a new pair ends every device's subscription). Answers the public key and the file, never
 * the private key.
 */
export function writeVapidKeys(root: string, options: { env?: Record<string, string | undefined>; home?: string; replace?: boolean } = {}): { publicKey: string; secretFile: string } {
  const env = options.env ?? process.env;
  const cfgFile = join(root, "push.json");
  const raw = existsSync(cfgFile) ? (JSON.parse(readFileSync(cfgFile, "utf8")) as Record<string, unknown>) : {};
  const cfg = readPushConfig(root);
  const secretFile = secretPath(cfg.secret, env, options.home);
  if (!options.replace && (cfg.publicKey || existsSync(secretFile))) throw new Error(`a key exists already (push.json or ${secretFile}): --replace makes a new pair, and every device subscribes again`);
  const keys = newVapidKeys();
  mkdirSync(dirname(secretFile), { recursive: true });
  writeFileSync(secretFile, keys.privateKey, { encoding: "ascii", mode: 0o600 });
  writeFileSync(cfgFile, JSON.stringify({ ...raw, publicKey: keys.publicKey, subject: cfg.subject, secret: cfg.secret }, null, 2) + "\n", "utf8");
  return { publicKey: keys.publicKey, secretFile };
}
