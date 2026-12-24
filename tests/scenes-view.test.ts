import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { actionText, automationsHtml, busDevicesHtml, busLine, scenesHtml, stateName } from "../web/view.js";
import { createApi } from "../web/api.js";

const plan = {
  rooms: [{ id: "r1", nom: "Bureau", usage: "bureau" }, { id: "r2", nom: "Chambre", usage: "chambre" }],
  zones: [{ id: "z1", roomId: "r1", nom: "Étagère" }],
  devices: [
    { id: "l1", roomId: "r1", type: "lampe", nom: "Lampe <b>", sourceId: "bureau/lampe" },
    { id: "s1", roomId: "r2", type: "store", nom: "Store", sourceId: null },
    { id: "h1", roomId: "r1", type: "hotte", nom: "Hotte" },
  ],
};

describe("the scenes' screen (SPEC 5.4f)", () => {
  it("lists the appliances a scene can command with their address, the suggested one as a hint", () => {
    const html = busDevicesHtml(plan);
    expect(html).toContain('data-src="l1" value="bureau/lampe"');
    expect(html).toContain('data-src="s1" value="" placeholder="chambre/store"');
    expect(html).toContain("Lampe &lt;b&gt;");
    expect(html).not.toContain("Hotte");
    expect(busDevicesHtml({ ...plan, devices: [] })).toContain("Aucune lampe");
  });

  it("says each action in words, a blind by its opening, a lamp's ramp in minutes", () => {
    expect(actionText({ deviceId: "l1", etat: "on", niveau: 100, transition: 900 }, plan)).toBe("Lampe <b> : allumée, 100 %, en 15 min");
    expect(actionText({ deviceId: "s1", niveau: 0 }, plan)).toBe("Store : baissé");
    expect(actionText({ deviceId: "s1", niveau: 40 }, plan)).toBe("Store : ouvert à 40 %");
    expect(actionText({ deviceId: "x", etat: "off" }, plan)).toBe("Appareil retiré : arrêté");
  });

  it("draws a scene with when it runs, « Lancer », its editor's lines, and the suggestions not made yet", () => {
    const scenes = [{ id: "s", nom: "Réveil", actions: [{ deviceId: "l1", etat: "on" as const, niveau: 100, transition: 900 }, { deviceId: "s1", niveau: 100 }], absence: null, heure: "07:00", evenement: "hub/focus/session_debut" }];
    const html = scenesHtml(scenes, plan, [{ nom: "Réveil" }, { nom: "Nuit" }], new Set(["s"]));
    expect(html).toContain("chaque jour à 07 h 00 et quand « Une session Focus commence »");
    expect(html).toContain('data-a="runScene" data-id="s"');
    expect(html).toContain('<details data-sopen="s" open>');
    expect(html).toContain('data-sn="l1" value="100" data-st="900"');
    // the blind open shows as « ouvrir »
    expect(html.split('data-sa="s1"')[1]!.split("</select>")[0]).toContain('value="on" selected>ouvrir');
    expect(html).toContain('data-a="addSuggested" data-nom="Nuit"');
    expect(html).not.toContain('data-nom="Réveil"');
  });

  it("draws an automation's state and reason, its settings, and the form to add one", () => {
    const html = automationsHtml([{ id: "a", kind: "humidite", deviceId: "l1", zoneId: null, roomId: "r1", params: { seuil: 40 }, actif: true, etat: "on", pourquoi: "Air à 38 % dans « Bureau »", maj: null }], plan);
    expect(html).toContain('<span class="chip l-forte">en marche</span>');
    expect(html).toContain("Air à 38 % dans « Bureau »");
    expect(html).toContain('data-ap="seuil" data-id="a" value="40"');
    expect(html).toContain('data-aon="a" checked');
    expect(html).toContain('id="add-auto"');
    expect(stateName("store", "on")).toBe("baissé");
    expect(stateName("aeration", null)).toBe("pas encore décidé");
  });

  it("says whether the bus will carry the commands", () => {
    expect(busLine(null)).toMatch(/n’est pas relié/);
    expect(busLine({ enabled: true, connected: true })).toMatch(/^Relié/);
    expect(busLine({ enabled: true, connected: false })).toMatch(/ne répond pas/);
  });
});

describe("the page's scenes client and shell", () => {
  it("sends the scenes' and automations' calls to their routes", async () => {
    const seen: [string, string][] = [];
    const api = createApi({
      storage: { getItem: () => null, setItem: () => {} },
      fetch: (async (url: string, init: RequestInit) => { seen.push([init.method!, url]); return new Response("[]", { status: 200 }); }) as unknown as typeof fetch,
    });
    await api.sceneSuggestions();
    await api.runScene("a/b");
    await api.patchAutomation("x", { actif: false });
    await api.checkAutomations();
    expect(seen).toEqual([["GET", "/api/scenes/suggestions"], ["POST", "/api/scenes/a%2Fb/run"], ["PATCH", "/api/automations/x"], ["POST", "/api/automations/check"]]);
  });

  it("caches the new core modules and has the tab", () => {
    const sw = readFileSync(join(import.meta.dirname, "..", "web", "sw.js"), "utf8");
    expect(sw).toContain("'/core/scenes.js'");
    expect(sw).toContain("'/core/automations.js'");
    expect(readFileSync(join(import.meta.dirname, "..", "web", "index.html"), "utf8")).toContain('id="v-scenes"');
  });
});
