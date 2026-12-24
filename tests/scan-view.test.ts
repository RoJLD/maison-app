import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseScan } from "../src/core/scan.js";
import { planSvg, scanAsPlan, scannedBox, scanPreviewHtml } from "../web/view.js";
import { createApi } from "../web/api.js";

const read = (...p: string[]) => readFileSync(join(import.meta.dirname, "..", ...p), "utf8");
const scan = parseScan(read("fixtures", "scan", "roomplan-room.json"));
const o = { home: { latitude: 48.85, nord: 0 }, month: 12, today: "2026-12-08" };

describe("a scan's preview (SPEC 5.4g)", () => {
  it("draws the scan as a plan: its room, window, door and furniture", () => {
    const p = scanAsPlan(scan);
    expect(p.rooms).toEqual([expect.objectContaining({ id: "scan-0", nom: "Chambre", x: 0, y: 0, w: 4, h: 3 })]);
    expect(p.windows[0]).toMatchObject({ roomId: "scan-0", largeur: 1.2 });
    expect(p.doors[0]).toMatchObject({ kind: "porte", largeur: 0.9 });
    const svg = planSvg(p, { ...o, light: {} }).svg;
    expect(svg).toContain('class="meuble"');
    expect(svg).toContain("rotate(90)");
    expect(svg).toContain(">Lit</text>");
    expect(svg).toContain('class="porte"');
  });

  it("sums the scan up and offers to replace the rooms only while the plan is not started", () => {
    const open = scanPreviewHtml({ scan, name: "chambre.json", remplacer: true }, o);
    expect(open).toContain("Scan « chambre.json »</b> (RoomPlan) : 1 pièce, 12 m², 1 fenêtre, 1 porte, 2 meubles.");
    expect(open).toContain('data-a="scanAdd"');
    expect(open).toContain('data-a="scanReplace"');
    const started = scanPreviewHtml({ scan: { ...scan, warnings: ["Pièce 2 : <aucun>"] }, name: "x", remplacer: false }, o);
    expect(started).not.toContain('data-a="scanReplace"');
    expect(started).toContain("Pièce 2 : &lt;aucun&gt;");
  });

  it("lists a room's doors and furniture with their sizes", () => {
    const html = scannedBox({ rooms: [], doors: [{ id: "d", roomId: "r", kind: "ouverture", largeur: 1 }], furniture: [{ id: "f", roomId: "r", nom: "Canapé", w: 2.1, d: 0.9, h: 0.8 }] }, "r");
    expect(html).toContain("Ouverture, 1 m");
    expect(html).toContain("Canapé, 2,1 × 0,9 m, 0,8 m de haut");
    expect(html).toContain('data-a="delFurniture" data-id="f"');
    expect(scannedBox({ rooms: [] }, "r")).toBe("");
  });
});

describe("the page's scan import", () => {
  it("chooses a file, never the camera, and keeps the core module offline", () => {
    const page = read("web", "index.html");
    expect(page).toContain('id="scanFile" accept=".json,.dxf');
    expect(page.split('id="scanFile"')[1]!.split(">")[0]).not.toContain("capture");
    expect(read("web", "sw.js")).toContain("'/core/scan.js'");
  });

  it("sends the import and the removals to their routes", async () => {
    const seen: [string, string][] = [];
    const api = createApi({
      storage: { getItem: () => null, setItem: () => {} },
      fetch: (async (url: string, init: RequestInit) => { seen.push([init.method!, url]); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch,
    });
    await api.scanInfo();
    await api.scanImport({ mode: "ajouter", scan });
    await api.removeFurniture("f/1");
    await api.removeDoor("d");
    expect(seen).toEqual([["GET", "/api/scan"], ["POST", "/api/scan/import"], ["DELETE", "/api/furniture/f%2F1"], ["DELETE", "/api/doors/d"]]);
  });
});
