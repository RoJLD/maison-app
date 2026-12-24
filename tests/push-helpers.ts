// The browser's side of Web Push for the tests: RFC 8291's published device keys and the decryption a device does.
import { createDecipheriv, createECDH, createHmac } from "node:crypto";

export const unb64 = (s: string) => Buffer.from(s.replace(/\s/g, ""), "base64url");

// RFC 8291, appendix A: its inputs and its result. Published test keys, no secret.
export const RFC = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", // gitleaks:allow
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", // gitleaks:allow
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg", // gitleaks:allow
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

/** A device's subscription body as the page sends it, on a push service's endpoint. */
export const subscription = (endpoint: string, deviceLabel = "Android") => ({ endpoint, keys: { p256dh: RFC.uaPublic, auth: RFC.auth }, deviceLabel });

/** The plaintext back from a message's body, with the device's private key and secret (RFC 8291 §3). */
export function decrypt(body: Uint8Array, uaPrivate: Buffer = unb64(RFC.uaPrivate), authSecret: Buffer = unb64(RFC.auth)): Buffer {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16), idlen = b.readUInt8(20), asPublic = b.subarray(21, 21 + idlen), record = b.subarray(21 + idlen);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(uaPrivate);
  const h = (k: Uint8Array, ...d: Uint8Array[]) => d.reduce((m, x) => m.update(x), createHmac("sha256", k)).digest();
  const ikm = h(h(authSecret, ecdh.computeSecret(asPublic)), Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic, Buffer.from([1]));
  const prk = h(salt, ikm);
  const d = createDecipheriv("aes-128-gcm", h(prk, Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1])).subarray(0, 16), h(prk, Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1])).subarray(0, 12));
  d.setAuthTag(record.subarray(record.length - 16));
  const out = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  if (out.at(-1) !== 2) throw new Error("no padding delimiter");
  return out.subarray(0, -1);
}

/** A stand-in for the push services: records each POST, answers the status given for its endpoint (201 otherwise). */
export function fakePush(statuses: Record<string, number | "throw"> = {}) {
  const calls: { url: string; message: { title: string; body: string; url: string; tag: string } }[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const s = statuses[url];
    if (s === "throw") throw new Error("network down");
    calls.push({ url, message: JSON.parse(decrypt(init.body as Uint8Array).toString()) });
    return { status: s ?? 201 };
  };
  return { calls, fetch };
}
