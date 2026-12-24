// The plan read from a photo by Claude (SPEC §3.18, wi-maison-photo-plan): the answer's checks, the routes with a fake
// Claude (nothing is spent, nothing leaves), the consent, the day's cap, the page's consent box and preview.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { aiFrom, aiOff, DEFAULT_MODEL, NO_KEY, type Ai, type AskClaude, type ClaudeRequest } from "../src/claude/claude.ts";
import { MAX_WALL_GAP, parsePhotoPlan, PHOTO_PLAN_SCHEMA, photoPlanRequest } from "../src/claude/photo-plan.ts";
import { CONSENT_HEADER, CONSENT_VALUE, DailyCap } from "../src/api/photo-plan.ts";
import { ScanError } from "../src/core/scan.js";
import type { Plan } from "../src/core/types.js";
import { aiOffText, photoConsentHtml, scanPreviewHtml } from "../web/view.js";
import { createApi } from "../web/api.js";
import { ALICE, BOB, JPEG, testApp } from "./app-helpers.ts";

/** A living room and a kitchen side by side, drawn 1 m from the image's corner, with a window, a door and a stray opening. */
const ANSWER = {
  pieces: [
    { nom: "Séjour", usage: "salon", points: [{ x: 1, y: 1 }, { x: 6, y: 1 }, { x: 6, y: 5 }, { x: 1, y: 5 }] },
    { nom: "Cuisine", usage: "cuisine", points: [{ x: 6, y: 1 }, { x: 9, y: 1 }, { x: 9, y: 5 }, { x: 6, y: 5 }] },
    { nom: "Placard", usage: "autre", points: [{ x: 0, y: 0 }, { x: 0.5, y: 0 }] },
  ],
  fenetres: [{ x: 3.5, y: 1, largeur: 1.4 }, { x: 40, y: 40, largeur: 1 }],
  portes: [{ x: 7.5, y: 5, largeur: 0.9, type: "porte" }, { x: 6, y: 3, largeur: 1.2, type: "ouverture" }],
  echelle: "cotes",
  remarques: ["La cote de la cuisine est à moitié coupée."],
};

/** A fake Claude: answers `text` (or throws, or refuses) and keeps the requests it was given. */
function fakeClaude(text: string | Error | "refuse" = JSON.stringify(ANSWER)) {
  const seen: ClaudeRequest[] = [];
  const ask: AskClaude = async (r) => {
    seen.push(r);
    if (text instanceof Error) throw text;
    return text === "refuse" ? { refused: true, text: "" } : { refused: false, text };
  };
  return { ask, seen };
}

const on = (ask: AskClaude, cap = 10): Ai => ({ ask, why: "", model: DEFAULT_MODEL, cap });

describe("the feature's settings (SPEC 3.18)", () => {
  it("is off without the host's key, and says why", () => {
    expect(aiFrom({})).toEqual({ ask: null, why: NO_KEY, model: DEFAULT_MODEL, cap: 10 });
    expect(aiFrom({ MAISON_AI_DAILY_CAP: "0", ANTHROPIC_API_KEY: "k" })).toMatchObject({ ask: null, why: "MAISON_AI_DAILY_CAP is 0 on this server" });
  });

  it("takes its model and its daily cap from the environment, and refuses a wrong one", () => {
    const { ask } = fakeClaude();
    expect(aiFrom({ MAISON_PLAN_MODEL: "claude-sonnet-5-5", MAISON_AI_DAILY_CAP: "3" }, ask)).toMatchObject({ model: "claude-sonnet-5-5", cap: 3, why: "" });
    expect(aiFrom({ ANTHROPIC_API_KEY: "k" }).ask).toBeTypeOf("function");
    expect(() => aiFrom({ MAISON_PLAN_MODEL: "not a model!" })).toThrow(/MAISON_PLAN_MODEL/);
    expect(() => aiFrom({ MAISON_AI_DAILY_CAP: "-1" })).toThrow(/MAISON_AI_DAILY_CAP/);
    expect(aiOff()).toMatchObject({ ask: null, why: NO_KEY });
  });

  it("asks for the image with its prompt and schema, at medium effort", () => {
    const r = photoPlanRequest("m", { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AA==" } });
    expect(r).toMatchObject({ model: "m", effort: "medium", schema: PHOTO_PLAN_SCHEMA });
    const content = r.messages[0]!.content as { type: string }[];
    expect(content.map((b) => b.type)).toEqual(["image", "text"]);
    expect(PHOTO_PLAN_SCHEMA.required).toEqual(["pieces", "fenetres", "portes", "echelle", "remarques"]);
  });
});

describe("Claude's answer as a plan to preview", () => {
  it("cleans the rooms as a scan's, puts the openings on their walls and moves the plan to 0, 0", () => {
    const s = parsePhotoPlan(JSON.stringify(ANSWER));
    expect(s.source).toBe("photo");
    expect(s.rooms).toEqual([
      { nom: "Séjour", usage: "salon", forme: [[0, 0], [5, 0], [5, 4], [0, 4]], surface: 20 },
      { nom: "Cuisine", usage: "cuisine", forme: [[5, 0], [8, 0], [8, 4], [5, 4]], surface: 12 },
    ]);
    expect(s.windows).toEqual([{ room: 0, arete: 0, pos: 0.5, largeur: 1.4 }]);
    expect(s.doors).toEqual([expect.objectContaining({ room: 1, arete: 2, largeur: 0.9, kind: "porte" }), expect.objectContaining({ largeur: 1.2, kind: "ouverture" })]);
    expect(s.furniture).toEqual([]);
    expect(s.warnings).toEqual([
      "Claude : La cote de la cuisine est à moitié coupée.",
      "Pièce « Placard » : contour inutilisable, laissée de côté.",
      "1 ouverture loin de tout mur, laissée de côté.",
    ]);
    expect(MAX_WALL_GAP).toBe(1);
  });

  it("says when the scale was estimated, reads a wrapped answer and falls back on a known use", () => {
    const wrapped = "```json\n" + JSON.stringify({ ...ANSWER, echelle: "estimee", remarques: [], pieces: [{ ...ANSWER.pieces[0], nom: "", usage: "grenier" }] }) + "\n```";
    const s = parsePhotoPlan(wrapped);
    expect(s.warnings[0]).toMatch(/^Échelle estimée/);
    expect(s.rooms[0]).toMatchObject({ nom: "Pièce", usage: "autre" });
  });

  it("refuses an answer with no usable room, with Claude's reason", () => {
    expect(() => parsePhotoPlan(JSON.stringify({ pieces: [], fenetres: [], portes: [], echelle: "estimee", remarques: ["Ce n'est pas un plan."] }))).toThrow(
      new ScanError("Claude n’a trouvé aucune pièce utilisable sur cette image (Ce n'est pas un plan.)."),
    );
    expect(() => parsePhotoPlan("pas du JSON")).toThrow(ScanError);
    expect(() => parsePhotoPlan(JSON.stringify({ pieces: [{ nom: "x", usage: "salon", points: [{ x: 1e6, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }] }] }))).toThrow(ScanError);
  });
});

describe("the photo plan's routes (SPEC 5.4h)", () => {
  const send = (app: Awaited<ReturnType<typeof testApp>>["app"], bytes: Uint8Array = JPEG, consent: string | null = CONSENT_VALUE, user = ALICE) =>
    app.request("/api/photo-plan", {
      method: "POST",
      headers: { "x-test-user": user, "content-type": "image/jpeg", ...(consent !== null && { [CONSENT_HEADER]: consent }) },
      body: bytes as unknown as BodyInit,
    });

  it("is off without the key: GET /api/ai says why, the reading answers 503", async () => {
    const { app, json } = await testApp();
    expect((await json("GET", "/api/ai")).body).toEqual({ enabled: false, why: NO_KEY, model: DEFAULT_MODEL, cap: 10, used: 0 });
    const res = await send(app);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: `the photo plan is off on this server: ${NO_KEY}` });
  });

  it("sends nothing without the consent header or with a file that is not an image", async () => {
    const fake = fakeClaude();
    const { app } = await testApp({ ai: on(fake.ask) });
    const none = await send(app, JPEG, null);
    expect(none.status).toBe(400);
    expect(await none.json()).toMatchObject({ field: CONSENT_HEADER });
    expect((await send(app, JPEG, "yes")).status).toBe(400);
    const text = await send(app, new TextEncoder().encode("%PDF-1.7"));
    expect(await text.json()).toMatchObject({ field: "body", error: "the image must be a JPEG, PNG or WebP" });
    expect(fake.seen).toEqual([]);
  });

  it("sends the image to Claude once consented, answers its proposal, saved nowhere until imported", async () => {
    const fake = fakeClaude();
    const { app, json } = await testApp({ ai: on(fake.ask) });
    const res = await send(app);
    expect(res.status).toBe(200);
    const { scan } = (await res.json()) as { scan: ReturnType<typeof parsePhotoPlan> };
    expect(scan.rooms.map((r) => r.nom)).toEqual(["Séjour", "Cuisine"]);
    expect(fake.seen).toHaveLength(1);
    const img = (fake.seen[0]!.messages[0]!.content as { type: string; source?: { media_type: string; data: string } }[])[0]!;
    expect(img.source).toEqual({ type: "base64", media_type: "image/jpeg", data: Buffer.from(JPEG).toString("base64") });
    expect(fake.seen[0]!.model).toBe(DEFAULT_MODEL);
    // nothing saved yet; the scan's import saves the confirmed proposal
    expect((await json<Plan>("GET", "/api/plan")).body.rooms).toEqual([]);
    const plan = (await json<Plan>("POST", "/api/scan/import", ALICE, { mode: "remplacer", scan })).body;
    expect(plan.rooms.map((r) => r.nom)).toEqual(["Séjour", "Cuisine"]);
    expect(plan.windows).toHaveLength(1);
    expect(plan.doors).toHaveLength(2);
    expect((await json("GET", "/api/ai")).body).toMatchObject({ enabled: true, used: 1 });
  });

  it("keeps each household to its day's cap", async () => {
    const fake = fakeClaude();
    const { app, json } = await testApp({ ai: on(fake.ask, 1) });
    expect((await send(app)).status).toBe(200);
    const again = await send(app);
    expect(again.status).toBe(429);
    expect(await again.json()).toEqual({ error: "the day's 1 plan readings are used: try again tomorrow" });
    expect((await send(app, JPEG, CONSENT_VALUE, BOB)).status).toBe(200);
    expect((await json("GET", "/api/ai")).body).toMatchObject({ cap: 1, used: 1 });
    const cap = new DailyCap(1);
    expect([cap.take("h", "2026-12-07"), cap.take("h", "2026-12-07"), cap.take("h", "2026-12-08")]).toEqual([true, false, true]);
    expect(cap.count("h", "2026-12-07")).toBe(0);
  });

  it("answers 502 when Claude fails or declines, 422 when it finds no room", async () => {
    const down = await testApp({ ai: on(fakeClaude(new Error("overloaded")).ask) });
    expect((await send(down.app)).status).toBe(502);
    const refuses = await testApp({ ai: on(fakeClaude("refuse").ask) });
    const r = await send(refuses.app);
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: "Claude declined this image: draw the plan by hand" });
    const empty = await testApp({ ai: on(fakeClaude(JSON.stringify({ pieces: [], fenetres: [], portes: [], echelle: "estimee", remarques: [] })).ask) });
    const e = await send(empty.app);
    expect(e.status).toBe(422);
    expect(await e.json()).toEqual({ error: "Claude n’a trouvé aucune pièce utilisable sur cette image." });
  });
});

describe("the page's photo plan", () => {
  const read = (...p: string[]) => readFileSync(join(import.meta.dirname, "..", ...p), "utf8");
  const ai = { enabled: true, why: "", cap: 10, used: 2 };

  it("chooses an image file, never the camera", () => {
    const tag = read("web", "index.html").split('id="photoPlanFile"')[1]!.split(">")[0]!;
    expect(tag).toContain('accept="image/jpeg,image/png,image/webp"');
    expect(tag).not.toContain("capture");
  });

  it("asks for consent before anything leaves, and says why when the feature is off", () => {
    const html = photoConsentHtml({ name: "plan<1>.jpg", url: "blob:x", ai });
    expect(html).toContain("Plan depuis l’image « plan&lt;1&gt;.jpg »");
    expect(html).toContain('data-a="photoSend">J’accepte : envoyer à Claude</button>');
    expect(html).toContain("Seule cette image quitte le hub");
    expect(html).toContain("2 sur 10 aujourd’hui");
    expect(photoConsentHtml({ name: "p", url: "blob:x", ai, sending: true })).toContain("disabled>Claude lit le plan…");
    const off = photoConsentHtml({ name: "p", url: "blob:x", ai: { enabled: false, why: NO_KEY, cap: 10, used: 0 } });
    expect(off).not.toContain("photoSend");
    expect(off).toContain(`désactivée sur ce hub : ${aiOffText(NO_KEY).replace(/’/g, "’")}`);
    expect(aiOffText(NO_KEY)).toContain("ANTHROPIC_API_KEY n’est pas posée");
    expect(aiOffText("other")).toBe("other");
  });

  it("previews Claude's proposal as a scan, its image beside it", () => {
    const scan = parsePhotoPlan(JSON.stringify(ANSWER));
    const html = scanPreviewHtml({ scan, name: "agence.jpg", remplacer: true, image: "blob:y" }, { home: { latitude: 48.85, nord: 0 }, month: 12, today: "2026-12-08" });
    expect(html).toContain("Plan proposé par Claude pour « agence.jpg »</b> 2 pièces, 32 m², 1 fenêtre, 2 portes.");
    const started = scanPreviewHtml({ scan, name: "a", remplacer: false }, { home: { latitude: 48.85, nord: 0 }, month: 12, today: "2026-12-08" });
    expect(started).toContain("le plan proposé s’ajoute à côté");
    expect(started).not.toContain("scan-img");
    expect(html).toContain('<img class="scan-img" src="blob:y"');
    expect(html).toContain('data-a="scanAdd"');
  });

  it("sends the image with the consent header, and waits for Claude", async () => {
    const seen: RequestInit[] = [];
    const api = createApi({
      storage: { getItem: () => null, setItem: () => {} },
      fetch: (async (_url: string, init: RequestInit) => { seen.push(init); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch,
    });
    await api.ai();
    await api.photoPlan(new Blob([JPEG], { type: "image/jpeg" }));
    expect(seen[0]!.method).toBe("GET");
    expect(seen[1]!.headers).toEqual({ "content-type": "image/jpeg", [CONSENT_HEADER]: CONSENT_VALUE });
  });
});
