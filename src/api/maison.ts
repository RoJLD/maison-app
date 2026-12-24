// Maison's whole HTTP app: who the caller is (one local user, or passkey accounts, SPEC §5.2), the account's
// erasure, then the user API. Taken from Plantes' composition (src/api/plantes.ts), itself Radar's.
import { Hono, type Context } from "hono";
import { Accounts } from "../auth/accounts.ts";
import { passkeyAuth, type PasskeyConfig } from "../auth/passkeys.ts";
import type { Tournee } from "../core/morning.js";
import type { SqlDb } from "@hub/web-kit/store";
import { Store } from "../store/store.ts";
import type { BlobStore } from "../store/blobs.ts";
import { apiNotFound, createApp, type Auth } from "./app.ts";
import { InputError } from "./input.ts";
import { type ZoneTokens, zonesRoutes } from "./zones.ts";
import { sendTest } from "../push/reminders.ts";
import type { Fetch, Vapid } from "../push/webpush.ts";
import type { BusLink } from "../bus/link.ts";
import type { SensorIngest } from "../bus/sensors.ts";
import type { Ai } from "../claude/claude.ts";
import type { OutdoorOf } from "./outside.ts";

export type AuthMode = { mode: "local"; userId: string; displayName?: string } | ({ mode: "passkey" } & PasskeyConfig);

export interface MaisonDeps {
  db: SqlDb;
  auth: AuthMode;
  store?: Store;
  accounts?: Accounts;
  samples?: boolean;
  tournee?: () => Promise<Tournee | null>;
  /** The origin the labels' links use; the passkey origin by default in that mode, else the request's. */
  origin?: string;
  /** Where the move-in photos live (files next to the database on Node). */
  blobs?: BlobStore;
  /** Passkey mode: a user whose household the first account takes (the network profile: the PC's local user). */
  adoptFrom?: string;
  /** The other apps' read tokens for the zones API (MAISON_ZONES_TOKENS, hashes only). */
  zoneTokens?: ZoneTokens;
  /** The daily reminder's VAPID identity (MAISON_VAPID_*); without it the page says the reminders are not set up. */
  vapid?: Vapid;
  /** How push messages leave (the tests' stand-in for the push services). */
  pushFetch?: Fetch;
  /** The hub's bus (wi-maison-bus): Plantes' round for the morning card, the absence published, its state. */
  bus?: BusLink;
  /** The sensors' ingestion (wi-maison-sensors): the devices heard that no sensor follows. */
  sensors?: SensorIngest;
  /** The photo plan read by Claude (ANTHROPIC_API_KEY on the host); off without it. */
  ai?: Ai;
  /** The home's outdoor weather (Open-Meteo, once its household turned it on). */
  outdoor?: OutdoorOf;
  /** Whether the server reads the ARP table for presence (MAISON_PRESENCE). */
  presence?: "arp" | "off";
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function createMaison({ db, auth, blobs, store = new Store(db, undefined, undefined, blobs), accounts = new Accounts(db), samples = true, tournee, origin, adoptFrom, zoneTokens = new Map(), vapid, pushFetch, bus, sensors, ai, outdoor, presence }: MaisonDeps): Hono {
  tournee ??= bus?.tournee;
  const app = new Hono();
  // The sign-in routes refuse a bad input as the API does: 400 with the field at fault.
  app.onError((err, c) => {
    if (err instanceof InputError) return c.json({ error: err.message, field: err.field }, 400);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });
  let who: Auth;
  let forget: (c: Context) => void = () => {};

  if (auth.mode === "passkey") {
    const pk = passkeyAuth(accounts, { rpName: "Maison", ...auth });
    // A write must come from the page's own origin (with the Lax session cookie, no other site can act for the user).
    app.use("*", async (c, next) => {
      if (MUTATING.has(c.req.method) && c.req.header("origin") !== pk.origin) return c.json({ error: "foreign origin" }, 403);
      return next();
    });
    app.route("/", pk.routes);
    who = pk.currentUser;
    forget = pk.forget;
  } else {
    // The local user's row is made on the first request, whatever store the app was given.
    let ready: Promise<void> | null = null;
    who = async () => {
      ready ??= store.ensureUser(auth.userId, auth.displayName ?? "Moi");
      await ready;
      return auth.userId;
    };
    app.get("/auth/me", async (c) =>
      c.json({ mode: "local", user: { id: await who(c), displayName: (await store.displayName(auth.userId)) ?? auth.displayName ?? "Moi" }, passkeys: [] }),
    );
  }

  // The account's erasure: the user, their passkeys and sessions, the households they alone belong to, their photos.
  app.delete("/api/account", async (c) => {
    const userId = await who(c);
    if (!userId) return c.json({ error: "sign in first" }, 401);
    if (auth.mode === "local") return c.json({ error: "the local user cannot be deleted; delete data\\maison.db instead" }, 400);
    await store.deleteUser(userId);
    forget(c);
    return c.body(null, 204);
  });

  // The zones for the other apps (a read token) and for the signed-in member, before the user API's own sign-in check.
  app.route("/", zonesRoutes({ store, auth: who, tokens: zoneTokens, samples, ...(auth.mode === "passkey" && adoptFrom && { adoptFrom }) }));

  const labelOrigin = origin ?? (auth.mode === "passkey" ? auth.origin : undefined);
  app.route("/", createApp({
    store, auth: who, samples, passkeysOf: (userId) => accounts.passkeysOf(userId),
    ...(tournee && { tournee }), ...(labelOrigin && { origin: labelOrigin }), ...(auth.mode === "passkey" && adoptFrom && { adoptFrom }),
    ...(bus && { onAbsence: bus.publishAbsence, busStatus: bus.status, commander: bus }),
    ...(sensors && { sensorsDetected: (f: Set<string>) => sensors.detected(f) }),
    ...(ai && { ai }), ...(outdoor && { outdoor }), ...(presence && { presence }),
    push: vapid
      ? { publicKey: vapid.publicKey, test: (userId, h) => sendTest({ store, vapid, ...(pushFetch && { fetch: pushFetch }), log: console.warn }, userId, h) }
      : { publicKey: null },
  }));
  apiNotFound(app);
  return app;
}
