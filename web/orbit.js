// The 3D view's orbit camera and its labels, without three.js (so the tests read them): a camera on a sphere around
// the plan's centre, turned by a drag, zoomed by the wheel or a pinch.
import { toward } from '/core/sun.js';

/** The polar angle's bounds (radians from straight up) and the distance's bounds (metres). */
export const PHI_MIN = 0.2;
export const PHI_MAX = 1.45;
export const RAD_MIN = 4;
export const RAD_MAX = 60;

/**
 * @typedef {{th: number, ph: number, rad: number, cx: number, cz: number}} Orbit
 */

/**
 * The orbit a scene opens on: seen from the south-east and above, far enough to see the whole plan.
 * @param {{center: {x: number, z: number}, size: number}} model
 * @returns {Orbit}
 */
export function initialOrbit(model) {
  return { th: 0.6, ph: 0.95, rad: Math.max(RAD_MIN, Math.min(RAD_MAX, model.size * 1.5)), cx: model.center.x, cz: model.center.z };
}

/**
 * The camera's position for an orbit.
 * @param {Orbit} o
 * @returns {[number, number, number]}
 */
export function cameraPosition(o) {
  return [o.cx + o.rad * Math.sin(o.ph) * Math.sin(o.th), o.rad * Math.cos(o.ph), o.cz + o.rad * Math.sin(o.ph) * Math.cos(o.th)];
}

/**
 * The orbit after a drag of (dx, dy) pixels from where it started: sideways turns, up and down tilts, within bounds.
 * @param {Orbit} start
 * @param {number} dx
 * @param {number} dy
 * @returns {Orbit}
 */
export function dragOrbit(start, dx, dy) {
  return { ...start, th: start.th - dx * 0.008, ph: Math.max(PHI_MIN, Math.min(PHI_MAX, start.ph - dy * 0.006)) };
}

/**
 * The orbit after a zoom: a factor above 1 moves away, below 1 comes closer, within bounds.
 * @param {Orbit} o
 * @param {number} factor
 * @returns {Orbit}
 */
export function zoomOrbit(o, factor) {
  return { ...o, rad: Math.max(RAD_MIN, Math.min(RAD_MAX, o.rad * factor)) };
}

/**
 * The hour slider's label: « 14 h 15 · soleil 38° vers le sud-ouest », or « couché ».
 * @param {number} hour decimal
 * @param {{on: boolean, alt: number, az: number}} sun
 */
export function hourLabel(hour, sun) {
  const h = Math.floor(hour), m = Math.round((hour - h) * 60);
  const t = `${h} h ${String(m).padStart(2, '0')}`;
  return sun.on ? `${t} · soleil ${Math.round(sun.alt)}° ${toward(sun.az)}` : `${t} · soleil couché`;
}
