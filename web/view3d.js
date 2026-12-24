// The generated 3D view (SPEC §3.5): the core's model of the plan (src/core/model3d.js) drawn with three.js, loaded
// only when « Vue 3D » opens. Walls stop at the window openings; an invisible ceiling still casts its shadow, so the
// real sun of the month and the hour enters only through the windows. Rendered on demand, never in a loop.
import * as THREE from '/vendor/three/three.module.js';
import { buildModel } from '/core/model3d.js';
import { roseSvg, USAGE_COLOR } from '/view.js';
import { cameraPosition, dragOrbit, initialOrbit, zoomOrbit } from '/orbit.js';
import { screenNorth } from '/core/compass.js';
import { toward } from '/core/sun.js';

const LIGHT_HEX = { forte: 0xf5b700, moyenne: 0xf7d872, faible: 0xc9ced8 };

/**
 * A room's floor or ceiling at height `y`, `grow` metres wider: a plane over its box, or its polygon's shape (drawn
 * in x and −z, then laid flat, so the plan's y becomes the scene's z), grown from the box's centre.
 * @param {{x: number, z: number, sx: number, sz: number, points: [number, number][] | null}} f
 * @param {number} y
 * @param {number} grow
 * @param {THREE.Material} material
 */
function flat(f, y, grow, material) {
  if (!f.points) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(f.sx + grow, f.sz + grow), material);
    m.rotation.x = -Math.PI / 2;
    m.position.set(f.x, y, f.z);
    return m;
  }
  const kx = (f.sx + grow) / f.sx, kz = (f.sz + grow) / f.sz;
  const shape = new THREE.Shape(f.points.map(([px, pz]) => new THREE.Vector2(f.x + (px - f.x) * kx, -(f.z + (pz - f.z) * kz))));
  const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
  m.rotation.x = -Math.PI / 2;
  m.position.set(0, y, 0);
  return m;
}

/**
 * A 3D view in `stage` (its canvas is added there).
 * @param {HTMLElement} stage
 */
export function create3d(stage) {
  const canvas = document.createElement('canvas');
  canvas.className = 'view3d';
  canvas.setAttribute('aria-label', 'Vue 3D du logement');
  stage.appendChild(canvas);
  // The compass rose over the scene (SPEC §3.6): it turns with the camera so its N keeps pointing to true north.
  const rose = document.createElement('div');
  rose.className = 'rose3d';
  rose.setAttribute('role', 'img');
  rose.innerHTML = `<svg viewBox="-1.45 -1.45 2.9 2.9" aria-hidden="true">${roseSvg()}</svg>`;
  stage.appendChild(rose);
  let nord = 0;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 300);
  const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x8a7a66, 1.5);
  const sun = new THREE.DirectionalLight(0xfff1cf, 2.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  scene.add(hemi, sun, sun.target);
  const group = new THREE.Group();
  scene.add(group);

  const wallMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.9 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.25 });
  // The ceiling: drawn nowhere (no colour, no depth), but it casts the shadow that keeps the sun to the windows.
  const ceilingMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
  const groundMat = new THREE.MeshStandardMaterial({ color: 0xcfd6c4, roughness: 1 });

  let orbit = null;
  let model = null;

  function clear() {
    while (group.children.length) {
      const m = group.children.pop();
      m.geometry?.dispose();
      if (m.material && ![wallMat, glassMat, ceilingMat, groundMat].includes(m.material)) m.material.dispose();
    }
  }

  function render() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h || !orbit) return;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    camera.position.set(...cameraPosition(orbit));
    camera.lookAt(orbit.cx, 0, orbit.cz);
    renderer.render(scene, camera);
    rose.style.transform = `rotate(${screenNorth(orbit.th, nord).toFixed(1)}deg)`;
  }

  /**
   * Rebuilds the scene for a plan, a month and an hour.
   * @param {{rooms: any[], zones: any[], windows: any[], devices: any[]}} plan
   * @param {{latitude: number, nord: number, hauteur?: number}} home
   * @param {number} month
   * @param {number} hour
   * @param {Record<string, {cat: string}>} light each zone's light, for the discs on the floor
   * @param {boolean} dark the page's theme, for the sky
   */
  function update(plan, home, month, hour, light, dark) {
    clear();
    nord = home.nord;
    rose.setAttribute('aria-label', `Boussole : le haut du plan regarde ${toward(nord)}`);
    model = buildModel(plan, home, month, hour);
    orbit ??= initialOrbit(model);
    orbit = { ...orbit, cx: model.center.x, cz: model.center.z };
    for (const f of model.floors) {
      const m = flat(f, 0.001, 0, new THREE.MeshStandardMaterial({ color: new THREE.Color(USAGE_COLOR[f.usage] ?? USAGE_COLOR.autre), roughness: 1, side: THREE.DoubleSide }));
      m.receiveShadow = true;
      group.add(m);
    }
    for (const b of model.boxes) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(b.sx, b.sy, b.sz), b.kind === 'glass' ? glassMat : wallMat);
      m.position.set(b.x, b.y, b.z);
      m.rotation.y = b.ry;
      m.castShadow = b.kind === 'wall';
      m.receiveShadow = true;
      group.add(m);
    }
    for (const z of plan.zones) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.06, 20), new THREE.MeshStandardMaterial({ color: LIGHT_HEX[light[z.id]?.cat] ?? LIGHT_HEX.faible }));
      m.position.set(z.x, 0.04, z.y);
      group.add(m);
    }
    // One ceiling per room, a wall's thickness wider, so the shade stays inside the flat and no light leaks at the
    // tops of the walls.
    for (const f of model.floors) {
      const ceiling = flat(f, model.height, 0.1, ceilingMat);
      ceiling.castShadow = true;
      group.add(ceiling);
    }
    const c = model.ceiling;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(c.x, -0.01, c.z);
    ground.receiveShadow = true;
    group.add(ground);

    const s = model.sun, D = 40;
    sun.position.set(c.x + s.dir[0] * D, Math.max(0.5, s.dir[1] * D), c.z + s.dir[2] * D);
    sun.target.position.set(c.x, 0, c.z);
    // The sky's light keeps the shaded floors readable (their tint by use); the sun's patches stand out over it.
    sun.intensity = s.on ? 2.6 : 0;
    hemi.intensity = s.on ? 1.5 : 0.4;
    const sc = sun.shadow.camera, half = model.size;
    Object.assign(sc, { left: -half, right: half, top: half, bottom: -half, near: 0.5, far: 120 });
    sc.updateProjectionMatrix();
    scene.background = new THREE.Color(s.on ? (dark ? 0x1b2333 : 0xe8f0ff) : 0x0d1117);
    render();
    return s;
  }

  // The camera: a drag turns it, the wheel or a pinch zooms; one pointer at a time turns, two pinch.
  const pointers = new Map();
  let start = null;
  canvas.addEventListener('pointerdown', (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    start = { orbit, pts: new Map(pointers) };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !start?.orbit) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      const p0 = start.pts.get(e.pointerId);
      if (p0) orbit = dragOrbit(start.orbit, e.clientX - p0.x, e.clientY - p0.y);
    } else if (pointers.size === 2 && start.pts.size === 2) {
      const [a, b] = [...pointers.values()], [a0, b0] = [...start.pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y);
      if (d > 0 && d0 > 0) orbit = zoomOrbit(start.orbit, d0 / d);
    }
    render();
  });
  const up = (e) => { pointers.delete(e.pointerId); start = pointers.size ? { orbit, pts: new Map(pointers) } : null; };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); if (orbit) { orbit = zoomOrbit(orbit, e.deltaY > 0 ? 1.1 : 0.9); render(); } }, { passive: false });
  const resize = new ResizeObserver(() => render());
  resize.observe(stage);

  return {
    canvas,
    rose,
    update,
    render,
    /** Closer (a factor under 1) or farther: the + and − buttons, for a screen without a wheel. */
    zoom(factor) { if (orbit) { orbit = zoomOrbit(orbit, factor); render(); } },
    dispose() { resize.disconnect(); clear(); renderer.dispose(); canvas.remove(); rose.remove(); },
  };
}
