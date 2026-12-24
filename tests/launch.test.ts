import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// tools/launch.ps1, what the desktop shortcut runs: started on a free port with -NoOpen (no window), then -Stop.
// Windows only, and with the dependencies installed (the launcher refuses to start without them).
const ROOT = join(import.meta.dirname, "..");
const LAUNCH = join(ROOT, "tools", "launch.ps1");
const runnable = process.platform === "win32" && existsSync(join(ROOT, "node_modules", "tsx"));

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      s.close(() => (a && typeof a === "object" ? resolve(a.port) : reject(new Error("no port"))));
    });
  });

const ps = (args: string[], stdio: "ignore" | "pipe") =>
  spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", LAUNCH, ...args], {
    cwd: ROOT,
    stdio,
    encoding: "utf8",
    timeout: 60_000,
    // the launcher's server writes to the repo's data\ folder; a throwaway store keeps the real one untouched
    env: { ...process.env, MAISON_DB: join(mkdtempSync(join(tmpdir(), "maison-launch-")), "maison.db") },
  });

describe.skipIf(!runnable)("tools/launch.ps1", () => {
  it("starts the local server hidden when it does not answer, then stops it with -Stop", async () => {
    const port = await freePort();
    try {
      // stdio ignored: the server it starts would otherwise hold this call's pipes open
      expect(ps(["-Port", String(port), "-NoOpen"], "ignore").status).toBe(0);
      const health = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(await health.json()).toEqual({ ok: true });
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toContain('<h1 id="titre">Maison</h1>');
    } finally {
      const stop = ps(["-Port", String(port), "-Stop"], "pipe");
      expect(stop.stdout).toMatch(/maison: (server \d+ stopped|no server)/);
      rmSync(join(ROOT, "data", `server-${port}.log`), { force: true });
      rmSync(join(ROOT, "data", `server-${port}.log.err`), { force: true });
    }
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
  }, 90_000);
});
