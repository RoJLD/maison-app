// The SQL engine a store runs on, reduced to what it needs, so that one store runs on SQLite (Node) and on D1
// (Cloudflare Workers): positional parameters (?), rows as plain objects, and a batch of writes applied all or none.
// Taken from Plantes' (RoJLD/plantes src/store/db.ts), itself Radar's with the batch added (ADR-017).
// No Node import here: a Workers bundle takes this file alone.
// Adapters: D1 (`d1Db`, here), SQLite (`./store/sqlite`). Slot named, not built: `./store/postgres` for the server
// profile on a server node (KF-3, brain wi-brain-hub-kit-store-postgres), the same interface with `?`
// rewritten as `$n` and `batch` in one transaction.

export type SqlValue = string | number | null;

/** One write of a batch: its SQL and its positional parameters. */
export interface Statement {
  sql: string;
  params?: SqlValue[];
}

export interface SqlDb {
  all<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  first<T>(sql: string, params?: SqlValue[]): Promise<T | null>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  /** Runs the writes in one transaction: all of them, or none when one fails. Answers each one's changes. */
  batch(statements: Statement[]): Promise<number[]>;
}

/** The part of Cloudflare's D1Database the adapter uses (its prepared statements and its atomic batch). */
export interface D1Like {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1BoundLike[]): Promise<{ meta: { changes: number } }[]>;
}
export interface D1BoundLike {
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}
export interface D1StatementLike {
  bind(...values: SqlValue[]): D1BoundLike;
}

/** The store over D1. Its batch is D1's own, which runs as one transaction. */
export function d1Db(d1: D1Like): SqlDb {
  return {
    async all<T>(sql: string, params: SqlValue[] = []) {
      return (await d1.prepare(sql).bind(...params).all<T>()).results;
    },
    async first<T>(sql: string, params: SqlValue[] = []) {
      return (await d1.prepare(sql).bind(...params).first<T>()) ?? null;
    },
    async run(sql: string, params: SqlValue[] = []) {
      return { changes: (await d1.prepare(sql).bind(...params).run()).meta.changes };
    },
    async batch(statements: Statement[]) {
      // D1 refuses an empty batch; nothing to write is nothing done.
      if (!statements.length) return [];
      const results = await d1.batch(statements.map((s) => d1.prepare(s.sql).bind(...(s.params ?? []))));
      return results.map((r) => r.meta.changes);
    },
  };
}
