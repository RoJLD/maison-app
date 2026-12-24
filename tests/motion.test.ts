import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The hub kit's motion lint (hub-apps ADR-065, `hub.ps1 check -Ui maison`) on web/styles.css: no linear easing on an
// interface transition, literal durations within 100-300 ms, the kit's motion tokens where a transition is tuned,
// and a reduced-motion rule that stops them (brain wi-brain-hub-ui-offline-pages).
const css = readFileSync(join(import.meta.dirname, "..", "web", "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const transitions = [...css.matchAll(/(?:^|[;{])\s*(transition|animation)\s*:\s*([^;}]+)/g)].map((m) => (m[2] ?? "").trim());
const literalMs = (v: string) =>
  [...v.replace(/var\([^()]*(?:\([^()]*\))?[^()]*\)/g, "").matchAll(/(^|[\s,])(\d*\.?\d+)(ms|s)\b/g)].map((m) =>
    m[3] === "s" ? Number(m[2] ?? 0) * 1000 : Number(m[2] ?? 0),
  );

describe("web/styles.css motion (the hub kit's lint)", () => {
  it("has transitions to check", () => {
    expect(transitions.length).toBeGreaterThan(0);
  });

  it("never eases an interface transition linearly", () => {
    for (const t of transitions.filter((v) => !/^none\b/.test(v)))
      expect(t.replace(/var\([^()]*(?:\([^()]*\))?[^()]*\)/g, ""), t).not.toMatch(/\blinear\b/);
  });

  it("keeps literal durations within 100-300 ms", () => {
    for (const t of transitions) for (const ms of literalMs(t)) if (ms !== 0) expect(ms, t).toBeGreaterThanOrEqual(100);
    for (const t of transitions) for (const ms of literalMs(t)) expect(ms, t).toBeLessThanOrEqual(300);
  });

  it("turns the 3D compass on the kit's motion tokens", () => {
    expect(css).toMatch(/\.rose3d\{[^}]*transition:transform var\(--ui-dur-fast,120ms\) var\(--ui-ease-move,/);
  });

  it("stops every transition under reduced motion", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[^{]*\{[^}]*transition:none!important/);
  });
});
