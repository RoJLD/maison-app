// The outside world and presence on the server (SPEC §3.19, §5.9): the weather and pollen asked of Open-Meteo for a
// home that turned it on (its position rounded to 0.1°, kept 30 minutes), and the presence pass that reads the host's
// ARP table every minute, keeps each phone's presence and runs the scenes of an arrival or a departure. Off until the
// host sets MAISON_PRESENCE=arp.
import { execFile } from "node:child_process";
import { outdoorUrls, parseArp, parsePollen, parseWeather, presenceStep, type Outdoor } from "../core/outside.js";
import { runScene, type RuleDeps } from "../bus/automations.ts";
import type { Household, Store } from "../store/store.ts";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** How long an answer of Open-Meteo is kept (ms): its current values change every 15 minutes. */
export const WEATHER_TTL_MS = 30 * 60 * 1000;
/** How long a question to Open-Meteo may take (ms). */
export const WEATHER_TIMEOUT_MS = 10_000;

/** What the page and the rules get: the outdoor values, and why there are none. */
export interface OutdoorState {
  dehors: Outdoor | null;
  why: string;
}

/** The weather and pollen of each position, asked at most every 30 minutes; a failed question keeps the last answer. */
export class WeatherFeed {
  private readonly cache = new Map<string, { at: number; value: Outdoor }>();
  constructor(
    private readonly fetcher: Fetch = (u, i) => globalThis.fetch(u, i),
    private readonly now: () => number = () => Date.now(),
    private readonly log: (line: string) => void = () => {},
  ) {}

  private async json(url: string): Promise<unknown> {
    const res = await this.fetcher(url, { signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS), headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`Open-Meteo answered ${res.status}`);
    return res.json();
  }

  async get(latitude: number, longitude: number, timeZone: string): Promise<OutdoorState> {
    const urls = outdoorUrls(latitude, longitude, timeZone), key = urls.meteo;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < WEATHER_TTL_MS) return { dehors: hit.value, why: "" };
    try {
      const [m, p] = await Promise.allSettled([this.json(urls.meteo), this.json(urls.pollen)]);
      const value: Outdoor = { meteo: m.status === "fulfilled" ? parseWeather(m.value) : null, pollen: p.status === "fulfilled" ? parsePollen(p.value) : null };
      if (!value.meteo) throw m.status === "rejected" ? m.reason : new Error("Open-Meteo gave no current weather");
      this.cache.set(key, { at: this.now(), value });
      return { dehors: value, why: "" };
    } catch (e) {
      this.log(`maison weather: ${e instanceof Error ? e.message : String(e)}`);
      return hit ? { dehors: hit.value, why: "" } : { dehors: null, why: "Open-Meteo ne répond pas : réessaie plus tard." };
    }
  }
}

/** A home's outdoor state: none while its household has not turned the weather on, or without its longitude. */
export async function outdoorFor(store: Store, feed: WeatherFeed, h: Household): Promise<OutdoorState> {
  if (!(await store.outside.weatherOn(h))) return { dehors: null, why: "La météo extérieure est désactivée." };
  const home = await store.home(h);
  if (home.longitude === null) return { dehors: null, why: "Saisis la longitude du logement (Réglages) pour la météo." };
  return feed.get(home.latitude, home.longitude, h.timeZone);
}

/** Reads the ARP table's text. */
export type ArpReader = () => Promise<string>;

/** The host's ARP table: `arp -a` on Windows, `ip neigh` elsewhere. Passive: it lists what the system already knows. */
export const systemArp: ArpReader = () =>
  new Promise((ok, fail) => {
    const [cmd, args] = process.platform === "win32" ? ["arp", ["-a"]] : ["ip", ["neigh"]];
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (e, out) => (e ? fail(e) : ok(String(out))));
  });

/** Whether the server runs the presence pass: MAISON_PRESENCE=arp, off by default. */
export function presenceFrom(env: Record<string, string | undefined>): "arp" | "off" {
  const v = env.MAISON_PRESENCE ?? "off";
  if (v !== "arp" && v !== "off") throw new Error(`maison: MAISON_PRESENCE must be arp or off, not ${v}`);
  return v;
}

export interface PresenceReport {
  households: number;
  events: { householdId: string; event: "arrivee" | "depart"; scenes: number }[];
}

/** One look at the ARP table: each household's phones updated, the scenes of an arrival or a departure run. */
export async function presencePass(deps: RuleDeps & { arp: ArpReader }): Promise<PresenceReport> {
  const { store } = deps, now = (deps.now?.() ?? store.instant()).toISOString();
  const report: PresenceReport = { households: 0, events: [] };
  const homes = await store.outside.presenceHouseholds();
  if (!homes.length) return report;
  const seen = parseArp(await deps.arp());
  for (const h of homes) {
    report.households++;
    const step = presenceStep(await store.outside.phones(h), seen, now);
    await store.outside.savePresence(step.phones);
    for (const event of step.events) {
      let scenes = 0;
      for (const s of await store.rules.scenes(h)) {
        if (s.evenement !== `maison/${event}`) continue;
        await runScene(deps, h, s);
        scenes++;
      }
      report.events.push({ householdId: h.id, event, scenes });
    }
  }
  return report;
}

/** How often the ARP table is read (ms). */
export const PRESENCE_EVERY_MS = 60 * 1000;

/** The server's presence job: a pass now and every minute; returns the stop. */
export function startPresence(deps: RuleDeps & { arp: ArpReader }, every = PRESENCE_EVERY_MS): () => void {
  const pass = () => presencePass(deps).catch((e: unknown) => deps.log?.(`maison presence: ${e instanceof Error ? e.message : String(e)}`));
  void pass();
  const t = setInterval(pass, every);
  t.unref?.();
  return () => clearInterval(t);
}
