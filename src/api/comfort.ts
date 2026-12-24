// Comfort (SPEC §3.20, §5.4j): the crossed alerts, each explained, the comfort score of each room and the ideal
// bedroom's last night, from the last days' readings (by hand and from the sensors). The outdoor weather feeds the
// condensation risk and the heating's season only once the household turned it on (§3.19). Mounted by createApp
// after its sign-in check.
import type { Context, Hono } from "hono";
import { COMFORT_DAYS, comfortScores, crossedAlerts, idealBedroom } from "../core/comfort.js";
import { lightHome } from "../store/calibration.ts";
import type { Household, Store } from "../store/store.ts";
import type { OutdoorOf } from "./outside.ts";

type Env = { Variables: { userId: string; household: Household } };

/** What « Confort » shows: computed on each ask from the readings, nothing kept. */
export async function comfortView(store: Store, hh: Household, outdoor: OutdoorOf) {
  const now = store.instant(), today = store.today(hh);
  const [plan, home, readings, meteo] = await Promise.all([store.plan(hh), lightHome(store, hh), store.comfort.recent(hh, COMFORT_DAYS), store.outside.weatherOn(hh)]);
  const w = meteo ? (await outdoor(hh)).dehors?.meteo ?? null : null;
  const dehors = w ? { temperature: w.temperature, humidite: w.humidite } : null;
  return {
    meteo,
    dehors,
    alertes: crossedAlerts({ plan, readings, now, timeZone: hh.timeZone, dehors }),
    pieces: comfortScores({ plan, home, readings, today }),
    chambres: idealBedroom({ plan, readings, now, timeZone: hh.timeZone }),
  };
}

export function mountComfort(app: Hono<Env>, store: Store, outdoor: OutdoorOf): void {
  app.get("/api/comfort", async (c: Context<Env>) => c.json(await comfortView(store, c.get("household"), outdoor)));
}
