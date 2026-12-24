// The per-user daily cap of the AI entry (ADR-027): how many calls one user may make in a UTC day. A call is
// counted when it is taken, before it runs, so a failing call counts too (it may have spent tokens).
// No Node import here.
import type { SqlDb } from "../store/db.ts";

export interface DailyCap {
  /** The cap, for the page's limits. */
  readonly limit: number;
  /** Counts one call for this user on this day; false when the user already made `limit` calls. */
  take(user: string, day: string): Promise<boolean>;
}

/** The UTC day of a date, `2026-12-07`. */
export const utcDay = (d: Date) => d.toISOString().slice(0, 10);

function checkLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 0) throw new Error(`daily cap: not a count: ${limit}`);
}

/** The cap in memory: one process, lost at restart (tests, a single local user). */
export function memoryCap(limit: number): DailyCap {
  checkLimit(limit);
  const counts = new Map<string, number>();
  return {
    limit,
    async take(user, day) {
      const key = `${day}\u0000${user}`;
      const n = counts.get(key) ?? 0;
      if (n >= limit) return false;
      for (const k of counts.keys()) if (!k.startsWith(`${day}\u0000`)) counts.delete(k);
      counts.set(key, n + 1);
      return true;
    },
  };
}

/** A table name the cap may create: letters, digits and underscores. */
const TABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The cap in the app's store (SQLite or D1), kept across restarts and instances. Its table is created when missing;
 * one upsert counts the call only while the count is under the cap, so two calls at once cannot both pass the last
 * slot.
 */
export function storeCap(db: SqlDb, limit: number, table = "_ai_usage"): DailyCap {
  checkLimit(limit);
  if (!TABLE.test(table)) throw new Error(`daily cap: not a table name: ${table}`);
  let ready: Promise<unknown> | null = null;
  return {
    limit,
    async take(user, day) {
      ready ??= db.run(`CREATE TABLE IF NOT EXISTS ${table} (day TEXT NOT NULL, user TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, user))`);
      await ready;
      if (limit === 0) return false;
      const r = await db.run(
        `INSERT INTO ${table} (day, user, count) VALUES (?, ?, 1) ON CONFLICT (day, user) DO UPDATE SET count = count + 1 WHERE count < ?`,
        [day, user, limit],
      );
      return r.changes > 0;
    },
  };
}
