// An app's Node server: its API and its page on 127.0.0.1 only. The loopback bind and the Host check keep other
// machines and other pages out (DNS rebinding); the page gets its guards (headers.ts); the service worker is never
// cached, so a new shell reaches the installed app. Taken from Radar's and Plantes' src/node/server.ts, the stricter
// of the two where they differ (ADR-017). Each app passes its routes and its configuration:
//
//   const server = buildServer({ routes: createRadar({ db, auth }), port, webRoot: join(REPO, "web"),
//     mounts: [{ prefix: "/devkit", dir: join(REPO, "devkit") }] });
//   startServer({ fetch: server.fetch, port }, () => console.log(`radar: http://127.0.0.1:${port}/`));
import { serve, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Env, type Schema } from "hono";
import { relative } from "node:path";
import { setSecurityHeaders, type HeaderOptions } from "./headers.ts";
import { rateLimit, type RateLimitOptions } from "./limit.ts";

export { clientAddress, isLoopback, peerAddress, rateLimit, type RateLimitOptions } from "./limit.ts";

/** The only address the server listens on. */
export const LOOPBACK = "127.0.0.1";

/** A folder served under a path: `/devkit/devkit.js` from `<dir>/devkit.js`. */
export interface StaticMount {
  prefix: string;
  dir: string;
}

export interface ServerOptions<E extends Env = Env, S extends Schema = Schema, B extends string = string> extends HeaderOptions {
  /** The app's routes (a Hono app: its API, its sign-in), mounted at the root, tried before the static files. */
  routes: Hono<E, S, B>;
  /** The port the server listens on: the Host check needs it. */
  port: number;
  /** The page's folder (absolute or relative to the working directory). */
  webRoot: string;
  /** Other folders served under a path (the kit's devkit, a core shared by the page and the API). */
  mounts?: readonly StaticMount[];
  /**
   * Host headers answered besides 127.0.0.1:<port> and localhost:<port>: none by default (Radar's). An app behind an
   * HTTPS proxy names its public host here, e.g. [hostOf(origin)] (Plantes' passkey origin).
   */
  allowedHosts?: readonly string[];
  /** Answers the page (index.html) for an unknown path, for a router in the page (Radar's); off by default: 404. */
  spaFallback?: boolean;
  /**
   * The rate limit on the sign-in routes, /auth/* (./limit.ts): 20 writes a minute per client by default, the client
   * read loopback-aware; options to change it, false for none (an app that limits them itself).
   */
  authLimit?: RateLimitOptions | false;
}

/** Whether a Host header is the server's own: its loopback names with its port, or one the app allowed. */
export function hostAllowed(host: string | undefined, port: number, allowedHosts: readonly string[] = []): boolean {
  if (!host) return false;
  return host === `${LOOPBACK}:${port}` || host === `localhost:${port}` || allowedHosts.includes(host);
}

/** A mount's path: segments of letters, digits, `.`, `_`, `-`, none starting with a dot (no `..`). */
const PREFIX = /^(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;

/** serveStatic takes a root relative to the working directory: the server may start from anywhere. */
const rel = (dir: string) => relative(process.cwd(), dir) || ".";

/** The app's server: the Host check and the guards, the app's routes, then its static files. */
export function buildServer<E extends Env, S extends Schema, B extends string>(options: ServerOptions<E, S, B>): Hono {
  const { routes, port, webRoot, mounts = [], allowedHosts = [], spaFallback = false, authLimit = {} } = options;
  for (const m of mounts) if (!PREFIX.test(m.prefix)) throw new Error(`buildServer: not a mount prefix: ${m.prefix}`);
  const root = new Hono();
  root.use("*", async (c, next) => {
    if (!hostAllowed(c.req.header("host"), port, allowedHosts)) {
      const res = c.json({ error: "foreign host" }, 403);
      setSecurityHeaders(res.headers, c.req.path, options);
      return res;
    }
    await next();
    setSecurityHeaders(c.res.headers, c.req.path, options);
  });
  // The sign-in routes are rate limited per client (a guess at a code or a flood of challenges stops at 429).
  if (authLimit) root.use("/auth/*", rateLimit(authLimit));
  // The service worker is always checked again, so a new shell reaches the installed app.
  root.use("/sw.js", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-cache");
  });
  root.use("/manifest.webmanifest", async (c, next) => {
    await next();
    c.header("Content-Type", "application/manifest+json; charset=utf-8");
  });
  root.route("/", routes);
  for (const m of mounts) {
    root.use(`${m.prefix}/*`, serveStatic({ root: rel(m.dir), rewriteRequestPath: (p) => p.slice(m.prefix.length) }));
  }
  root.use("/*", serveStatic({ root: rel(webRoot) }));
  if (spaFallback) root.get("*", serveStatic({ root: rel(webRoot), path: "index.html" }));
  return root;
}

export interface PortOptions {
  /** The environment variable read when --port is absent (RADAR_PORT). */
  envVar: string;
  /** The port when neither is given (the manifest's). */
  fallback: number;
  /** The app's name, in the error. */
  name?: string;
}

/** The port: `--port N` on the command line (how the hub's launcher passes the machine's), else envVar, else fallback. */
export function portFrom(argv: readonly string[], env: Record<string, string | undefined>, options: PortOptions): number {
  const i = argv.indexOf("--port");
  const raw = i >= 0 ? argv[i + 1] : env[options.envVar];
  const port = Number(raw ?? options.fallback);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${options.name ?? "server"}: not a port: ${raw}`);
  return port;
}

/** Listens on 127.0.0.1 only; there is no option for another address (ADR-017). */
export function startServer(
  { fetch, port }: { fetch: (request: Request) => Response | Promise<Response>; port: number },
  onListen?: (info: { address: string; port: number }) => void,
): ServerType {
  return serve({ fetch, hostname: LOOPBACK, port }, onListen);
}
