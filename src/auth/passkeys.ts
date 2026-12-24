// Sign-up and sign-in by passkey (WebAuthn), sessions in an HttpOnly cookie (SPEC §5.4). Taken from Radar's
// (RoJLD/radar src/auth/passkeys.ts, its ADR « sign-in »); a kit piece later (wi-brain-hub-apps-kit-accounts).
//
//   POST /auth/register/options {displayName}   a new account (or, signed in, another passkey for it)
//   POST /auth/register/verify  {response, deviceLabel?}
//   POST /auth/login/options                    a discoverable passkey: no user named first
//   POST /auth/login/verify     {response}
//   POST /auth/logout
//   GET  /auth/me                               {mode, user, passkeys}
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { InputError } from "../api/input.ts";
import { Accounts, CHALLENGE_MINUTES, SESSION_DAYS } from "./accounts.ts";

export const SESSION_COOKIE = "maison_session";
export const CHALLENGE_COOKIE = "maison_challenge";

/** The WebAuthn library's four calls, replaceable in the tests (a real authenticator is checked end to end apart). */
export interface WebAuthnLib {
  generateRegistrationOptions: typeof generateRegistrationOptions;
  verifyRegistrationResponse: typeof verifyRegistrationResponse;
  generateAuthenticationOptions: typeof generateAuthenticationOptions;
  verifyAuthenticationResponse: typeof verifyAuthenticationResponse;
}
export const SIMPLEWEBAUTHN: WebAuthnLib = { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse };

export interface PasskeyConfig {
  /** The page's origin, e.g. https://maison.example.org or http://localhost:8810. */
  origin: string;
  rpName?: string;
  lib?: WebAuthnLib;
  newUserId?: () => string;
  /**
   * Who may create an account: anyone (`open`, the default), or only the first one (`first`: a server open to the
   * internet through an entry proxy; later devices add their passkey from a signed-in one).
   */
  signup?: "open" | "first";
}

const b64urlToBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));
const bytesToB64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function body(c: Context): Promise<Record<string, unknown>> {
  try {
    const v = await c.req.json();
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new InputError("body", "the body must be a JSON object");
}

function label(v: unknown, field: string, max: number, required: boolean): string | null {
  if (v === undefined || v === null || v === "") {
    if (required) throw new InputError(field, `${field} is required`);
    return null;
  }
  if (typeof v !== "string" || !v.trim() || v.trim().length > max) throw new InputError(field, `${field} must be 1 to ${max} characters`);
  return v.trim();
}

export function passkeyAuth(accounts: Accounts, cfg: PasskeyConfig) {
  const url = new URL(cfg.origin);
  const rpID = url.hostname;
  const secure = url.protocol === "https:";
  const lib = cfg.lib ?? SIMPLEWEBAUTHN;
  const rpName = cfg.rpName ?? "Maison";
  const newUserId = cfg.newUserId ?? (() => crypto.randomUUID());

  const cookieBase = { httpOnly: true, secure, path: "/" } as const;
  const startSession = async (c: Context, userId: string) => {
    const { token } = await accounts.openSession(userId);
    setCookie(c, SESSION_COOKIE, token, { ...cookieBase, sameSite: "Lax", maxAge: SESSION_DAYS * 86_400 });
  };
  const putChallenge = (c: Context, id: string) =>
    setCookie(c, CHALLENGE_COOKIE, id, { ...cookieBase, sameSite: "Strict", path: "/auth", maxAge: CHALLENGE_MINUTES * 60 });
  const takeChallenge = (c: Context, kind: "register" | "login") => {
    const id = getCookie(c, CHALLENGE_COOKIE);
    deleteCookie(c, CHALLENGE_COOKIE, { path: "/auth", secure });
    return accounts.takeChallenge(id, kind);
  };

  /** The signed-in user, for the API. */
  const currentUser = (c: Context) => accounts.sessionUser(getCookie(c, SESSION_COOKIE));

  const routes = new Hono();

  routes.post("/auth/register/options", async (c) => {
    const signedIn = await currentUser(c);
    if (!signedIn && cfg.signup === "first" && (await accounts.hasAccounts())) {
      return c.json({ error: "les inscriptions sont fermées : ajoute ta passkey depuis un appareil déjà connecté (Compte)" }, 403);
    }
    const b = await body(c);
    const displayName = signedIn ? await accounts.displayName(signedIn) : label(b.displayName, "displayName", 60, true);
    const userId = signedIn ?? newUserId();
    const existing = signedIn ? await accounts.passkeysOf(signedIn) : [];
    const options = await lib.generateRegistrationOptions({
      rpName,
      rpID,
      userName: displayName!,
      userDisplayName: displayName!,
      userID: new TextEncoder().encode(userId),
      attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
      excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
    });
    putChallenge(c, await accounts.putChallenge({ challenge: options.challenge, kind: "register", userId, displayName: signedIn ? null : displayName }));
    return c.json(options);
  });

  routes.post("/auth/register/verify", async (c) => {
    const b = await body(c);
    const deviceLabel = label(b.deviceLabel, "deviceLabel", 60, false);
    const ch = await takeChallenge(c, "register");
    if (!ch || !ch.userId) return c.json({ error: "this sign-up expired: start again" }, 400);
    let result;
    try {
      result = await lib.verifyRegistrationResponse({
        response: b.response as Parameters<WebAuthnLib["verifyRegistrationResponse"]>[0]["response"],
        expectedChallenge: ch.challenge,
        expectedOrigin: cfg.origin,
        expectedRPID: rpID,
      });
    } catch {
      return c.json({ error: "the passkey could not be checked" }, 400);
    }
    if (!result.verified || !result.registrationInfo) return c.json({ error: "the passkey could not be checked" }, 400);
    const { credential } = result.registrationInfo;
    if (await accounts.passkey(credential.id)) return c.json({ error: "this passkey is already registered" }, 409);
    if (ch.displayName !== null) await accounts.ensureUser(ch.userId, ch.displayName);
    await accounts.addPasskey({
      id: credential.id,
      userId: ch.userId,
      publicKey: bytesToB64url(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      deviceLabel,
    });
    if ((await currentUser(c)) !== ch.userId) await startSession(c, ch.userId);
    return c.json({ user: { id: ch.userId, displayName: await accounts.displayName(ch.userId) } }, 201);
  });

  routes.post("/auth/login/options", async (c) => {
    const options = await lib.generateAuthenticationOptions({ rpID, userVerification: "preferred", allowCredentials: [] });
    putChallenge(c, await accounts.putChallenge({ challenge: options.challenge, kind: "login", userId: null, displayName: null }));
    return c.json(options);
  });

  routes.post("/auth/login/verify", async (c) => {
    const b = await body(c);
    const ch = await takeChallenge(c, "login");
    if (!ch) return c.json({ error: "this sign-in expired: start again" }, 400);
    const response = b.response as Parameters<WebAuthnLib["verifyAuthenticationResponse"]>[0]["response"];
    const pk = typeof response?.id === "string" ? await accounts.passkey(response.id) : null;
    if (!pk) return c.json({ error: "unknown passkey" }, 401);
    let result;
    try {
      result = await lib.verifyAuthenticationResponse({
        response,
        expectedChallenge: ch.challenge,
        expectedOrigin: cfg.origin,
        expectedRPID: rpID,
        credential: { id: pk.id, publicKey: b64urlToBytes(pk.publicKey), counter: pk.counter, transports: pk.transports as never },
      });
    } catch {
      return c.json({ error: "the passkey could not be checked" }, 401);
    }
    if (!result.verified) return c.json({ error: "the passkey could not be checked" }, 401);
    await accounts.usePasskey(pk.id, result.authenticationInfo.newCounter);
    await startSession(c, pk.userId);
    return c.json({ user: { id: pk.userId, displayName: await accounts.displayName(pk.userId) } });
  });

  routes.post("/auth/logout", async (c) => {
    await accounts.closeSession(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure });
    return c.body(null, 204);
  });

  routes.get("/auth/me", async (c) => {
    const userId = await currentUser(c);
    if (!userId) return c.json({ mode: "passkey", user: null }, 401);
    const passkeys = (await accounts.passkeysOf(userId)).map((p) => ({ id: p.id.slice(0, 8), deviceLabel: p.deviceLabel, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt }));
    return c.json({ mode: "passkey", user: { id: userId, displayName: await accounts.displayName(userId) }, passkeys });
  });

  /** Ends the caller's session cookie (after the account's erasure). */
  const forget = (c: Context) => deleteCookie(c, SESSION_COOKIE, { path: "/", secure });

  return { routes, currentUser, forget, origin: cfg.origin };
}
