import { describe, expect, it } from "vitest";
import { cameraPosition, dragOrbit, hourLabel, initialOrbit, PHI_MAX, PHI_MIN, RAD_MAX, RAD_MIN, zoomOrbit } from "../web/orbit.js";

const model = { center: { x: 4, z: 3 }, size: 10 };

describe("the 3D view's orbit camera", () => {
  it("opens above the plan's centre, far enough to see it whole", () => {
    const o = initialOrbit(model);
    expect(o).toMatchObject({ cx: 4, cz: 3, rad: 15 });
    const [x, y, z] = cameraPosition(o);
    expect(y).toBeGreaterThan(0);
    expect(Math.hypot(x - 4, y, z - 3)).toBeCloseTo(15, 9);
    expect(initialOrbit({ ...model, size: 100 }).rad).toBe(RAD_MAX);
    expect(initialOrbit({ ...model, size: 1 }).rad).toBe(RAD_MIN);
  });

  it("turns with a sideways drag and tilts within its bounds", () => {
    const o = initialOrbit(model);
    expect(dragOrbit(o, 100, 0).th).toBeCloseTo(o.th - 0.8, 9);
    expect(dragOrbit(o, 0, 10_000).ph).toBe(PHI_MIN);
    expect(dragOrbit(o, 0, -10_000).ph).toBe(PHI_MAX);
    expect(dragOrbit(o, 0, 0)).toEqual(o);
  });

  it("zooms within its bounds", () => {
    const o = initialOrbit(model);
    expect(zoomOrbit(o, 0.5).rad).toBe(7.5);
    expect(zoomOrbit(o, 0.01).rad).toBe(RAD_MIN);
    expect(zoomOrbit(o, 100).rad).toBe(RAD_MAX);
  });

  it("says the hour and where the sun is, or that it has set", () => {
    expect(hourLabel(14.25, { on: true, alt: 38.4, az: 225 })).toBe("14 h 15 · soleil 38° vers le sud-ouest");
    expect(hourLabel(5, { on: false, alt: -10, az: 60 })).toBe("5 h 00 · soleil couché");
    expect(hourLabel(16, { on: true, alt: 46, az: 270 })).toBe("16 h 00 · soleil 46° vers l’ouest");
  });
});
