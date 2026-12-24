// The photo plan's routes (SPEC §5.4h): whether Claude is on (GET /api/ai) and the reading of one image
// (POST /api/photo-plan). Mounted by createApp after its sign-in check. Off without the host's key: a 503 with why.
// Nothing is kept: the image goes to Claude and is forgotten, the proposal goes back to the page, which previews it
// and saves it through the scan's import (POST /api/scan/import) only once the person confirms.
import type { Context, Hono } from "hono";
import { imageBlock, type Ai } from "../claude/claude.ts";
import { parsePhotoPlan, photoPlanRequest } from "../claude/photo-plan.ts";
import { ScanError } from "../core/scan.js";
import { sniffImage } from "../store/blobs.ts";
import type { Household, Store } from "../store/store.ts";
import { InputError, MAX_PHOTO_BYTES } from "./input.ts";

/** The header the page sends once its user agreed to send this image to Claude; without it nothing leaves the hub. */
export const CONSENT_HEADER = "x-maison-consent";
export const CONSENT_VALUE = "claude";

type Env = { Variables: { userId: string; household: Household } };

/**
 * The day's calls per household, in memory: a restart gives the day's cap again, which bounds a day's spend at a few
 * caps on a hub restarted by hand (ADR « a plan read from a photo by Claude »).
 */
export class DailyCap {
  private day = "";
  private readonly used = new Map<string, number>();
  constructor(readonly cap: number) {}
  /** Takes one call for the household; false once its day's cap is reached. */
  take(householdId: string, today: string): boolean {
    if (today !== this.day) { this.day = today; this.used.clear(); }
    const n = this.used.get(householdId) ?? 0;
    if (n >= this.cap) return false;
    this.used.set(householdId, n + 1);
    return true;
  }
  count(householdId: string, today: string): number {
    return today === this.day ? (this.used.get(householdId) ?? 0) : 0;
  }
}

export function mountPhotoPlan(app: Hono<Env>, store: Store, ai: Ai): void {
  const caps = new DailyCap(ai.cap);
  const today = (c: Context<Env>) => store.today(c.get("household"));

  /** Whether the photo plan is on, why not, the model, and the household's calls today against the cap. */
  app.get("/api/ai", (c) =>
    c.json({ enabled: ai.ask !== null, why: ai.why, model: ai.model, cap: ai.cap, used: caps.count(c.get("household").id, today(c)) }),
  );

  /** One image (the request's body, resized by the page): Claude's proposal as a ScanPlan, saved nowhere. */
  app.post("/api/photo-plan", async (c) => {
    if (!ai.ask) return c.json({ error: `the photo plan is off on this server: ${ai.why}` }, 503);
    if (c.req.header(CONSENT_HEADER) !== CONSENT_VALUE) {
      throw new InputError(CONSENT_HEADER, `the page sends an image to Claude only after its user agreed (${CONSENT_HEADER}: ${CONSENT_VALUE})`);
    }
    const len = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(len) && len > MAX_PHOTO_BYTES) throw new InputError("body", `the image must weigh ${MAX_PHOTO_BYTES / 1e6} MB at most`);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) throw new InputError("body", `the image must weigh 1 byte to ${MAX_PHOTO_BYTES / 1e6} MB`);
    const mime = sniffImage(bytes);
    if (!mime) throw new InputError("body", "the image must be a JPEG, PNG or WebP");
    if (!caps.take(c.get("household").id, today(c))) return c.json({ error: `the day's ${ai.cap} plan readings are used: try again tomorrow` }, 429);
    let answer;
    try {
      answer = await ai.ask(photoPlanRequest(ai.model, imageBlock(bytes, mime)));
    } catch (e) {
      // the key's value is never in the message the SDK raises; the image is not logged
      console.warn("maison: Claude call failed:", e instanceof Error ? e.message : String(e));
      return c.json({ error: "Claude did not answer: try again later" }, 502);
    }
    if (answer.refused) return c.json({ error: "Claude declined this image: draw the plan by hand" }, 502);
    try {
      return c.json({ scan: parsePhotoPlan(answer.text) });
    } catch (e) {
      if (e instanceof ScanError) return c.json({ error: e.message }, 422);
      throw e;
    }
  });
}
