import { describe, expect, it } from "vitest";
import type { Plan } from "../src/core/types.js";
import { CATEGORIES, FILE_KINDS, inventoryCsv, inventoryTotal, searchItems, warranty, type Item } from "../src/core/inventory.js";
import { DEFAULT_CHECKLIST, doneThisSeason, seasonOf, seasonStart, SAISONS } from "../src/core/seasons.js";
import { CATEGORY_KEYS, FILE_KIND_KEYS, MAX_FILE_BYTES, SAISON_KEYS } from "../src/api/input.ts";
import type { ChecklistLine } from "../src/store/store.ts";
import { migrate, openSqlite } from "@hub/web-kit/store/sqlite";
import { MIGRATIONS_DIR } from "../src/store/migrations.ts";
import { ALICE, BOB, JPEG, testApp, TODAY } from "./app-helpers.ts";

const PDF = new TextEncoder().encode("%PDF-1.7\n%âãÏÓ\n1 0 obj\n");

const item = (o: Partial<Item>): Item => ({
  id: "i", nom: "Objet", categorie: "autre", roomId: null, zoneId: null, rangement: "", quantite: 1, valeur: null,
  achat: null, garantie: null, marque: "", note: "", fichiers: [], ...o,
});

describe("the inventory's rules (SPEC 3.12)", () => {
  it("tells a warranty's state: none, active, ending within 60 days, past", () => {
    expect(warranty(item({}), TODAY)).toBeNull();
    expect(warranty(item({ garantie: "2028-01-01" }), TODAY)).toEqual({ state: "active", days: 390 });
    expect(warranty(item({ garantie: "2027-02-05" }), TODAY)).toEqual({ state: "bientot", days: 60 });
    expect(warranty(item({ garantie: TODAY }), TODAY)).toEqual({ state: "bientot", days: 0 });
    expect(warranty(item({ garantie: "2026-12-06" }), TODAY)).toEqual({ state: "expiree", days: -1 });
  });

  it("sums the values times the quantities, and counts the objects without a value", () => {
    expect(inventoryTotal([item({ valeur: 499.99 }), item({ valeur: 2.5, quantite: 4 }), item({})])).toEqual({ total: 509.99, sansValeur: 1 });
    expect(inventoryTotal([])).toEqual({ total: 0, sansValeur: 0 });
  });

  it("finds a thing by a question in French: « où sont les piles ? »", () => {
    const rooms = [{ id: "r1", nom: "Entrée" }, { id: "r2", nom: "Cuisine" }];
    const items = [
      item({ id: "a", nom: "Piles AA", categorie: "consommable", roomId: "r1", rangement: "Tiroir du meuble à chaussures" }),
      item({ id: "b", nom: "Perceuse", categorie: "outil", marque: "Bosch", roomId: "r2", rangement: "Placard sous l’évier" }),
      item({ id: "c", nom: "Lave-vaisselle", categorie: "electromenager", roomId: "r2" }),
    ];
    const ids = (q: string) => searchItems(items, rooms, q).map((i) => i.id);
    expect(ids("où sont les piles ?")).toEqual(["a"]);
    expect(ids("bosch")).toEqual(["b"]);
    expect(ids("cuisine")).toEqual(["b", "c"]);
    expect(ids("ELECTROMENAGER")).toEqual(["c"]);
    expect(ids("entree tiroir")).toEqual(["a"]);
    expect(ids("evier")).toEqual(["b"]);
    expect(ids("")).toEqual(["a", "b", "c"]);
    expect(ids("aspirateur")).toEqual([]);
  });

  it("writes the insurance's list as CSV for a French spreadsheet, formulas defused", () => {
    const csv = inventoryCsv(
      [
        item({ nom: "Télévision", categorie: "electronique", marque: "Modèle 55\"", roomId: "r1", zoneId: "z1", valeur: 649.9, achat: "2025-03-01", garantie: "2027-03-01", fichiers: [{ id: "f", kind: "facture", nom: "f.pdf", mime: "application/pdf", bytes: 1, date: TODAY }] }),
        item({ nom: "=HYPERLINK(\"x\")", quantite: 3, valeur: 2, note: "deux; trois" }),
      ],
      [{ id: "r1", nom: "Salon" }],
      [{ id: "z1", nom: "Meuble TV" }],
    );
    const lines = csv.split("\r\n");
    expect(csv.startsWith("﻿Objet;Catégorie;")).toBe(true);
    expect(lines[1]).toBe('Télévision;Électronique;"Modèle 55""";Salon;Meuble TV;;1;649,90;649,90;2025-03-01;2027-03-01;oui;');
    expect(lines[2]).toBe(`"'=HYPERLINK(""x"")";Autre;;;;;3;2;6;;;non;"deux; trois"`);
    expect(lines[3]).toBe("Total;;;;;;;;655,90;;;;");
  });

  it("keeps the API's lists and the core's names in step", () => {
    expect(CATEGORY_KEYS).toEqual(Object.keys(CATEGORIES));
    expect(FILE_KIND_KEYS).toEqual(Object.keys(FILE_KINDS));
    expect(SAISON_KEYS).toEqual(Object.keys(SAISONS));
  });
});

describe("the seasons (SPEC 3.13)", () => {
  it("names a day's meteorological season and its first day", () => {
    expect(["2026-12-07", "2027-01-31", "2027-02-28", "2027-03-01", "2027-06-01", "2027-09-30"].map(seasonOf)).toEqual(["hiver", "hiver", "hiver", "printemps", "ete", "automne"]);
    expect(seasonStart("2026-12-07")).toBe("2026-12-01");
    expect(seasonStart("2027-02-14")).toBe("2026-12-01");
    expect(seasonStart("2027-05-31")).toBe("2027-03-01");
    expect(seasonStart("2027-11-30")).toBe("2027-09-01");
  });

  it("counts a line done since its season last began, and no longer once that season comes again", () => {
    expect(doneThisSeason({ saison: "hiver", dernier: null }, TODAY)).toBe(false);
    expect(doneThisSeason({ saison: "hiver", dernier: "2026-12-02" }, "2027-02-10")).toBe(true);
    expect(doneThisSeason({ saison: "hiver", dernier: "2026-02-10" }, TODAY)).toBe(false);
    // autumn's radiators purged in October still count in December, not next autumn
    expect(doneThisSeason({ saison: "automne", dernier: "2026-10-15" }, TODAY)).toBe(true);
    expect(doneThisSeason({ saison: "automne", dernier: "2026-10-15" }, "2027-09-02")).toBe(false);
  });
});

describe("the inventory's API (SPEC 2 #15, 5.1)", () => {
  async function withPlan() {
    const t = await testApp();
    await t.json<Plan>("POST", "/api/rooms", ALICE, { nom: "Entrée", usage: "entree", x: 0, y: 0, w: 3, h: 3 });
    await t.json<Plan>("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 3, y: 0, w: 4, h: 4 });
    const plan = (await t.json<Plan>("POST", "/api/zones", ALICE, { nom: "Meuble TV", x: 5, y: 1 })).body;
    return { ...t, entree: plan.rooms[0]!.id, salon: plan.rooms[1]!.id, zone: plan.zones[0]!.id };
  }

  it("adds an object with its place and value, changes it, and deletes it", async () => {
    const { json, entree, salon, zone } = await withPlan();
    const added = await json<Item[]>("POST", "/api/inventory", ALICE, { nom: "Piles AA", categorie: "consommable", roomId: entree, rangement: "Tiroir", quantite: 12, valeur: 0.5 });
    expect(added.status).toBe(201);
    expect(added.body).toEqual([{ id: expect.any(String), nom: "Piles AA", categorie: "consommable", roomId: entree, zoneId: null, rangement: "Tiroir", quantite: 12, valeur: 0.5, achat: null, garantie: null, marque: "", note: "", fichiers: [] }]);
    const id = added.body[0]!.id;
    // a zone alone gives its room; a new room without a zone leaves the zone
    expect((await json<Item[]>("PATCH", `/api/inventory/${id}`, ALICE, { zoneId: zone })).body[0]).toMatchObject({ roomId: salon, zoneId: zone });
    expect((await json<Item[]>("PATCH", `/api/inventory/${id}`, ALICE, { roomId: entree })).body[0]).toMatchObject({ roomId: entree, zoneId: null });
    expect((await json<Item[]>("PATCH", `/api/inventory/${id}`, ALICE, { valeur: null, garantie: "2028-01-01", achat: "" })).body[0]).toMatchObject({ valeur: null, garantie: "2028-01-01", achat: null });
    expect((await json<Item[]>("DELETE", `/api/inventory/${id}`)).body).toEqual([]);
  });

  it("refuses a bad field, a zone outside the room, another household's room, another's object", async () => {
    const { json, entree, zone } = await withPlan();
    expect((await json("POST", "/api/inventory", ALICE, {})).body).toMatchObject({ field: "nom" });
    expect((await json("POST", "/api/inventory", ALICE, { nom: "X", categorie: "bijou" })).body).toMatchObject({ field: "categorie" });
    expect((await json("POST", "/api/inventory", ALICE, { nom: "X", quantite: 1.5 })).body).toMatchObject({ field: "quantite" });
    expect((await json("POST", "/api/inventory", ALICE, { nom: "X", valeur: -1 })).body).toMatchObject({ field: "valeur" });
    expect((await json("POST", "/api/inventory", ALICE, { nom: "X", garantie: "bientôt" })).body).toMatchObject({ field: "garantie" });
    expect((await json("POST", "/api/inventory", ALICE, { nom: "X", roomId: entree, zoneId: zone })).body).toMatchObject({ field: "zoneId" });
    expect((await json("POST", "/api/inventory", BOB, { nom: "X", roomId: entree })).body).toMatchObject({ field: "roomId" });
    const [it] = (await json<Item[]>("POST", "/api/inventory", ALICE, { nom: "X" })).body;
    expect((await json("PATCH", `/api/inventory/${it!.id}`, BOB, { nom: "Y" })).status).toBe(404);
    expect((await json("DELETE", `/api/inventory/${it!.id}`, BOB)).status).toBe(404);
    expect((await json<Item[]>("GET", "/api/inventory", BOB)).body).toEqual([]);
  });

  it("keeps an object whose room is deleted, its place unknown", async () => {
    const { json, salon, zone } = await withPlan();
    await json("POST", "/api/inventory", ALICE, { nom: "Télévision", zoneId: zone });
    await json("DELETE", `/api/rooms/${salon}`);
    expect((await json<Item[]>("GET", "/api/inventory")).body[0]).toMatchObject({ nom: "Télévision", roomId: null, zoneId: null });
  });

  it("keeps an invoice (PDF) and a photo as files, serves them back, and deletes them with their object", async () => {
    const { json, upload, call, blobs } = await withPlan();
    const [it] = (await json<Item[]>("POST", "/api/inventory", ALICE, { nom: "Lave-linge" })).body;
    const res = await upload(`/api/inventory/${it!.id}/files?kind=facture&nom=${encodeURIComponent("Facture été.pdf")}`, PDF, ALICE, "application/pdf");
    expect(res.status).toBe(201);
    const [withFile] = (await res.json()) as Item[];
    expect(withFile!.fichiers).toEqual([{ id: expect.any(String), kind: "facture", nom: "Facture été.pdf", mime: "application/pdf", bytes: PDF.length, date: TODAY }]);
    const got = await call("GET", `/api/inventory/files/${withFile!.fichiers[0]!.id}`);
    expect(got.headers.get("content-type")).toBe("application/pdf");
    expect(got.headers.get("content-disposition")).toBe(`inline; filename="Facture _t_.pdf"; filename*=UTF-8''Facture%20%C3%A9t%C3%A9.pdf`);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PDF);
    expect((await call("GET", `/api/inventory/files/${withFile!.fichiers[0]!.id}`, BOB)).status).toBe(404);
    await upload(`/api/inventory/${it!.id}/files?kind=photo`, JPEG);
    expect(blobs.size()).toBe(2);
    const [one] = (await json<Item[]>("DELETE", `/api/inventory/files/${withFile!.fichiers[0]!.id}`)).body;
    expect(one!.fichiers.map((f) => f.kind)).toEqual(["photo"]);
    expect(blobs.size()).toBe(1);
    await json("DELETE", `/api/inventory/${it!.id}`);
    expect(blobs.size()).toBe(0);
  });

  it("refuses a file that is neither a PDF nor an image, one too heavy, a bad kind, another's object", async () => {
    const { json, upload } = await withPlan();
    const [it] = (await json<Item[]>("POST", "/api/inventory", ALICE, { nom: "Four" })).body;
    const path = `/api/inventory/${it!.id}/files`;
    expect(await (await upload(`${path}?kind=notice`, new TextEncoder().encode("<html><script>"), ALICE, "application/pdf")).json()).toMatchObject({ field: "body" });
    expect(await (await upload(`${path}?kind=notice`, new Uint8Array(MAX_FILE_BYTES + 1).fill(0x25))).json()).toMatchObject({ field: "body" });
    expect(await (await upload(`${path}?kind=garantie`, PDF)).json()).toMatchObject({ field: "kind" });
    expect((await upload(`${path}?kind=notice`, PDF, BOB)).status).toBe(404);
  });

  it("exports the insurance's list as CSV, and the account's export carries the inventory", async () => {
    const { json, call, salon } = await withPlan();
    await json("POST", "/api/inventory", ALICE, { nom: "Canapé", categorie: "meuble", roomId: salon, valeur: 800 });
    const res = await call("GET", "/api/inventory.csv");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="inventaire-${TODAY}.csv"`);
    const text = await res.text();
    expect(text).toContain("Canapé;Meuble;;Salon;;;1;800;800;");
    expect(text).toContain("Total;;;;;;;;800;");
    const ex = (await json<{ inventory: Item[]; checklist: ChecklistLine[] }>("GET", "/api/account/export")).body;
    expect(ex.inventory.map((i) => i.nom)).toEqual(["Canapé"]);
    expect(ex.checklist).toHaveLength(DEFAULT_CHECKLIST.length);
  });

  it("erases the inventory's files with the account", async () => {
    const { json, upload, blobs, store } = await withPlan();
    const [it] = (await json<Item[]>("POST", "/api/inventory", ALICE, { nom: "Four" })).body;
    await upload(`/api/inventory/${it!.id}/files?kind=notice`, PDF);
    expect(blobs.size()).toBe(1);
    await store.deleteUser(ALICE);
    expect(blobs.size()).toBe(0);
  });
});

describe("the seasonal check-lists' API (SPEC 2 #16)", () => {
  it("starts a new home with the default lines, each undone", async () => {
    const { json } = await testApp();
    const lines = (await json<ChecklistLine[]>("GET", "/api/checklist")).body;
    expect(lines.map((l) => [l.saison, l.texte])).toEqual([...DEFAULT_CHECKLIST].sort((a, b) => SAISON_KEYS.indexOf(a[0]) - SAISON_KEYS.indexOf(b[0])));
    expect(lines.every((l) => !l.fait && l.dernier === null)).toBe(true);
  });

  it("adds, renames, ticks, unticks and deletes a line; another household's line answers 404", async () => {
    const { json } = await testApp();
    const lines = (await json<ChecklistLine[]>("POST", "/api/checklist", ALICE, { saison: "hiver", texte: "Vérifier le chauffe-eau" })).body;
    const l = lines.find((x) => x.texte === "Vérifier le chauffe-eau")!;
    expect(l).toMatchObject({ saison: "hiver", fait: false });
    expect((await json<ChecklistLine[]>("POST", `/api/checklist/${l.id}/done`)).body.find((x) => x.id === l.id)).toMatchObject({ dernier: TODAY, fait: true });
    expect((await json<ChecklistLine[]>("DELETE", `/api/checklist/${l.id}/done`)).body.find((x) => x.id === l.id)).toMatchObject({ dernier: null, fait: false });
    expect((await json<ChecklistLine[]>("PATCH", `/api/checklist/${l.id}`, ALICE, { texte: "Détartrer le chauffe-eau", saison: "automne" })).body.find((x) => x.id === l.id)).toMatchObject({ texte: "Détartrer le chauffe-eau", saison: "automne" });
    expect((await json("PATCH", `/api/checklist/${l.id}`, ALICE, { saison: "mousson" })).body).toMatchObject({ field: "saison" });
    expect((await json("POST", "/api/checklist", ALICE, { saison: "hiver", texte: "" })).body).toMatchObject({ field: "texte" });
    expect((await json("POST", `/api/checklist/${l.id}/done`, BOB)).status).toBe(404);
    expect((await json<ChecklistLine[]>("DELETE", `/api/checklist/${l.id}`)).body.some((x) => x.id === l.id)).toBe(false);
  });

  it("gives the homes that existed before migration 0006 the default lines", () => {
    const db = openSqlite(":memory:");
    // a home made before 0006: the tables dropped and 0006 run again, as on an install that had only 0001 to 0005
    migrate(db, MIGRATIONS_DIR);
    db.exec("INSERT INTO users (id, display_name, created_at) VALUES ('u', 'U', 'x'); INSERT INTO households (id, name, time_zone, created_at) VALUES ('h', 'H', 'Europe/Paris', 'x');");
    db.exec("INSERT INTO homes (id, household_id, nom, latitude, nord, sample, created_at, updated_at) VALUES ('o', 'h', 'M', 48.85, 0, 0, 'x', 'x')");
    db.exec("DELETE FROM _migrations WHERE name = '0006_inventory.sql'; DROP TABLE inventory_files; DROP TABLE inventory_items; DROP TABLE checklist;");
    migrate(db, MIGRATIONS_DIR);
    const rows = db.prepare("SELECT saison, texte FROM checklist WHERE home_id = 'o' ORDER BY saison, ord").all() as { saison: string; texte: string }[];
    expect(rows).toHaveLength(DEFAULT_CHECKLIST.length);
    expect(new Set(rows.map((r) => `${r.saison}:${r.texte}`))).toEqual(new Set(DEFAULT_CHECKLIST.map(([s, t]) => `${s}:${t}`)));
  });
});
