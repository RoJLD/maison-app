// @hub/web-kit/dev/node: the app's backlog for the devkit's dev face (hub-apps ADR-032). One read-only route,
// GET /api/hub/dev, that runs the brain's own reads (`brain items --json`, `brain decision pending --json`) for the
// app's project and answers its open items, what waits on the owner and the app's docs. Node only: it spawns the brain,
// never through a shell, with fixed arguments. It answers a loopback Host only (127.0.0.1, localhost, [::1]) and
// never a cross-site request, so an app published behind a proxy (its own public host) keeps the backlog to the PC.
// Nothing here writes: no other method, no argument from the request reaches the brain.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { execFile, type Exec } from "../ai/node.ts";

/** The route's path. */
export const DEV_PATH = "/api/hub/dev";

/** A doc: a path in the app's folder (`docs/decisions.md`, `docs/`), or a link `{ title, url }` (https only). */
export type DevDoc = string | { title: string; url: string };

export interface DevOptions {
  /** The app's brain project (its manifest's dev.project): `brain --project <project>`. */
  project: string;
  /**
   * Where its items live when not in its own project's graph (the manifest's dev.items_prop, e.g. `module=A7`, or
   * words of dev.items_prefix): then the brain's default store is read with `--prop` or `--text`.
   */
  items?: { prop?: string; text?: string };
  /** The app's folder: its docs are looked up there. */
  root?: string;
  /** The docs listed; README, CHANGELOG and docs/ by default (those that exist). */
  docs?: readonly DevDoc[];
  /** The brain's command: `brain` on the PATH by default. */
  command?: string;
  /** Each read's deadline, 20 s by default. */
  timeoutMs?: number;
  /** How long an answer is kept, 30 s by default: the panel's refresh does not spawn the brain on each click. */
  cacheMs?: number;
  exec?: Exec;
  now?: () => number;
}

/** An open item, as the panel lists it. */
export interface DevItem {
  id: string;
  status: string;
  priority: string | null;
  title: string;
  external_blocker: string | null;
}

/** What waits on the owner: a decision record, an item's open question, a spec's questions, his gesture, a spec to review. */
export interface DevWaiting {
  id: string;
  kind: "decision" | "question" | "spec" | "action";
  title: string;
  why: string;
}

export interface DevDocState {
  path?: string;
  exists?: boolean;
  title?: string;
  url?: string;
}

export type DevAnswer =
  | { ok: true; project: string; at: string; items: DevItem[]; waiting: DevWaiting[]; docs: DevDocState[]; hub: DevHub }
  | { ok: false; project: string; at: string; why: string; docs: DevDocState[]; hub: DevHub };

/** Where the same data lives in the hub: its page's dev face and its command. */
export interface DevHub {
  page: string;
  command: string;
}

const PROJECT = /^[a-z0-9][a-z0-9-]*$/;
const PROP = /^[a-z_]+(=[A-Za-z0-9 _.:/-]+)?$/;
const TEXT = /^[A-Za-z0-9 _.-]+$/;
const DEFAULT_DOCS: readonly DevDoc[] = ["README.md", "CHANGELOG.md", "docs/"];
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;

/** Whether a request may read the backlog: a loopback Host, and not sent by another site. */
export function devRequestAllowed(request: Request): boolean {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (!LOOPBACK_HOST.test(host)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (origin && origin !== `http://${host}`) return false;
  return true;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((r) => r && typeof r === "object") : []);

/** The brain's item rows as the panel's items. */
export function itemsOf(raw: unknown): DevItem[] {
  return rows(raw)
    .filter((r) => r.status !== "done" && r.status !== "dropped")
    .map((r) => ({
      id: str(r.id),
      status: str(r.status),
      priority: str(r.priority) || null,
      title: str(r.title),
      external_blocker: str(r.external_blocker) || null,
    }));
}

/** `brain decision pending --json`, and the items' own blockers, as one list without repeats. */
export function waitingOf(pending: unknown, items: readonly DevItem[] = []): DevWaiting[] {
  const out: DevWaiting[] = [];
  const seen = new Set<string>();
  const add = (w: DevWaiting) => {
    if (!w.id || seen.has(w.id)) return;
    seen.add(w.id);
    out.push(w);
  };
  const p = pending && typeof pending === "object" ? (pending as Record<string, unknown>) : {};
  for (const d of rows(p.pending)) add({ id: str(d.id), kind: "decision", title: str(d.title), why: str(d.question) });
  for (const s of rows(p.stores)) {
    for (const q of rows(s.open_questions)) add({ id: str(q.id), kind: "question", title: str(q.title), why: str(q.open) });
    for (const q of rows(s.spec_questions)) {
      const n = rows(q.questions).filter((x) => !x.answered).length;
      add({ id: str(q.id), kind: "spec", title: str(q.title), why: `${n} question${n === 1 ? "" : "s"} to answer` });
    }
    for (const b of rows(s.blocked_on_owner)) add({ id: str(b.id), kind: "action", title: str(b.title), why: str(b.external_blocker) });
    for (const q of rows(s.proposed_specs)) add({ id: str(q.id), kind: "spec", title: str(q.title), why: "a proposed spec to review" });
  }
  for (const i of items) if (i.external_blocker) add({ id: i.id, kind: "action", title: i.title, why: i.external_blocker });
  return out;
}

/** The docs: each path checked in the app's folder (missing ones kept out unless named), links kept as they are. */
export function docsOf(root: string | undefined, docs: readonly DevDoc[] | undefined): DevDocState[] {
  const named = docs !== undefined;
  const out: DevDocState[] = [];
  for (const d of docs ?? DEFAULT_DOCS) {
    if (typeof d !== "string") {
      if (/^https:\/\/[^\s]+$/.test(d.url)) out.push({ title: d.title, url: d.url });
      continue;
    }
    if (d.split(/[\\/]/).includes("..")) continue;
    const exists = root ? existsSync(join(root, d)) : false;
    if (exists || named) out.push({ path: d, exists });
  }
  return out;
}

/** The read-only route: a Hono app to mount beside the app's own routes. */
export function devRoutes(options: DevOptions): Hono {
  const { project, items: filter = {}, root, docs, command = "brain", timeoutMs = 20_000, cacheMs = 30_000 } = options;
  const exec = options.exec ?? execFile;
  const now = options.now ?? Date.now;
  if (!PROJECT.test(project)) throw new Error(`devRoutes: not a brain project id: ${project}`);
  if (filter.prop !== undefined && !PROP.test(filter.prop)) throw new Error(`devRoutes: not a prop filter: ${filter.prop}`);
  if (filter.text !== undefined && !TEXT.test(filter.text)) throw new Error(`devRoutes: not a text filter: ${filter.text}`);
  const hub: DevHub = { page: `#dev-${project}`, command: `.\\hub.ps1 dev ${project}` };
  const elsewhere = filter.prop !== undefined || filter.text !== undefined;
  const itemArgs = elsewhere
    ? ["items", "--json", ...(filter.prop ? ["--prop", filter.prop] : []), ...(filter.text ? ["--text", filter.text] : [])]
    : ["--project", project, "items", "--json"];
  const pendingArgs = ["--project", project, "decision", "pending", "--json"];
  let kept: { until: number; answer: DevAnswer } | null = null;
  let running: Promise<DevAnswer> | null = null;

  const brain = async (args: string[]): Promise<{ value?: unknown; why?: string }> => {
    const r = await exec(command, args, { timeoutMs });
    if (r.code !== 0) {
      if (r.code === -1 && !r.timedOut && !r.out && /ENOENT|not found|cannot find/i.test(r.err)) return { why: "no brain on this PC (the brain command is not on the PATH)" };
      if (r.timedOut) return { why: `the brain did not answer in ${Math.round(timeoutMs / 1000)} s` };
      if (/unknown project/i.test(r.err)) return { why: `${project} is not a project of the brain's registry yet (brain adopt)` };
      return { why: `the brain failed: ${(r.err || r.out).trim().split(/\r?\n/)[0] || `exit ${r.code}`}` };
    }
    try {
      return { value: JSON.parse(r.out) };
    } catch {
      return { why: "the brain's answer is not JSON" };
    }
  };

  const read = async (): Promise<DevAnswer> => {
    const at = new Date(now()).toISOString();
    const docList = docsOf(root, docs);
    const items = await brain(itemArgs);
    if (items.why !== undefined) return { ok: false, project, at, why: items.why, docs: docList, hub };
    const open = itemsOf(items.value);
    const pending = await brain(pendingArgs);
    // An app whose items live in another store may have no project of its own yet: its items' blockers still show.
    if (pending.why !== undefined && !elsewhere) return { ok: false, project, at, why: pending.why, docs: docList, hub };
    return { ok: true, project, at, items: open, waiting: waitingOf(pending.value, open), docs: docList, hub };
  };

  const app = new Hono();
  app.get(DEV_PATH, async (c) => {
    if (!devRequestAllowed(c.req.raw)) return c.json({ ok: false, why: "the backlog is read on this PC only (127.0.0.1)" }, 403);
    c.header("Cache-Control", "no-store");
    const fresh = c.req.query("refresh") === "1";
    if (!fresh && kept && kept.until > now()) return c.json(kept.answer);
    running ??= read().finally(() => (running = null));
    const answer = await running;
    kept = { until: now() + cacheMs, answer };
    return c.json(answer);
  });
  return app;
}
