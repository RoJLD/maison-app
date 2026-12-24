# @hub/web-kit

The hub kit's shared web code (ADR-017): the store and the server that Radar built and Plantes copied, written once
here and copied into each web app, since 0.2.0 the server side of the AI entry (ADR-027), and since 0.3.0 the page's
offline outbox (ADR-028), since 0.4.0 the devkit's backlog route (ADR-032), since 0.5.0 Web Push (ADR-038), since 0.6.0 the sign-in routes' rate limit (ADR-043), and since 0.7.0 the ingest contract (ADR-046). Private; TypeScript sources, compiled by the app's own tools (tsx, vitest, tsc, wrangler),
and the page's modules in plain JavaScript (`src/client`).

**Do not edit a copy.** An app's `vendor/hub-web-kit/` is written by `hub.ps1 kit-update` from hub-apps `kit/web`,
read-only, with its stamp `hub-web-kit.stamp.json`. A change goes into hub-apps `kit/web` (tests, a version bump),
then `kit-update` takes it to the apps. `hub.ps1 status` shows a copy edited by hand.

## Taking it in an app

```powershell
# in hub-apps
.\hub.ps1 kit-update <app>          # the plan
.\hub.ps1 kit-update <app> -Apply   # writes vendor\hub-web-kit and its stamp, nothing else
```

Then in the app: `"@hub/web-kit": "file:vendor/hub-web-kit"` in `dependencies` (once), `pnpm install`, and commit
`vendor/hub-web-kit` with the code that uses it. `hono` (and `@hono/node-server` for the Node server) are peer
dependencies: the app's own.

## What it holds

| Import | What |
|---|---|
| `@hub/web-kit/store` | `SqlDb` (`all`, `first`, `run`, `batch`), `Statement`, `d1Db(d1)`: one store over D1 and SQLite; `batch` applies its writes all or none. No Node import (Workers) |
| `@hub/web-kit/store/sqlite` | `openSqlite(path)` (foreign keys, WAL), `migrate(db, dir)` (the app's `migrations/*.sql` in name order, each in a transaction, recorded in `_migrations`; the same files as `wrangler d1 migrations apply`), `sqliteDb(db)` |
| `@hub/web-kit/server` | the page's guards on any host: `DEFAULT_CSP`, `cspWith({ "img-src": ["blob:"] })`, `setSecurityHeaders`, `API_PREFIXES`, `originFrom(raw, name)` (an origin, nothing after it), `hostOf(origin)` |
| `@hub/web-kit/server/node` | `buildServer({ routes, port, webRoot, mounts, allowedHosts, csp, apiPrefixes, spaFallback, authLimit })` (since 0.6.0 `/auth/*` rate limited by default), `startServer({ fetch, port })` (127.0.0.1 only), `portFrom(argv, env, { envVar, fallback, name })`, `hostAllowed` |
| `@hub/web-kit/server/limit` | the rate limit (0.6.0, hub-apps ADR-043): `rateLimit({ windowMs, max, methods, key, maxKeys, now })`, `clientAddress(c)` (loopback-aware), `isLoopback`, `peerAddress`; also exported by `./server/node`. No Node import (Workers) |
| `@hub/web-kit/server/worker` | `workerEntry({ originVar, binding, create, scheduled })`: the Cloudflare Workers module over D1 |
| `@hub/web-kit/ai` | the AI entry's server (ADR-027): `createAi({ runner, cap, guard, userOf })` (`fetch(request)` for `/api/ai/sample`, `sample`, `json`), `apiRunner({ apiKey, models })`, `memoryCap(n)`, `storeCap(db, n)`, `checkShape`, `parseJsonReply`, `AiError`. No Node import (Workers) |
| `@hub/web-kit/ai/node` | `cliRunner({ readOnlyTools, cwd, models })` (`claude -p`), `brainUsageGuard()` (`brain usage guard`), `execFile` |
| `@hub/web-kit/dev/node` | the devkit's backlog route (0.4.0, hub-apps ADR-032): `devRoutes({ project, items, root, docs, command, timeoutMs, cacheMs })` answers `GET /api/hub/dev`; `devRequestAllowed(request)`, `itemsOf`, `waitingOf`, `docsOf`, `DEV_PATH`. Node only (it spawns the brain) |
| `@hub/web-kit/push` | Web Push's server side (0.5.0, hub-apps ADR-038): `createPush({ db, publicKey, send, offReason, userOf, accept, testMessage })` (`routes`: `GET /api/push`, `POST /api/push/subscribe`, `/unsubscribe`, `/test`; `notify(user, message)`; `store`), `PUSH_MIGRATION`, `pushStore(db)`, `isPushEndpoint`, `validKeys`, `targetOf`, `pushWriteAllowed`, `PUSH_DOMAINS`, `MAX_DEVICES`. No Node import (Workers) |
| `@hub/web-kit/push/node` | the sender and the keys (0.5.0): `nodeSender(vapid, { fetch, accept, ttl })`, `encrypt` (RFC 8291), `vapidAuthorization` (RFC 8292), `vapidFrom`, `newVapidKeys`, `secretPath(name)`, `readPushConfig(root)`, `loadPushKeys(root)`, `writeVapidKeys(root, { replace })`. Node only |
| `@hub/web-kit/client/push` | the page's push helper (0.5.0), served under `/kit/push.js`: `pushSupported`, `permission`, `pushState`, `currentSubscription`, `subscribe({ label })`, `unsubscribe`, `sendTest`, `PushError` |
| `@hub/web-kit/ingest` | the ingest contract (0.7.0, hub-apps ADR-046), Radar's made generic: `runIngest({ sink, check, failed, limit })`, `Sink` (`due`, `report`), `httpSink(apiBase, token, { fetch, prefix, timeoutMs })`, `ingestRoutes({ token, due, report, parse, prefix })` (`GET /ingest/due`, `POST /ingest/report`, a bearer token), `sameToken`, `bearerOf`, `dueLimit`. No Node import (Workers) |
| `@hub/web-kit/testing` | `memoryDb(migrationsDir)`, `fakeD1(db)` (D1 played by node:sqlite) for the app's tests |
| `@hub/web-kit/client/outbox` | the page's offline outbox (0.3.0, hub-apps ADR-028), a browser module in plain JavaScript (types in JSDoc), served as it is: the web template mounts `src/client` at `/kit`. `createOutbox({ send, store, newId, now })` gives `add(event)`, `pending()`, `flush()`, `watch(target, onError)`; `indexedDbStore(name)`, `memoryStore()`, `jsonSender(url)`, `OutboxSendError` |

## The offline outbox (the page)

What the user does offline is queued in IndexedDB, each event with its own client id (`crypto.randomUUID()`) and
time, and replayed once the network is back:

```js
import { createOutbox, indexedDbStore, jsonSender } from "/kit/outbox.js";

const outbox = createOutbox({ send: jsonSender("/api/events"), store: indexedDbStore("garden-outbox") });
outbox.watch(); // flush when the browser is back online
await outbox.add({ type: "water", plantId: "p1" }); // queued at once, kept across a closed tab
await outbox.flush().catch(() => {}); // try now; offline, the queue waits
```

- `flush` sends the whole queue in one `POST { events }` and removes each event the server answered (`applied`,
  `duplicate` or `refused`: a refused event would be refused again); an event it did not answer stays for the next
  flush. A failed send (`OutboxSendError`, status 0 offline, else the server's) keeps the queue.
- One flush at a time: a call while one runs answers the same promise, so a reconnection and a click never send the
  queue twice.
- The server's part (the app's route): apply each id once, an id seen before is a `duplicate` (an answer lost on the
  way makes the outbox send it again), and answer `{ results: [{ id, status }] }`. Plantes' `POST /api/events` does
  this with its events table.
- The service worker never caches `/api/`: the outbox, not the cache, carries the writes.

The store's adapters: D1 (`d1Db`) and SQLite (`sqliteDb`), the defaults (KF-3: local, offline, no Docker). A third
slot is named, not built: `@hub/web-kit/store/postgres`, for the server profile on a server node, over its live
Supabase with one schema and one role per app (brain wi-brain-hub-kit-store-postgres). It keeps the same
`SqlDb` (its `?` rewritten as `$n`, `batch` in one transaction), so an app's store code does not change.

The Node server, as both apps had it, the stricter where they differed:

- it listens on 127.0.0.1 only, and answers only the Host `127.0.0.1:<port>` or `localhost:<port>` (DNS
  rebinding): another host only when the app names it in `allowedHosts`, e.g. `[hostOf(origin)]` behind an HTTPS
  proxy;
- every answer gets `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`, the 403 too; the page
  gets the CSP, the API (`/api/`, `/auth/`) none;
- `/sw.js` is served `Cache-Control: no-cache`, `/manifest.webmanifest` as `application/manifest+json`;
- the app's routes first, then its mounts (`/devkit`, `/core`), then `webRoot`; an unknown path is a 404 unless
  `spaFallback: true` answers `index.html`.

```ts
import { buildServer, portFrom, startServer } from "@hub/web-kit/server/node";
import { migrate, openSqlite, sqliteDb } from "@hub/web-kit/store/sqlite";

const port = portFrom(process.argv.slice(2), process.env, { envVar: "PLANTES_PORT", fallback: 8800, name: "plantes" });
const sqlite = openSqlite(dbPath);
migrate(sqlite, join(REPO, "migrations"));
const server = buildServer({
  routes: createPlantes({ db: sqliteDb(sqlite), auth }),
  port,
  webRoot: join(REPO, "web"),
  mounts: [{ prefix: "/core", dir: join(REPO, "src", "core") }, { prefix: "/devkit", dir: join(REPO, "devkit") }],
  allowedHosts: auth.mode === "passkey" ? [hostOf(auth.origin)] : [],
  csp: cspWith({ "img-src": ["blob:"] }),
});
startServer({ fetch: server.fetch, port }, () => console.log(`plantes: http://127.0.0.1:${port}/`));
```

```ts
// src/worker.ts
import { workerEntry } from "@hub/web-kit/server/worker";
export default workerEntry({
  originVar: "PLANTES_ORIGIN",
  create: ({ db, origin }) => createPlantes({ db, auth: { mode: "passkey", origin } }),
});
```

## The AI entry (`@hub/web-kit/ai`, ADR-027)

The server side of the page's `rt.use('sample')` (kit `devkit/runtime.js`): the Claude artifact runtime's `sample`
contract over `GET` (what it offers) and `POST /api/ai/sample` (one sample). Before the runner it checks the request
as the artifact does (turns starting and ending on a user turn, 256 KiB), the images against the runner's limits,
the user (`userOf`; null is `not_granted`), the per-user daily cap and the usage guard (`rate_limited`, `reason`
`daily_cap` or `usage_guard`); a json call's reply is parsed and checked against its `shape` (`invalid_json` with
the text).

```ts
import { apiRunner, createAi, storeCap } from "@hub/web-kit/ai";
import { brainUsageGuard, cliRunner } from "@hub/web-kit/ai/node";

// the runner by host: the API with the host's key when it has one, else the CLI on the owner's PC, else none
const key = process.env.ANTHROPIC_API_KEY;
const ai = createAi({
  runner: key ? apiRunner({ apiKey: key, models: settings.ai?.models }) : profile === "local" ? cliRunner() : null,
  cap: storeCap(db, 50),                     // 50 calls a user a day, in the app's store
  guard: key ? undefined : brainUsageGuard(), // the subscription: the brain's usage guard first
  userOf: (req) => sessionUser(req),         // the app's session; the owner alone locally: () => "owner"
});
app.all("/api/ai/sample", (c) => ai.fetch(c.req.raw));
// an app route of its own (Plantes' identify): the same checks, a shape the server holds
const plant = await ai.json(prompt, { shape: IDENTIFY, images: [{ mediaType: "image/jpeg", data }] }, user);
```

- **The key is the host's secret.** `apiRunner` takes it from the app, which reads `ANTHROPIC_API_KEY` from the
  host's secrets (the vault, `.dev.vars`, `wrangler secret`); the kit never stores, logs or asks for it, and a page
  never sees it. the owner adds it himself. Without it, leave the runner out: `GET` says `ok: false` and the page hides
  the feature.
- **The CLI runner** runs `claude -p --output-format json --strict-mcp-config` with every tool refused (or `Read`,
  `Glob`, `Grep` in `cwd` with `readOnlyTools`), the prompt on stdin, no shell, a timeout (2 min). Text only (no
  images). It spends the owner's subscription: for his own use on his PC, with `brainUsageGuard()`. An npm-installed CLI
  is run as `cliRunner({ command: "node", prefix: [<cli.js>] })`.
- The tiers map onto models: `quick`, `default`, `complex` onto the latest Haiku, Sonnet and Opus for the API, the
  CLI's aliases for the CLI; `models` overrides them (the app's setting). A page's named model is used only when the
  app lists it in `allowModels`.
- `effort` (`low`, `medium`, `high`) reaches the Claude API as `output_config.effort` (0.7.0; before, `apiRunner`
  dropped it and the model's default applied); the CLI runner ignores it.
- The cap counts a call when it is taken, before it runs. `storeCap` creates its table (`_ai_usage`) when missing.

## The devkit's backlog (`@hub/web-kit/dev/node`, ADR-032)

The devkit's Backlog panel, on the dev face of an app's page, reads `GET /api/hub/dev` on the app's own server. The
route runs the brain's own reads, with fixed arguments and no shell: `brain --project <project> items --json` (or
`brain items --json --prop <p>` / `--text <t>` when the app's items live in another store, the manifest's
`dev.items_prop` or `dev.items_prefix`) and `brain --project <project> decision pending --json`, and answers
`{ ok, project, at, items, waiting, docs, hub }`, or `{ ok: false, why, docs, hub }` with the reason (no brain on the
PATH, a project not in the registry yet, a deadline). The web template mounts it beside the app's routes:

```ts
import { devRoutes } from "@hub/web-kit/dev/node";
const routes = createApp();
routes.route("/", devRoutes({ project: "garden", root: REPO }));   // items: { prop: "module=A7" } for another store
```

- Read only: `GET` and nothing else; no value of the request reaches the brain but `?refresh=1`, which skips the
  answer kept for `cacheMs` (30 s). Callers at once share one read.
- On this PC only: a loopback Host (`127.0.0.1`, `localhost`, `[::1]` with a port), never a cross-site request
  (`Sec-Fetch-Site`, `Origin`), so an app published behind a proxy under its own host answers 403. The kit's server
  keeps its own Host check around it.
- The docs: `README.md`, `CHANGELOG.md` and `docs/` when they exist, or the list given (paths in the app's folder,
  missing ones marked; links in https only).

## Web Push (`@hub/web-kit/push`, ADR-038)

The server side of Plantes' daily reminder, made generic: the devices' subscriptions in the app's store, the routes
the page's helper calls, and `notify`, which sends one message to a user's devices. The web template wires it:

```ts
import { createPush } from "@hub/web-kit/push";
import { loadPushKeys, nodeSender } from "@hub/web-kit/push/node";
const keys = loadPushKeys(REPO);   // push.json's public key, the private key from the brain's secrets store
const push = createPush({ db, publicKey: keys.publicKey, send: keys.state === "ready" ? nodeSender(keys.vapid) : null,
  ...(keys.state === "ready" ? {} : { offReason: keys.why }) });
routes.route("/", push.routes);
// the app's own job: Plantes' round, a reminder at a time of day
await push.notify("local", { title: "Garden", body: "Water the tomatoes", url: "/today", tag: "water" });
```

- **The store**: `PUSH_MIGRATION`, the table `push_subscriptions` (endpoint, user, p256dh, auth, label, created_at,
  last_sent_at), the app's `migrations/0001_push.sql` in the template. `pushStore(db)` keeps one row per endpoint (a
  known endpoint moves to the last user), at most `MAX_DEVICES` (20) per user, the oldest dropped.
- **The routes**: `GET /api/push` answers `{ publicKey, sending, why?, devices }`; `POST /api/push/subscribe`
  (`{ endpoint, keys: { p256dh, auth }, label }`, 201), `/unsubscribe` (`{ endpoint }`, the user's own device only),
  `/test` (the test message to the user's devices). A write needs a JSON body and no cross-site `Sec-Fetch-Site`
  (`pushWriteAllowed`), so another site's page cannot subscribe or send; `userOf(request)` names the user (one local
  user by default); an endpoint must be an https URL of a known push service (`isPushEndpoint`: FCM, Apple,
  Mozilla, Windows), since the server POSTs to it.
- **`notify(user, message)`** sends `{ title, body, url, tag }` to each device (every device for `null`), drops those
  the push service answers 404 or 410, records `last_sent_at`, and reports `{ sent, gone, failed }`; without a sender
  it throws with the reason.
- **The sender** (`./push/node`, Node only): `nodeSender(vapid, { fetch, accept, ttl })`, RFC 8291 (aes128gcm) and
  RFC 8292 (an ES256 VAPID JWT for the push service's origin, 12 hours) on node:crypto alone, Plantes' code checked
  byte for byte against RFC 8291's appendix A. No `web-push` package: it brings five dependencies (`http_ece`,
  `asn1.js`, `jws`, `https-proxy-agent`, `minimist`) for what node:crypto does in 150 lines, and the bundle stays
  one file.
- **The keys**: the public key in the app's `push.json` (`publicKey`, `subject`: the contact the push services ask
  for, `mailto:` or an `https:` origin; `secret`: the private key's name), the private key in the brain's secrets
  store, `<BRAIN_HOME>\secrets\<secret>` (BRAIN_HOME defaulting to `~\.brain`; the path in `BRAIN_SECRET_<NAME>`
  overrides it, `secretPath`), never in git, never printed. `writeVapidKeys(root)` makes the pair (refused when one
  exists, unless `replace`: a new pair ends every device's subscription); `loadPushKeys(root)` answers `off` (no key
  yet), `no-subject`, `broken` (the reason names the file, never a key) or `ready` with the `vapid` identity.
- **The page** (`/kit/push.js`, `@hub/web-kit/client/push`): `pushSupported()`, `permission()`, `pushState()`,
  `currentSubscription()`, `subscribe({ label })` (asks the permission, so from a click only; replaces a
  subscription made with another key), `unsubscribe()`, `sendTest()`; a refusal is a `PushError` whose `code` says
  why (`unsupported`, `refused`, `no-worker`, `off`, `server`). The service worker shows what arrives (the template's
  `web/sw.js`: `push` and `notificationclick`).
- On Workers: the store and the routes run there (no Node import); the sender and the keys' files are Node's. A
  Workers sender (WebCrypto) and a Workers secret are the extension point.

## The sign-in rate limit (`@hub/web-kit/server/limit`, ADR-043)

`buildServer` mounts `rateLimit()` on `/auth/*`: 20 writes (POST, PUT, PATCH, DELETE) a minute per client, then
`429 { error: "too many requests", retryAfter }` with `Retry-After`; each counted answer carries `RateLimit-Limit`,
`RateLimit-Remaining` and `RateLimit-Reset`. A page reading its session (GET) is not counted. `authLimit: { max: 5 }`
changes it, `authLimit: false` removes it (an app that limits its sign-in itself).

```ts
import { rateLimit } from "@hub/web-kit/server/limit";
routes.use("/api/invite/*", rateLimit({ max: 5, windowMs: 10 * 60_000, methods: "all" }));
```

The client is its address, loopback-aware: the server listens on 127.0.0.1 only, so a request whose peer is the
loopback came from this machine or through a local proxy or tunnel in front of it (Caddy, cloudflared); its client is
then the one the proxy names (`CF-Connecting-IP`, else the last `X-Forwarded-For` entry, the one the proxy added), else
the shared bucket `loopback`. A peer that is not the loopback is counted as it is, its headers ignored; on Workers,
`CF-Connecting-IP`. A header that is not an address is ignored. The counts live in the process's memory (at most
`maxKeys` clients, 10 000), so a restart forgets them; on Workers they are one isolate's, a first line only.

## The ingest contract (`@hub/web-kit/ingest`, ADR-046)

An app that reads outside sources (Radar's feeds) runs one ingestor wherever it is packaged: a CLI on the PC, a
Workers cron, a runner on another host. The runner asks a **sink** for the sources due, checks each with the app's own
code, and reports what it found; the sink is the app's store itself, or its ingest API over HTTP.

```ts
import { httpSink, ingestRoutes, runIngest } from "@hub/web-kit/ingest";

// the runner: the app's check of one source, and the report of a failed one (its cursor kept, its error recorded)
const r = await runIngest({ sink: sources.sink(), limit: 50, check: (s) => checkSource(s, adapters),
  failed: (s, error) => ({ sourceId: s.id, entries: [], cursor: s.cursor, error }) });
// the API the store serves to a runner elsewhere, behind the host's token (none: 404)
routes.route("/", ingestRoutes({ token: env.RADAR_INGEST_TOKEN, due: (n) => sources.due(n), report: (rep) => sources.report(rep), parse: parseReport }));
// a runner on another host: the API as its sink
const sink = httpSink("https://radar.example.org", process.env.RADAR_INGEST_TOKEN!);
```

- **The runner** checks the sources in turn; a check that throws is the source's failure, reported with `failed`
  (the store backs it off) and listed in the result (`{ checked, added, failed }`); a report the sink refuses stops
  the run, which the next one retries.
- **The routes**: `GET /ingest/due?limit=N` (1 to 500, 100 by default) and `POST /ingest/report`, each with
  `Authorization: Bearer <token>`; no token configured: 404 (the API is off); a missing or wrong one: 401, compared in
  constant time (`sameToken`, SHA-256 on WebCrypto); a body that is not JSON: 400 `{ error, field: "body" }`.
  `prefix` moves them.
- **Outside data is never an instruction**: the app's `parse` checks every report (sizes, kinds, URLs) and sets what
  it decides itself (Radar's priority from the entry's kind) before its store takes it; it throws on a bad one, and the
  app's error handler answers the 400.
- **The store's side**: a report's writes go in one `batch` (all or none), so a failure halfway leaves no item
  without its source's cursor moved.
- The token is the host's secret (a manifest's `secrets`, ADR-043; `wrangler secret` on Workers), never in git.

## Changing it (in hub-apps)

```powershell
cd kit\web
pnpm install
pnpm test          # vitest
pnpm coverage      # @vitest/coverage-v8, thresholds in vitest.config.ts
pnpm typecheck
```

A change raises `version` in `package.json` (a fix: patch; a new export: minor; a changed signature: major), gets a
CHANGELOG line in the hub, and reaches the apps by `hub.ps1 kit-update -All -Apply`.
