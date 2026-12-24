import { describe, expect, it } from "vitest";
import { northInPlan, planRoseTurn, screenNorth } from "../src/core/compass.js";
import { cameraPosition, initialOrbit } from "../web/orbit.js";
import { planSvg, roseSvg } from "../web/view.js";
import { plan, room } from "./helpers.js";

/** Where a plan direction (x, y) shows on the 3D view's screen, seen from above: degrees clockwise from the screen's up. */
function onScreen(th: number, v: { x: number; y: number }) {
  const [px, , pz] = cameraPosition({ th, ph: 0.9, rad: 10, cx: 0, cz: 0 });
  const len = Math.hypot(px, pz), fx = -px / len, fz = -pz / len; // the camera looks back at the centre
  const rx = -fz, rz = fx; // the screen's right, three.js' cross(forward, up)
  return ((Math.atan2(v.x * rx + v.y * rz, v.x * fx + v.y * fz) * 180) / Math.PI + 360) % 360;
}

describe("north on the plan (SPEC 3.6, the compass rose)", () => {
  it("lies at the plan's top when it faces north, anticlockwise from it otherwise", () => {
    const n0 = northInPlan(0), n90 = northInPlan(90);
    expect([n0.x, n0.y]).toEqual([-0, -1]);
    // the plan's top faces east: north is to the plan's left
    expect(n90.x).toBeCloseTo(-1, 12);
    expect(n90.y).toBeCloseTo(0, 12);
  });

  it("turns the 2D rose by −nord, kept within ±180°", () => {
    expect(planRoseTurn(0)).toBe(0);
    expect(planRoseTurn(15)).toBe(-15);
    expect(planRoseTurn(270)).toBe(90);
    expect(planRoseTurn(180)).toBe(180);
  });

  it("points the 3D rose where north shows on the screen, whatever the camera's turn", () => {
    for (const th of [0, 0.6, 1.9, -2.4, 4]) {
      for (const nord of [0, 15, 90, 200, 359]) {
        expect(screenNorth(th, nord)).toBeCloseTo(onScreen(th, northInPlan(nord)) % 360, 9);
      }
    }
    // the camera turned to look at the plan's top, the plan facing north: north is straight up
    expect(screenNorth(0, 0)).toBe(0);
    expect(screenNorth(initialOrbit({ center: { x: 0, z: 0 }, size: 8 }).th, 0)).toBeCloseTo((0.6 * 180) / Math.PI, 9);
  });
});

describe("the rose on the page (SPEC 3.6)", () => {
  it("draws the rose in the plan's corner, its N turned to north, and names the way the plan faces", () => {
    const v = planSvg(plan({ rooms: [room("r", 0, 0, 4, 4)] }), { home: { latitude: 48.85, nord: 90 }, month: 12, light: {}, today: "2026-12-07" });
    expect(v.svg).toContain('<g class="rose" transform="translate(8.5 -0.5) rotate(-90) scale(.6)" role="img" aria-label="Boussole : le haut du plan regarde vers l’est">');
    expect(v.svg).toContain(roseSvg());
  });

  it("has a red north needle and an N outside its disc", () => {
    const r = roseSvg();
    expect(r).toContain('<path d="M0 -.85L.24 0H-.24Z" fill="#b3261e"/>');
    expect(r).toContain('<text y="-1.12"');
    expect(r).toContain(">N</text>");
  });
});
