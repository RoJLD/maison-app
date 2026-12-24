// The AI entry's contract, the Claude artifact runtime's own (`claude.use("sample")`, runtime contract 0.2.105), as
// the kit's server channels answer it (ADR-027, brain wi-brain-hub-kit-ai): `sample(input, opts) -> {text,
// truncated, modelTierApplied}`, `sample.json(input, opts) -> value`, `opts.modelTier` (quick, default, complex),
// `opts.images`, every failure one `{code, message, text?}`. What the kit adds, and an artifact cannot: a JSON shape
// check (`opts.shape`), the per-user daily cap and the usage guard (handler.ts).
// No Node import here: a Workers bundle takes this file.

export type ModelTier = "quick" | "default" | "complex";
export const MODEL_TIERS: readonly ModelTier[] = ["quick", "default", "complex"];

/** One turn of a conversation the page keeps; the list starts and ends on a user turn. */
export interface SampleMessage {
  role: "user" | "assistant";
  content: string;
}
export type SampleInput = string | SampleMessage[];

/** An image as the wire carries it: its media type and its bytes in base64. */
export interface WireImage {
  mediaType: string;
  data: string;
}

/** The artifact runtime's error codes; the kit's channels use a subset. */
export type SampleErrorCode =
  | "invalid_request"
  | "prompt_too_large"
  | "images_unavailable"
  | "tools_unavailable"
  | "image_rejected"
  | "cancelled"
  | "not_granted"
  | "sampling_disabled"
  | "rate_limited"
  | "refused"
  | "empty_completion"
  | "invalid_json"
  | "upstream_error";

/** The one failure shape, thrown by the server side and sent as the body of an error answer. */
export class AiError extends Error {
  readonly code: SampleErrorCode;
  readonly text?: string;
  readonly reason?: string;
  constructor(code: SampleErrorCode, message: string, extra: { text?: string; reason?: string } = {}) {
    super(message);
    this.code = code;
    if (extra.text !== undefined) this.text = extra.text;
    if (extra.reason !== undefined) this.reason = extra.reason;
  }
  toJSON(): { code: SampleErrorCode; message: string; text?: string; reason?: string } {
    return { code: this.code, message: this.message, ...(this.text !== undefined ? { text: this.text } : {}), ...(this.reason !== undefined ? { reason: this.reason } : {}) };
  }
}

/** The HTTP status an error answers with. */
export function statusOf(code: SampleErrorCode): number {
  switch (code) {
    case "rate_limited":
      return 429;
    case "not_granted":
      return 403;
    case "sampling_disabled":
      return 503;
    case "upstream_error":
      return 502;
    case "refused":
    case "empty_completion":
    case "invalid_json":
      return 422;
    default:
      return 400;
  }
}

/** At most 256 KiB of text, the artifact's own limit. */
export const MAX_PROMPT_BYTES = 262144;

/** The input as a list of turns, checked as the artifact checks it. */
export function toMessages(input: unknown): SampleMessage[] {
  if (typeof input === "string") {
    if (!input.trim()) throw new AiError("invalid_request", "input: an empty prompt");
    return [{ role: "user", content: input }];
  }
  if (!Array.isArray(input) || input.length === 0) throw new AiError("invalid_request", "input: a prompt string or a list of turns");
  const turns: SampleMessage[] = [];
  for (const [i, t] of input.entries()) {
    const role = (t as { role?: unknown } | null)?.role;
    const content = (t as { content?: unknown } | null)?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) {
      throw new AiError("invalid_request", `input[${i}]: a turn is {role: "user" | "assistant", content: a non-empty string}`);
    }
    turns.push({ role, content });
  }
  if (turns[0]?.role !== "user" || turns[turns.length - 1]?.role !== "user") throw new AiError("invalid_request", "input: the turns start and end on a user turn");
  const bytes = turns.reduce((n, t) => n + new TextEncoder().encode(t.content).length, 0);
  if (bytes > MAX_PROMPT_BYTES) throw new AiError("prompt_too_large", `input: ${bytes} bytes, more than ${MAX_PROMPT_BYTES}`);
  return turns;
}

/** Consecutive turns of one role read as one (the artifact's rule), as the Messages API wants them. */
export function mergeTurns(turns: readonly SampleMessage[]): SampleMessage[] {
  const out: SampleMessage[] = [];
  for (const t of turns) {
    const last = out[out.length - 1];
    if (last && last.role === t.role) last.content += "\n\n" + t.content;
    else out.push({ ...t });
  }
  return out;
}

/** What a json call adds to the last user turn: the reply is machine-parsed. */
export const JSON_INSTRUCTION = "\n\nReply with only the JSON value asked for: no other text, no Markdown fence.";

/**
 * The reply read as one JSON value, as the artifact reads it: the whole reply; else the body of one Markdown code
 * fence; else the text from the first `{` or `[` to the last `}` or `]`. Undefined when none parses.
 */
export function parseJsonReply(text: string): unknown {
  const tries: string[] = [text.trim()];
  const fences = [...text.matchAll(/```[A-Za-z0-9_-]*\s*\n([\s\S]*?)```/g)];
  if (fences.length === 1 && fences[0]?.[1] !== undefined) tries.push(fences[0][1].trim());
  const first = text.search(/[[{]/);
  const last = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (first >= 0 && last > first) tries.push(text.slice(first, last + 1));
  for (const t of tries) {
    try {
      return JSON.parse(t) as unknown;
    } catch {
      /* the next reading */
    }
  }
  return undefined;
}

/**
 * The shape a JSON answer must have: a small subset of JSON Schema, enough to say what a page relies on.
 *   { type: "object", properties: { name: { type: "string" } }, required: ["name"] }
 *   { type: "array", items: { type: "number" }, minItems: 1, maxItems: 3 }
 *   { enum: ["low", "medium", "high"] }
 */
export interface Shape {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";
  properties?: Record<string, Shape>;
  required?: string[];
  items?: Shape;
  minItems?: number;
  maxItems?: number;
  enum?: unknown[];
}

const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** Null when the value has the shape, else where and why it does not (`$.candidates[2].name: a string`). */
export function checkShape(value: unknown, shape: Shape, path = "$"): string | null {
  if (shape.enum && !shape.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return `${path}: one of ${JSON.stringify(shape.enum)}`;
  if (shape.type) {
    const t = typeOf(value);
    const ok = shape.type === "integer" ? Number.isInteger(value) : shape.type === t;
    if (!ok) return `${path}: ${shape.type === "integer" || shape.type === "array" || shape.type === "object" ? "an" : "a"} ${shape.type}`;
  }
  if (Array.isArray(value)) {
    if (shape.minItems !== undefined && value.length < shape.minItems) return `${path}: at least ${shape.minItems} items`;
    if (shape.maxItems !== undefined && value.length > shape.maxItems) return `${path}: at most ${shape.maxItems} items`;
    if (shape.items) {
      for (const [i, v] of value.entries()) {
        const e = checkShape(v, shape.items, `${path}[${i}]`);
        if (e) return e;
      }
    }
  } else if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    for (const k of shape.required ?? []) if (!(k in o)) return `${path}.${k}: required`;
    for (const [k, s] of Object.entries(shape.properties ?? {})) {
      if (!(k in o)) continue;
      const e = checkShape(o[k], s, `${path}.${k}`);
      if (e) return e;
    }
  }
  return null;
}
