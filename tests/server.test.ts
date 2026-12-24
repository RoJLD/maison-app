import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allowedHostsFor, authFrom, buildServer, CSP, DEFAULT_PORT, hostAllowed, labelOriginFrom, portFrom } from "../src/node/server.ts";
import { migrate, sqliteDb } from "@hub/web-kit/store/sqlite";
import { MIGRATIONS_DIR } from "../src/store/migrations.ts";
import { memoryDb } from "./app-helpers.ts";

const auth = { mode: "local" as const, userId: "local", displayName: "Moi" };
/** A request with its Host header (a Request built in code carries none). */
const at = (app: { request: (url: string, init?: RequestInit) => Response | Promise<Response> }, host: string, path: string) =>
  app.request(`http://${host}${path}`, { headers: { host } });

describe("the Node server", () => {
  it("answers only its loopback names", async () => {
    expect(hostAllowed("127.0.0.1:8810", 8810)).toBe(true);
    expect(hostAllowed("localhost:8810", 8810)).toBe(true);
    expect(hostAllowed("evil.example", 8810)).toBe(false);
    expect(hostAllowed("127.0.0.1:9999", 8810)).toBe(false);
    const app = buildServer({ db: sqliteDb(memoryDb()), auth, port: 8810, samples: false });
    expect((await at(app, "evil.example", "/api/health")).status).toBe(403);
    const ok = await at(app, "127.0.0.1:8810", "/api/health");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ok.headers.get("content-security-policy")).toBeNull();
  });

  it("gives the page its own origin only (CSP), and serves the core to it", async () => {
    const app = buildServer({ db: sqliteDb(memoryDb()), auth, port: 8810, samples: false });
    const core = await at(app, "localhost:8810", "/core/sun.js");
    expect(core.status).toBe(200);
    expect(core.headers.get("content-security-policy")).toBe(CSP);
    expect(core.headers.get("cache-control")).toBe("no-cache"); // an update shows at the next load
    expect((await at(app, "localhost:8810", "/vendor/three/three.core.js")).headers.get("cache-control")).toBe("public, max-age=604800");
    expect(CSP).toContain("default-src 'self'");
    expect(CSP).toContain("frame-ancestors 'none'");
  });

  it("serves three.js's two module files, and nothing else of node_modules", async () => {
    const app = buildServer({ db: sqliteDb(memoryDb()), auth, port: 8810, samples: false });
    const mod = await at(app, "127.0.0.1:8810", "/vendor/three/three.module.js");
    expect(mod.status).toBe(200);
    expect(mod.headers.get("content-type")).toMatch(/javascript/);
    expect(await mod.text()).toContain("from './three.core.js'");
    expect((await at(app, "127.0.0.1:8810", "/vendor/three/three.core.js")).status).toBe(200);
    expect((await at(app, "127.0.0.1:8810", "/vendor/three/three.cjs")).status).toBe(404);
    expect((await at(app, "127.0.0.1:8810", "/vendor/three/../package.json")).status).not.toBe(200);
    expect((await at(app, "127.0.0.1:8810", "/vendor/three/%2e%2e/package.json")).status).not.toBe(200);
  });

  it("answers a label's link /a/<id> with the page, which opens the appliance", async () => {
    const app = buildServer({ db: sqliteDb(memoryDb()), auth, port: 8810, samples: false });
    const res = await at(app, "127.0.0.1:8810", "/a/some-device");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    expect(await res.text()).toContain('<script type="module" src="/app.js">');
  });

  it("runs on the hub kit's server: the guards on a refused host too, and the sign-in routes rate limited", async () => {
    const app = buildServer({ db: sqliteDb(memoryDb()), auth, port: 8810, samples: false });
    const refused = await at(app, "evil.example", "/");
    expect(refused.status).toBe(403);
    expect(refused.headers.get("x-content-type-options")).toBe("nosniff");
    expect(refused.headers.get("content-security-policy")).toBe(CSP);
    expect(CSP).toContain("img-src 'self' data: blob:");
    const post = () => app.request("http://127.0.0.1:8810/auth/login/options", { method: "POST", headers: { host: "127.0.0.1:8810" } });
    for (let i = 0; i < 20; i++) expect((await post()).status).not.toBe(429);
    const limited = await post();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  });

  it("answers its passkey origin's host and the tailnet name only in passkey mode", () => {
    expect(allowedHostsFor(auth)).toEqual([]);
    expect(allowedHostsFor({ mode: "passkey", origin: "https://pc.example:8443", signup: "open" }, "pc.tailnet.example:8810")).toEqual(["pc.example:8443", "pc.example", "pc.tailnet.example:8810"]);
  });

  it("keeps the same store: the kit's runner finds Maison's migrations already applied and applies nothing", () => {
    const raw = memoryDb();
    const names = (raw.prepare("SELECT name FROM _migrations ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort());
    expect(migrate(raw, MIGRATIONS_DIR)).toEqual([]);
  });

  it("takes the labels' origin from MAISON_PUBLIC_ORIGIN, or MAISON_ORIGIN in the local profile, an origin only", () => {
    expect(labelOriginFrom({})).toBeUndefined();
    expect(labelOriginFrom({ MAISON_ORIGIN: "https://maison.example" })).toBe("https://maison.example");
    expect(labelOriginFrom({ MAISON_PUBLIC_ORIGIN: "https://phone.example", MAISON_ORIGIN: "https://maison.example" })).toBe("https://phone.example");
    // with passkeys, MAISON_ORIGIN is the page's origin, which the labels take anyway (createMaison)
    expect(labelOriginFrom({ MAISON_AUTH: "passkey", MAISON_ORIGIN: "https://maison.example" })).toBeUndefined();
    expect(() => labelOriginFrom({ MAISON_ORIGIN: "https://maison.example/path" })).toThrow(/origin/);
  });

  it("takes its port from --port, MAISON_PORT, else 8810", () => {
    expect(portFrom([], {})).toBe(DEFAULT_PORT);
    expect(DEFAULT_PORT).toBe(8810);
    expect(portFrom(["--port", "8811"], { MAISON_PORT: "9000" })).toBe(8811);
    expect(portFrom([], { MAISON_PORT: "9000" })).toBe(9000);
    expect(() => portFrom(["--port", "x"], {})).toThrow(/not a port/);
  });

  it("runs the local profile by default, passkeys at localhost when asked, and refuses another mode", () => {
    expect(authFrom({})).toEqual(auth);
    expect(authFrom({ MAISON_AUTH: "passkey" })).toEqual({ mode: "passkey", origin: "http://localhost:8810", signup: "open" });
    expect(() => authFrom({ MAISON_AUTH: "cloud" })).toThrow(/local or passkey/);
    expect(() => authFrom({ MAISON_AUTH: "passkey", MAISON_ORIGIN: "nope" })).toThrow(/origin/);
  });
});
