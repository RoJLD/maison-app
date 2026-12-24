import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// install.ps1's plan (never -Apply here: the plan changes nothing). Windows only.
const ROOT = join(import.meta.dirname, "..");
const plan = (...args: string[]) =>
  spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "install.ps1"), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
const runnable = process.platform === "win32" && !existsSync(join(ROOT, "data", "profile.json"));

describe.skipIf(!runnable)("install.ps1", () => {
  it("plans the PC's steps and changes nothing without -Apply", () => {
    const r = plan();
    expect(r.status).toBe(0);
    for (const step of ["bucket", "gitignore", "node", "deps", "shortcut"]) expect(r.stdout).toMatch(new RegExp(`\\[(done|todo)\\] ${step}\\b`));
    expect(r.stdout).toContain("profile: local");
    expect(r.stdout).not.toMatch(/\btailnet\b/);
    expect(existsSync(join(ROOT, "data", "profile.json"))).toBe(false);
  }, 90_000);

  it("plans the network profile's steps, in order, and names -Profile network in its hint", () => {
    const r = plan("-Profile", "network");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("profile: local -> network");
    const steps = [...r.stdout.matchAll(/\[(?:done|todo)\] (\S+)/g)].map((m) => m[1]);
    expect(steps.slice(-6)).toEqual(["tailscale", "tailnet", "https-cert", "serve", "profile", "restart"]);
    if (/\[todo\]/.test(r.stdout)) expect(r.stdout).toContain(".\\install.ps1 -Profile network -Apply");
    expect(existsSync(join(ROOT, "data", "profile.json"))).toBe(false);
  }, 90_000);

  it("plans the entry mode: plain HTTP on the tailnet, the entry proxy checked last, -Origin in its hint", () => {
    const r = plan("-Profile", "network", "-Origin", "https://maison.example.sslip.io/");
    expect(r.status).toBe(0);
    const steps = [...r.stdout.matchAll(/\[(?:done|todo)\] (\S+)/g)].map((m) => m[1]);
    expect(steps.slice(-6)).toEqual(["tailscale", "tailnet", "serve", "profile", "restart", "entry"]);
    expect(r.stdout).toContain("http://<this PC's tailnet address>:8810");
    expect(r.stdout).not.toContain("https-cert");
    expect(r.stdout).toContain("-Profile network -Origin https://maison.example.sslip.io -Apply");
    expect(plan("-Profile", "network", "-Origin", "http://maison.example").status).not.toBe(0);
  }, 90_000);
});
