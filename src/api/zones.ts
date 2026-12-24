// The zones API for the other apps (SPEC §5.3, ADR « the zones API »): each zone of the home with its light this month
// and its room's last readings, read-only. A signed-in member (or the local user on the PC) reads their household's;
// another app's server reads with its read token, `Authorization: Bearer <token>`, the hashes of the tokens kept in
// MAISON_ZONES_TOKENS (`app:sha256hex`, comma-separated: the environment never holds a token itself).
import { Hono, type Context } from "hono";
import { zoneSummary } from "../core/light.js";
import type { Household, Store } from "../store/store.ts";
import { lightHome } from "../store/calibration.ts";
import type { Auth } from "./app.ts";

/** The read tokens: each app's name and the SHA-256 (hex) of its token. */
export type ZoneTokens = Map<string, string>;

const HEX64 = /^[0-9a-f]{64}$/;
const APP = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** MAISON_ZONES_TOKENS as a map; a malformed entry is refused, not skipped. */
export function parseZoneTokens(raw: string | undefined): ZoneTokens {
  const out: ZoneTokens = new Map();
  for (const part of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [app, hash, ...rest] = part.split(":");
    if (rest.length || !app || !APP.test(app) || !hash || !HEX64.test(hash.toLowerCase())) {
      throw new Error(`maison: MAISON_ZONES_TOKENS: each entry is app:<sha256 of its token, 64 hex>, not ${part.replace(/:.*/, ":…")}`);
    }
    out.set(app, hash.toLowerCase());
  }
  return out;
}

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Equal strings, compared in a time that does not depend on where they differ. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The app a bearer token belongs to, or null. */
export async function tokenApp(tokens: ZoneTokens, token: string): Promise<string | null> {
  const h = await sha256Hex(token);
  let found: string | null = null;
  for (const [app, hash] of tokens) if (sameText(h, hash)) found = app;
  return found;
}

/**
 * The zones' routes, under /api (and the brief's aliases at the root). With a bearer token, the install's household
 * (v1 has one: the local user's, or the first account's); without one, the caller's, as the user API.
 */
export function zonesRoutes({ store, auth, tokens, samples, adoptFrom }: { store: Store; auth: Auth; tokens: ZoneTokens; samples: boolean; adoptFrom?: string }): Hono {
  const app = new Hono();

  async function household(c: Context): Promise<Household | Response> {
    const bearer = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    if (bearer !== undefined) {
      const reader = tokens.size ? await tokenApp(tokens, bearer) : null;
      if (!reader) return c.json({ error: "unknown read token" }, 401);
      const h = await store.installHousehold();
      return h ?? c.json({ error: "no home yet" }, 404);
    }
    const userId = await auth(c);
    if (!userId) return c.json({ error: "sign in first, or send a read token" }, 401);
    return store.householdFor(userId, { samples, ...(adoptFrom && { adoptFrom }) });
  }

  async function summaries(h: Household) {
    const plan = await store.plan(h), home = await lightHome(store, h), { readings } = await store.readings(h), today = store.today(h);
    return plan.zones.map((z) => zoneSummary(z, plan, home, readings, today));
  }

  for (const base of ["/api/zones", "/zones"]) {
    app.get(base, async (c) => {
      const h = await household(c);
      if (h instanceof Response) return h;
      c.header("Cache-Control", "no-store");
      return c.json(await summaries(h));
    });
    app.get(`${base}/:id/summary`, async (c) => {
      const h = await household(c);
      if (h instanceof Response) return h;
      const s = (await summaries(h)).find((x) => x.zoneId === c.req.param("id"));
      c.header("Cache-Control", "no-store");
      return s ? c.json(s) : c.json({ error: "no such zone" }, 404);
    });
  }
  return app;
}
