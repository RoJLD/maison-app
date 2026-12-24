// A runner answers one sample: the Claude API with the host's key (api.ts, any host), or the Claude CLI on the owner's
// PC (node.ts, `claude -p`). The handler checks the request, the cap and the guard first (handler.ts).
// No Node import here.
import { AiError, mergeTurns, MODEL_TIERS, type ModelTier, type SampleMessage, type WireImage } from "./contract.ts";

/** What a page may send as images, when a runner takes them. */
export interface ImageLimits {
  maxCount: number;
  maxInputBytes: number;
  mediaTypes: string[];
}

export interface RunnerRequest {
  /** The turns, checked: they start and end on a user turn; a json call has its instruction appended. */
  messages: SampleMessage[];
  modelTier: ModelTier;
  /** A model the page named; a runner that cannot honour it answers on modelTier. */
  model?: string;
  effort?: "low" | "medium" | "high";
  images: WireImage[];
}

export interface RunnerAnswer {
  text: string;
  truncated: boolean;
  modelTierApplied: ModelTier;
  modelApplied?: string;
}

export interface AiRunner {
  /** Shown in the page's channel list: `api`, `claude-cli`. */
  readonly name: string;
  /** Present only when the runner can look at images. */
  readonly images?: ImageLimits;
  run(request: RunnerRequest, signal?: AbortSignal): Promise<RunnerAnswer>;
}

/** The model of each tier: the latest Claude models (a setting of the app overrides them). */
export const DEFAULT_MODELS: Readonly<Record<ModelTier, string>> = {
  quick: "claude-haiku-5-5",
  default: "claude-sonnet-5-5",
  complex: "claude-opus-5-5",
};

export interface ApiRunnerOptions {
  /** The host's key (ANTHROPIC_API_KEY from its secrets), read by the app at start, never stored nor logged here. */
  apiKey: string;
  /** The model of each tier, from the app's settings; the defaults otherwise. */
  models?: Partial<Record<ModelTier, string>>;
  /** Models a page may name (opts.model); none by default: the tiers decide. */
  allowModels?: readonly string[];
  /** The answer's length limit, in tokens. */
  maxTokens?: number;
  /** For the tests; the global fetch otherwise. */
  fetch?: typeof fetch;
  baseUrl?: string;
}

export const API_IMAGES: ImageLimits = { maxCount: 4, maxInputBytes: 5 * 1024 * 1024, mediaTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"] };

interface ApiReply {
  content?: { type: string; text?: string }[];
  stop_reason?: string;
  error?: { type?: string; message?: string };
}

/** The Claude API (Messages), with the host's key: a hosted profile's runner. */
export function apiRunner(options: ApiRunnerOptions): AiRunner {
  if (!options.apiKey) throw new Error("apiRunner: no key (the host's ANTHROPIC_API_KEY): leave the runner out instead");
  const models = { ...DEFAULT_MODELS, ...options.models };
  const doFetch = options.fetch ?? fetch;
  const url = `${options.baseUrl ?? "https://api.anthropic.com"}/v1/messages`;
  return {
    name: "api",
    images: API_IMAGES,
    async run(req, signal) {
      const named = req.model && options.allowModels?.includes(req.model) ? req.model : undefined;
      const model = named ?? models[req.modelTier];
      const turns = mergeTurns(req.messages);
      const messages = turns.map((t, i) => ({
        role: t.role,
        content: [
          ...(i === turns.length - 1 ? req.images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.mediaType, data: im.data } })) : []),
          { type: "text", text: t.content },
        ],
      }));
      let res: Response;
      try {
        res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": options.apiKey, "anthropic-version": "2023-06-01" },
          // The effort the call names goes in output_config (GA); none: the model's default.
          body: JSON.stringify({ model, max_tokens: options.maxTokens ?? 4096, messages, ...(req.effort ? { output_config: { effort: req.effort } } : {}) }),
          ...(signal ? { signal } : {}),
        });
      } catch (e) {
        if (signal?.aborted) throw new AiError("cancelled", "the call was cancelled");
        throw new AiError("upstream_error", `the Claude API did not answer: ${(e as Error).message}`);
      }
      const body = (await res.json().catch(() => ({}))) as ApiReply;
      if (!res.ok) {
        const why = body.error?.message ?? `HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) throw new AiError("sampling_disabled", `the Claude API refused the host's key: ${why}`);
        if (res.status === 429) throw new AiError("rate_limited", `the Claude API's limit: ${why}`);
        if (res.status === 400 || res.status === 413) throw new AiError("invalid_request", `the Claude API refused the request: ${why}`);
        throw new AiError("upstream_error", `the Claude API failed: ${why}`);
      }
      const text = (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
      if (body.stop_reason === "refusal") throw new AiError("refused", "Claude declined this input");
      if (!text.trim()) throw new AiError("empty_completion", "Claude produced no text");
      return { text, truncated: body.stop_reason === "max_tokens", modelTierApplied: req.modelTier, ...(named ? { modelApplied: named } : {}) };
    },
  };
}

/** Whether a value is a model tier. */
export const isTier = (v: unknown): v is ModelTier => MODEL_TIERS.includes(v as ModelTier);
