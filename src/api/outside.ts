// The outside world and presence (SPEC §5.9): the home's outdoor weather and pollen (asked of Open-Meteo once its
// household turned it on), the day's sun, and the phones followed for presence. Mounted by createApp after its
// sign-in check.
import type { Context, Hono } from "hono";
import { airingAdvice, ATTRIBUTION, normalizeMac, sunEvents } from "../core/outside.js";
import type { Household, Store } from "../store/store.ts";
import { InputError } from "./input.ts";

type Env = { Variables: { userId: string; household: Household } };

/** What the page needs to know of the outdoor state; the server's WeatherFeed answers it (src/node/outside.ts). */
export type OutdoorOf = (h: Household) => Promise<{ dehors: import("../core/outside.js").Outdoor | null; why: string }>;

/** No weather: a server without a feed (the tests of the rest). */
export const NO_OUTDOOR: OutdoorOf = async () => ({ dehors: null, why: "La météo extérieure n’est pas disponible sur ce serveur." });

export interface OutsideDeps {
  outdoor: OutdoorOf;
  /** Whether the server reads the ARP table (MAISON_PRESENCE=arp). */
  presence: "arp" | "off";
}

/** A phone to follow: a name and its wifi address. */
export function parseNewPhone(body: unknown): { nom: string; mac: string } {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const nom = typeof b.nom === "string" ? b.nom.trim() : "";
  if (!nom || nom.length > 40) throw new InputError("nom", "nom is 1 to 40 characters");
  const mac = normalizeMac(b.mac);
  if (!mac) throw new InputError("mac", "mac is a wifi address such as aa:bb:cc:dd:ee:ff");
  return { nom, mac };
}

/** The weather's switch: {meteo: true | false}. */
export function parseOutsidePatch(body: unknown): { meteo: boolean } {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  if (typeof b.meteo !== "boolean") throw new InputError("meteo", "meteo must be true or false");
  return { meteo: b.meteo };
}

export function mountOutside(app: Hono<Env>, store: Store, deps: OutsideDeps): void {
  const h = (c: Context<Env>) => c.get("household");

  /** The outdoor state, the day's sun, the airing advice, the phones. */
  const view = async (c: Context<Env>) => {
    const hh = h(c), home = await store.home(hh), today = store.today(hh), meteo = await store.outside.weatherOn(hh);
    const out = meteo ? await deps.outdoor(hh) : { dehors: null, why: "La météo extérieure est désactivée." };
    return {
      meteo,
      attribution: ATTRIBUTION,
      dehors: out.dehors,
      why: out.why,
      conseil: out.dehors ? airingAdvice(out.dehors, null) : null,
      soleil: sunEvents(home.latitude, today, { longitude: home.longitude, timeZone: hh.timeZone }),
      presence: { mode: deps.presence, phones: await store.outside.phones(hh) },
    };
  };

  app.get("/api/outside", async (c) => c.json(await view(c)));
  app.patch("/api/outside", async (c) => {
    await store.outside.setWeather(h(c), parseOutsidePatch(await c.req.json().catch(() => null)).meteo);
    return c.json(await view(c));
  });
  app.post("/api/phones", async (c) => {
    await store.outside.addPhone(h(c), parseNewPhone(await c.req.json().catch(() => null)));
    return c.json(await view(c), 201);
  });
  app.delete("/api/phones/:id", async (c) => {
    await store.outside.removePhone(h(c), c.req.param("id") ?? "");
    return c.json(await view(c));
  });
}
