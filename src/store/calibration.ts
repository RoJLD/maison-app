// The home as every light rule reads it (SPEC §3.3b, wi-maison-light-calibration): its row, with the calibration its
// lux readings give. The API, the zones API and the automations take it from here, so the page, Plantes and the
// grow lamp see the same calibrated light.
import { calibrated } from "../core/light.js";
import type { Calage, Home } from "../core/types.js";
import type { Household, Store } from "./store.ts";

export async function lightHome(store: Store, h: Household): Promise<Home & { calage: Calage | null }> {
  const [home, plan, { readings }] = await Promise.all([store.home(h), store.plan(h), store.readings(h)]);
  return calibrated(home, plan, readings, store.today(h));
}
