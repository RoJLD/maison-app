import { createECDH, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encrypt, isPushEndpoint, MAX_PAYLOAD, newVapidKeys, privateKey32, sendPush, validKeys, vapidAuthorization, vapidFrom } from "../src/push/webpush.ts";
import { decrypt, RFC, unb64 } from "./push-helpers.ts";

describe("Web Push encryption (RFC 8291)", () => {
  it("gives the RFC's example byte for byte", () => {
    const body = encrypt(unb64(RFC.plaintext), { p256dh: RFC.uaPublic, auth: RFC.auth }, { salt: unb64(RFC.salt), serverPrivate: unb64(RFC.asPrivate) });
    expect(Buffer.from(body).equals(Buffer.concat([unb64(RFC.header), unb64(RFC.ciphertext)]))).toBe(true);
    // the whole message as section 5 prints it
    expect(Buffer.from(body).toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("is read back by the device, with a fresh salt and server key each time", () => {
    const text = Buffer.from(JSON.stringify({ title: "Maison", body: "Nettoyer le filtre · 2 plantes à vérifier" }));
    const a = encrypt(text, { p256dh: RFC.uaPublic, auth: RFC.auth }), b = encrypt(text, { p256dh: RFC.uaPublic, auth: RFC.auth });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(decrypt(a, unb64(RFC.uaPrivate), unb64(RFC.auth)).toString()).toBe(text.toString());
  });

  it("refuses a message larger than one record", () => {
    expect(() => encrypt(new Uint8Array(MAX_PAYLOAD + 1), { p256dh: RFC.uaPublic, auth: RFC.auth })).toThrow(RangeError);
    expect(MAX_PAYLOAD).toBe(3993);
  });
});

describe("subscriptions", () => {
  it("point at a known push service over https only", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/QH4x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) {
      expect(isPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://evil.example/fcm.googleapis.com", "https://fcm.googleapis.com.evil.example/x", "https://u:p" + "@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "not a url"]) { // gitleaks:allow
      expect(isPushEndpoint(bad), bad).toBe(false);
    }
  });

  it("carry a 65-byte P-256 point and a 16-byte secret", () => {
    expect(validKeys(RFC.uaPublic, RFC.auth)).toBe(true);
    expect(validKeys(RFC.uaPublic.slice(0, -4), RFC.auth)).toBe(false);
    expect(validKeys(RFC.uaPublic, RFC.salt + "AA")).toBe(false);
    expect(validKeys("not base64url!", RFC.auth)).toBe(false);
  });
});

describe("VAPID (RFC 8292)", () => {
  const keys = newVapidKeys();
  const vapid = vapidFrom(keys.publicKey, keys.privateKey, "https://maison.example");

  it("signs a JWT for the push service's origin, which the public key verifies", () => {
    const now = new Date("2026-12-07T08:00:00Z");
    const h = vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", vapid, now);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h)!;
    expect(m[4]).toBe(keys.publicKey);
    expect(JSON.parse(unb64(m[1]!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(unb64(m[2]!).toString())).toEqual({ aud: "https://fcm.googleapis.com", exp: now.getTime() / 1000 + 43200, sub: "https://maison.example" });
    const pub = unb64(keys.publicKey);
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, unb64(m[3]!))).toBe(true);
  });

  it("keeps a private key's leading zero bytes, so a fresh pair always checks", () => {
    // a scalar with a leading zero byte, as Node gives about one key in 256: 31 bytes
    const short = Buffer.alloc(31, 7);
    expect(privateKey32(short)).toEqual(Buffer.concat([Buffer.alloc(1), short]));
    expect(privateKey32(Buffer.alloc(32, 9))).toEqual(Buffer.alloc(32, 9));
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(privateKey32(short));
    expect(() => vapidFrom(ecdh.getPublicKey().toString("base64url"), privateKey32(short).toString("base64url"), "https://maison.example")).not.toThrow();
    for (let i = 0; i < 50; i++) {
      const k = newVapidKeys();
      expect(unb64(k.privateKey)).toHaveLength(32);
    }
  });

  it("refuses keys that are not a pair, and a subject that is no contact", () => {
    const other = newVapidKeys();
    expect(() => vapidFrom(other.publicKey, keys.privateKey, "https://maison.example")).toThrow(/not the private key/);
    expect(() => vapidFrom(keys.publicKey, "short", "https://maison.example")).toThrow(/P-256 pair/);
    expect(() => vapidFrom(keys.publicKey, keys.privateKey, "maison")).toThrow(/subject/);
    expect(vapidFrom(keys.publicKey, keys.privateKey, "mailto:someone@example.org").subject).toBe("mailto:someone@example.org"); // gitleaks:allow
  });

  it("sends one POST with the encrypted body and the service's headers", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const status = await sendPush({ endpoint: "https://web.push.apple.com/QH4x", p256dh: RFC.uaPublic, auth: RFC.auth }, '{"title":"Maison"}', vapid, {
      fetch: async (url, init) => (calls.push({ url, init }), { status: 201 }),
    });
    expect(status).toBe(201);
    const { url, init } = calls[0]!;
    const headers = init.headers as Record<string, string>;
    expect(url).toBe("https://web.push.apple.com/QH4x");
    expect(headers).toMatchObject({ "content-encoding": "aes128gcm", ttl: "86400", urgency: "normal" });
    expect(headers.authorization).toMatch(/^vapid t=.+, k=/);
    expect(decrypt(init.body as Uint8Array, unb64(RFC.uaPrivate), unb64(RFC.auth)).toString()).toBe('{"title":"Maison"}');
  });

  it("never posts to an endpoint off the push services", async () => {
    await expect(sendPush({ endpoint: "https://evil.example/x", p256dh: RFC.uaPublic, auth: RFC.auth }, "{}", vapid, { fetch: async () => ({ status: 201 }) })).rejects.toThrow(/push service/);
  });
});
