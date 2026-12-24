// The outside world and presence (SPEC §3.19, §5.9, wi-maison-presence-weather): the sun's hours, Open-Meteo's
// answers read and asked (a fake fetch: nothing leaves), the airing advice, the ARP table, the phones' presence and
// the scenes of an arrival, a departure, a sunrise.
import { describe, expect, it } from "vitest";
import {
  airingAdvice, ATTRIBUTION, AWAY_AFTER_MIN, normalizeMac, outdoorLine, outdoorUrls, parseArp, parsePollen, parseWeather, pollenLevel, presenceStep,
  sunEvents, type Outdoor, type Phone,
} from "../src/core/outside.js";
import { isLocalEvent, sceneHour } from "../src/core/scenes.js";
import { decide, type Automation } from "../src/core/automations.js";
import { morningLines } from "../src/core/morning.js";
import { automationPass } from "../src/bus/automations.ts";
import { outdoorFor, presenceFrom, presencePass, WEATHER_TTL_MS, WeatherFeed, type Fetch } from "../src/node/outside.ts";
import { outsideHtml } from "../web/outside.js";
import { createApi } from "../web/api.js";
import type { Plan } from "../src/core/types.js";
import { ALICE, BOB, recordingBus, testApp, TODAY } from "./app-helpers.ts";

const PARIS = { longitude: 2.35, timeZone: "Europe/Paris" };
const minutes = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : NaN);

const WEATHER = { current: { time: "2026-12-07T11:00", temperature_2m: 6.4, relative_humidity_2m: 81, precipitation: 0, wind_speed_10m: 12.3, weather_code: 3 } };
const POLLEN = { current: { alder_pollen: 4, birch_pollen: 62, grass_pollen: 12, mugwort_pollen: null, olive_pollen: 0, ragweed_pollen: 0 } };
const outdoor = (o: Partial<Outdoor> = {}): Outdoor => ({ meteo: parseWeather(WEATHER), pollen: null, ...o });

describe("the sun's hours (SPEC 3.19)", () => {
  it("gives Paris' sunrise and sunset within a few minutes of the almanac", () => {
    const june = sunEvents(48.85, "2026-06-21", PARIS), dec = sunEvents(48.85, "2026-12-21", PARIS);
    expect(Math.abs(minutes(june.lever) - minutes("05:47"))).toBeLessThanOrEqual(6);
    expect(Math.abs(minutes(june.coucher) - minutes("21:58"))).toBeLessThanOrEqual(6);
    expect(Math.abs(minutes(dec.lever) - minutes("08:42"))).toBeLessThanOrEqual(6);
    expect(Math.abs(minutes(dec.coucher) - minutes("16:56"))).toBeLessThanOrEqual(6);
  });

  it("says when the sun neither rises nor sets", () => {
    expect(sunEvents(78, "2026-06-21", { longitude: 15, timeZone: "Europe/Oslo" })).toEqual({ lever: null, coucher: null });
    expect(sunEvents(78, "2026-12-21", { longitude: 15, timeZone: "Europe/Oslo" })).toEqual({ lever: null, coucher: null });
  });

  it("runs a scene on the sunrise or the sunset at that hour", () => {
    const sun = { lever: "08:33", coucher: "16:53" };
    expect(sceneHour({ heure: null, evenement: "maison/lever" }, sun)).toBe("08:33");
    expect(sceneHour({ heure: null, evenement: "maison/coucher" }, sun)).toBe("16:53");
    expect(sceneHour({ heure: "07:00", evenement: "hub/focus/session_debut" }, sun)).toBe("07:00");
    expect(["maison/arrivee", "maison/depart", "maison/lever", "maison/coucher"].every(isLocalEvent)).toBe(true);
    expect(isLocalEvent("maison/salon")).toBe(false);
    expect(isLocalEvent("toString")).toBe(false);
  });
});

describe("Open-Meteo's answers", () => {
  it("asks at the position rounded to 0.1°, in the home's time zone", () => {
    const u = outdoorUrls(48.8566, 2.3522, "Europe/Paris");
    expect(u.meteo).toBe("https://api.open-meteo.com/v1/forecast?latitude=48.9&longitude=2.4&timezone=Europe%2FParis&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,weather_code");
    expect(u.pollen).toContain("https://air-quality-api.open-meteo.com/v1/air-quality?latitude=48.9&longitude=2.4&");
    expect(u.pollen).toContain("current=alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen");
  });

  it("reads the current weather and the highest pollen", () => {
    expect(parseWeather(WEATHER)).toEqual({ temperature: 6.4, humidite: 81, pluie: 0, vent: 12.3, code: 3, at: "2026-12-07T11:00" });
    expect(parseWeather({ current: { temperature_2m: "chaud" } })).toBeNull();
    expect(parseWeather(null)).toBeNull();
    expect(parsePollen(POLLEN)).toEqual({ type: "bouleau", valeur: 62, niveau: "eleve" });
    expect(parsePollen({ current: { birch_pollen: null } })).toBeNull();
    expect([pollenLevel("graminees", 9), pollenLevel("graminees", 49), pollenLevel("graminees", 50), pollenLevel("ambroisie", 20)]).toEqual(["faible", "moyen", "eleve", "eleve"]);
  });

  it("says the outdoor weather in one line, and the airing advice", () => {
    expect(outdoorLine(outdoor({ pollen: parsePollen(POLLEN) }))).toBe("Dehors : 6,4 °C, 81 %, pollen de bouleau élevé.");
    expect(outdoorLine({ meteo: null, pollen: null })).toBe("");
    expect(airingAdvice(outdoor(), 20)).toEqual({ ok: true, pourquoi: "Dehors 6,4 °C, 81 % : bon moment pour aérer." });
    expect(airingAdvice(outdoor({ meteo: { ...parseWeather(WEATHER)!, pluie: 2 } }), 20)?.ok).toBe(false);
    expect(airingAdvice(outdoor({ pollen: parsePollen(POLLEN) }), 20)?.pourquoi).toMatch(/^Pollen de bouleau élevé/);
    expect(airingAdvice(outdoor({ meteo: { ...parseWeather(WEATHER)!, temperature: 31 } }), 25)?.pourquoi).toMatch(/plus chaud que dedans/);
    expect(airingAdvice({ meteo: null, pollen: null }, 20)).toBeNull();
  });

  it("asks at most every 30 minutes, and keeps the last answer when Open-Meteo fails", async () => {
    let t = 0, calls = 0, down = false;
    const fetcher: Fetch = async (url) => {
      calls++;
      if (down) throw new Error("offline");
      return new Response(JSON.stringify(url.includes("air-quality") ? POLLEN : WEATHER), { status: 200 });
    };
    const feed = new WeatherFeed(fetcher, () => t);
    expect((await feed.get(48.85, 2.35, "Europe/Paris")).dehors?.pollen?.type).toBe("bouleau");
    expect(calls).toBe(2);
    // the same position once rounded: the cached answer
    await feed.get(48.86, 2.36, "Europe/Paris");
    expect(calls).toBe(2);
    t = WEATHER_TTL_MS;
    down = true;
    expect((await feed.get(48.85, 2.35, "Europe/Paris")).dehors?.meteo?.temperature).toBe(6.4);
    const fresh = new WeatherFeed(async () => { throw new Error("offline"); });
    expect(await fresh.get(48.85, 2.35, "Europe/Paris")).toEqual({ dehors: null, why: "Open-Meteo ne répond pas : réessaie plus tard." });
    const bad = new WeatherFeed(async () => new Response("{}", { status: 500 }));
    expect((await bad.get(48.85, 2.35, "Europe/Paris")).dehors).toBeNull();
  });
});

describe("presence from the wifi", () => {
  it("reads the MAC addresses of Windows' and Linux's ARP tables", () => {
    const win = "Interface : 192.168.1.20 --- 0x7\n  Adresse Internet      Adresse physique      Type\n  192.168.1.1           f4-ca-e5-00-11-22     dynamique\n  192.168.1.31          AA-BB-CC-DD-EE-01     dynamique\n  192.168.1.255         ff-ff-ff-ff-ff-ff     statique\n  224.0.0.22            01-00-5e-00-00-16     statique";
    expect([...parseArp(win)]).toEqual(["f4:ca:e5:00:11:22", "aa:bb:cc:dd:ee:01"]);
    const linux = "192.168.1.31 dev wlan0 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.40 dev wlan0  FAILED\n192.168.1.41 dev wlan0 lladdr aa:bb:cc:dd:ee:02 FAILED";
    expect([...parseArp(linux)]).toEqual(["aa:bb:cc:dd:ee:01"]);
    expect([normalizeMac("AA-BB-CC-DD-EE-01"), normalizeMac("aabb.ccdd.ee01"), normalizeMac("aa:bb"), normalizeMac(3)]).toEqual(["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:01", null, null]);
  });

  it("is home when seen, away after 15 minutes unseen, and says the household's arrival and departure", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 11, 7, 17, min)).toISOString();
    const phones: Phone[] = [{ id: "p1", nom: "A", mac: "aa:bb:cc:dd:ee:01", present: false, seenAt: null }, { id: "p2", nom: "B", mac: "aa:bb:cc:dd:ee:02", present: false, seenAt: null }];
    const one = presenceStep(phones, new Set(["aa:bb:cc:dd:ee:01"]), at(0));
    expect(one.events).toEqual(["arrivee"]);
    expect(one.phones.map((p) => p.present)).toEqual([true, false]);
    const two = presenceStep(one.phones, new Set(["aa:bb:cc:dd:ee:01", "aa:bb:cc:dd:ee:02"]), at(5));
    expect(two.events).toEqual([]);
    expect(two.phones.map((p) => p.present)).toEqual([true, true]);
    expect(presenceStep(two.phones, new Set(), at(5 + AWAY_AFTER_MIN - 1)).phones.every((p) => p.present)).toBe(true);
    const gone = presenceStep(two.phones, new Set(), at(5 + AWAY_AFTER_MIN));
    expect(gone.events).toEqual(["depart"]);
    expect(presenceFrom({})).toBe("off");
    expect(presenceFrom({ MAISON_PRESENCE: "arp" })).toBe("arp");
    expect(() => presenceFrom({ MAISON_PRESENCE: "wifi" })).toThrow(/MAISON_PRESENCE/);
  });
});

describe("the rules that read outside", () => {
  const plan: Plan = { rooms: [{ id: "r", nom: "Chambre", usage: "chambre", x: 0, y: 0, w: 3, h: 3 }], zones: [], windows: [], devices: [] } as unknown as Plan;
  const home = { latitude: 48.85, longitude: 2.35, nord: 0, hauteur: 2.5, timeZone: "Europe/Paris" } as never;
  const readings = [{ roomId: "r", type: "co2", valeur: 1400, date: TODAY, source: "capteur" }, { roomId: "r", type: "temp", valeur: 21, date: TODAY, source: "manuel" }] as never;
  const aer: Automation = { id: "a", kind: "aeration", deviceId: null, zoneId: null, roomId: "r", params: {}, actif: true, etat: null };

  it("adds the outdoor advice to the airing reminder", () => {
    expect(decide(aer, { plan, home, readings, today: TODAY, time: "11:00" }).pourquoi).toBe("CO2 à 1400 ppm dans « Chambre », au-dessus de 1000 : aère.");
    expect(decide(aer, { plan, home, readings, today: TODAY, time: "11:00", dehors: outdoor({ pollen: parsePollen(POLLEN) }) }).pourquoi)
      .toBe("CO2 à 1400 ppm dans « Chambre », au-dessus de 1000 : aère. Pollen de bouleau élevé dehors : aère brièvement, plutôt après une pluie ou tard le soir.");
  });

  it("adds « Dehors » to the morning card, with the day's sun", () => {
    const lines = morningLines({ plan, home, readings: [], today: TODAY, dehors: outdoor() });
    expect(lines.map((l) => l.key)).toEqual(["entretien", "air", "lumiere", "plantes", "dehors"]);
    expect(lines[4]!.text).toMatch(/^6,4 °C, 81 % ; soleil 08:\d\d–16:\d\d$/);
    expect(morningLines({ plan, home, readings: [], today: TODAY }).length).toBe(4);
  });
});

describe("the outside's routes (SPEC 5.9)", () => {
  const fixed = async () => ({ dehors: outdoor({ pollen: parsePollen(POLLEN) }), why: "" });

  it("keeps the weather off until the household turns it on, then shows it with its source", async () => {
    let asked = 0;
    const { json } = await testApp({ outdoor: async () => { asked++; return fixed(); } });
    const off = (await json<Record<string, unknown>>("GET", "/api/outside")).body;
    expect(off).toMatchObject({ meteo: false, dehors: null, attribution: ATTRIBUTION, presence: { mode: "off", phones: [] } });
    expect(off.soleil).toEqual(sunEvents(48.85, TODAY, { longitude: null, timeZone: "Europe/Paris" }));
    expect((await json("GET", "/api/morning")).body).toHaveLength(4);
    expect(asked).toBe(0);
    const on = (await json<Record<string, unknown>>("PATCH", "/api/outside", ALICE, { meteo: true })).body;
    expect(on).toMatchObject({ meteo: true, dehors: { pollen: { type: "bouleau" } }, conseil: { ok: false } });
    expect((await json<{ key: string }[]>("GET", "/api/morning")).body.map((l) => l.key)).toContain("dehors");
    expect((await json("PATCH", "/api/outside", ALICE, { meteo: "oui" })).body).toMatchObject({ field: "meteo" });
    expect((await json("GET", "/api/outside", BOB)).body).toMatchObject({ meteo: false });
  });

  it("asks Open-Meteo only with the home's longitude", async () => {
    const { store, json } = await testApp();
    await json("PATCH", "/api/outside", ALICE, { meteo: true });
    const h = await store.householdFor(ALICE, { samples: false });
    const feed = new WeatherFeed(async () => new Response(JSON.stringify(WEATHER)));
    expect(await outdoorFor(store, feed, h)).toEqual({ dehors: null, why: "Saisis la longitude du logement (Réglages) pour la météo." });
    await json("PATCH", "/api/home", ALICE, { longitude: 2.35 });
    expect((await outdoorFor(store, feed, h)).dehors?.meteo?.temperature).toBe(6.4);
  });

  it("follows phones by their wifi address, one address once, each household its own", async () => {
    const { json } = await testApp({ presence: "arp" });
    const v = (await json<{ presence: { mode: string; phones: Phone[] } }>("POST", "/api/phones", ALICE, { nom: "Téléphone A", mac: "AA-BB-CC-DD-EE-01" })).body;
    expect(v.presence).toEqual({ mode: "arp", phones: [{ id: expect.any(String), nom: "Téléphone A", mac: "aa:bb:cc:dd:ee:01", present: false, seenAt: null }] });
    expect((await json("POST", "/api/phones", ALICE, { nom: "Autre", mac: "aa:bb:cc:dd:ee:01" })).body).toMatchObject({ field: "mac" });
    expect((await json("POST", "/api/phones", ALICE, { nom: "X", mac: "pas une adresse" })).body).toMatchObject({ field: "mac" });
    expect((await json("POST", "/api/phones", ALICE, { nom: "", mac: "aa:bb:cc:dd:ee:02" })).body).toMatchObject({ field: "nom" });
    const id = v.presence.phones[0]!.id;
    expect((await json("DELETE", `/api/phones/${id}`, BOB)).status).toBe(404);
    expect((await json<{ presence: { phones: Phone[] } }>("DELETE", `/api/phones/${id}`)).body.presence.phones).toEqual([]);
  });

  it("accepts Maison's own moments as a scene's trigger, and refuses another", async () => {
    const { json } = await testApp();
    for (const evenement of ["maison/arrivee", "maison/depart", "maison/lever", "maison/coucher"]) {
      expect((await json("POST", "/api/scenes", ALICE, { nom: evenement, actions: [], evenement })).status).toBe(201);
    }
    expect((await json("POST", "/api/scenes", ALICE, { nom: "x", actions: [], evenement: "maison/salon" })).body).toMatchObject({ field: "evenement" });
  });
});

describe("the presence pass and the sun's scenes", () => {
  async function withScenes() {
    const rec = recordingBus();
    const app = await testApp({ commander: rec.bus });
    const { json } = app;
    await json("PATCH", "/api/home", ALICE, { longitude: 2.35 });
    const room = (await json<Plan>("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 })).body.rooms[0]!;
    const plan = (await json<Plan>("POST", "/api/devices", ALICE, { nom: "Lampe", type: "lampe", roomId: room.id, x: 1, y: 1 })).body;
    const lampe = plan.devices[0]!.id;
    await json("PATCH", `/api/devices/${lampe}`, ALICE, { sourceId: "salon/lampe" });
    return { ...app, rec, lampe };
  }

  it("runs the arrival's scene when the first phone comes back, the departure's when the last has gone", async () => {
    const { json, store, rec, lampe } = await withScenes();
    await json("POST", "/api/scenes", ALICE, { nom: "Retour", actions: [{ deviceId: lampe, etat: "on" }], evenement: "maison/arrivee" });
    await json("POST", "/api/scenes", ALICE, { nom: "Départ", actions: [{ deviceId: lampe, etat: "off" }], evenement: "maison/depart", absence: true });
    await json("POST", "/api/phones", ALICE, { nom: "A", mac: "aa:bb:cc:dd:ee:01" });
    let table = "  192.168.1.31          aa-bb-cc-dd-ee-01     dynamique";
    let now = new Date("2026-12-07T17:00:00Z");
    const deps = { store, bus: rec.bus, arp: async () => table, now: () => now };
    const first = await presencePass(deps);
    expect(first.events).toEqual([{ householdId: expect.any(String), event: "arrivee", scenes: 1 }]);
    expect((await presencePass(deps)).events).toEqual([]);
    table = "";
    now = new Date("2026-12-07T17:16:00Z");
    expect((await presencePass(deps)).events).toEqual([{ householdId: expect.any(String), event: "depart", scenes: 1 }]);
    expect(rec.commands).toEqual([["salon/lampe", { etat: "on" }], ["salon/lampe", { etat: "off" }]]);
    expect((await json("GET", "/api/absence")).body).toMatchObject({ actif: true });
    expect(await presencePass({ ...deps, store: (await testApp()).store })).toEqual({ households: 0, events: [] });
  });

  it("runs a sunrise scene within the hour after the sunrise, once", async () => {
    const { json, store, rec, lampe } = await withScenes();
    await json("POST", "/api/scenes", ALICE, { nom: "Aube", actions: [{ deviceId: lampe, etat: "on" }], evenement: "maison/lever" });
    const lever = sunEvents(48.85, TODAY, PARIS).lever!;
    const utc = (min: number) => new Date(Date.UTC(2026, 11, 7, 0, minutes(lever) - 60 + min));
    expect((await automationPass({ store, bus: rec.bus, now: () => utc(-5) })).scenes).toBe(0);
    expect((await automationPass({ store, bus: rec.bus, now: () => utc(10) })).scenes).toBe(1);
    expect((await automationPass({ store, bus: rec.bus, now: () => utc(20) })).scenes).toBe(0);
    expect(rec.commands).toEqual([["salon/lampe", { etat: "on" }]]);
  });
});

describe("the page's « Dehors et présence »", () => {
  const base = { meteo: false, attribution: ATTRIBUTION, why: "La météo extérieure est désactivée.", conseil: null, dehors: null, soleil: { lever: "08:33", coucher: "16:53" }, presence: { mode: "off" as const, phones: [] } };

  it("says what leaves before the weather is turned on", () => {
    const html = outsideHtml(base);
    expect(html).toContain("lever 08:33, coucher 16:53 (calculés ici, rien n’est envoyé)");
    expect(html).toContain("arrondie à 0,1°");
    expect(html).toContain('data-a="meteoOn"');
    expect(html).toContain("La présence est désactivée sur ce serveur");
    expect(outsideHtml(null)).toContain("Chargement");
  });

  it("shows the weather with its source, the advice and the phones", () => {
    const html = outsideHtml({ ...base, meteo: true, dehors: outdoor({ pollen: parsePollen(POLLEN) }), conseil: { ok: false, pourquoi: "Pollen <élevé>" },
      presence: { mode: "arp", phones: [{ id: "p", nom: "Tél <A>", mac: "aa:bb:cc:dd:ee:01", present: true, seenAt: null }] } });
    expect(html).toContain("<b>6,4 °C</b>, 81 % d’humidité, vent 12 km/h. Pollen : bouleau élevé (62 grains/m³).");
    expect(html).toContain("Pollen &lt;élevé&gt;");
    expect(html).toContain(ATTRIBUTION);
    expect(html).toContain("<b>Tél &lt;A&gt;</b> : à la maison");
    expect(html).toContain('data-a="delPhone" data-id="p"');
    expect(html).toContain("Maison lit la table ARP du PC chaque minute");
  });

  it("sends the weather's switch and the phones to their routes", async () => {
    const seen: [string, string][] = [];
    const api = createApi({
      storage: { getItem: () => null, setItem: () => {} },
      fetch: (async (url: string, init: RequestInit) => { seen.push([init.method!, url]); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch,
    });
    await api.outside();
    await api.patchOutside({ meteo: true });
    await api.addPhone({ nom: "A", mac: "aa:bb:cc:dd:ee:01" });
    await api.removePhone("p/1");
    expect(seen).toEqual([["GET", "/api/outside"], ["PATCH", "/api/outside"], ["POST", "/api/phones"], ["DELETE", "/api/phones/p%2F1"]]);
  });
});
