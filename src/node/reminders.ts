// One pass of the daily reminder (SPEC §5.6), for a host whose own scheduler runs it (cron, a cluster's job, Task
// Scheduler) with the server's timer off (MAISON_REMINDERS=off). The same store, profile and keys as the server.
//
//   pnpm reminders                  # one pass: the members whose hour has come get today's notification
import { dirname, join, resolve } from "node:path";
import { runReminders } from "../push/reminders.ts";
import { connectMaisonBus } from "../bus/link.ts";
import { Store } from "../store/store.ts";
import { fileBlobs } from "../store/blobs.ts";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";
import { MIGRATIONS_DIR } from "../store/migrations.ts";
import { envWithProfile, readProfile } from "./profile.ts";
import { authFrom, labelOriginFrom, portFrom, vapidFromEnv } from "./server.ts";

export async function main(): Promise<number> {
  const env = envWithProfile(process.env, readProfile());
  const auth = authFrom(env, portFrom([], env));
  const vapid = vapidFromEnv(env, labelOriginFrom(env) ?? (auth.mode === "passkey" ? auth.origin : undefined));
  if (!vapid) {
    console.error("maison reminders: no VAPID keys (MAISON_VAPID_PUBLIC_KEY, MAISON_VAPID_PRIVATE_KEY; pnpm vapid-keys)");
    return 2;
  }
  const dbPath = resolve(env.MAISON_DB ?? "data/maison.db");
  const sqlite = openSqlite(dbPath);
  migrate(sqlite, MIGRATIONS_DIR);
  const store = new Store(sqliteDb(sqlite), undefined, undefined, fileBlobs(join(dirname(dbPath), "photos")));
  // Plantes' round: a retained message, delivered right after the subscription; two seconds at most
  const bus = await connectMaisonBus({ env, log: console.error });
  for (let i = 0; bus.status().enabled && !bus.status().tournee && i < 20; i++) await new Promise((r) => setTimeout(r, 100));
  const r = await runReminders({ store, vapid, tournee: bus.tournee, log: console.error });
  await bus.close();
  console.log(`maison reminders: ${r.members} member(s), ${r.sent} sent, ${r.dropped} forgotten, ${r.failed} failed`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  process.exitCode = await main();
}
