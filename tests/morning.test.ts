import { describe, expect, it } from "vitest";
import { HUMID, morningLines } from "../src/core/morning.js";
import { placement } from "../src/core/placement.js";
import { zoneLight } from "../src/core/light.js";
import { device, PARIS, plan, room, win, zone } from "./helpers.js";
import type { Reading } from "../src/core/types.js";

const TODAY = "2026-12-07";
const salon = { ...room("s", 0, 0, 4, 4), nom: "Salon" }, chambre = { ...room("c", 4, 0, 3, 4), nom: "Chambre" };
const base = plan({
  rooms: [salon, chambre],
  windows: [win("w", "s", "s", 0.5, 2)],
  zones: [zone("ledge", "s", 2, 3.6, "Rebord"), zone("back", "s", 2, 0.4, "Fond"), zone("dark", "c", 5, 2, "Commode")],
});
const line = (lines: ReturnType<typeof morningLines>, key: string) => lines.find((l) => l.key === key)!;

describe("morningLines (SPEC 3.8)", () => {
  it("has four lines in order", () => {
    expect(morningLines({ plan: base, home: PARIS, readings: [], today: TODAY }).map((l) => l.key))
      .toEqual(["entretien", "air", "lumiere", "plantes"]);
  });

  it("names the late tasks and the first of them", () => {
    const p = { ...base, devices: [
      device("h", "s", "Hotte", [{ id: "t1", t: "Nettoyer le filtre", jours: 90, dernier: "2026-09-01" }]),
      device("d", "s", "Détecteur", [{ id: "t2", t: "Tester les piles", jours: 365, dernier: "2025-12-01" }]),
    ] };
    expect(line(morningLines({ plan: p, home: PARIS, readings: [], today: TODAY }), "entretien").text)
      .toBe("2 tâches à faire : nettoyer le filtre (Hotte)");
  });

  it("gives the next date when nothing is late, and says when nothing is followed", () => {
    const p = { ...base, devices: [device("h", "s", "Hotte", [{ id: "t", t: "Filtre", jours: 90, dernier: "2026-12-01" }])] };
    expect(line(morningLines({ plan: p, home: PARIS, readings: [], today: TODAY }), "entretien").text)
      .toMatch(/^rien aujourd’hui, prochaine le 1 mars?\.?$/);
    expect(line(morningLines({ plan: base, home: PARIS, readings: [], today: TODAY }), "entretien").text).toBe("aucun appareil suivi");
  });

  it("asks to air the rooms at or above 65 % humidity, else gives the latest reading, else says none", () => {
    const humid: Reading[] = [
      { roomId: "c", date: "2026-12-06", type: "humidite", valeur: HUMID, source: "manuel" },
      { roomId: "s", date: "2026-12-06", type: "humidite", valeur: 48, source: "manuel" },
    ];
    expect(line(morningLines({ plan: base, home: PARIS, readings: humid, today: TODAY }), "air").text)
      .toBe("humide en Chambre : aérer 10 minutes");
    const dry: Reading[] = [{ roomId: "s", date: "2026-12-06", type: "temp", valeur: 20.5, source: "manuel" }];
    const air = line(morningLines({ plan: base, home: PARIS, readings: dry, today: TODAY }), "air");
    expect(air.text).toMatch(/^Salon 20\.5 °C \(saisi le 6 déc\.?\)$/);
    expect(air.source).toBe("manuel");
    expect(line(morningLines({ plan: base, home: PARIS, readings: [], today: TODAY }), "air").text).toBe("aucune mesure saisie");
  });

  it("names the sunniest zone this month, as an estimate", () => {
    const l = line(morningLines({ plan: base, home: PARIS, readings: [], today: TODAY }), "lumiere");
    expect(l.text).toContain("« Rebord »");
    expect(l.source).toBe("estimation");
    expect(line(morningLines({ plan: plan({}), home: PARIS, readings: [], today: TODAY }), "lumiere").text).toBe("pose une zone sur le plan");
  });

  it("reads Plantes' round of the day, and says when it is missing or stale", () => {
    const at = (tournee: { date: string; aVerifier: number } | null) =>
      line(morningLines({ plan: base, home: PARIS, readings: [], today: TODAY, tournee }), "plantes").text;
    expect(at({ date: TODAY, aVerifier: 3 })).toBe("3 plantes à vérifier");
    expect(at({ date: TODAY, aVerifier: 1 })).toBe("1 plante à vérifier");
    expect(at({ date: TODAY, aVerifier: 0 })).toBe("rien à vérifier aujourd’hui");
    expect(at({ date: "2026-12-06", aVerifier: 3 })).toMatch(/n’est pas reliée/);
    expect(at(null)).toMatch(/n’est pas reliée/);
  });
});

describe("placement (SPEC 3.9)", () => {
  const cat = (id: string, m: number) => zoneLight(base.zones.find((z) => z.id === id)!, base, PARIS, m).cat;

  it("lists the zones of the needed light, and moyenne as « possible » for a forte need", () => {
    const m = 6;
    const forte = placement(base, PARIS, [], { lumiere: "forte" }, m);
    for (const f of forte.fits) expect(f.fit === "oui" ? cat(f.zone.id, m) === "forte" : cat(f.zone.id, m) === "moyenne").toBe(true);
    const ouiFirst = forte.fits.findIndex((f) => f.fit === "possible");
    expect(ouiFirst === -1 || forte.fits.slice(ouiFirst).every((f) => f.fit === "possible")).toBe(true);
    const faible = placement(base, PARIS, [], { lumiere: "faible" }, m);
    expect(faible.fits.map((f) => f.zone.id)).toContain("dark");
    expect(faible.fits.every((f) => f.fit === "oui")).toBe(true);
  });

  it("orders forte by the highest score and faible by the lowest", () => {
    const two = plan({ ...base, zones: [zone("a", "s", 2, 2), zone("b", "s", 2, 3.8), zone("dark", "c", 5, 2)] });
    const f = placement(two, PARIS, [], { lumiere: "forte" }, 6).fits.filter((x) => x.fit === "oui");
    for (let i = 1; i < f.length; i++) expect(f[i - 1]!.score).toBeGreaterThanOrEqual(f[i]!.score);
    const low = placement(two, PARIS, [], { lumiere: "faible" }, 12).fits;
    for (let i = 1; i < low.length; i++) expect(low[i - 1]!.score).toBeLessThanOrEqual(low[i]!.score);
  });

  it("sets aside a zone whose room reads out of the plant's range, with the reason", () => {
    const readings: Reading[] = [{ roomId: "c", date: "2026-12-06", type: "temp", valeur: 14, source: "manuel" }];
    const r = placement(base, PARIS, readings, { lumiere: "faible", temp: { min: 16 } }, 12);
    expect(r.fits.map((f) => f.zone.id)).not.toContain("dark");
    expect(r.aside).toEqual([{ zone: base.zones[2], reason: "14 °C relevé dans la pièce" }]);
    const wet: Reading[] = [{ roomId: "c", date: "2026-12-06", type: "humidite", valeur: 80, source: "manuel" }];
    expect(placement(base, PARIS, wet, { lumiere: "faible", humidite: { max: 70 } }, 12).aside[0]?.reason).toBe("80 % d’humidité relevé dans la pièce");
  });
});
