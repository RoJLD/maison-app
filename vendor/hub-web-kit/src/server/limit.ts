// A rate limit for the sign-in routes (wi-brain-hub-apps-kit-security): so many requests a window per client, then
// 429 with Retry-After. buildServer (./server/node) mounts it on /auth/* by default; an app may mount it elsewhere.
// No Node import: the Workers entry can use it too (one isolate's memory there, a first line, not a global count).
//
// The client is its address, loopback-aware: the app's server listens on 127.0.0.1 only (ADR-017), so a request whose
// peer is the loopback came from this machine or through a local proxy or tunnel (Caddy, cloudflared) in front of it;
// then the client the proxy names is taken (CF-Connecting-IP, else the last X-Forwarded-For entry, the one the proxy
// itself added), else the bucket `loopback`. A peer that is not the loopback is taken as it is, its headers ignored.
// On Workers (no peer), CF-Connecting-IP, which Cloudflare sets.
import type { Context, MiddlewareHandler } from "hono";

export interface RateLimitOptions {
  /** The window, in milliseconds (60 000 by default): a client's count starts again after it. */
  windowMs?: number;
  /** The requests a client may make in one window (20 by default: 10 sign-in attempts of two requests). */
  max?: number;
  /** The methods counted: the writes by default (POST, PUT, PATCH, DELETE), so a page reading its session passes. */
  methods?: readonly string[] | "all";
  /** The client's key (clientAddress by default). */
  key?: (c: Context) => string;
  /** The clients remembered at most (10 000): past it, the ended windows go, then the oldest. */
  maxKeys?: number;
  /** The clock (tests). */
  now?: () => number;
}

const WRITES = ["POST", "PUT", "PATCH", "DELETE"];
// An address as a proxy writes it: IPv4, IPv6 (with an IPv4 tail), nothing else and nothing long.
const ADDRESS = /^[0-9A-Fa-f.:]{2,45}$/;

/** Whether an address is this machine's: 127.0.0.0/8, ::1, or IPv4 loopback mapped in IPv6. */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.toLowerCase();
  return a === "::1" || /^127\./.test(a) || /^::ffff:127\./.test(a);
}

/** The connection's own peer: @hono/node-server's socket (c.env.incoming), none on Workers. */
export function peerAddress(c: Context): string | undefined {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? undefined;
}

function named(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v && ADDRESS.test(v) ? v : undefined;
}

/** The client a request counts against, loopback-aware (see the top of this file). */
export function clientAddress(c: Context): string {
  const peer = peerAddress(c);
  if (peer !== undefined && !isLoopback(peer)) return peer;
  const cf = named(c.req.header("cf-connecting-ip"));
  if (cf) return cf;
  if (peer === undefined) return "unknown";
  const forwarded = c.req.header("x-forwarded-for")?.split(",");
  const last = named(forwarded?.[forwarded.length - 1]);
  return last ?? "loopback";
}

interface Bucket {
  count: number;
  reset: number;
}

/** The middleware: counts each client's requests in a fixed window and answers 429 past `max`. */
export function rateLimit(options: RateLimitOptions = {}): MiddlewareHandler {
  const { windowMs = 60_000, max = 20, methods = WRITES, key = clientAddress, maxKeys = 10_000, now = Date.now } = options;
  if (!(windowMs > 0) || !(max >= 1)) throw new Error("rateLimit: windowMs and max must be positive");
  const counted = methods === "all" ? null : new Set(methods.map((m) => m.toUpperCase()));
  const buckets = new Map<string, Bucket>();

  const forget = (t: number) => {
    for (const [k, b] of buckets) if (b.reset <= t) buckets.delete(k);
    for (const k of buckets.keys()) {
      if (buckets.size < maxKeys) break;
      buckets.delete(k);
    }
  };

  return async (c, next) => {
    if (counted && !counted.has(c.req.method)) return next();
    const t = now();
    const k = key(c);
    let b = buckets.get(k);
    if (!b || b.reset <= t) {
      if (!b && buckets.size >= maxKeys) forget(t);
      b = { count: 0, reset: t + windowMs };
      buckets.delete(k);
      buckets.set(k, b);
    }
    b.count++;
    const resetSec = Math.max(1, Math.ceil((b.reset - t) / 1000));
    if (b.count > max) {
      const res = c.json({ error: "too many requests", retryAfter: resetSec }, 429);
      res.headers.set("Retry-After", String(resetSec));
      res.headers.set("RateLimit-Limit", String(max));
      res.headers.set("RateLimit-Remaining", "0");
      res.headers.set("RateLimit-Reset", String(resetSec));
      return res;
    }
    await next();
    c.res.headers.set("RateLimit-Limit", String(max));
    c.res.headers.set("RateLimit-Remaining", String(max - b.count));
    c.res.headers.set("RateLimit-Reset", String(resetSec));
  };
}
