// Maison and the Claude API (SPEC §3.18, ADR « a plan read from a photo by Claude »): the server alone calls it, with
// the host's key (ANTHROPIC_API_KEY, a secret its owner adds himself; never on the page nor in the repo). Without the
// key the photo plan is off, and the page says why. The app depends on `AskClaude`, so the tests give it a fake and
// spend nothing. Taken from Plantes' src/claude/claude.ts.
import Anthropic from "@anthropic-ai/sdk";

/** The default model: the current Opus. MAISON_PLAN_MODEL overrides it. */
export const DEFAULT_MODEL = "claude-opus-5-5";
/** How many plans a household may have read a day, unless MAISON_AI_DAILY_CAP says otherwise. */
export const DEFAULT_DAILY_CAP = 10;
/** Why the feature is off when the host has no key. */
export const NO_KEY = "ANTHROPIC_API_KEY is not set on this server";

export type Effort = "low" | "medium" | "high";

export interface ClaudeRequest {
  model: string;
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  /** A JSON schema the answer follows (structured outputs). */
  schema: Record<string, unknown>;
  effort: Effort;
  maxTokens: number;
}

/** What came back: its text, or a refusal (the model declined, fallbacks included). */
export type ClaudeAnswer = { refused: false; text: string } | { refused: true; text: "" };

export type AskClaude = (r: ClaudeRequest) => Promise<ClaudeAnswer>;

/** The Claude feature as the API sees it: the caller (null: off, with `why`), the model, the daily cap. */
export interface Ai {
  ask: AskClaude | null;
  why: string;
  model: string;
  cap: number;
}

/** The official SDK's client behind `AskClaude`: a refusal falls back server-side to the model the API picks. */
export function sdkClaude(apiKey: string, { timeoutMs = 120_000 }: { timeoutMs?: number } = {}): AskClaude {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: timeoutMs });
  return async (r) => {
    const res = await client.beta.messages.create({
      model: r.model,
      max_tokens: r.maxTokens,
      system: r.system,
      messages: r.messages,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: r.effort, format: { type: "json_schema" as const, schema: r.schema } },
    });
    if (res.stop_reason === "refusal") return { refused: true, text: "" };
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return { refused: false, text };
  };
}

const MODEL = /^[a-z0-9][a-z0-9.@:_-]{2,80}$/i;

/**
 * The Claude feature from the environment: on with ANTHROPIC_API_KEY (its value goes to the SDK only, never logged),
 * its model (MAISON_PLAN_MODEL, the current Opus by default) and the daily cap per household (MAISON_AI_DAILY_CAP,
 * 10; 0 turns the feature off). `ask` replaces the SDK (the tests).
 */
export function aiFrom(env: Record<string, string | undefined>, ask?: AskClaude): Ai {
  const m = env.MAISON_PLAN_MODEL;
  if (m !== undefined && m !== "" && !MODEL.test(m)) throw new Error(`maison: MAISON_PLAN_MODEL must be a model id such as ${DEFAULT_MODEL}, not ${m}`);
  const model = m || DEFAULT_MODEL;
  const capRaw = env.MAISON_AI_DAILY_CAP;
  const cap = capRaw === undefined || capRaw === "" ? DEFAULT_DAILY_CAP : Number(capRaw);
  if (!Number.isInteger(cap) || cap < 0 || cap > 1000) throw new Error(`maison: MAISON_AI_DAILY_CAP must be 0 to 1000, not ${capRaw}`);
  if (cap === 0) return { ask: null, why: "MAISON_AI_DAILY_CAP is 0 on this server", model, cap };
  if (ask) return { ask, why: "", model, cap };
  const key = env.ANTHROPIC_API_KEY;
  if (!key) return { ask: null, why: NO_KEY, model, cap };
  return { ask: sdkClaude(key), why: "", model, cap };
}

/** The Claude feature off, for an app without it (the tests of the rest). */
export const aiOff = (why = NO_KEY): Ai => ({ ask: null, why, model: DEFAULT_MODEL, cap: DEFAULT_DAILY_CAP });

/** A JPEG, PNG or WebP as an image block for the Messages API. */
export function imageBlock(bytes: Uint8Array, mime: "image/jpeg" | "image/png" | "image/webp"): Anthropic.Beta.BetaImageBlockParam {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { type: "image", source: { type: "base64", media_type: mime, data: btoa(bin) } };
}
