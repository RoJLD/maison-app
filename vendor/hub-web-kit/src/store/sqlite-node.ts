// SQLite on Node (node:sqlite, built in since Node 22.5): an app's local store and its tests' store. Taken from
// Plantes' (RoJLD/plantes src/store/sqlite-node.ts), itself Radar's with the batch in one transaction (ADR-017).
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SqlDb, SqlValue, Statement } from "./db.ts";

/** Opens (or creates) the database file, with foreign keys enforced and the write-ahead log. */
export function openSqlite(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  return db;
}

/**
 * Applies the migrations of `dir` not applied yet, in file-name order (`0001_init.sql`, `0002_…`), each in a
 * transaction; records them in _migrations and answers their names. The same files are D1's (wrangler d1 migrations
 * apply), which keeps its own table. The folder is the app's: the kit has none of its own.
 */
export function migrate(db: DatabaseSync, dir: string): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((db.prepare("SELECT name FROM _migrations").all() as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    inTransaction(db, () => {
      db.exec(readFileSync(join(dir, name), "utf8"));
      db.prepare("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)").run(name, new Date().toISOString());
    });
    applied.push(name);
  }
  return applied;
}

function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN");
  try {
    const out = work();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** The store over node:sqlite. Its batch runs in one transaction, rolled back when a write fails. */
export function sqliteDb(db: DatabaseSync): SqlDb {
  const run = (sql: string, params: SqlValue[] = []) => Number(db.prepare(sql).run(...params).changes);
  return {
    async all<T>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async first<T>(sql: string, params: SqlValue[] = []) {
      return (db.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async run(sql: string, params: SqlValue[] = []) {
      return { changes: run(sql, params) };
    },
    async batch(statements: Statement[]) {
      return inTransaction(db, () => statements.map((s) => run(s.sql, s.params)));
    },
  };
}
