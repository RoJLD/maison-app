// The API under test: an in-memory SQLite store, a fixed clock, invented users (the repo's tests name no one).
import type { DatabaseSync } from "node:sqlite";
import { createApp, type PushApi } from "../src/api/app.ts";
import { createMaison } from "../src/api/maison.ts";
import type { Tournee } from "../src/core/morning.js";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";
import { MIGRATIONS_DIR } from "../src/store/migrations.ts";
import { Store } from "../src/store/store.ts";
import { type BlobStore, memoryBlobs } from "../src/store/blobs.ts";
import type { Commander } from "../src/bus/link.ts";
import type { Ai } from "../src/claude/claude.ts";
import type { OutdoorOf } from "../src/api/outside.ts";

/** A bus that records what Maison sends: the appliances' commands and Maison's events; `up` false makes every send fail. */
export function recordingBus(up = true) {
  const commands: [string, Record<string, unknown>][] = [], events: [string, Record<string, unknown>][] = [];
  const bus: Commander & { up: boolean } = {
    up,
    async command(address, data) { if (!bus.up) return false; commands.push([address, data]); return true; },
    async event(name, data) { if (!bus.up) return false; events.push([name, data]); return true; },
    status: () => ({ enabled: true, connected: bus.up, why: "", tournee: null }),
  };
  return { bus, commands, events };
}

/** The smallest headers each image type is told apart by (no real picture needed to test the store). */
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

export const ALICE = "user-alice";
export const BOB = "user-bob";

/** 10:00 UTC on 7 December 2026: 11:00 in Paris, so the households' today is 2026-12-07. */
export const NOW = new Date("2026-12-07T10:00:00Z");
export const TODAY = "2026-12-07";

export function memoryDb(): DatabaseSync {
  const db = openSqlite(":memory:");
  migrate(db, MIGRATIONS_DIR);
  return db;
}

export function counter(prefix = "id"): () => string {
  let n = 0;
  return () => `${prefix}-${String(++n).padStart(4, "0")}`;
}

export async function memoryStore(db: DatabaseSync = memoryDb(), blobs: BlobStore = memoryBlobs()): Promise<Store> {
  const store = new Store(sqliteDb(db), () => NOW, counter(), blobs);
  await store.ensureUser(ALICE, "Alice");
  await store.ensureUser(BOB, "Bob");
  return store;
}

/** An app whose caller is the user named by the X-Test-User header (none: signed out); no sample unless asked. */
export async function testApp({ samples = false, tournee, push, commander, ai, outdoor, presence }: { samples?: boolean; tournee?: () => Promise<Tournee | null>; push?: PushApi; commander?: Commander; ai?: Ai; outdoor?: OutdoorOf; presence?: "arp" | "off" } = {}) {
  const db = memoryDb();
  const blobs = memoryBlobs();
  const store = await memoryStore(db, blobs);
  const app = createApp({ store, auth: async (c) => c.req.header("x-test-user") ?? null, samples, ...(tournee && { tournee }), ...(push && { push }), ...(commander && { commander }), ...(ai && { ai }), ...(outdoor && { outdoor }), ...(presence && { presence }) });
  const call = async (method: string, path: string, user: string | null = ALICE, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...(user ? { "x-test-user": user } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  const json = async <T = unknown>(method: string, path: string, user: string | null = ALICE, body?: unknown) => {
    const res = await call(method, path, user, body);
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
  };
  /** Sends raw bytes (a photo) with a content type. */
  const upload = (path: string, bytes: Uint8Array, user: string | null = ALICE, type = "image/jpeg") =>
    app.request(path, { method: "POST", headers: { ...(user ? { "x-test-user": user } : {}), "content-type": type }, body: bytes as unknown as BodyInit });
  return { app, store, db, blobs, call, json, upload };
}

/** The whole app in the local profile, as the Node server builds it. */
export function localApp(db: DatabaseSync = memoryDb()) {
  return createMaison({ db: sqliteDb(db), auth: { mode: "local", userId: "local", displayName: "Moi" }, samples: false });
}
