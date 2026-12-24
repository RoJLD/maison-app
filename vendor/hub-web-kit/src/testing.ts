// What an app's tests need from the kit: an in-memory SQLite with the app's migrations, and D1 played by node:sqlite
// so the D1 adapter runs in the tests. Taken from Radar's and Plantes' tests/helpers.ts (ADR-017). Node only.
import type { DatabaseSync } from "node:sqlite";
import type { D1Like, SqlValue } from "./store/db.ts";
import { migrate, openSqlite } from "./store/sqlite-node.ts";

/** A fresh in-memory database with the migrations of `dir` applied. */
export function memoryDb(dir: string): DatabaseSync {
  const db = openSqlite(":memory:");
  migrate(db, dir);
  return db;
}

/** D1's prepared statements and its atomic batch over node:sqlite. */
export function fakeD1(db: DatabaseSync): D1Like {
  const bound = (sql: string, values: SqlValue[]) => ({
    async all<T>() {
      return { results: db.prepare(sql).all(...values) as T[] };
    },
    async first<T>() {
      return (db.prepare(sql).get(...values) as T | undefined) ?? null;
    },
    async run() {
      return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } };
    },
  });
  return {
    prepare: (sql: string) => ({ bind: (...values: SqlValue[]) => bound(sql, values) }),
    async batch(statements) {
      if (!statements.length) throw new Error("D1: an empty batch");
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of statements) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
