// The daily reminder's job (SPEC §5.6), apart from the API's requests: one pass takes the members whose hour has come
// in their household's zone and whose day is not handled yet, gathers the care due (today or late) and Plantes' round,
// and sends one notification to each of their devices when there is something to do. A device whose push service
// answers 404 or 410 is forgotten. The server runs a pass every 15 minutes (startReminders); `pnpm reminders` runs one,
// for a host's own scheduler.
import { dueTasks } from "../core/care.js";
import { todayIn } from "../core/days.js";
import type { Tournee } from "../core/morning.js";
import { reminderDue, reminderMessage, timeIn, type ReminderMessage } from "../core/reminder.js";
import type { Household, PushRow, Store } from "../store/store.ts";
import { type Fetch, sendPush, type Vapid } from "./webpush.ts";

export interface ReminderDeps {
  store: Store;
  vapid: Vapid;
  fetch?: Fetch;
  now?: () => Date;
  /** Plantes' round of the day (the bus' retained message, wi-maison-bus); none otherwise. */
  tournee?: () => Promise<Tournee | null>;
  log?: (line: string) => void;
}

export interface Report {
  /** members whose reminder was handled this pass */
  members: number;
  sent: number;
  /** subscriptions forgotten (404, 410) */
  dropped: number;
  /** sends that failed otherwise (network, 5xx): retried at the next pass */
  failed: number;
}

/** Every 15 minutes: a reminder set for 08:00 goes out by 08:15. */
export const EVERY_MS = 15 * 60 * 1000;

/** The message to each device; counts what happened. True when at least one device got it, or none could. */
async function deliver(store: Store, targets: PushRow[], message: ReminderMessage, deps: ReminderDeps, report: Report): Promise<boolean> {
  let ok = 0, transient = 0;
  for (const t of targets) {
    try {
      const status = await sendPush(t, JSON.stringify(message), deps.vapid, { ...(deps.fetch && { fetch: deps.fetch }), now: (deps.now ?? (() => new Date()))() });
      if (status === 404 || status === 410) {
        await store.pushResult(t.id, true);
        report.dropped++;
      } else if (status >= 200 && status < 300) {
        await store.pushResult(t.id, false);
        report.sent++;
        ok++;
      } else {
        deps.log?.(`maison reminders: push service answered ${status}`);
        report.failed++;
        transient++;
      }
    } catch (e) {
      deps.log?.(`maison reminders: send failed (${e instanceof Error ? e.message : String(e)})`);
      report.failed++;
      transient++;
    }
  }
  // a pass where every device failed for a passing reason tries again at the next one
  return ok > 0 || transient === 0;
}

/** What the household has to do today: the care due and the plants to check. */
async function messageFor(store: Store, h: Household, today: string, tournee: Tournee | null): Promise<ReminderMessage | null> {
  const due = dueTasks((await store.plan(h)).devices, today).filter((x) => x.late);
  const plantes = tournee && tournee.date === today ? tournee.aVerifier : 0;
  return reminderMessage({ due, plantes });
}

/** One pass over the members. */
export async function runReminders(deps: ReminderDeps): Promise<Report> {
  const { store } = deps;
  const now = (deps.now ?? (() => new Date()))();
  const report: Report = { members: 0, sent: 0, dropped: 0, failed: 0 };
  let tournee: Tournee | null | undefined;
  for (const m of await store.reminderMembers()) {
    const h = m.household;
    const today = todayIn(h.timeZone, now);
    if (!reminderDue({ reminderTime: h.reminderTime, lastReminded: m.lastReminded, today, time: timeIn(h.timeZone, now) })) continue;
    tournee ??= deps.tournee ? await deps.tournee().catch(() => null) : null;
    const message = await messageFor(store, h, today, tournee);
    if (message && !(await deliver(store, await store.pushTargets(m.userId), message, deps, report))) continue;
    await store.reminded(h, m.userId, today);
    report.members++;
  }
  return report;
}

/** « Envoyer un essai »: a notification now to the user's devices, whatever their hour, to check they receive it. */
export async function sendTest(deps: ReminderDeps, userId: string, h: Household): Promise<Report> {
  const report: Report = { members: 0, sent: 0, dropped: 0, failed: 0 };
  const message: ReminderMessage = { title: "Maison", body: `Essai : le rappel arrivera chaque jour vers ${h.reminderTime}, s’il y a quelque chose à faire.`, url: "/#compte", tag: "maison-essai" };
  await deliver(deps.store, await deps.store.pushTargets(userId), message, deps, report);
  return report;
}

/** A pass now, then every `everyMs`; never two at once. Answers the stop. */
export function startReminders(deps: ReminderDeps, everyMs: number = EVERY_MS): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runReminders(deps);
      if (r.members || r.failed) deps.log?.(`maison reminders: ${r.members} member(s), ${r.sent} sent, ${r.dropped} forgotten, ${r.failed} failed`);
    } catch (e) {
      deps.log?.(`maison reminders: pass failed (${e instanceof Error ? e.message : String(e)})`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
