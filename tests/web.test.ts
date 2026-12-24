import { describe, expect, it } from "vitest";
// the page's modules are plain JavaScript, checked by tsc through their JSDoc (the /core/ path is mapped)
import { b64urlToBuf, bufToB64url, creationOptions, deviceLabel } from "../web/passkey.js";
import { accountHtml, careHtml, edgeNames, edlHtml, esc, guideHtml, guideText, heatLegend, heatSvg, labelsHtml, LAYER_NAME, morningHtml, noonHint, obstaclesWith, panelHtml, planSvg, readingsBox, templatesHtml, vertexHandles, VIS_DEFAULT } from "../web/view.js";
import { ApiError, createApi } from "../web/api.js";
import { zoneLight } from "../src/core/light.js";
import { heatColor, lightLayer, NO_VALUE, readingLayer, sunLayer } from "../src/core/heatmap.js";
import { samplePlan } from "../src/core/plan.js";
import { tasksOf } from "../src/core/care.js";
import { addDays } from "../src/core/days.js";
import { ids } from "./helpers.ts";

const TODAY = "2026-12-07";
const home = { nom: "Mon appart", latitude: 48.85, nord: 15, hauteur: 2.5, sample: true };
const plan = samplePlan(ids(), TODAY, addDays, tasksOf);
const light = Object.fromEntries(plan.zones.map((z) => [z.id, zoneLight(z, plan, home, 12)]));
const base = { home, month: 12, light, today: TODAY };

describe("planSvg", () => {
  it("draws every room, window, zone and appliance with their ids, and the wind rose turned by nord", () => {
    const v = planSvg(plan, base);
    expect(v.viewBox).toBe("-1.2 -1.2 10.9 10.2");
    for (const o of [...plan.rooms, ...plan.windows, ...plan.zones, ...plan.devices]) expect(v.svg).toContain(`data-id="${o.id}"`);
    expect(v.svg.match(/data-k="room"/g)).toHaveLength(6);
    expect(v.svg).toContain("rotate(-15)");
    expect(v.svg).toContain("23,1 m²"); // 5.5 × 4.2 with a French decimal comma
    expect(v.svg).not.toContain('data-k="handle"');
  });

  it("shows the selected room's resize handle, and late appliances in orange", () => {
    const room = plan.rooms[0]!;
    const v = planSvg(plan, { ...base, sel: { k: "room", id: room.id } });
    expect(v.svg).toContain(`data-k="handle" data-id="${room.id}"`);
    expect(v.svg).toContain('fill="#f59e0b"'); // the smoke detector, last tested 370 days ago
  });

  it("rings the zones placement suggests, plain for « oui », dashed for « possible »", () => {
    const [a, b] = plan.zones;
    const v = planSvg(plan, { ...base, highlight: { [a!.id]: "oui", [b!.id]: "possible" } });
    expect(v.svg.match(/r="\.42"/g)).toHaveLength(2);
    expect(v.svg.match(/stroke-dasharray="\.12 \.08"/g)).toHaveLength(1);
  });

  it("escapes names", () => {
    const evil = { ...plan, rooms: [{ ...plan.rooms[0]!, nom: '<img src=x onerror="1">' }] };
    expect(planSvg(evil, base).svg).not.toContain("<img");
    expect(esc(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});

describe("panelHtml", () => {
  it("shows the home's settings when nothing is selected, the compass's proposal when it has one", () => {
    const idle = panelHtml({ plan, home, sel: null, month: 12, light, today: TODAY });
    expect(idle).toContain("Réglages");
    expect(idle).toContain('data-home="nord"');
    expect(idle).toContain("regarde <b>vers le nord</b> (15°)"); // 15° lies in the nord sector (±22.5°)
    const ready = panelHtml({ plan, home, sel: null, month: 12, light, today: TODAY, compass: { state: "ready", heading: 182 } });
    expect(ready).toContain("vers le sud");
    expect(ready).toContain('data-a="compassApply"');
  });

  it("shows a room with its windows, their facing and sun hours as estimates", () => {
    const salon = plan.rooms[0]!;
    const html = panelHtml({ plan, home, sel: { k: "room", id: salon.id }, month: 12, light, today: TODAY });
    expect(html).toContain('data-room="usage"');
    expect(html.match(/data-window="mur"/g)).toHaveLength(2);
    expect(html).toContain("Orientée <b>nord</b>");
    expect(html).toContain("estimation");
    expect(html).toContain('data-a="delRoom"');
  });

  it("shows the longitude and the clock's solar noon, or why noon is taken at 13:00", () => {
    const without = panelHtml({ plan, home, sel: null, month: 6, light, today: TODAY });
    expect(without).toContain('data-home="longitude"');
    expect(without).toContain("le midi solaire est pris à 13 h");
    const placed = { ...home, longitude: 2.35, timeZone: "Europe/Paris" };
    expect(noonHint(placed, 6)).toBe("Midi solaire à 13 h 50 en juin (heure légale, Europe/Paris).");
    expect(noonHint(placed, 12)).toBe("Midi solaire à 12 h 43 en décembre (heure légale, Europe/Paris).");
  });

  it("shows a window's obstacles, open when it has some, and its sun hours after them", () => {
    const w = { ...plan.windows[3]!, obstacles: { visAVis: { distance: 12, hauteur: 15 }, rideau: "voilage" as const } };
    const html = panelHtml({ plan: { ...plan, windows: [w] }, home, sel: { k: "window", id: w.id }, month: 12, light, today: TODAY });
    expect(html).toContain('<details class="obst" open>');
    expect(html).toContain(`data-obstacle="visAVis.distance" data-id="${w.id}" type="number" step="1" min="1" max="500" value="12"`);
    expect(html).toContain('<option value="voilage" selected>');
    expect(html).toContain("☀ 0 h de soleil direct en décembre");
    const bare = panelHtml({ plan, home, sel: { k: "window", id: plan.windows[3]!.id }, month: 12, light, today: TODAY });
    expect(bare).toContain('<details class="obst">');
    expect(bare).not.toContain("☀ 0 h de soleil direct");
  });

  it("changes one obstacle field at a time, defaulting the facing building's other field", () => {
    expect(obstaclesWith(null, "rideau", "voilage")).toEqual({ rideau: "voilage" });
    expect(obstaclesWith({ rideau: "voilage" }, "rideau", "")).toBeNull();
    expect(obstaclesWith(null, "visAVis.distance", "12")).toEqual({ visAVis: { distance: 12, hauteur: VIS_DEFAULT.hauteur } });
    expect(obstaclesWith({ visAVis: { distance: 12, hauteur: 0 } }, "visAVis.hauteur", "9")).toEqual({ visAVis: { distance: 12, hauteur: 9 } });
    expect(obstaclesWith({ visAVis: { distance: 12, hauteur: 9 }, rideau: "voilage" }, "visAVis.distance", "")).toEqual({ rideau: "voilage" });
    expect(obstaclesWith(null, "balcon.profondeur", "1.2")).toEqual({ balcon: { profondeur: 1.2 } });
  });

  it("shows a zone's light this month and its four-season calendar", () => {
    const z = plan.zones[3]!;
    const html = panelHtml({ plan, home, sel: { k: "zone", id: z.id }, month: 12, light, today: TODAY });
    expect(html).toContain(`lumière ${light[z.id]!.cat}`);
    for (const m of ["janvier", "avril", "juillet", "octobre"]) expect(html).toContain(m);
  });

  it("shows an appliance's tasks and when they are late", () => {
    const d = plan.devices.find((x) => x.type === "detecteur")!;
    const html = panelHtml({ plan, home, sel: { k: "device", id: d.id }, month: 12, light, today: TODAY });
    expect(html).toContain("Tester et changer les piles");
    expect(html).toContain('class="late"');
  });
});

describe("polygon rooms on the page (SPEC 3.4)", () => {
  // the living room cut into an L: its top right corner (2 × 1.5 m) taken away, a window on the inner edge
  const salon = plan.rooms[0]!;
  const L = { ...salon, forme: [[0, 0], [3.5, 0], [3.5, 1.5], [5.5, 1.5], [5.5, 4.2], [0, 4.2]] as [number, number][] };
  const inner = { ...plan.windows[0]!, arete: 3, mur: "e" as const, pos: 0.5 };
  const p = { ...plan, rooms: [L, ...plan.rooms.slice(1)], windows: [inner, ...plan.windows.slice(2)] };

  it("draws the room as a polygon with its area, and a window along its edge", () => {
    const v = planSvg(p, base);
    expect(v.svg).toContain('<polygon points="0,0 3.5,0 3.5,1.5 5.5,1.5 5.5,4.2 0,4.2"');
    expect(v.svg).toContain("20,1 m²"); // 5.5 × 4.2 − 2 × 1.5
    // the inner edge runs down from (5.5, 1.5) to (5.5, 4.2): the 1.6 m window is vertical, centred at y = 2.85
    expect(v.svg).toContain('x1="5.5" y1="2.05" x2="5.5" y2="3.65"');
    expect(v.svg).not.toContain('data-k="vertex"');
  });

  it("shows its points and « + » handles once selected, not the rectangle's resize handle", () => {
    const v = planSvg(p, { ...base, sel: { k: "room", id: L.id } });
    expect(v.svg.match(/data-k="vertex"/g)).toHaveLength(6);
    expect(v.svg.match(/data-k="mid"/g)).toHaveLength(6);
    expect(v.svg).not.toContain('data-k="handle"');
    const one = planSvg(p, { ...base, sel: { k: "vertex", id: L.id, i: 2 } as never });
    expect(one.svg).toContain(`data-k="vertex" data-id="${L.id}" data-i="2" class="handle" cx="3.5" cy="1.5" r=".2" fill="#151a22"`);
  });

  it("offers « Forme libre » on a rectangle, « Revenir au rectangle » on a polygon, its edges as walls", () => {
    expect(panelHtml({ plan, home, sel: { k: "room", id: salon.id }, month: 12, light, today: TODAY })).toContain('data-a="toPolygon"');
    const html = panelHtml({ plan: p, home, sel: { k: "room", id: L.id }, month: 12, light, today: TODAY });
    expect(html).toContain('data-a="toRect"');
    expect(html).toContain("Forme libre, 6 points");
    expect(html).toContain('<select data-window="arete"');
    expect(html).toContain('<option value="3" selected>Mur 4 · est · 2,7 m</option>');
    expect(edgeNames(L, 0)["0"]).toBe("Mur 1 · nord · 3,5 m");
  });

  it("shows a point's panel: delete it while the room keeps three", () => {
    const html = panelHtml({ plan: p, home, sel: { k: "vertex", id: L.id, i: 2 } as never, month: 12, light, today: TODAY });
    expect(html).toContain("point 3 sur 6");
    expect(html).toContain(`data-a="delVertex" data-id="${L.id}" data-i="2"`);
    const tri = { ...L, forme: [[0, 0], [4, 0], [0, 4]] as [number, number][] };
    const last = panelHtml({ plan: { ...p, rooms: [tri] }, home, sel: { k: "vertex", id: L.id, i: 0 } as never, month: 12, light, today: TODAY });
    expect(last).not.toContain('data-a="delVertex"');
    expect(last).toContain("au moins trois points");
  });

  it("draws a vertex handle and a « + » for each edge", () => {
    expect(vertexHandles(L, -1).match(/data-k="mid"/g)).toHaveLength(6);
  });
});

describe("display layers on the plan (SPEC 3.11)", () => {
  it("draws the month's light under the rooms, clipped to them, the rooms faded", () => {
    const heat = lightLayer(plan, home, 12);
    const v = planSvg(plan, { ...base, heat });
    expect(v.svg).toContain('<clipPath id="heat-clip">');
    expect(v.svg).toContain('<g class="heat" clip-path="url(#heat-clip)" pointer-events="none" data-layer="lumiere">');
    expect(v.svg.match(/<rect x="[^"]+" y="[^"]+" width="0.26" height="0.26"/g)).toHaveLength(heat.cells.length);
    expect(v.svg.indexOf('class="heat"')).toBeLessThan(v.svg.indexOf('data-k="room"'));
    expect(v.svg).toContain('fill-opacity=".12"');
    expect(planSvg(plan, base).svg).not.toContain('class="heat"');
  });

  it("draws the sun's patches in yellow over the shade, and a room without a reading in grey", () => {
    const sun = sunLayer(plan, home, 12, 13);
    const lit = sun.cells.filter((c) => c.value! > 0).length;
    expect(lit).toBeGreaterThan(0);
    expect(heatSvg(plan, sun).match(/fill="#ffc300"/g)).toHaveLength(lit);
    expect(heatSvg(plan, sun).match(/<rect /g)).toHaveLength(sun.cells.length);
    const ch = plan.rooms.find((r) => r.nom === "Chambre")!;
    const temp = readingLayer(plan, [{ roomId: ch.id, date: "2026-12-06", type: "temp", valeur: 17, source: "manuel" }], "temp");
    const svg = heatSvg(plan, temp);
    expect(svg.match(new RegExp(`fill="${heatColor("temp", 17)}"`, "g"))).toHaveLength(temp.cells.filter((c) => c.roomId === ch.id).length);
    expect(svg.match(new RegExp(`fill="${NO_VALUE}"`, "g"))).toHaveLength(temp.cells.filter((c) => c.roomId !== ch.id).length);
  });

  it("explains each layer: its scale's ends, where its values come from", () => {
    expect(heatLegend(lightLayer(plan, home, 12), { month: 12 })).toContain("Lumière estimée en décembre");
    const s = heatLegend(sunLayer(plan, home, 12, 13), { month: 12, hourLabel: "13 h 00" });
    expect(s).toContain("Taches de soleil sur le sol à 13 h 00, en décembre");
    expect(s).toContain("estimation");
    const ch = plan.rooms[2]!;
    const t = heatLegend(readingLayer(plan, [{ roomId: ch.id, date: "2026-12-06", type: "temp", valeur: 17.5, source: "manuel" }], "temp"), { month: 12 });
    expect(t).toContain("16 °C");
    expect(t).toContain("17,5 °C le 6 déc. 2026");
    expect(t).toContain('<span class="chip">manuel</span>');
    expect(heatLegend(readingLayer(plan, [], "humidite"), { month: 12 })).toContain("Aucune mesure saisie");
    expect(LAYER_NAME.soleil).toBe("Soleil à l’heure");
  });
});

describe("careHtml and labelsHtml", () => {
  it("lists every appliance with its tasks, late ones flagged, the soonest first", () => {
    const html = careHtml(plan, TODAY);
    expect(html.match(/<article class="card/g)).toHaveLength(5);
    // the smoke detector, last tested 370 days ago, comes first and late
    expect(html.indexOf("Détecteur de fumée")).toBeLessThan(html.indexOf("Hotte"));
    expect(html).toContain("À faire depuis le");
    expect(html.match(/data-a="done"/g)!.length).toBe(plan.devices.reduce((n, d) => n + d.taches.length, 0));
    expect(html).toContain('/label.svg"');
  });

  it("puts the appliance opened from its label first, with a word saying so", () => {
    const hotte = plan.devices.find((d) => d.type === "hotte")!;
    const html = careHtml(plan, TODAY, hotte.id, true);
    expect(html.indexOf(`id="dev-${hotte.id}"`)).toBeLessThan(html.indexOf("Détecteur de fumée"));
    expect(html).toContain("Étiquette scannée");
    expect(html).toContain('class="card focus"');
    // opened from the plan, not from its label: first and framed, without the word about a scan
    const fromPlan = careHtml(plan, TODAY, hotte.id, false);
    expect(fromPlan).toContain('class="card focus"');
    expect(fromPlan).not.toContain("Étiquette scannée");
  });

  it("says how to add an appliance when there is none, and prints one label per appliance", () => {
    expect(careHtml({ rooms: [], devices: [] }, TODAY)).toContain("+ Appareil");
    expect(labelsHtml(plan).match(/<figure class="label">/g)).toHaveLength(5);
  });
});

describe("edlHtml, guideHtml, guideText, readingsBox", () => {
  const edl = [
    { id: "p1", roomId: plan.rooms[0]!.id, date: "2026-12-01", phase: "entree" as const, width: 1600, height: 1200, note: "Rayure <au> sol" },
    { id: "p2", roomId: plan.rooms[0]!.id, date: "2026-12-07", phase: "sortie" as const, width: 1200, height: 1600, note: "" },
  ];

  it("lists each room's photos with their phase, date and escaped note, and a photo to add", () => {
    const html = edlHtml(plan, edl);
    expect(html.match(/<article class="card">/g)).toHaveLength(plan.rooms.length);
    expect(html).toContain('src="/api/edl/p1/photo"');
    expect(html).toContain("Entrée</span> 1 déc. 2026");
    expect(html).toContain("Sortie</span> 7 déc. 2026");
    expect(html).toContain("Rayure &lt;au&gt; sol");
    expect(html.match(/data-edl=/g)).toHaveLength(plan.rooms.length);
    expect(html.match(/Aucune photo pour cette pièce/g)).toHaveLength(plan.rooms.length - 1);
    expect(edlHtml({ rooms: [] }, [])).toContain("Dessine d’abord");
  });

  it("writes the guide as a message, its empty fields left out", () => {
    expect(guideText("Mon appart", { wifi: "Box au salon", chauffage: "  ", urgences: "112" }))
      .toBe("Guide du logement : Mon appart\n\nWifi\nBox au salon\n\nUrgences et contacts\n112");
    expect(guideText("Mon appart", {})).toBe("Guide du logement : Mon appart");
    expect(guideHtml({ wifi: "<b>" }).match(/<textarea/g)).toHaveLength(6);
    expect(guideHtml({ wifi: "<b>" })).toContain("&lt;b&gt;</textarea>");
  });

  it("shows a room's last readings as entered by hand, and the form to note new ones", () => {
    const roomId = plan.rooms[0]!.id;
    const data = {
      readings: [{ roomId, date: "2026-12-06", type: "temp", valeur: 19.5, source: "manuel" }, { roomId, date: "2026-12-06", type: "humidite", valeur: 62, source: "manuel" }],
      feelings: [{ roomId, date: "2026-12-06", texte: "Un peu froid le matin" }],
    };
    const html = readingsBox(roomId, data);
    expect(html).toContain("19,5 °C le 6 déc. 2026 · 62 % le 6 déc. 2026 · « Un peu froid le matin » le 6 déc. 2026");
    expect(html).toContain('<span class="chip">manuel</span>');
    expect(html).toContain('data-a="mesure"');
    expect(readingsBox("other", data)).toContain("Aucune mesure pour cette pièce");
    expect(panelHtml({ plan, home, sel: { k: "room", id: roomId }, month: 12, light, today: TODAY, readings: data })).toContain("Mesures et ressenti");
  });
});

describe("the account and the passkeys on the page", () => {
  it("shows the local profile with its export only, and a signed-in account with its passkeys and its actions", () => {
    const local = accountHtml({ mode: "local", user: { displayName: "Moi" }, passkeys: [] });
    expect(local).toContain("Mode local");
    expect(local).toContain('href="/api/account/export"');
    expect(local).not.toContain('data-a="logout"');
    const pk = accountHtml({ mode: "passkey", user: { displayName: "Alice <3" }, passkeys: [{ deviceLabel: "iPhone / iPad", createdAt: "2026-12-07T10:00:00.000Z", lastUsedAt: null }] });
    expect(pk).toContain("Alice &lt;3");
    expect(pk).toContain("<b>iPhone / iPad</b> · créée le 7 déc. 2026");
    for (const a of ["addKey", "logout", "delAccount"]) expect(pk).toContain(`data-a="${a}"`);
  });

  it("turns the server's options into the browser's, and names the device", () => {
    expect(bufToB64url(b64urlToBuf("AQID"))).toBe("AQID");
    expect(creationOptions({ challenge: "AQID", user: { id: "AQID" } }).user.id).toBeInstanceOf(ArrayBuffer);
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone / iPad");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 15)")).toBe("Android");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("PC Windows");
  });
});

describe("templatesHtml and morningHtml", () => {
  it("offers the templates only on a plan not started", () => {
    expect(templatesHtml(plan)).toBe("");
    const empty = { rooms: [plan.rooms[0]!], zones: [], windows: [], devices: [] };
    expect(templatesHtml(empty).match(/data-a="template"/g)).toHaveLength(3);
  });

  it("lists the morning lines, marking estimates", () => {
    const html = morningHtml([{ label: "Lumière", text: "soleil <3", source: "estimation" }]);
    expect(html).toBe('<li><span>Lumière</span><span>soleil &lt;3 <span class="chip">estimation</span></span></li>');
  });
});

describe("createApi", () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };
  const asFetch = (f: (url: string, init: RequestInit) => Promise<Response>) => f as unknown as typeof fetch;
  const answer = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("loads the home, the plan and the morning card, and keeps a copy for offline", async () => {
    const storage = memory();
    const routes: Record<string, unknown> = { "/api/home": home, "/api/plan": plan, "/api/morning": [] };
    const online = createApi({ storage, fetch: asFetch(async (url) => answer(200, routes[url])) });
    expect((await online.load()).offline).toBe(false);
    const offline = createApi({ storage, fetch: asFetch(async () => { throw new TypeError("network"); }) });
    const s = await offline.load();
    expect(s.offline).toBe(true);
    expect(s.plan.rooms).toHaveLength(6);
  });

  it("throws the API's refusal with its field, and says when the server does not answer", async () => {
    const api = createApi({ storage: memory(), fetch: asFetch(async () => answer(400, { error: "the place must lie inside a room", field: "x" })) });
    await expect(api.add("zones", { x: 99, y: 99 })).rejects.toMatchObject({ status: 400, field: "x" });
    const down = createApi({ storage: memory(), fetch: asFetch(async () => { throw new TypeError("network"); }) });
    await expect(down.patchHome({ nord: 10 })).rejects.toBeInstanceOf(ApiError);
    await expect(down.load()).rejects.toMatchObject({ status: 0 });
  });

  it("sends JSON to the right routes", async () => {
    const seen: [string, string, string | undefined][] = [];
    const api = createApi({ storage: memory(), fetch: asFetch(async (url, init) => { seen.push([init.method!, url, init.body as string | undefined]); return answer(200, {}); }) });
    await api.patch("rooms", "a/b", { x: 1 });
    await api.template("T2");
    await api.placement("forte");
    await api.plan(6);
    expect(seen).toEqual([
      ["PATCH", "/api/rooms/a%2Fb", '{"x":1}'],
      ["POST", "/api/plan/template", '{"gabarit":"T2"}'],
      ["GET", "/api/placement?lumiere=forte", undefined],
      ["GET", "/api/plan?mois=6", undefined],
    ]);
  });
});

describe("planSvg's room names", () => {
  it("shrink to fit a narrow room, and keep their size in a wide one", () => {
    const narrow = { rooms: [{ id: "r", nom: "Salle de bain", usage: "sdb", x: 0, y: 0, w: 2, h: 2 }], zones: [], windows: [], devices: [] };
    const wide = { ...narrow, rooms: [{ ...narrow.rooms[0]!, nom: "Salon", w: 5 }] };
    expect(planSvg(narrow, base).svg).toMatch(/font-size="0\.23" font-weight="800"/);
    expect(planSvg(wide, base).svg).toMatch(/font-size="0\.34" font-weight="800"/);
  });
});
