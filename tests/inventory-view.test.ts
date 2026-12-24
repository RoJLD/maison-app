import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checklistHtml, inventoryHtml, inventorySummary, itemPlace } from "../web/view.js";
import { createApi } from "../web/api.js";
import type { Item } from "../src/core/inventory.js";

const TODAY = "2026-12-07";
const plan = {
  rooms: [{ id: "r1", nom: "Entrée" }, { id: "r2", nom: "Salon" }],
  zones: [{ id: "z1", roomId: "r2", nom: "Meuble TV" }],
};
const item = (o: Partial<Item>): Item => ({
  id: "i", nom: "Objet", categorie: "autre", roomId: null, zoneId: null, rangement: "", quantite: 1, valeur: null,
  achat: null, garantie: null, marque: "", note: "", fichiers: [], ...o,
});
const items = [
  item({ id: "a", nom: "Piles AA", categorie: "consommable", roomId: "r1", rangement: "Tiroir", quantite: 12, valeur: 0.5 }),
  item({ id: "b", nom: "Télévision <b>", categorie: "electronique", roomId: "r2", zoneId: "z1", valeur: 649, garantie: "2027-01-15",
    fichiers: [{ id: "f1", kind: "facture", nom: "facture.pdf", mime: "application/pdf", bytes: 245_000, date: TODAY }] }),
];

describe("the inventory's screen (SPEC 2 #15)", () => {
  it("says where a thing is kept", () => {
    expect(itemPlace(items[0]!, plan)).toBe("Entrée · Tiroir");
    expect(itemPlace(items[1]!, plan)).toBe("Salon › Meuble TV");
    expect(itemPlace(item({}), plan)).toBe("Rangement non noté");
  });

  it("sums up the objects, their value and the warranties ending soon", () => {
    expect(inventorySummary(items, TODAY)).toBe("2 objets · valeur 655 € · 1 garantie finit dans les 60 jours");
    expect(inventorySummary([item({})], TODAY)).toBe("1 objet · valeur 0 € (1 sans valeur)");
    expect(inventorySummary([], TODAY)).toMatch(/^Aucun objet noté/);
  });

  it("draws the cards the search finds, escaped, with their files and no camera", () => {
    const html = inventoryHtml({ items, plan, query: "", today: TODAY, open: new Set(["b"]) });
    expect(html).toContain("Télévision &lt;b&gt;");
    expect(html).not.toContain("Télévision <b>");
    expect(html).toContain('<details data-open="b" open>');
    expect(html).toContain('<details data-open="a">');
    expect(html).toContain('href="/api/inventory/files/f1" target="_blank" rel="noopener">facture.pdf</a> <small>245 ko</small>');
    expect(html).toContain("12 × 0,50");
    expect(html).toContain('class="chip l-forte">Garantie jusqu’au');
    // a file is chosen, never taken with the camera
    expect(html).toContain('accept="application/pdf,image/jpeg,image/png,image/webp" data-invfile="a"');
    expect(html).not.toContain("capture");
    // only the salon's zones are offered to the salon's object
    expect(html.split('data-it="zoneId" data-id="a"')[1]!.split("</select>")[0]).not.toContain("Meuble TV");
    expect(html.split('data-it="zoneId" data-id="b"')[1]!.split("</select>")[0]).toContain('value="z1" selected');
    const found = inventoryHtml({ items, plan, query: "où sont les piles ?", today: TODAY, open: new Set() });
    expect(found).toContain("Piles AA");
    expect(found).not.toContain("Télévision");
    expect(inventoryHtml({ items, plan, query: "aspirateur", today: TODAY, open: new Set() })).toContain("Rien ne répond à « aspirateur »");
  });
});

describe("the seasonal check-lists' card (SPEC 2 #16)", () => {
  const lines = [
    { id: "l1", saison: "hiver" as const, texte: "Tester les détecteurs", dernier: TODAY, fait: true },
    { id: "l2", saison: "hiver" as const, texte: "Aérer <chaque> jour", dernier: null, fait: false },
    { id: "l3", saison: "automne" as const, texte: "Purger les radiateurs", dernier: "2026-10-15", fait: true },
  ];
  it("shows this season's lines first, ticked when done, the others folded", () => {
    const html = checklistHtml(lines, TODAY);
    expect(html).toContain("Check-list de saison : hiver");
    expect(html).toContain("1 à faire");
    expect(html).toContain('data-chk="l1" checked> Tester les détecteurs</label> <small>fait le');
    expect(html).toContain('data-chk="l2"> Aérer &lt;chaque&gt; jour');
    expect(html.indexOf("<details><summary>Automne")).toBeLessThan(html.indexOf("Purger les radiateurs"));
    expect(html).toContain('<option value="hiver" selected>');
    expect(checklistHtml([lines[0]!], TODAY)).toContain("tout est fait");
  });
});

describe("the page's inventory client and shell", () => {
  it("sends the inventory's and the check-lists' calls to their routes", async () => {
    const seen: [string, string][] = [];
    const api = createApi({
      storage: { getItem: () => null, setItem: () => {} },
      fetch: (async (url: string, init: RequestInit) => { seen.push([init.method!, url]); return new Response("[]", { status: 200 }); }) as unknown as typeof fetch,
    });
    await api.inventory();
    await api.patchItem("a/b", { nom: "x" });
    await api.uploadItemFile("a", { kind: "facture", nom: "Facture été.pdf" }, new Blob(["%PDF-"], { type: "application/pdf" }));
    await api.removeItemFile("f");
    await api.checklistDone("l", true);
    await api.checklistDone("l", false);
    expect(seen).toEqual([
      ["GET", "/api/inventory"],
      ["PATCH", "/api/inventory/a%2Fb"],
      ["POST", "/api/inventory/a/files?kind=facture&nom=Facture%20%C3%A9t%C3%A9.pdf"],
      ["DELETE", "/api/inventory/files/f"],
      ["POST", "/api/checklist/l/done"],
      ["DELETE", "/api/checklist/l/done"],
    ]);
  });

  it("caches the new core modules for offline use, and the page has the tab", () => {
    const sw = readFileSync(join(import.meta.dirname, "..", "web", "sw.js"), "utf8");
    expect(sw).toContain("'/core/inventory.js'");
    expect(sw).toContain("'/core/seasons.js'");
    const page = readFileSync(join(import.meta.dirname, "..", "web", "index.html"), "utf8");
    expect(page).toContain('data-tab="inventaire"');
    expect(page).toContain('id="v-inventaire"');
  });
});
