// Scenes and automations on the hub's bus (SPEC §3.14, §3.15, §5.7). A scene runs from the page, at its hour, or on
// another app's event; an automation is decided every pass and its appliance commanded when its state changes. Every
// command goes to maison/<address>/set through the link (src/bus/link.ts); without the bus nothing goes out, and the
// decisions and their reasons are kept all the same, so the page says what Maison would do.
import { automationCommand, decide } from "../core/automations.js";
import { timeIn } from "../core/reminder.js";
import { sceneCommands, sceneDue, sceneHour, type Scene } from "../core/scenes.js";
import { sunEvents, type Outdoor } from "../core/outside.js";
import type { Absence } from "../api/input.ts";
import type { Household, Store } from "../store/store.ts";
import { lightHome } from "../store/calibration.ts";
import type { Commander } from "./link.ts";

export interface RuleDeps {
  store: Store;
  bus: Commander;
  /** A changed absence, published as the page's own change is (hub/maison/absence). */
  onAbsence?: (a: Absence) => Promise<unknown>;
  now?: () => Date;
  log?: (line: string) => void;
  /** The home's outdoor weather and pollen, for the airing reminder's reason (none: not asked). */
  outdoor?: (h: Household) => Promise<Outdoor | null>;
}

export interface SceneRun {
  /** commands the broker took */
  sent: number;
  /** the appliances that have no bus address, by name: nothing went out for them */
  sansAdresse: string[];
  /** commands that did not leave (the bus off or away) */
  echecs: number;
  /** the absence, when the scene set it */
  absence: Absence | null;
}

/** Runs a scene: its commands, its absence, and hub/maison/scene for the other apps and the journal. */
export async function runScene(deps: RuleDeps, h: Household, scene: Scene): Promise<SceneRun> {
  const plan = await deps.store.plan(h);
  const out: SceneRun = { sent: 0, sansAdresse: [], echecs: 0, absence: null };
  for (const c of sceneCommands(scene, plan)) {
    if (!c.address) { out.sansAdresse.push(c.device.nom); continue; }
    if (await deps.bus.command(c.address, c.data).catch(() => false)) out.sent++;
    else out.echecs++;
  }
  if (scene.absence !== null) {
    const before = await deps.store.absence(h);
    if (before.actif !== scene.absence) {
      const today = deps.store.today(h);
      out.absence = await deps.store.putAbsence(h, scene.absence ? { actif: true, debut: today, fin: null } : { ...before, actif: false });
      deps.onAbsence?.(out.absence).catch(() => {});
    }
  }
  await deps.bus.event("scene", { sceneId: scene.id, nom: scene.nom }).catch(() => false);
  return out;
}

export interface PassReport {
  /** automations decided */
  decided: number;
  /** commands and alerts sent */
  sent: number;
  /** timed scenes run */
  scenes: number;
}

/** One household's automations: each decided, its appliance commanded (or its alert sent) when its state changes. */
export async function decideAll(deps: RuleDeps, h: Household, report: PassReport = { decided: 0, sent: 0, scenes: 0 }): Promise<PassReport> {
  const { store, bus } = deps, now = deps.now?.() ?? store.instant();
  const plan = await store.plan(h), home = await lightHome(store, h), { readings } = await store.readings(h);
  const autos = await store.rules.automations(h);
  // the weather is asked only when an airing reminder may use it
  const dehors = autos.some((a) => a.actif && a.kind === "aeration") ? ((await deps.outdoor?.(h).catch(() => null)) ?? null) : null;
  const ctx = { plan, home, readings, today: store.today(h), time: timeIn(h.timeZone, now), dehors };
  for (const a of autos) {
    if (!a.actif) continue;
    const d = decide(a, ctx);
    report.decided++;
    if (d.etat === null || d.etat === a.etat) { await store.rules.decided(a.id, null, d.pourquoi); continue; }
    const cmd = automationCommand(a.kind, d.etat), device = plan.devices.find((x) => x.id === a.deviceId);
    let ok = true, tried = false, note = "";
    if (cmd && device?.sourceId) {
      tried = true;
      ok = await bus.command(device.sourceId, cmd).catch(() => false);
    } else if (cmd) note = " Cet appareil n’a pas d’adresse sur le bus : rien n’est envoyé.";
    else if (d.etat === "on") {
      tried = true;
      const room = plan.rooms.find((r) => r.id === a.roomId);
      ok = await bus.event("aerer", { roomId: a.roomId, piece: room?.nom ?? "", pourquoi: d.pourquoi }).catch(() => false);
    }
    if (tried && ok) report.sent++;
    // a command that did not leave keeps the old state, so the next pass sends it again
    if (!ok) note = bus.status().enabled ? " Non envoyé : le bus ne répond pas, nouvel essai au prochain passage." : " Non envoyé : le bus du hub n’est pas relié.";
    await store.rules.decided(a.id, ok ? d.etat : null, d.pourquoi + note);
  }
  return report;
}

/** One pass: every household's automations, and the timed scenes whose hour has come (the sun's included). */
export async function automationPass(deps: RuleDeps): Promise<PassReport> {
  const report: PassReport = { decided: 0, sent: 0, scenes: 0 }, now = deps.now?.() ?? deps.store.instant();
  for (const h of await deps.store.rules.ruleHouseholds()) {
    try {
      await decideAll(deps, h, report);
      const today = deps.store.today(h), time = timeIn(h.timeZone, now), home = await deps.store.home(h);
      // a scene on the sunrise or the sunset runs at that hour today (SPEC §3.19)
      const sun = sunEvents(home.latitude, today, { longitude: home.longitude, timeZone: h.timeZone });
      for (const s of await deps.store.rules.scenes(h)) {
        if (!sceneDue({ heure: sceneHour(s, sun), lastRun: s.lastRun ?? null }, today, time)) continue;
        await deps.store.rules.sceneRan(s.id, today);
        await runScene(deps, h, s);
        report.scenes++;
      }
    } catch (e) {
      deps.log?.(`maison automations: ${h.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return report;
}

/** Another app's event: the scenes that start on it run, in every household that has one. */
export async function sceneEvent(deps: RuleDeps, topic: string): Promise<number> {
  let n = 0;
  for (const h of await deps.store.rules.ruleHouseholds()) {
    for (const s of await deps.store.rules.scenes(h)) {
      if (s.evenement !== topic) continue;
      await runScene(deps, h, s);
      n++;
    }
  }
  return n;
}

/** Every 5 minutes: a blind follows the sun within 5 minutes, a timed scene runs within 5 minutes of its hour. */
export const AUTOMATIONS_EVERY_MS = 5 * 60 * 1000;

/** The server's job: a pass now and every 5 minutes; returns the stop. */
export function startAutomations(deps: RuleDeps, every = AUTOMATIONS_EVERY_MS): () => void {
  const pass = () => automationPass(deps).catch((e: unknown) => deps.log?.(`maison automations: ${e instanceof Error ? e.message : String(e)}`));
  void pass();
  const t = setInterval(pass, every);
  t.unref?.();
  return () => clearInterval(t);
}
