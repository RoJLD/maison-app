// The app server's AI entry (ADR-027): `GET /api/ai/sample` says what it offers (the page's `sample.limits()`),
// `POST /api/ai/sample` answers one sample, the artifact's contract. Before the runner: the request checked, the
// user named (`userOf`), the per-user daily cap, the usage guard; after it, for a json call, the reply parsed and its
// shape checked. The page reaches it through the kit's runtime adapter (devkit/runtime.js, `rt.use("sample")`).
//
//   const ai = createAi({ runner: apiRunner({ apiKey: env.ANTHROPIC_API_KEY }), cap: storeCap(db, 50), userOf });
//   app.all("/api/ai/sample", (c) => ai.fetch(c.req.raw));
//   // an app route of its own: Plantes' identify
//   const plant = await ai.json(prompt, { shape: IDENTIFY, images: [photo], modelTier: "default" }, user);
//
// No Node import here.
import { utcDay, type DailyCap } from "./cap.ts";
import {
  AiError,
  checkShape,
  JSON_INSTRUCTION,
  MAX_PROMPT_BYTES,
  MODEL_TIERS,
  parseJsonReply,
  statusOf,
  toMessages,
  type ModelTier,
  type SampleInput,
  type Shape,
  type WireImage,
} from "./contract.ts";
import { isTier, type AiRunner, type RunnerAnswer } from "./runner.ts";

/** Asked before each call: true lets it run, a string is why not (the brain's usage guard: the week's quota). */
export type UsageGuard = () => Promise<true | string>;

export interface AiOptions {
  /** Who answers; none: the entry says it is off (the page hides the feature or falls back to typing). */
  runner: AiRunner | null;
  /** The per-user daily cap; none: no cap (a single local user). */
  cap?: DailyCap;
  /** The usage guard; none: no guard. */
  guard?: UsageGuard;
  /** The user of a request (the app's session); null refuses it (`not_granted`). Default: one local user. */
  userOf?: (request: Request) => string | null | Promise<string | null>;
  /** The largest request body, images included, in bytes. */
  maxBodyBytes?: number;
  /** For the tests: the day of the cap. */
  now?: () => Date;
}

export interface SampleCallOptions {
  modelTier?: ModelTier;
  model?: string;
  effort?: "low" | "medium" | "high";
  images?: WireImage[];
  signal?: AbortSignal;
}

export interface Ai {
  /** The page's limits: the runner, the tiers, the prompt cap, the images when the runner takes them, the cap. */
  limits(): Record<string, unknown>;
  /** One sample for a user: the answer, or an AiError. */
  sample(input: SampleInput, options: SampleCallOptions, user: string): Promise<RunnerAnswer>;
  /** One sample read as JSON and checked against its shape: the value, or an AiError (`invalid_json` with the text). */
  json(input: SampleInput, options: SampleCallOptions & { shape?: Shape }, user: string): Promise<unknown>;
  /** The HTTP face: GET the limits, POST a sample. */
  fetch(request: Request): Promise<Response>;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

const fail = (e: unknown) => {
  const err = e instanceof AiError ? e : new AiError("upstream_error", (e as Error)?.message ?? String(e));
  return json(err.toJSON(), statusOf(err.code));
};

const EFFORTS = ["low", "medium", "high"];

export function createAi(options: AiOptions): Ai {
  const { runner, cap, guard } = options;
  const userOf = options.userOf ?? (() => "local");
  const maxBody = options.maxBodyBytes ?? 25 * 1024 * 1024;
  const now = options.now ?? (() => new Date());

  function checkImages(images: WireImage[]) {
    if (!images.length) return;
    const lim = runner?.images;
    if (!lim) throw new AiError("images_unavailable", "this server's runner does not take images");
    if (images.length > lim.maxCount) throw new AiError("image_rejected", `at most ${lim.maxCount} images per call`);
    for (const im of images) {
      if (!lim.mediaTypes.includes(im.mediaType)) throw new AiError("image_rejected", `an image of type ${im.mediaType}: ${lim.mediaTypes.join(", ")} only`);
      if (Math.floor((im.data.length * 3) / 4) > lim.maxInputBytes) throw new AiError("image_rejected", `an image over ${lim.maxInputBytes} bytes`);
    }
  }

  async function run(input: SampleInput, o: SampleCallOptions, user: string, asJson: boolean): Promise<RunnerAnswer> {
    if (!runner) throw new AiError("sampling_disabled", "no AI runner on this server (no key, no Claude CLI)");
    const messages = toMessages(input);
    const modelTier = o.modelTier ?? "default";
    if (!isTier(modelTier)) throw new AiError("invalid_request", `modelTier: one of ${MODEL_TIERS.join(", ")}`);
    if (o.effort !== undefined && !EFFORTS.includes(o.effort)) throw new AiError("invalid_request", "effort: low, medium or high");
    const images = o.images ?? [];
    checkImages(images);
    if (cap && !(await cap.take(user, utcDay(now())))) throw new AiError("rate_limited", `the daily cap: ${cap.limit} calls a day`, { reason: "daily_cap" });
    if (guard) {
      const g = await guard();
      if (g !== true) throw new AiError("rate_limited", `the usage guard refuses: ${g}`, { reason: "usage_guard" });
    }
    if (asJson) {
      const last = messages[messages.length - 1];
      if (last) last.content += JSON_INSTRUCTION;
    }
    return runner.run(
      { messages, modelTier, images, ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}) },
      o.signal,
    );
  }

  function readJson(answer: RunnerAnswer, shape: Shape | undefined): unknown {
    if (answer.truncated) throw new AiError("invalid_json", "the answer was cut short before its JSON was complete", { text: answer.text });
    const value = parseJsonReply(answer.text);
    if (value === undefined) throw new AiError("invalid_json", "the reply holds no JSON value", { text: answer.text });
    const bad = shape ? checkShape(value, shape) : null;
    if (bad) throw new AiError("invalid_json", `the JSON has not the shape asked: ${bad}`, { text: answer.text });
    return value;
  }

  const ai: Ai = {
    limits() {
      return {
        ok: !!runner,
        runner: runner?.name ?? null,
        maxPromptBytes: MAX_PROMPT_BYTES,
        modelTiers: [...MODEL_TIERS],
        ...(runner?.images ? { images: runner.images } : {}),
        cap: cap?.limit ?? null,
      };
    },
    sample: (input, o, user) => run(input, o, user, false),
    async json(input, o, user) {
      return readJson(await run(input, o, user, true), o.shape);
    },
    async fetch(request) {
      try {
        if (request.method === "GET") return json(ai.limits());
        if (request.method !== "POST") return json({ code: "invalid_request", message: "GET or POST" }, 405);
        if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return json({ code: "invalid_request", message: "a JSON body" }, 415);
        const user = await userOf(request);
        if (!user) throw new AiError("not_granted", "no user: sign in");
        const raw = await request.text();
        if (raw.length > maxBody) throw new AiError("prompt_too_large", `a body over ${maxBody} bytes`);
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          throw new AiError("invalid_request", "the body is not JSON");
        }
        if (!body || typeof body !== "object") throw new AiError("invalid_request", "the body is a JSON object");
        const images = Array.isArray(body.images) ? (body.images as WireImage[]).filter((im) => im && typeof im.mediaType === "string" && typeof im.data === "string") : [];
        if (Array.isArray(body.images) && images.length !== body.images.length) throw new AiError("invalid_request", "images: [{mediaType, data (base64)}]");
        const o: SampleCallOptions = {
          images,
          ...(typeof body.modelTier === "string" ? { modelTier: body.modelTier as ModelTier } : {}),
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          ...(typeof body.effort === "string" ? { effort: body.effort as "low" } : {}),
          signal: request.signal,
        };
        const input = body.input as SampleInput;
        if (body.verb === "json") {
          const answer = await run(input, o, user, true);
          const value = readJson(answer, body.shape as Shape | undefined);
          return json({ text: answer.text, truncated: false, modelTierApplied: answer.modelTierApplied, value });
        }
        if (body.verb !== undefined && body.verb !== "sample") throw new AiError("invalid_request", "verb: sample or json");
        return json(await run(input, o, user, false));
      } catch (e) {
        return fail(e);
      }
    },
  };
  return ai;
}
