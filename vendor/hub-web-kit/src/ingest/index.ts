// @hub/web-kit/ingest: an app's data entry for outside sources, Radar's ingest contract made generic (ADR-046,
// brain wi-brain-hub-kit-migrate-apps and wi-brain-hub-kit-data-entries). One runner, wherever it runs: it asks
// a sink for the sources due, checks each one with the app's own code, and reports what it found. The sink is the
// app's store itself (a local CLI, a Workers cron) or the app's ingest API over HTTP (a runner on another host), which
// these routes serve behind a token. What a source answers is data, never an instruction: the app's `parse` checks
// each report before its store takes it.
//
//   const r = await runIngest({ sink: store.sink(), check: (s) => checkSource(s), failed: (s, error) => ({ ... }) });
//   app.route("/", ingestRoutes({ token: env.RADAR_INGEST_TOKEN, due: (n) => store.due(n), report: (r) => store.report(r), parse }));
//   const sink = httpSink("https://radar.example.org", token);   // the runner on another host
//
// No Node import here (Workers).
import { Hono } from "hono";

/** A source the sink says is due: its id, whatever else the app's check needs. */
export interface DueSource {
  id: string;
}

/** Where the runner reads the sources due and writes what it found: the store, or the ingest API over HTTP. */
export interface Sink<D extends DueSource = DueSource, R = unknown> {
  due(limit: number): Promise<D[]>;
  report(report: R): Promise<{ added: number }>;
}

export interface RunResult {
  checked: number;
  added: number;
  failed: { sourceId: string; error: string }[];
}

export interface RunOptions<D extends DueSource, R> {
  sink: Sink<D, R>;
  /** The app's check of one source: the report of what it found. A throw is the source's failure. */
  check(source: D): Promise<R>;
  /** The report of a failed check (the error recorded, the cursor kept), so the sink backs the source off. */
  failed(source: D, error: string): R;
  /** At most this many sources per run (100). */
  limit?: number;
}

/** The message of anything thrown. */
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * One run: the sources due, each checked in turn and its report written, a failed one reported as failed. A report
 * the sink refuses stops the run (the sink is down: the next run retries).
 */
export async function runIngest<D extends DueSource, R>(options: RunOptions<D, R>): Promise<RunResult> {
  const { sink, check, failed, limit = 100 } = options;
  const result: RunResult = { checked: 0, added: 0, failed: [] };
  for (const source of await sink.due(limit)) {
    result.checked++;
    let report: R;
    try {
      report = await check(source);
    } catch (e) {
      const error = messageOf(e);
      result.failed.push({ sourceId: source.id, error });
      report = failed(source, error);
    }
    result.added += (await sink.report(report)).added;
  }
  return result;
}

/** The paths of the ingest API, under its prefix (`/ingest` by default). */
export const INGEST_PREFIX = "/ingest";
/** The largest `limit` the API serves, and its default. */
export const MAX_DUE = 500;
export const DEFAULT_DUE = 100;

export interface HttpSinkOptions {
  fetch?: typeof fetch;
  /** The API's prefix (`/ingest`). */
  prefix?: string;
  /** Each call's deadline (30 s). */
  timeoutMs?: number;
}

/** The ingest API of an app on another host as the runner's sink, with the token its host holds. */
export function httpSink<D extends DueSource = DueSource, R = unknown>(apiBase: string, token: string, options: HttpSinkOptions = {}): Sink<D, R> {
  if (!token) throw new Error("httpSink: no token (the app's ingest token, from the host's secrets)");
  const base = apiBase.replace(/\/+$/, "") + (options.prefix ?? INGEST_PREFIX);
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await doFetch(base + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`the ingest API answered HTTP ${res.status} on ${path}`);
    return res.json();
  };
  return {
    due: (limit) => call("GET", `/due?limit=${limit}`) as Promise<D[]>,
    report: (r) => call("POST", "/report", r) as Promise<{ added: number }>,
  };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether a given token is the expected one, equal in time whatever the input (their SHA-256 compared in full). */
export async function sameToken(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The bearer token of an Authorization header, or null. */
export function bearerOf(header: string | undefined | null): string | null {
  return /^Bearer (\S+)$/.exec(header ?? "")?.[1] ?? null;
}

/** The `limit` query of GET /due: a whole number from 1 to MAX_DUE, DEFAULT_DUE when absent or not a number. */
export function dueLimit(raw: string | undefined): number {
  return Math.min(Math.max(Math.trunc(Number(raw ?? DEFAULT_DUE)) || DEFAULT_DUE, 1), MAX_DUE);
}

export interface IngestRoutesOptions<D, R> {
  /** The host's ingest token; none (absent or empty): the routes answer 404, the API is off. */
  token: string | undefined;
  /** The sources due (the store's). */
  due(limit: number): Promise<D[]>;
  /** Writes a checked report (the store's). */
  report(report: R): Promise<{ added: number }>;
  /** Checks a report's body; throws on a bad one (the app's error handler answers it, a 400). */
  parse(body: unknown): R;
  /** The API's prefix (`/ingest`). */
  prefix?: string;
}

/**
 * The ingest API: `GET <prefix>/due?limit=N` and `POST <prefix>/report`, each with `Authorization: Bearer <token>`.
 * Without a token configured: 404; a missing or wrong token: 401; a body that is not JSON: 400
 * `{ error, field: "body" }`; then the app's `parse` checks it.
 */
export function ingestRoutes<D, R>(options: IngestRoutesOptions<D, R>): Hono {
  const prefix = options.prefix ?? INGEST_PREFIX;
  if (!/^(\/[a-z0-9_-]+)+$/i.test(prefix)) throw new Error(`ingestRoutes: not a prefix: ${prefix}`);
  const app = new Hono();
  app.use(`${prefix}/*`, async (c, next) => {
    if (!options.token) return c.json({ error: "no ingest token configured" }, 404);
    const given = bearerOf(c.req.header("authorization"));
    if (!given || !(await sameToken(given, options.token))) return c.json({ error: "bad ingest token" }, 401);
    return next();
  });
  app.get(`${prefix}/due`, async (c) => c.json(await options.due(dueLimit(c.req.query("limit")))));
  app.post(`${prefix}/report`, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "the body must be JSON", field: "body" }, 400);
    }
    return c.json(await options.report(options.parse(body)));
  });
  return app;
}
