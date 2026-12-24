// Crossed alerts, explained anomalies, the comfort score and the ideal bedroom (SPEC 3.20, wi-maison-crossed-alerts):
// the rules on invented rooms and readings, the API on an in-memory store, the page's view.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { comfortScores, crossedAlerts, dewPoint, idealBedroom } from "../src/core/comfort.js";
import { morningLines } from "../src/core/morning.js";
import type { Outdoor } from "../src/core/outside.js";
import type { Plan, Reading, Room } from "../src/core/types.js";
import { comfortHtml, scoreWord } from "../web/comfort.js";
import { ALICE, testApp, TODAY } from "./app-helpers.ts";
import { PARIS, plan as mkPlan, win, zone } from "./helpers.js";

const TZ = "Europe/Paris";
const salon: Room = { id: "s", nom: "Salon", usage: "salon", x: 0, y: 0, w: 5, h: 4 };
const chambre: Room = { id: "c", nom: "Chambre", usage: "chambre", x: 5, y: 0, w: 3, h: 4 };
const sdb: Room = { id: "b", nom: "Salle de bain", usage: "sdb", x: 8, y: 0, w: 2, h: 2 };
const plan = mkPlan({ rooms: [salon, chambre, sdb], windows: [win("w", "s", "s", 0.5, 1.4)] });
/** 11:00 in Paris on 7 December (the store's clock in the API tests). */
const NOON = new Date("2026-12-07T10:00:00Z");
/** A reading at a UTC instant, dated its Paris day unless told otherwise. */
const at = (roomId: string, type: Reading["type"], valeur: number, iso: string, extra: Partial<Reading> = {}): Reading =>
  ({ roomId, zoneId: null, type, valeur, source: "capteur", recordedAt: iso, date: iso.slice(0, 10), ...extra }) as Reading;
const alerts = (readings: Reading[], now = NOON, dehors: { temperature: number; humidite: number } | null = null, p: Plan = plan) =>
  crossedAlerts({ plan: p, readings, now, timeZone: TZ, dehors });

describe("a window open with the heating on (SPEC 3.20)", () => {
  const drop = [at("s", "temp", 20.5, "2026-12-07T09:40:00Z"), at("s", "temp", 18.7, "2026-12-07T09:55:00Z")];

  it("is a fast fall from a heated room in the heating season, explained", () => {
    const [a] = alerts(drop);
    expect(a).toMatchObject({
      cle: "fenetre-chauffage", roomId: "s", piece: "Salon", source: "capteur", at: "2026-12-07T09:55:00Z",
      mesure: "20,5 → 18,7 °C entre 10:40 et 10:55 (−1,8 °C en 15 min)",
      seuil: "une baisse d’au moins 1,5 °C en 30 min dans une pièce chauffée (≥ 17 °C)",
      declencheur: "chauffage supposé allumé : saison de chauffe (météo extérieure désactivée)",
      conseil: "Fermer la fenêtre, ou couper le chauffage le temps d’aérer.",
    });
  });

  it("reads the heating from the outdoor weather once it is on, and names the room's radiator", () => {
    expect(alerts(drop, NOON, { temperature: 18, humidite: 60 })).toEqual([]);
    const p = { ...plan, devices: [{ id: "d", roomId: "s", type: "radiateur", nom: "Radiateur salon", x: 0, y: 0, taches: [] }] };
    const [a] = alerts(drop, NOON, { temperature: 4, humidite: 80 }, p);
    expect(a?.declencheur).toBe("chauffage supposé allumé : 4 °C dehors");
    expect(a?.conseil).toBe("Fermer la fenêtre, ou couper Radiateur salon le temps d’aérer.");
  });

  it("takes two readings noted a moment apart as a correction, not a fall", () => {
    const typo = [at("s", "temp", 21, "2026-12-07T09:50:00Z", { source: "manuel" }), at("s", "temp", 19.2, "2026-12-07T09:51:00Z", { source: "manuel" })];
    expect(alerts(typo)).toEqual([]);
    expect(alerts([typo[0]!, { ...typo[1]!, recordedAt: "2026-12-07T09:56:00Z" }])).toHaveLength(1);
  });

  it("says nothing of a slow fall, a cold room, the summer, two sensors apart or readings over two hours old", () => {
    expect(alerts([at("s", "temp", 20.5, "2026-12-07T09:10:00Z"), at("s", "temp", 18.7, "2026-12-07T09:55:00Z")])).toEqual([]);
    expect(alerts([at("s", "temp", 16.5, "2026-12-07T09:40:00Z"), at("s", "temp", 14.7, "2026-12-07T09:55:00Z")])).toEqual([]);
    const july = new Date("2026-07-07T10:00:00Z");
    expect(alerts([at("s", "temp", 20.5, "2026-07-07T09:40:00Z"), at("s", "temp", 18.7, "2026-07-07T09:55:00Z")], july)).toEqual([]);
    expect(alerts([at("s", "temp", 21, "2026-12-07T09:40:00Z", { zoneId: "z1" }), at("s", "temp", 19, "2026-12-07T09:45:00Z", { zoneId: "z2" })])).toEqual([]);
    expect(alerts([at("s", "temp", 20.5, "2026-12-07T07:40:00Z"), at("s", "temp", 18.7, "2026-12-07T07:55:00Z")])).toEqual([]);
  });
});

describe("humidity rising fast (SPEC 3.20)", () => {
  it("is a rise of 10 points within 30 minutes, its likely cause by the room's use", () => {
    const [a] = alerts([at("b", "humidite", 55, "2026-12-07T09:30:00Z"), at("b", "humidite", 68, "2026-12-07T09:50:00Z")]);
    expect(a).toMatchObject({ cle: "humidite-monte", mesure: "55 → 68 % entre 10:30 et 10:50 (+13 points en 20 min)", declencheur: "une douche sans aération ?" });
    const [s] = alerts([at("s", "humidite", 50, "2026-12-07T09:30:00Z"), at("s", "humidite", 61, "2026-12-07T09:50:00Z")]);
    expect(s?.declencheur).toBe("du linge qui sèche, une fuite ?");
  });

  it("leaves out a reading noted for an earlier day", () => {
    const back = at("b", "humidite", 55, "2026-12-07T09:30:00Z", { date: "2026-12-06", source: "manuel" });
    expect(alerts([back, at("b", "humidite", 68, "2026-12-07T09:50:00Z")])).toEqual([]);
  });
});

describe("the condensation risk (SPEC 3.20)", () => {
  it("computes the dew point", () => {
    expect(dewPoint(20, 60)).toBeCloseTo(12, 0);
    expect(dewPoint(20, 100)).toBeCloseTo(20, 5);
  });

  it("reads the humidity alone without the weather", () => {
    const [a] = alerts([at("s", "temp", 19, "2026-12-07T09:50:00Z"), at("s", "humidite", 72, "2026-12-07T09:55:00Z")]);
    expect(a).toMatchObject({ cle: "condensation", seuil: "70 % d’humidité ou plus", at: "2026-12-07T09:55:00Z" });
    expect(a?.declencheur).toContain("sans la météo extérieure");
    expect(alerts([at("s", "temp", 19, "2026-12-07T09:50:00Z"), at("s", "humidite", 60, "2026-12-07T09:55:00Z")])).toEqual([]);
  });

  it("compares the dew point with the glass, or a wall, cooled by the outside once the weather is on", () => {
    const air = (roomId: string) => [at(roomId, "temp", 20, "2026-12-07T09:50:00Z"), at(roomId, "humidite", 60, "2026-12-07T09:55:00Z")];
    const [a] = alerts(air("s"), NOON, { temperature: 0, humidite: 90 });
    expect(a).toMatchObject({ cle: "condensation", mesure: "20 °C et 60 % : point de rosée 12 °C ; vitres vers 12,8 °C" });
    expect(a?.declencheur).toBe("0 °C dehors refroidissent les vitres (double vitrage courant)");
    expect(alerts(air("s"), NOON, { temperature: 10, humidite: 90 })).toEqual([]);
    // a room without a window: its walls, warmer than glass
    expect(alerts(air("c"), NOON, { temperature: 0, humidite: 90 })).toEqual([]);
  });
});

describe("the bedroom at night (SPEC 3.20)", () => {
  const NIGHT = new Date("2026-12-07T22:30:00Z"); // 23:30 in Paris
  const warm = [at("c", "temp", 21.5, "2026-12-07T22:20:00Z"), at("c", "co2", 1250, "2026-12-07T22:25:00Z")];

  it("is too warm above 20 °C, and its CO2 high above 1,000 ppm, at night only", () => {
    const out = alerts(warm, NIGHT);
    expect(out.map((a) => a.cle)).toEqual(["chambre-chaude", "co2-nuit"]);
    expect(out[0]).toMatchObject({ mesure: "21,5 °C à 23:20", seuil: "plus de 20 °C la nuit (idéal 16–19 °C)" });
    expect(out[1]).toMatchObject({ mesure: "1 250 ppm à 23:25", seuil: "plus de 1 000 ppm la nuit" });
    // the day, or another room than a bedroom
    expect(alerts(warm.map((r) => ({ ...r, recordedAt: "2026-12-07T09:50:00Z" })))).toEqual([]);
    expect(alerts(warm.map((r) => ({ ...r, roomId: "s" })), NIGHT)).toEqual([]);
  });
});

describe("the comfort score per room (SPEC 3.20)", () => {
  it("averages its parts, each from the latest reading of the last 7 days", () => {
    const readings = [
      at("c", "temp", 25, "2026-11-20T10:00:00Z"), // too old
      at("c", "temp", 18, "2026-12-07T08:00:00Z"),
      at("c", "humidite", 70, "2026-12-06T08:00:00Z"),
      at("c", "co2", 1150, "2026-12-07T08:00:00Z"),
      at("c", "bruit", 40, "2026-12-07T08:00:00Z", { source: "manuel" }),
    ];
    const rooms = comfortScores({ plan, home: PARIS, readings, today: TODAY });
    const c = rooms.find((r) => r.roomId === "c")!;
    expect(c.parts.map((p) => [p.cle, p.score])).toEqual([["temperature", 100], ["humidite", 50], ["air", 50], ["bruit", 75]]);
    expect(c.score).toBe(69);
    expect(c.parts[0]).toMatchObject({ valeur: "18 °C", cible: "16–19 °C", source: "capteur", date: TODAY });
    expect(rooms.find((r) => r.roomId === "b")).toEqual({ roomId: "b", piece: "Salle de bain", score: null, parts: [] });
  });

  it("adds the light of the room's brightest zone, an estimate", () => {
    const p = { ...plan, zones: [zone("z", "s", 2.5, 3.5, "Fenêtre")] };
    const s = comfortScores({ plan: p, home: PARIS, readings: [], today: TODAY }).find((r) => r.roomId === "s")!;
    expect(s.parts).toEqual([expect.objectContaining({ cle: "lumiere", source: "estimation", cible: "moyenne ou forte" })]);
    expect(s.score).toBe(s.parts[0]!.score);
  });
});

describe("the ideal bedroom (SPEC 3.20)", () => {
  const night = [
    at("c", "temp", 21, "2026-12-06T20:00:00Z"), // 21:00: before the night
    at("c", "temp", 19.5, "2026-12-06T21:30:00Z"),
    at("c", "temp", 18, "2026-12-07T03:00:00Z"),
    at("c", "co2", 1300, "2026-12-07T03:00:00Z"),
    at("c", "lux", 0, "2026-12-07T03:00:00Z"),
    at("c", "bruit", 30, "2026-12-07T03:00:00Z"),
    at("c", "lux", 800, "2026-12-07T07:30:00Z"), // 08:30: the morning
  ];

  it("reads last night from 22:00 to 07:00 against what a good night asks, in one line", () => {
    const [b] = idealBedroom({ plan, readings: night, now: NOON, timeZone: TZ });
    expect(b).toMatchObject({ roomId: "c", nuit: "2026-12-06", enCours: false });
    expect(b?.criteres.map((c) => [c.cle, c.ok])).toEqual([["temperature", false], ["co2", false], ["obscurite", true], ["bruit", true]]);
    expect(b?.ligne).toBe("Chambre : jusqu’à 19,5 °C (trop chaud), CO2 jusqu’à 1 300 ppm (aérer avant de dormir), sombre, calme");
  });

  it("follows the night in progress after 22:00, and says nothing unmeasured", () => {
    const [b] = idealBedroom({ plan, readings: night, now: new Date("2026-12-07T22:30:00Z"), timeZone: TZ });
    expect(b).toMatchObject({ nuit: "2026-12-07", enCours: true, criteres: [], ligne: null });
  });

  it("gives the morning card its « Nuit » line", () => {
    const lines = morningLines({ plan, home: { ...PARIS, timeZone: TZ }, readings: night, today: TODAY, now: NOON });
    expect(lines.find((l) => l.key === "nuit")?.text).toContain("Chambre : jusqu’à 19,5 °C (trop chaud)");
    expect(morningLines({ plan, home: PARIS, readings: night, today: TODAY }).some((l) => l.key === "nuit")).toBe(false);
  });
});

describe("GET /api/comfort and the morning card", () => {
  const weather = (temperature: number): Outdoor => ({ meteo: { temperature, humidite: 80, pluie: 0, vent: 5, code: 3, at: "2026-12-07T10:00" }, pollen: null });

  async function home(outdoor?: Outdoor) {
    const app = await testApp(outdoor ? { outdoor: async () => ({ dehors: outdoor, why: "" }) } : {});
    const { json, db } = app;
    await json("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 5, h: 4 });
    const p = (await json<Plan>("POST", "/api/rooms", ALICE, { nom: "Chambre", usage: "chambre", x: 5, y: 0, w: 3, h: 4 })).body;
    const s = p.rooms.find((r) => r.nom === "Salon")!.id, c = p.rooms.find((r) => r.nom === "Chambre")!.id;
    await json("POST", "/api/windows", ALICE, { roomId: s, mur: "s", pos: 0.5, largeur: 1.4 });
    const ins = db.prepare("INSERT INTO readings (id, room_id, zone_id, date, type, valeur, source, user_id, recorded_at) VALUES (?, ?, NULL, ?, ?, ?, 'capteur', NULL, ?)");
    let n = 0;
    const put = (roomId: string, type: string, valeur: number, iso: string) => ins.run(`rd-${++n}`, roomId, iso.slice(0, 10), type, valeur, iso);
    put(s, "temp", 20.5, "2026-12-07T09:40:00Z");
    put(s, "temp", 18.7, "2026-12-07T09:55:00Z");
    put(s, "humidite", 62, "2026-12-07T09:55:00Z");
    put(c, "temp", 18, "2026-12-07T03:00:00Z");
    put(c, "co2", 900, "2026-12-07T03:00:00Z");
    return { ...app, s, c };
  }

  it("serves the alerts, the rooms' scores and the bedrooms' night from the readings", async () => {
    const { json, s, c } = await home();
    const res = await json<{ meteo: boolean; dehors: unknown; alertes: { cle: string; roomId: string }[]; pieces: { roomId: string; score: number | null }[]; chambres: { ligne: string | null }[] }>("GET", "/api/comfort");
    expect(res.status).toBe(200);
    expect(res.body.meteo).toBe(false);
    expect(res.body.dehors).toBeNull();
    expect(res.body.alertes).toEqual([expect.objectContaining({ cle: "fenetre-chauffage", roomId: s })]);
    expect(res.body.pieces.find((r) => r.roomId === s)?.score).toBeTypeOf("number");
    // 18 °C in a bedroom: 100; 900 ppm: 100 − 100 × 100 / 700 ≈ 86
    expect(res.body.pieces.find((r) => r.roomId === c)?.score).toBe(93);
    expect(res.body.chambres).toEqual([expect.objectContaining({ ligne: "Chambre : 18 °C, air sain" })]);
    const card = (await json<{ key: string; text: string }[]>("GET", "/api/morning")).body;
    expect(card.find((l) => l.key === "nuit")?.text).toBe("Chambre : 18 °C, air sain");
    expect((await json("GET", "/api/comfort", null)).status).toBe(401);
  });

  it("feeds the outdoor weather to the alerts only once the household turned it on", async () => {
    const { json } = await home(weather(20));
    expect((await json<{ alertes: unknown[] }>("GET", "/api/comfort")).body.alertes).toHaveLength(1);
    await json("PATCH", "/api/outside", ALICE, { meteo: true });
    const on = (await json<{ meteo: boolean; dehors: unknown; alertes: unknown[] }>("GET", "/api/comfort")).body;
    // 20 °C outside: the heating is not taken as on
    expect(on).toMatchObject({ meteo: true, dehors: { temperature: 20, humidite: 80 }, alertes: [] });
  });
});

describe("« Confort » on the page", () => {
  it("explains each alert, scores each room, and reads the bedroom's night", () => {
    expect(comfortHtml(null)).toContain("Chargement…");
    const html = comfortHtml({
      meteo: false, dehors: null,
      alertes: [{ cle: "co2-nuit", roomId: "c", piece: "Chambre", zoneId: null, titre: "CO2 élevé dans la chambre (Chambre)", mesure: "1 250 ppm à 23:25", seuil: "plus de 1 000 ppm la nuit", declencheur: "la nuit", conseil: "Entrouvrir la porte.", at: "", source: "capteur" }],
      pieces: [{ roomId: "c", piece: "Chambre", score: 69, parts: [{ cle: "temperature", label: "Température", score: 100, valeur: "18 °C", cible: "16–19 °C", source: "capteur", date: "2026-12-07" }] },
        { roomId: "s", piece: "Salon", score: null, parts: [] }],
      chambres: [{ roomId: "c", piece: "Chambre", nuit: "2026-12-06", enCours: false, criteres: [{ cle: "co2", label: "CO2", valeur: "jusqu’à 1 300 ppm", cible: "≤ 1 000 ppm", ok: false, texte: "" }], ligne: "" }],
    });
    expect(html).toContain("<b>Mesure :</b> 1 250 ppm à 23:25<br><b>Seuil :</b> plus de 1 000 ppm la nuit<br><b>Déclencheur :</b> la nuit");
    expect(html).toContain("69/100 · correct");
    expect(html).toContain("cible 16–19 °C ; capteur le 07/12");
    expect(html).toContain("rien de mesuré");
    expect(html).toContain("nuit du 06/12");
    expect(html).toContain('<span class="late">à revoir</span>');
    expect(html).toContain("Météo extérieure désactivée");
    expect(comfortHtml({ meteo: false, dehors: null, alertes: [], pieces: [], chambres: [] })).toContain("Aucune alerte en ce moment.");
    expect([scoreWord(85), scoreWord(60), scoreWord(45), scoreWord(10)]).toEqual(["bon", "correct", "moyen", "mauvais"]);
  });

  it("has its tab, and the shell caches its module", () => {
    const read = (...p: string[]) => readFileSync(join(import.meta.dirname, "..", ...p), "utf8");
    expect(read("web", "index.html")).toContain('data-tab="confort"');
    expect(read("web", "index.html")).toContain('id="v-confort"');
    expect(read("web", "sw.js")).toContain("'/comfort.js'");
  });
});
