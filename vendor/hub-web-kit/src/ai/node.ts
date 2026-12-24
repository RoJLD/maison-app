// @hub/web-kit/ai/node: what the AI entry runs on the owner's PC (ADR-027): the Claude CLI (`claude -p`, his
// subscription, for his own use) as a runner, and the brain's usage guard (`brain usage guard`, the reading
// tools/run-claude.ps1 makes) asked before each call. Node only: both spawn a program, never through a shell.
import { spawn } from "node:child_process";
import { AiError, mergeTurns, type ModelTier, type SampleMessage } from "./contract.ts";
import type { AiRunner } from "./runner.ts";

export interface ExecResult {
  /** The exit code; -1 when the program could not start (not installed) or was killed. */
  code: number;
  out: string;
  err: string;
  timedOut?: boolean;
}
export type Exec = (command: string, args: readonly string[], options: { stdin?: string; cwd?: string; timeoutMs?: number; signal?: AbortSignal }) => Promise<ExecResult>;

/** Runs a program with an argument array (no shell), its stdin given, killed after timeoutMs or on the signal. */
export const execFile: Exec = (command, args, options) =>
  new Promise((resolve) => {
    let out = "";
    let err = "";
    let timedOut = false;
    let settled = false;
    const done = (r: ExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(command, [...args], { cwd: options.cwd, windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? 120_000);
    child.stdout.setEncoding("utf8").on("data", (c: string) => (out += c));
    child.stderr.setEncoding("utf8").on("data", (c: string) => (err += c));
    child.on("error", (e) => done({ code: -1, out, err: err || e.message, timedOut }));
    child.on("close", (code) => done({ code: code ?? -1, out, err, timedOut }));
    child.stdin.on("error", () => {});
    child.stdin.end(options.stdin ?? "");
  });

/** Every tool the CLI has, refused: a sample answers from its prompt alone. */
export const CLI_DENIED_TOOLS = "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task,Read,Glob,Grep,TodoWrite";

export interface CliRunnerOptions {
  /** The CLI: `claude` (its native install, claude.exe on Windows); an npm shim is run as `node <cli.js>` with `prefix`. */
  command?: string;
  /** Arguments before the kit's (`[path to cli.js]`). */
  prefix?: readonly string[];
  /** The model of each tier, CLI names or ids; the CLI's aliases by default. */
  models?: Partial<Record<ModelTier, string>>;
  /** The app's folder, readable by Read, Glob and Grep when readOnlyTools is set; else no tool at all. */
  cwd?: string;
  readOnlyTools?: boolean;
  timeoutMs?: number;
  exec?: Exec;
}

/** The turns as one prompt: a single turn as it is, a conversation labelled turn by turn. */
export function promptOf(turns: readonly SampleMessage[]): string {
  const merged = mergeTurns(turns);
  if (merged.length === 1) return merged[0]?.content ?? "";
  return (
    "The conversation so far, oldest first; answer its last user turn.\n\n" +
    merged.map((t) => `${t.role === "user" ? "User" : "Assistant"}:\n${t.content}`).join("\n\n")
  );
}

/** The Claude CLI in print mode, JSON out, no MCP server, no tool unless the app's folder is opened read-only. */
export function cliRunner(options: CliRunnerOptions = {}): AiRunner {
  const exec = options.exec ?? execFile;
  const models: Record<ModelTier, string> = { quick: "haiku", default: "sonnet", complex: "opus", ...options.models };
  return {
    name: "claude-cli",
    async run(req, signal) {
      const tools = options.readOnlyTools
        ? ["--allowedTools", "Read,Glob,Grep", "--disallowedTools", CLI_DENIED_TOOLS.replace(",Read,Glob,Grep", "")]
        : ["--disallowedTools", CLI_DENIED_TOOLS];
      const args = [...(options.prefix ?? []), "-p", "--output-format", "json", "--strict-mcp-config", ...tools, "--model", models[req.modelTier]];
      const r = await exec(options.command ?? "claude", args, {
        stdin: promptOf(req.messages),
        ...(options.cwd ? { cwd: options.cwd } : {}),
        timeoutMs: options.timeoutMs ?? 120_000,
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) throw new AiError("cancelled", "the call was cancelled");
      if (r.timedOut) throw new AiError("upstream_error", "the Claude CLI timed out");
      type CliReply = { is_error?: boolean; result?: unknown; subtype?: string };
      let reply: CliReply | null;
      try {
        reply = JSON.parse(r.out) as CliReply | null;
      } catch {
        reply = null;
      }
      if (!reply) {
        const why = (r.err || r.out).trim().split("\n").pop() || `exit ${r.code}`;
        throw new AiError(r.code === -1 ? "sampling_disabled" : "upstream_error", `the Claude CLI failed: ${why}`);
      }
      const text = typeof reply.result === "string" ? reply.result : "";
      if (reply.is_error) throw new AiError(/limit/i.test(text) ? "rate_limited" : "upstream_error", `the Claude CLI: ${text || reply.subtype || "an error"}`);
      if (!text.trim()) throw new AiError("empty_completion", "Claude produced no text");
      return { text, truncated: reply.subtype === "error_max_turns", modelTierApplied: req.modelTier };
    },
  };
}

/**
 * The brain's usage guard, read as tools/run-claude.ps1 reads it: the week's reading against its critical threshold
 * (95 % when unsaid), an owner's override lifting it. No brain installed: no guard.
 */
export function brainUsageGuard(options: { command?: string; exec?: Exec } = {}): () => Promise<true | string> {
  const exec = options.exec ?? execFile;
  return async () => {
    const r = await exec(options.command ?? "brain", ["usage", "guard"], { timeoutMs: 30_000 });
    if (r.code === -1 && !r.out) return true;
    const out = r.out + r.err;
    if (/override\s+(?!none)/.test(out)) return true;
    const critical = Number(/critical\s+(\d+)\s*%/.exec(out)?.[1] ?? 95);
    const week = /^\s*week\s+(\d+)\s*%/m.exec(out)?.[1];
    if (week !== undefined && Number(week) >= critical) return `the week's usage at ${week} %, the guard's threshold ${critical} %`;
    return true;
  };
}
