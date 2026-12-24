// Maison's page: what it draws, as text, from the state (no DOM here, so the tests read it). The plan is SVG in
// metres, y pointing down; each zone, window and appliance carries data-k / data-id for the pointer handlers in app.js.
import { bounds, inRoom, isPolygon, outline, roomArea, TEMPLATES, wallOf, walls, windowCenter, windowFacing } from '/core/plan.js';
import { centroid } from '/core/polygon.js';
import { cardinal, solarNoon, toward } from '/core/sun.js';
import { DEVICE_TYPES, isLate, nextDate } from '/core/care.js';
import { SEASONS, windowLight, zoneCalendar } from '/core/light.js';
import { heatColor, SCALES } from '/core/heatmap.js';
import { planRoseTurn } from '/core/compass.js';
import { CATEGORIES, FILE_KINDS, inventoryTotal, searchItems, warranty, WARRANTY_SOON } from '/core/inventory.js';
import { SAISONS, seasonOf } from '/core/seasons.js';
import { CONTROLLABLE, LOCAL_EVENTS, SCENE_EVENTS, suggestAddress } from '/core/scenes.js';

/** Every moment a scene can start on: the other apps' events and Maison's own (arrival, departure, the sun). */
const TRIGGERS = { ...LOCAL_EVENTS, ...SCENE_EVENTS };
import { DEFAULTS, KINDS } from '/core/automations.js';
import { scanSummary } from '/core/scan.js';
import { luxCategory } from '/core/sensors.js';

/** @typedef {Record<string, string>} Names */
export const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** @type {Names} */
export const USAGE_COLOR = { salon: '#dbe6ff', cuisine: '#ffe9c7', chambre: '#e6dcff', bureau: '#d8f3e6', sdb: '#d6f0fb', entree: '#eceff4', autre: '#f1f1f1' };
/** @type {Names} */
export const USAGE_NAME = { salon: 'Salon', cuisine: 'Cuisine', chambre: 'Chambre', bureau: 'Bureau', sdb: 'Salle de bain', entree: 'Entrée', autre: 'Autre' };
/** @type {Names} */
export const WALL_NAME = { n: 'haut', e: 'droite', s: 'bas', w: 'gauche' };
/** @type {Names} */
const LIGHT_COLOR = { forte: '#f5b700', moyenne: '#f7d872', faible: '#c9ced8' };
/** @type {Names} */
const DEVICE_NAME = DEVICE_TYPES;
/** @type {Record<string, [number, number]>} */
const LABEL_OFFSET = { n: [0, -0.38], s: [0, 0.5], e: [0.5, 0.1], w: [-0.5, 0.1] };

/**
 * Text for HTML.
 * @param {unknown} v
 */
export function esc(v) {
  /** @type {Names} */
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(v ?? '').replace(/[&<>"']/g, (c) => map[c] ?? c);
}

/** @param {number} v */
const r2 = (v) => Math.round(v * 100) / 100;
/** @param {any} r a room */
const area = (r) => Math.round(roomArea(r) * 10) / 10;

/**
 * Where a room's name goes: its centroid, or its bounding box's centre when the centroid falls outside (a U).
 * @param {any} r
 */
function labelPoint(r) {
  if (!isPolygon(r)) return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  const c = centroid(outline(r));
  return inRoom(r, c.x, c.y) ? c : { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/**
 * A polygon room's handles, once selected: a disc on each vertex to drag (the selected one filled), a « + » in the
 * middle of each edge to add a vertex there.
 * @param {any} r
 * @param {number} selected the selected vertex, or −1
 */
export function vertexHandles(r, selected) {
  const pts = outline(r);
  let g = '';
  pts.forEach((a, i) => {
    const b = /** @type {[number, number]} */ (pts[(i + 1) % pts.length]), mx = r2((a[0] + b[0]) / 2), my = r2((a[1] + b[1]) / 2);
    g += `<g data-k="mid" data-id="${esc(r.id)}" data-i="${i}" class="handle"><circle cx="${mx}" cy="${my}" r=".16" fill="var(--bg)" stroke="var(--blue)" stroke-width=".03"/><path d="M${r2(mx - 0.08)} ${my}H${r2(mx + 0.08)}M${mx} ${r2(my - 0.08)}V${r2(my + 0.08)}" stroke="var(--blue)" stroke-width=".03"/></g>`;
  });
  pts.forEach((p, i) => {
    g += `<circle data-k="vertex" data-id="${esc(r.id)}" data-i="${i}" class="handle" cx="${r2(p[0])}" cy="${r2(p[1])}" r=".2" fill="${i === selected ? '#151a22' : 'var(--sun)'}" stroke="#151a22" stroke-width=".03"/>`;
  });
  return g;
}
/** @param {string} d */
const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** @param {number} h */
const hours = (h) => String(h).replace('.', ',');

/** The page's names of the display layers, and what each value means. */
export const LAYER_NAME = { lumiere: 'Lumière du mois', soleil: 'Soleil à l’heure', temp: 'Température', humidite: 'Humidité' };
/** @type {Record<string, string>} */
const LAYER_UNIT = { lumiere: '', soleil: '', temp: ' °C', humidite: ' %' };

/**
 * A display layer as SVG (SPEC §3.11): a square per cell, its colour from the core's scale (a neutral grey without a
 * value), kept inside the rooms' outlines, never catching the pointer.
 * @param {{rooms: any[]}} plan
 * @param {import('/core/heatmap.js').HeatLayer} heat
 */
export function heatSvg(plan, heat) {
  const clip = plan.rooms.map((r) => `<polygon points="${outline(r).map((p) => `${r2(p[0])},${r2(p[1])}`).join(' ')}"/>`).join('');
  const half = heat.step / 2, side = r2(heat.step + 0.01);
  let cells = '';
  for (const c of heat.cells) {
    cells += `<rect x="${r2(c.x - half)}" y="${r2(c.y - half)}" width="${side}" height="${side}" fill="${heatColor(heat.layer, c.value)}" fill-opacity=".85"/>`;
  }
  return `<defs><clipPath id="heat-clip">${clip}</clipPath></defs><g class="heat" clip-path="url(#heat-clip)" pointer-events="none" data-layer="${esc(heat.layer)}">${cells}</g>`;
}

/**
 * The layer's legend: its scale as a gradient with its ends, and where the values come from.
 * @param {import('/core/heatmap.js').HeatLayer} heat
 * @param {{month: number, hourLabel?: string}} o
 */
export function heatLegend(heat, o) {
  const stops = SCALES[heat.layer], unit = LAYER_UNIT[heat.layer] ?? '';
  const first = /** @type {[number, string]} */ (stops[0]), last = /** @type {[number, string]} */ (stops[stops.length - 1]);
  const span = last[0] - first[0];
  const grad = stops.map(([v, c]) => `${c} ${Math.round(((v - first[0]) / span) * 100)}%`).join(', ');
  const ends = heat.layer === 'lumiere' ? ['faible', 'forte'] : heat.layer === 'soleil' ? ['ombre', 'soleil direct'] : [`${hours(first[0])}${unit}`, `${hours(last[0])}${unit}`];
  const what = heat.layer === 'lumiere' ? `Lumière estimée en ${MOIS[o.month - 1]}, d’après les fenêtres`
    : heat.layer === 'soleil' ? `Taches de soleil sur le sol${o.hourLabel ? ` à ${esc(o.hourLabel)}` : ''}, en ${MOIS[o.month - 1]}`
    : heat.readings?.length ? `Dernière mesure de chaque pièce (${heat.readings.map((r) => `${hours(r.valeur)}${unit} le ${esc(fmtDay(r.date))}`).join(', ')})`
    : 'Aucune mesure saisie : ajoute-en une dans le panneau d’une pièce';
  const chip = heat.layer === 'lumiere' || heat.layer === 'soleil' ? 'estimation' : esc(heat.source);
  return `<span class="legend"><span class="bar" style="background:linear-gradient(90deg, ${grad})"></span><span>${ends[0]}</span><span>${ends[1]}</span></span> ${what} <span class="chip">${chip}</span>`;
}

/**
 * The compass rose, radius 1 around the origin, its N up (the caller turns it to north): a disc, the north needle in
 * red, the south one grey, ticks east and west, and the N outside the disc. The 2D plan scales it into its corner;
 * the 3D view shows it over the scene.
 */
export function roseSvg() {
  return '<circle r="1" fill="var(--bg)" fill-opacity=".9" stroke="var(--line)" stroke-width=".06"/>'
    + '<path d="M.7 0H.95M-.7 0H-.95M0 .7V.95" stroke="var(--mute)" stroke-width=".08"/>'
    + '<path d="M0 -.85L.24 0H-.24Z" fill="#b3261e"/><path d="M0 .85L.24 0H-.24Z" fill="var(--mute)"/>'
    + '<text y="-1.12" text-anchor="middle" font-size=".5" font-weight="800" fill="var(--ink)">N</text>';
}

/**
 * The plan as SVG: its viewBox and its content.
 * @param {{rooms: any[], zones: any[], windows: any[], devices: any[], doors?: any[], furniture?: any[]}} plan
 * @param {{home: {latitude: number, nord: number}, month: number, light: Record<string, {cat: string, hours: number}>,
 *   today: string, sel?: {k: string, id: string} | null, highlight?: Record<string, 'oui' | 'possible'> | null,
 *   heat?: import('/core/heatmap.js').HeatLayer | null}} o with a display layer, its cells go under the rooms, whose
 *   colours then fade
 */
export function planSvg(plan, o) {
  const b = bounds(plan.rooms);
  const sel = o.sel ?? null;
  /** @param {string} k @param {string} id */
  const is = (k, id) => sel && sel.k === k && sel.id === id;
  let g = `<defs><pattern id="grid" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" stroke="var(--line)" stroke-width=".02"/></pattern></defs>`;
  g += `<rect x="${r2(b.x0)}" y="${r2(b.y0)}" width="${r2(b.x1 - b.x0)}" height="${r2(b.y1 - b.y0)}" fill="url(#grid)"/>`;
  if (o.heat) g += heatSvg(plan, o.heat);
  for (const r of plan.rooms) {
    const s = is('room', r.id) || (sel?.k === 'vertex' && sel.id === r.id), poly = isPolygon(r);
    // the name shrinks to fit its room (about 0.6 em a letter), never below a readable size
    const fs = r2(Math.max(0.18, Math.min(0.34, (r.w * 0.9) / (Math.max(1, String(r.nom).length) * 0.6))));
    const at = labelPoint(r);
    const stroke = `fill="${USAGE_COLOR[r.usage] ?? USAGE_COLOR.autre}" fill-opacity="${o.heat ? '.12' : '.85'}" stroke="var(--blue)" stroke-width="${s ? 0.09 : 0.06}"${s ? ' stroke-dasharray=".25 .12"' : ''}`;
    const shape = poly ? `<polygon points="${outline(r).map((p) => `${r2(p[0])},${r2(p[1])}`).join(' ')}" ${stroke}/>`
      : `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" ${stroke}/>`;
    g += `<g data-k="room" data-id="${esc(r.id)}" class="room">${shape}`
      + `<text x="${r2(at.x)}" y="${r2(at.y)}" text-anchor="middle" font-size="${fs}" font-weight="800" fill="#151a22">${esc(r.nom)}</text>`
      + `<text x="${r2(at.x)}" y="${r2(at.y + 0.42)}" text-anchor="middle" font-size=".26" fill="#5a6473">${String(area(r)).replace('.', ',')} m²</text></g>`;
    if (s && !poly) g += `<rect data-k="handle" data-id="${esc(r.id)}" class="handle" x="${r2(r.x + r.w - 0.22)}" y="${r2(r.y + r.h - 0.22)}" width=".44" height=".44" rx=".08" fill="var(--sun)" stroke="#151a22" stroke-width=".03"/>`;
    if (s && poly) g += vertexHandles(r, sel?.k === 'vertex' ? /** @type {any} */ (sel).i : -1);
  }
  // the furniture a scan brought (SPEC §3.17): grey rectangles under everything else, never in the way of a finger
  for (const f of plan.furniture ?? []) {
    g += `<g class="meuble" pointer-events="none" transform="translate(${r2(f.x)} ${r2(f.y)}) rotate(${r2(f.angle)})"><rect x="${r2(-f.w / 2)}" y="${r2(-f.d / 2)}" width="${r2(f.w)}" height="${r2(f.d)}" rx=".04" fill="#fff" fill-opacity=".2" stroke="#8a94a6" stroke-width=".025"/>`
      + `<text y=".07" text-anchor="middle" font-size=".18" fill="#5a6473">${esc(f.nom)}</text></g>`;
  }
  // doors: a brown stroke on their wall, an opening without a door dashed
  for (const d of plan.doors ?? []) {
    const room = plan.rooms.find((r) => r.id === d.roomId);
    if (!room) continue;
    const dw = /** @type {any} */ (d), c = windowCenter(room, dw), wall = wallOf(room, dw);
    const ux = (wall.b[0] - wall.a[0]) / (wall.len || 1), uy = (wall.b[1] - wall.a[1]) / (wall.len || 1), half = d.largeur / 2;
    g += `<line class="porte" pointer-events="none" x1="${r2(c.x - ux * half)}" y1="${r2(c.y - uy * half)}" x2="${r2(c.x + ux * half)}" y2="${r2(c.y + uy * half)}" stroke="#a0703c" stroke-width=".14"${d.kind === 'ouverture' ? ' stroke-dasharray=".14 .1"' : ''}/>`;
  }
  for (const w of plan.windows) {
    const room = plan.rooms.find((r) => r.id === w.roomId);
    if (!room) continue;
    const c = windowCenter(room, w), wall = wallOf(room, w);
    const h = windowLight(w, o.home, o.month, room).hours;
    const ux = (wall.b[0] - wall.a[0]) / (wall.len || 1), uy = (wall.b[1] - wall.a[1]) / (wall.len || 1), half = w.largeur / 2;
    const line = `x1="${r2(c.x - ux * half)}" y1="${r2(c.y - uy * half)}" x2="${r2(c.x + ux * half)}" y2="${r2(c.y + uy * half)}"`;
    // a rectangle's labels keep v1's places; a polygon's sit outside its edge, along the normal
    const nb = (wall.normal * Math.PI) / 180;
    /** @type {[number, number]} */
    const off = isPolygon(room) ? [Math.sin(nb) * 0.5, -Math.cos(nb) * 0.45 + 0.08] : LABEL_OFFSET[w.mur] ?? [0, 0];
    g += `<g data-k="window" data-id="${esc(w.id)}" class="win"><line ${line} stroke="#7cc4ff" stroke-width="${is('window', w.id) ? 0.24 : 0.16}"/>`
      + `<text x="${r2(c.x + off[0])}" y="${r2(c.y + off[1])}" text-anchor="middle" font-size=".24" font-weight="600" fill="var(--ink)">☀ ${hours(h)} h</text></g>`;
  }
  for (const z of plan.zones) {
    const l = o.light[z.id], hl = o.highlight?.[z.id];
    const ring = hl ? `<circle cx="${z.x}" cy="${z.y}" r=".42" fill="none" stroke="${'#1f9d55'}" stroke-width=".07"${hl === 'possible' ? ' stroke-dasharray=".12 .08"' : ''}/>` : '';
    g += `<g data-k="zone" data-id="${esc(z.id)}" class="zone">${ring}<circle cx="${z.x}" cy="${z.y}" r=".26" fill="${LIGHT_COLOR[l?.cat ?? 'faible']}" stroke="#151a22" stroke-width="${is('zone', z.id) ? 0.07 : 0.03}"/>`
      + `<text x="${r2(z.x + 0.36)}" y="${r2(z.y + 0.09)}" font-size=".24" font-weight="600" fill="#151a22" paint-order="stroke" stroke="#fff" stroke-width=".08">${esc(z.nom)}</text></g>`;
  }
  for (const d of plan.devices) {
    const late = d.taches.some((/** @type {{id: string, t: string, jours: number, dernier: string}} */ t) => isLate(t, o.today));
    g += `<g data-k="device" data-id="${esc(d.id)}" class="device"><rect x="${r2(d.x - 0.2)}" y="${r2(d.y - 0.2)}" width=".4" height=".4" rx=".06" fill="${late ? '#f59e0b' : '#fff'}" stroke="#151a22" stroke-width="${is('device', d.id) ? 0.07 : 0.03}"/>`
      + `<text x="${d.x}" y="${r2(d.y + 0.09)}" text-anchor="middle" font-size=".24" font-weight="800" fill="#151a22">${esc((DEVICE_NAME[d.type] ?? '?')[0])}</text></g>`;
  }
  // the compass rose in the top right corner, its N turned to true north (SPEC §3.6)
  const cx = r2(b.x1 - 0.7), cy = r2(b.y0 + 0.7);
  g += `<g class="rose" transform="translate(${cx} ${cy}) rotate(${planRoseTurn(o.home.nord)}) scale(.6)" role="img" aria-label="Boussole : le haut du plan regarde ${toward(o.home.nord)}">${roseSvg()}</g>`;
  return { viewBox: `${r2(b.x0)} ${r2(b.y0)} ${r2(b.x1 - b.x0)} ${r2(b.y1 - b.y0)}`, svg: g };
}

/** @param {Record<string, string>} map @param {string} v */
const opt = (map, v) => Object.entries(map).map(([k, l]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(l)}</option>`).join('');
/** @param {string} label @param {string} input */
const field = (label, input) => `<label class="f">${label}${input}</label>`;
/** @param {string} a @param {string} id @param {string} label */
const del = (a, id, label) => `<button class="btn ghost danger" data-a="${a}" data-id="${esc(id)}">${label}</button>`;

/**
 * The side panel for the selection, or the home's settings when nothing is selected.
 * @param {{plan: {rooms: any[], zones: any[], windows: any[], devices: any[]}, home: any, sel: {k: string, id: string} | null, month: number, light: Record<string, any>,
 *   today: string, compass?: {state: string, heading?: number | null, message?: string},
 *   readings?: {readings: any[], feelings: any[]}}} s
 */
export function panelHtml(s) {
  const { plan, home, sel, month } = s;
  /** @param {any[]} list */
  const find = (list) => (sel ? list.find((/** @type {{id: string}} */ o) => o.id === sel.id) : undefined);
  if (sel?.k === 'vertex' && find(plan.rooms)) {
    const r = find(plan.rooms), pts = outline(r), i = /** @type {any} */ (sel).i, p = pts[i];
    if (p) {
      return `<h3>${esc(r.nom)} · point ${i + 1} sur ${pts.length}</h3><p class="hint">x ${hours(p[0])} m · y ${hours(p[1])} m. Glisse-le sur le plan ; le « + » au milieu d’un mur ajoute un point.</p>
${pts.length > 3 ? `<button class="btn ghost danger" data-a="delVertex" data-id="${esc(r.id)}" data-i="${i}">Supprimer ce point</button>` : '<p class="hint">Une pièce garde au moins trois points.</p>'}
<button class="btn ghost" data-a="selRoom" data-id="${esc(r.id)}">Revenir à la pièce</button>`;
    }
  }
  if ((sel?.k === 'room' || sel?.k === 'vertex') && find(plan.rooms)) {
    const r = find(plan.rooms), ws = plan.windows.filter((w) => w.roomId === r.id), poly = isPolygon(r);
    const shape = poly
      ? `<p class="hint">Forme libre, ${outline(r).length} points : glisse un point jaune pour déformer la pièce, touche un « + » pour en ajouter un.</p><button class="btn ghost" data-a="toRect" data-id="${esc(r.id)}">Revenir au rectangle</button>`
      : `<button class="btn ghost" data-a="toPolygon" data-id="${esc(r.id)}">Forme libre (pièce en L, mur en biais…)</button>`;
    return `<h3>${esc(r.nom)}</h3>${field('Nom', `<input data-room="nom" value="${esc(r.nom)}" maxlength="40">`)}${field('Usage', `<select data-room="usage">${opt(USAGE_NAME, r.usage)}</select>`)}
<div class="g2">${field(poly ? 'Largeur hors tout (m)' : 'Largeur (m)', `<input data-room="w" type="number" step=".1" min="1" value="${r.w}">`)}${field(poly ? 'Profondeur hors tout (m)' : 'Profondeur (m)', `<input data-room="h" type="number" step=".1" min="1" value="${r.h}">`)}</div>
${shape}
<b>Fenêtres</b>${ws.map((w) => windowBox(w, home, month, r)).join('') || '<p class="hint">Aucune fenêtre.</p>'}
<button class="btn ghost" data-a="addWindow" data-id="${esc(r.id)}">+ Fenêtre</button>
${scannedBox(plan, r.id)}${readingsBox(r.id, s.readings ?? { readings: [], feelings: [] })}${del('delRoom', r.id, 'Supprimer la pièce')}`;
  }
  if (sel?.k === 'window') {
    const w = find(plan.windows), r = w && plan.rooms.find((o) => o.id === w.roomId);
    if (w && r) return `<h3>Fenêtre</h3>${windowBox(w, home, month, r)}`;
  }
  if (sel?.k === 'zone' && find(plan.zones)) {
    const z = find(plan.zones), room = plan.rooms.find((r) => r.id === z.roomId), l = s.light[z.id];
    const cal = zoneCalendar(z, plan, home);
    return `<h3>${esc(z.nom)}</h3><p class="hint">${esc(room?.nom ?? '')}</p>${field('Nom', `<input data-zone="nom" value="${esc(z.nom)}" maxlength="40">`)}
${measuredBox(s.readings?.readings ?? [], z.id)}<div class="box">En ${MOIS[month - 1]} : <span class="chip l-${esc(l?.cat)}">lumière ${esc(l?.cat)}</span> · soleil direct ≈ ${hours(l?.hours ?? 0)} h <span class="chip">${home.calage ? 'estimation calée' : 'estimation'}</span>${l?.lux !== undefined ? ` · ≈ ${l.lux} lx en plein jour` : ''}</div>
${calageBox(home.calage, z.id, z.roomId)}
<div class="box">${cal.map((/** @type {{month: number, light: {cat: string, hours: number}}} */ c) => `<div class="cal"><span>${MOIS[c.month - 1]}</span><span><span class="chip l-${c.light.cat}">${c.light.cat}</span> ${hours(c.light.hours)} h</span></div>`).join('')}</div>
<p class="hint">Estimation à partir de l’orientation, de la taille des fenêtres et de la distance (saisons : ${SEASONS.map((/** @type {number} */ m) => MOIS[m - 1]).join(', ')}). Un capteur posé dans la zone (« Capteurs », onglet Domotique) donne la mesure au-dessus.</p>${del('delZone', z.id, 'Supprimer la zone')}`;
  }
  if (sel?.k === 'device' && find(plan.devices)) {
    const d = find(plan.devices);
    return `<h3>${esc(d.nom)}</h3>${field('Nom', `<input data-device="nom" value="${esc(d.nom)}" maxlength="60">`)}${field('Type', `<select data-device="type">${opt(DEVICE_TYPES, d.type)}</select>`)}
<b>Tâches</b>${d.taches.map((/** @type {{id: string, t: string, jours: number, dernier: string}} */ t) => `<div class="box">${esc(t.t)} · tous les ${t.jours} j<br><span class="${isLate(t, s.today) ? 'late' : ''}">Prochaine fois : ${esc(fmtDay(nextDate(t)))}</span></div>`).join('') || '<p class="hint">Aucune tâche.</p>'}
<button class="btn ghost" data-a="goCare" data-id="${esc(d.id)}">Tâches et étiquette dans Entretien</button>${del('delDevice', d.id, 'Supprimer l’appareil')}`;
  }
  const c = s.compass ?? { state: 'idle' };
  const compassBox = c.state === 'reading' ? '<p class="hint">Tiens le téléphone à plat, pointé vers l’extérieur à travers le mur du haut du plan…</p>'
    : c.state === 'ready' && typeof c.heading === 'number' ? `<div class="box">Le mur du haut regarde <b>${toward(c.heading)}</b> (${Math.round(c.heading)}°). <button class="btn" data-a="compassApply">Appliquer</button></div>`
    : c.message ? `<p class="hint">${esc(c.message)}</p>` : '';
  return `<h3>Réglages</h3>${field('Nom du logement', `<input data-home="nom" value="${esc(home.nom)}" maxlength="60">`)}
<div class="g2">${field(`Latitude (°)`, `<input data-home="latitude" type="number" step=".01" min="-90" max="90" value="${home.latitude}">`)}${field(`Longitude (°, est +)`, `<input data-home="longitude" type="number" step=".01" min="-180" max="180" value="${home.longitude ?? ''}" placeholder="à saisir">`)}</div>
<p class="hint">${noonHint(home, month)}</p><button class="btn ghost" data-a="locate">Utiliser la position de cet appareil</button>
${field(`Orientation : le haut du plan regarde <b>${toward(home.nord)}</b> (${home.nord}°)`, `<input data-home="nord" type="range" min="0" max="359" value="${home.nord}">`)}
<button class="btn ghost" data-a="compass">Utiliser la boussole</button>${compassBox}
${field('Hauteur sous plafond (m)', `<input data-home="hauteur" type="number" step=".1" min="1.8" max="6" value="${home.hauteur}">`)}
<p class="hint">Rien ne quitte l’appareil : la position et la boussole servent seulement à régler le soleil.</p>`;
}

/**
 * « Midi solaire à 13 h 50 en juin », or why the clock still takes noon at 13:00.
 * @param {{longitude?: number | null, timeZone?: string}} home
 * @param {number} month
 */
export function noonHint(home, month) {
  if (home.longitude === undefined || home.longitude === null) return 'Sans longitude, le midi solaire est pris à 13 h : saisis-la pour suivre l’heure d’été et ta position.';
  const t = Math.round(solarNoon(month, home) * 60);
  return `Midi solaire à ${Math.floor(t / 60)} h ${String(t % 60).padStart(2, '0')} en ${MOIS[month - 1]} (heure légale, ${esc(home.timeZone ?? 'Europe/Paris')}).`;
}

/** @type {Names} */
export const RIDEAU_NAME = { '': 'Aucun', voilage: 'Voilage tiré le jour', occultant: 'Occultant, ouvert le jour' };

/**
 * A window's fields, its obstacles, its facing and its hours of sun in the month. A polygon room's window picks its
 * wall among the edges, each named by its number, the way it faces and its length.
 * @param {import('/core/types.js').Window} w
 * @param {import('/core/types.js').Home} home
 * @param {number} month
 * @param {import('/core/types.js').Room} room
 */
function windowBox(w, home, month, room) {
  /** @type {import('/core/types.js').Obstacles} */
  const o = w.obstacles ?? {};
  const face = windowFacing(room, w, home.nord);
  /** @param {string} path @param {string} label @param {number | undefined} v @param {string} attrs */
  const num = (path, label, v, attrs) => field(label, `<input data-obstacle="${path}" data-id="${esc(w.id)}" type="number" ${attrs} value="${v ?? ''}">`);
  const wallField = isPolygon(room) ? `<select data-window="arete" data-id="${esc(w.id)}">${opt(edgeNames(room, home.nord), String(wallOf(room, w).i))}</select>`
    : `<select data-window="mur" data-id="${esc(w.id)}">${opt(WALL_NAME, w.mur)}</select>`;
  return `<div class="box"><div class="g2">${field('Mur', wallField)}${field('Largeur (m)', `<input data-window="largeur" data-id="${esc(w.id)}" type="number" step=".1" min=".3" value="${w.largeur}">`)}</div>
${field('Position sur le mur', `<input data-window="pos" data-id="${esc(w.id)}" type="range" min=".05" max=".95" step=".05" value="${w.pos}">`)}
<details class="obst"${w.obstacles ? ' open' : ''}><summary>Obstacles${w.obstacles ? ' ✓' : ''}</summary>
<div class="g2">${num('visAVis.distance', 'Immeuble en face : distance (m)', o.visAVis?.distance, 'step="1" min="1" max="500"')}${num('visAVis.hauteur', 'Il dépasse la fenêtre de (m)', o.visAVis?.hauteur, 'step=".5" min="0" max="200"')}</div>
<div class="g2">${num('balcon.profondeur', 'Balcon au-dessus : profondeur (m)', o.balcon?.profondeur, 'step=".1" min=".2" max="5"')}${field('Rideau', `<select data-obstacle="rideau" data-id="${esc(w.id)}">${opt(RIDEAU_NAME, o.rideau ?? '')}</select>`)}</div>
</details>
<div>Orientée <b>${cardinal(face)}</b> · ☀ ${hours(windowLight(w, home, month, room).hours)} h de soleil direct en ${MOIS[month - 1]} <span class="chip">estimation</span></div>
${del('delWindow', w.id, 'Retirer')}</div>`;
}

/**
 * A polygon room's edges for the wall picker: « Mur 2 · sud-est · 2,8 m ».
 * @param {import('/core/types.js').Room} room
 * @param {number} nord
 * @returns {Names}
 */
export function edgeNames(room, nord) {
  return Object.fromEntries(walls(room).map((w) => [String(w.i), `Mur ${w.i + 1} · ${cardinal(w.normal + nord)} · ${hours(Math.round(w.len * 10) / 10)} m`]));
}

/** The facing building's field left empty when the other is filled: a street's width, no higher than the window. */
export const VIS_DEFAULT = { distance: 20, hauteur: 0 };

/**
 * A window's obstacles after one of its fields changed. An emptied field drops its obstacle; the facing building's
 * other field, still empty, takes its default (shown in the field once saved); nothing left is null.
 * @param {any} current the window's obstacles, or null
 * @param {string} path `visAVis.distance`, `visAVis.hauteur`, `balcon.profondeur` or `rideau`
 * @param {string} raw the field's value
 * @returns {any}
 */
export function obstaclesWith(current, path, raw) {
  /** @type {Record<string, any>} */
  const o = { ...(current ?? {}) };
  const [k = '', sub] = path.split('.');
  if (raw === '') delete o[k];
  else if (!sub) o[k] = raw;
  else if (k === 'visAVis') o.visAVis = { ...VIS_DEFAULT, ...o.visAVis, [sub]: Number(raw) };
  else o[k] = { [sub]: Number(raw) };
  return Object.keys(o).length ? o : null;
}

/**
 * The setup offered on a plan not started: one button per template.
 * @param {{rooms: any[], zones: any[], windows: any[], devices: any[]}} plan
 */
export function templatesHtml(plan) {
  return startTemplates(plan);
}

/**
 * A scan as a plan to draw: its rooms, windows, doors and furniture with ids of their own, nothing else.
 * @param {import('/core/scan.js').ScanPlan} s
 */
export function scanAsPlan(s) {
  const rooms = s.rooms.map((r, i) => {
    const xs = r.forme.map((p) => p[0]), ys = r.forme.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { id: `scan-${i}`, nom: r.nom, usage: r.usage, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, forme: r.forme };
  });
  /** @param {{room: number, arete: number}} o */
  const mur = (o) => walls(/** @type {any} */ (rooms[o.room]))[o.arete]?.mur ?? 'n';
  return {
    rooms,
    zones: [],
    devices: [],
    windows: s.windows.map((w, i) => ({ id: `scan-w${i}`, roomId: `scan-${w.room}`, mur: mur(w), pos: w.pos, largeur: w.largeur, arete: w.arete, obstacles: null })),
    doors: s.doors.map((d, i) => ({ id: `scan-d${i}`, roomId: `scan-${d.room}`, mur: mur(d), pos: d.pos, largeur: d.largeur, arete: d.arete, kind: d.kind })),
    furniture: s.furniture.map((f, i) => ({ ...f, id: `scan-f${i}`, roomId: `scan-${f.room}` })),
  };
}

/**
 * A scan's preview before anything is saved (SPEC §5.4g): what it holds, its warnings, its drawing, and the choice
 * to add it beside the plan or replace the plan's rooms (offered only while the plan is not started).
 * A plan Claude read from a photo (SPEC §3.18) comes the same way, its image beside it to compare.
 * @param {{scan: import('/core/scan.js').ScanPlan, name: string, remplacer: boolean, image?: string}} p
 * @param {{home: {latitude: number, nord: number}, month: number, today: string}} o
 */
export function scanPreviewHtml(p, o) {
  const s = scanSummary(p.scan), v = planSvg(scanAsPlan(p.scan), { ...o, light: {}, sel: null });
  const n = (/** @type {number} */ k, /** @type {string} */ w) => `${k} ${w}${k > 1 ? 's' : ''}`;
  const photo = p.scan.source === 'photo';
  const what = photo ? `<b>Plan proposé par Claude pour « ${esc(p.name)} »</b>` : `<b>Scan « ${esc(p.name)} »</b> (${p.scan.source === 'dxf' ? 'DXF' : 'RoomPlan'})`;
  return `<div class="box start scan">${what}${photo ? ' ' : ' : '}${n(s.pieces, 'pièce')}, ${String(s.surface).replace('.', ',')} m², ${n(s.fenetres, 'fenêtre')}, ${n(s.portes, 'porte')}${photo ? '' : `, ${n(s.meubles, 'meuble')}`}.
${p.scan.warnings.map((w) => `<span class="late">${esc(w)}</span>`).join('<br>')}
<div class="scan-pair"><svg class="scan-svg" viewBox="${v.viewBox}" role="img" aria-label="Aperçu du ${photo ? 'plan proposé' : 'scan'}">${v.svg}</svg>${p.image ? `<img class="scan-img" src="${esc(p.image)}" alt="L’image envoyée à Claude">` : ''}</div>
${photo ? '<span class="hint">Compare avec ton image : une fois ajoutées, les pièces se corrigent sur le plan (coins, murs, fenêtres).</span>' : ''}
<div class="row"><button class="btn" data-a="scanAdd">Ajouter au plan</button>${p.remplacer ? '<button class="btn ghost" data-a="scanReplace">Remplacer les pièces du plan</button>' : ''}<button class="btn ghost" data-a="scanCancel">Annuler</button></div>
<span class="hint">${p.remplacer ? 'Rien n’est enregistré avant ton choix. « Remplacer » efface les pièces actuelles du plan.' : `Rien n’est enregistré avant ton choix. Le plan est commencé (zones, fenêtres, appareils ou photos) : ${photo ? 'le plan proposé' : 'le scan'} s’ajoute à côté, ses pièces ne remplacent rien.`}</span></div>`;
}

/** The reason the photo plan is off, as the page says it. @param {string} why */
export function aiOffText(why) {
  return /ANTHROPIC_API_KEY/.test(why) ? 'la clé ANTHROPIC_API_KEY n’est pas posée sur le serveur (son propriétaire l’ajoute lui-même)' : why;
}

/**
 * The consent asked before an image leaves the hub for Claude (SPEC §3.18): the image, what goes where, the day's
 * readings; or, with the feature off, why, and the hand-drawn way.
 * @param {{name: string, url: string, sending?: boolean, ai: {enabled: boolean, why: string, cap: number, used: number}}} p
 */
export function photoConsentHtml(p) {
  const img = `<img class="scan-img" src="${esc(p.url)}" alt="L’image choisie">`;
  if (!p.ai.enabled) {
    return `<div class="box start scan"><b>Plan depuis l’image « ${esc(p.name)} »</b>
<span class="late">Lecture par Claude désactivée sur ce hub : ${esc(aiOffText(p.ai.why))}.</span>
${img}<span class="hint">Dessine le plan à la main (« + Pièce »), l’image à côté.</span>
<div class="row"><button class="btn ghost" data-a="photoCancel">Fermer</button></div></div>`;
  }
  return `<div class="box start scan"><b>Plan depuis l’image « ${esc(p.name)} »</b>
<span>Claude (l’API d’Anthropic) lit cette image et propose les pièces, les fenêtres et les portes ; tu vérifies avant que rien ne soit enregistré.</span>
${img}<span class="hint">Seule cette image quitte le hub, réduite à 2400 px, vers Anthropic ; le hub ne la garde pas. Quelques centimes la lecture ; ${p.ai.used} sur ${p.ai.cap} aujourd’hui.</span>
<div class="row"><button class="btn" data-a="photoSend"${p.sending ? ' disabled' : ''}>${p.sending ? 'Claude lit le plan…' : 'J’accepte : envoyer à Claude'}</button><button class="btn ghost" data-a="photoCancel">Annuler</button></div></div>`;
}

/**
 * A room's doors and furniture (a scan brings them), each with its size and a « × » to remove it; nothing when it has none.
 * @param {{rooms: any[], doors?: any[], furniture?: any[]}} plan
 * @param {string} roomId
 */
export function scannedBox(plan, roomId) {
  const ds = (plan.doors ?? []).filter((d) => d.roomId === roomId), fs = (plan.furniture ?? []).filter((f) => f.roomId === roomId);
  if (!ds.length && !fs.length) return '';
  const m = (/** @type {number} */ v) => String(Math.round(v * 100) / 100).replace('.', ',');
  const line = (/** @type {string} */ text, /** @type {string} */ a, /** @type {string} */ id) => `<li>${text} <button class="btn ghost danger" data-a="${a}" data-id="${esc(id)}" aria-label="Retirer">×</button></li>`;
  return `<b>Portes et meubles</b><ul class="files">${ds.map((d) => line(`${d.kind === 'porte' ? 'Porte' : 'Ouverture'}, ${m(d.largeur)} m`, 'delDoor', d.id)).join('')}${fs.map((f) => line(`${esc(f.nom)}, ${m(f.w)} × ${m(f.d)} m${f.h ? `, ${m(f.h)} m de haut` : ''}`, 'delFurniture', f.id)).join('')}</ul>`;
}

/** @param {{rooms: any[], zones: any[], windows: any[], devices: any[]}} plan */
function startTemplates(plan) {
  if (plan.zones.length || plan.windows.length || plan.devices.length || plan.rooms.length > 1) return '';
  return `<div class="box start"><b>Prise en main</b> : pars d’un gabarit, puis déplace et redimensionne les pièces.
<div class="row">${Object.entries(TEMPLATES).map(([k, t]) => `<button class="btn ghost" data-a="template" data-g="${k}">${esc(t.label)}</button>`).join('')}</div></div>`;
}

/**
 * The morning card's lines.
 * @param {{label: string, text: string, source?: string}[]} lines
 */
export function morningHtml(lines) {
  return lines.map((l) => `<li><span>${esc(l.label)}</span><span>${esc(l.text)}${l.source === 'estimation' ? ' <span class="chip">estimation</span>' : ''}</span></li>`).join('');
}

/**
 * @typedef {{id: string, t: string, jours: number, dernier: string}} CareTask
 * @typedef {{id: string, roomId: string, type: string, nom: string, taches: CareTask[]}} CareDevice
 */

/**
 * The care screen (Entretien): one card per appliance, the soonest task first; each task with its next date,
 * « Fait », its frequency to change, its removal; a task to add; the appliance's label. `focus`, an appliance opened
 * from its label, comes first.
 * @param {{rooms: {id: string, nom: string}[], devices: CareDevice[]}} plan
 * @param {string} today
 * @param {string | null} [focus]
 * @param {boolean} [scanned] the appliance was opened from its label (not from the plan)
 */
export function careHtml(plan, today, focus = null, scanned = false) {
  if (!plan.devices.length) return '<p class="hint">Aucun appareil : pose-en un sur le plan (« + Appareil »), ses tâches viennent avec son type.</p>';
  /** @param {CareDevice} d */
  const soonest = (d) => d.taches.map((t) => nextDate(t)).sort()[0] ?? '9999-12-31';
  const devices = [...plan.devices].sort((a, b) => (a.id === focus ? -1 : b.id === focus ? 1 : soonest(a) < soonest(b) ? -1 : soonest(a) > soonest(b) ? 1 : a.nom.localeCompare(b.nom, 'fr')));
  return `<div class="cards">${devices.map((d) => {
    const room = plan.rooms.find((r) => r.id === d.roomId);
    const tasks = d.taches.map((t) => {
      const next = nextDate(t), late = isLate(t, today);
      return `<div class="task"><div><b>${esc(t.t)}</b><small class="${late ? 'late' : ''}">${late ? `À faire depuis le ${esc(fmtDay(next))}` : `Prochaine fois le ${esc(fmtDay(next))}`} · dernière fois le ${esc(fmtDay(t.dernier))}</small>
<label class="every">tous les <input data-task="jours" data-dev="${esc(d.id)}" data-id="${esc(t.id)}" type="number" min="1" max="3650" value="${t.jours}" aria-label="Fréquence en jours"> j</label></div>
<div class="row"><button class="btn" data-a="done" data-id="${esc(t.id)}">Fait</button><button class="btn ghost danger" data-a="delTask" data-dev="${esc(d.id)}" data-id="${esc(t.id)}">Retirer</button></div></div>`;
    }).join('') || '<p class="hint">Aucune tâche pour cet appareil.</p>';
    return `<article class="card${d.id === focus ? ' focus' : ''}" id="dev-${esc(d.id)}"><div class="card-h"><div><h3>${esc(d.nom)}</h3><span class="hint">${esc(DEVICE_NAME[d.type] ?? d.type)} · ${esc(room?.nom ?? '')}</span></div>
<img class="qr" src="/api/devices/${encodeURIComponent(d.id)}/label.svg" alt="Étiquette QR de ${esc(d.nom)}" width="72" height="72"></div>
${d.id === focus && scanned ? '<p class="box">Étiquette scannée : voici ses tâches.</p>' : ''}${tasks}
<form class="add-task" data-dev="${esc(d.id)}"><input name="t" placeholder="Nouvelle tâche" maxlength="80" required aria-label="Nouvelle tâche"><input name="jours" type="number" min="1" max="3650" value="90" aria-label="Tous les (jours)"><button class="btn ghost">+ Tâche</button></form></article>`;
  }).join('')}</div>`;
}

/**
 * The sheet of labels to print: each appliance's QR with its name and room.
 * @param {{rooms: {id: string, nom: string}[], devices: CareDevice[]}} plan
 */
export function labelsHtml(plan) {
  return labelsFigures(plan);
}

/**
 * @typedef {{id: string, roomId: string, date: string, phase: 'entree' | 'sortie', width: number, height: number,
 *   note: string}} Edl
 */

/**
 * The move-in record (« État des lieux »): one card per room, its photos by date with their phase and their defect
 * note, a phase to pick and a photo to take or choose.
 * @param {{rooms: {id: string, nom: string}[]}} plan
 * @param {Edl[]} edl
 */
export function edlHtml(plan, edl) {
  if (!plan.rooms.length) return '<p class="hint">Dessine d’abord les pièces sur le plan.</p>';
  return plan.rooms.map((r) => {
    const ph = edl.filter((p) => p.roomId === r.id);
    const figs = ph.map((p) => `<figure><img src="/api/edl/${encodeURIComponent(p.id)}/photo" alt="${esc(r.nom)}, ${p.phase === 'entree' ? 'entrée' : 'sortie'} du ${esc(fmtDay(p.date))}" loading="lazy" width="${p.width}" height="${p.height}">
<figcaption><span class="chip">${p.phase === 'entree' ? 'Entrée' : 'Sortie'}</span> ${esc(fmtDay(p.date))}
<input data-note="${esc(p.id)}" value="${esc(p.note)}" placeholder="Défaut constaté" maxlength="300" aria-label="Défaut constaté">
<button class="btn ghost danger" data-a="delEdl" data-id="${esc(p.id)}">Retirer</button></figcaption></figure>`).join('');
    return `<article class="card"><div class="card-h"><h3>${esc(r.nom)}</h3><div class="row">
<select id="ph-${esc(r.id)}" aria-label="Phase"><option value="entree">Entrée</option><option value="sortie">Sortie</option></select>
<label class="btn ghost">+ Photo<input type="file" accept="image/*" capture="environment" data-edl="${esc(r.id)}" hidden></label></div></div>
${ph.length ? `<div class="ph">${figs}</div>` : '<p class="hint">Aucune photo pour cette pièce.</p>'}</article>`;
  }).join('');
}

/** The home guide's fields and their labels, in the order of the guide. */
export const GUIDE_FIELDS = /** @type {const} */ ([['wifi', 'Wifi'], ['chauffage', 'Chauffage'], ['poubelles', 'Poubelles'], ['plantes', 'Plantes'], ['urgences', 'Urgences et contacts'], ['divers', 'À savoir']]);

/**
 * The absence (« Guide »): absent or not, from and until when, and whether the hub's bus hears of it (SPEC §5.5).
 * @param {{actif: boolean, debut: string, fin: string | null} | null | undefined} absence
 * @param {{enabled: boolean, connected: boolean} | null | undefined} bus
 */
export function absenceHtml(absence, bus) {
  const a = absence ?? { actif: false, debut: '', fin: null };
  const link = !bus || !bus.enabled ? 'Le bus du hub n’est pas relié : l’absence reste notée dans Maison seulement.'
    : bus.connected ? 'Relié au bus du hub : un changement est annoncé aux autres apps (Plantes, le journal du foyer).'
    : 'Le bus du hub ne répond pas pour l’instant : le changement partira à son retour.';
  return `<div class="card"><h3>Absence</h3>
<label class="row"><input type="checkbox" id="abs-actif"${a.actif ? ' checked' : ''}> Je m’absente</label>
<div class="g2"><label class="f">Du<input id="abs-debut" type="date" value="${esc(a.debut)}"></label><label class="f">Au (facultatif)<input id="abs-fin" type="date" value="${esc(a.fin ?? '')}"></label></div>
<div class="row"><button class="btn ghost" data-a="saveAbsence">Enregistrer</button></div>
<p class="hint">${esc(link)}</p></div>`;
}

/**
 * The guide's form: one text per field.
 * @param {Record<string, string>} guide
 */
export function guideHtml(guide) {
  return GUIDE_FIELDS.map(([k, l]) => `<label class="f">${l}<textarea data-gd="${k}" maxlength="2000" placeholder="${k === 'urgences' ? 'Numéro du gardien, du propriétaire… (112 pour les urgences)' : ''}">${esc(guide[k] ?? '')}</textarea></label>`).join('');
}

/**
 * The guide as a message to send: its title, then each field that holds something, empty ones left out.
 * @param {string} homeName
 * @param {Record<string, string>} guide
 */
export function guideText(homeName, guide) {
  const parts = GUIDE_FIELDS.filter(([k]) => (guide[k] ?? '').trim()).map(([k, l]) => `${l}\n${(guide[k] ?? '').trim()}`);
  return `Guide du logement : ${homeName}\n\n${parts.join('\n\n')}`.trim();
}

/**
 * The light's calibration in a zone's panel (SPEC §3.3b): what the home's factor is and how many lux readings give it,
 * or how to start one; and a light reading to note here, read on a phone's light meter in daylight.
 * @param {{facteur: number, mesures: number, zones: number} | null | undefined} calage
 * @param {string} zoneId
 * @param {string} roomId
 */
export function calageBox(calage, zoneId, roomId) {
  const n = (/** @type {number} */ k, /** @type {string} */ w) => `${k} ${w}${k > 1 ? 's' : ''}`;
  const said = calage
    ? `Lumière calée sur ${n(calage.mesures, 'mesure')} de lux dans ${n(calage.zones, 'zone')} : les estimations du logement sont multipliées par ${String(calage.facteur).replace('.', ',')}.`
    : 'Pas encore calée : trois mesures de lux en plein jour (dans une ou plusieurs zones) calent les estimations de tout le logement.';
  return `<div class="box"><b>Mesurer la lumière</b><p class="hint">${said}</p>
<div class="row"><label class="f">Lux ici, maintenant<input id="m-lux" type="number" min="0" max="150000" step="10" placeholder="ex. 1800"></label><button class="btn ghost" data-a="luxZone" data-id="${esc(zoneId)}" data-room="${esc(roomId)}">Noter</button></div>
<p class="hint">Avec l’appli luxmètre d’un téléphone, posé à l’endroit de la zone, écran vers le haut, entre une heure après le lever et une heure avant le coucher du soleil.</p></div>`;
}

/**
 * A room's readings in its panel: the last temperature, humidity and feeling (each as entered by hand), and the
 * form to note new ones.
 * @param {string} roomId
 * @param {{readings: {roomId: string, date: string, type: string, valeur: number, source: string}[], feelings: {roomId: string, date: string, texte: string}[]}} data
 */
export function readingsBox(roomId, data) {
  /** @param {string} type */
  const last = (type) => data.readings.filter((x) => x.roomId === roomId && x.type === type).at(-1);
  const t = last('temp'), h = last('humidite'), f = data.feelings.filter((x) => x.roomId === roomId).at(-1);
  const seen = [t && `${String(t.valeur).replace('.', ',')} °C le ${fmtDay(t.date)}`, h && `${h.valeur} % le ${fmtDay(h.date)}`, f && `« ${f.texte} » le ${fmtDay(f.date)}`].filter(Boolean);
  return `<b>Mesures et ressenti</b>${seen.length ? `<p class="hint">Dernières saisies : ${esc(seen.join(' · '))} <span class="chip">manuel</span></p>` : '<p class="hint">Aucune mesure pour cette pièce.</p>'}
<div class="g2"><label class="f">Température (°C)<input id="m-t" type="number" step=".5" min="-30" max="60"></label><label class="f">Humidité (%)<input id="m-h" type="number" min="0" max="100"></label></div>
<label class="f">Ressenti<input id="m-r" maxlength="200" placeholder="Froid le matin, trop sombre…"></label><button class="btn ghost" data-a="mesure" data-id="${esc(roomId)}">Noter</button>`;
}

/**
 * The account (« Compte »): who is signed in and their passkeys, or the local profile; the data's export; in the
 * passkey mode, a passkey to add on this device, signing out and the account's erasure.
 * @param {{mode?: string, user?: {displayName?: string} | null, passkeys?: {deviceLabel?: string | null, createdAt?: string, lastUsedAt?: string | null}[]}} me
 */
export function accountHtml(me) {
  const local = me.mode !== 'passkey';
  const keys = (me.passkeys ?? []).map((k) => `<li><b>${esc(k.deviceLabel || 'Appareil')}</b> · créée le ${esc(fmtDay(String(k.createdAt ?? '').slice(0, 10) || '2000-01-01'))}${k.lastUsedAt ? `, utilisée le ${esc(fmtDay(k.lastUsedAt.slice(0, 10)))}` : ''}</li>`).join('');
  return `<div class="card"><h3>${local ? 'Mode local' : esc(me.user?.displayName ?? '')}</h3>
<p class="hint">${local ? 'Un seul utilisateur sur ce PC, sans connexion. Pour le téléphone : le profil réseau (README, « Accès depuis le téléphone »).' : 'Connecté avec une passkey : l’empreinte, le visage ou le code de l’appareil.'}</p>
${local ? '' : `<b>Passkeys</b><ul class="keys">${keys || '<li>Aucune</li>'}</ul><div class="row"><button class="btn ghost" data-a="addKey">Ajouter une passkey sur cet appareil</button></div>`}
<b>Mes données</b><div class="row"><a class="btn ghost" href="/api/account/export" download>Exporter (JSON)</a>${local ? '' : '<button class="btn ghost" data-a="logout">Se déconnecter</button><button class="btn ghost danger" data-a="delAccount">Supprimer mon compte</button>'}</div></div>`;
}

/**
 * @typedef {{time: string, publicKey: string | null, supported: boolean, permission: string, subscribed: boolean,
 *   devices: {id: string, deviceLabel: string | null, createdAt: string, lastSentAt: string | null}[]}} ReminderState
 */

/**
 * The daily reminder (« Rappel du jour », in « Compte »): its hour, this device's state and the account's devices.
 * @param {ReminderState | null | undefined} r
 */
export function reminderHtml(r) {
  if (!r) return '';
  const devices = r.devices.map((d) => `<li><b>${esc(d.deviceLabel || 'Appareil')}</b> · depuis le ${esc(fmtDay(d.createdAt.slice(0, 10)))}${d.lastSentAt ? `, dernier envoi le ${esc(fmtDay(d.lastSentAt.slice(0, 10)))}` : ''}</li>`).join('');
  const here = !r.publicKey ? '<p class="hint">Les rappels ne sont pas encore configurés sur ce serveur (README, « Rappel du jour »).</p>'
    : !r.supported ? '<p class="hint">Ce navigateur ne reçoit pas de notifications ici : il faut l’adresse https de Maison, et sur iPhone l’app ajoutée à l’écran d’accueil.</p>'
    : r.subscribed ? '<p class="hint">Activé sur cet appareil.</p><div class="row"><button class="btn ghost" data-a="pushTest">Envoyer un essai</button><button class="btn ghost" data-a="pushOff">Désactiver sur cet appareil</button></div>'
    : r.permission === 'denied' ? '<p class="hint">Les notifications sont refusées pour Maison dans les réglages du navigateur ; autorise-les puis reviens ici.</p>'
    : '<div class="row"><button class="btn" data-a="pushOn">Activer sur cet appareil</button></div>';
  return `<div class="card" style="margin-top:12px"><h3>Rappel du jour</h3>
<p class="hint">Une notification par jour, à l’heure choisie : l’entretien à faire et les plantes à vérifier. Aucune quand il n’y a rien.</p>
<label class="f">Heure du rappel<input id="reminder-time" type="time" step="300" value="${esc(r.time)}"></label>
${here}
${devices ? `<b>Appareils qui le reçoivent</b><ul class="keys">${devices}</ul>` : ''}</div>`;
}

/**
 * @param {{rooms: {id: string, nom: string}[], devices: CareDevice[]}} plan
 */
function labelsFigures(plan) {
  return plan.devices.map((d) => `<figure class="label"><img src="/api/devices/${encodeURIComponent(d.id)}/label.svg" alt=""><figcaption><b>${esc(d.nom)}</b><br>${esc(plan.rooms.find((r) => r.id === d.roomId)?.nom ?? '')}</figcaption></figure>`).join('');
}

// --- the inventory (SPEC §2 #15) ---

/** @param {number} v */
export const fmtEuros = (v) => v.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Number.isInteger(v) ? 0 : 2 });

/** @param {number} n */
const fmtBytes = (n) => (n >= 1e6 ? `${String(Math.round(n / 1e5) / 10).replace('.', ',')} Mo` : `${Math.max(1, Math.round(n / 1e3))} ko`);

/**
 * Where an object is kept, in words: « Entrée › Meuble TV · tiroir du haut ».
 * @param {import('/core/inventory.js').Item} i
 * @param {{rooms: {id: string, nom: string}[], zones: {id: string, nom: string}[]}} plan
 */
export function itemPlace(i, plan) {
  const room = plan.rooms.find((r) => r.id === i.roomId)?.nom, zone = plan.zones.find((z) => z.id === i.zoneId)?.nom;
  const where = [room, zone].filter(Boolean).join(' › ');
  return [where, i.rangement].filter(Boolean).join(' · ') || 'Rangement non noté';
}

/**
 * The inventory's summary: how many objects, their value, the warranties that end soon.
 * @param {import('/core/inventory.js').Item[]} items
 * @param {string} today
 */
export function inventorySummary(items, today) {
  if (!items.length) return 'Aucun objet noté. Commence par ce qui a de la valeur ou se cherche souvent : l’électroménager, les papiers, les piles.';
  const { total, sansValeur } = inventoryTotal(items);
  const soon = items.filter((i) => warranty(i, today)?.state === 'bientot').length;
  return [
    `${items.length} objet${items.length > 1 ? 's' : ''}`,
    `valeur ${fmtEuros(total)}${sansValeur ? ` (${sansValeur} sans valeur)` : ''}`,
    ...(soon ? [`${soon} garantie${soon > 1 ? 's finissent' : ' finit'} dans les ${WARRANTY_SOON} jours`] : []),
  ].join(' · ');
}

/**
 * The inventory's cards, those the search finds: an object's place, value and warranty; « Modifier » opens its fields,
 * its files (opened in a new tab) and a file to add (a PDF or an image chosen, never the camera).
 * @param {{items: import('/core/inventory.js').Item[], plan: {rooms: {id: string, nom: string}[], zones: {id: string, roomId: string, nom: string}[]},
 *   query: string, today: string, open: Set<string>}} s
 */
export function inventoryHtml(s) {
  const found = searchItems(s.items, s.plan.rooms, s.query);
  if (!s.items.length) return '';
  if (!found.length) return `<p class="hint">Rien ne répond à « ${esc(s.query.trim())} ».</p>`;
  return `<div class="cards">${found.map((i) => {
    const w = warranty(i, s.today);
    const chip = !w ? '' : w.state === 'expiree' ? `<span class="chip">Garantie finie le ${esc(fmtDay(/** @type {string} */ (i.garantie)))}</span>`
      : `<span class="chip${w.state === 'bientot' ? ' l-forte' : ''}">Garantie jusqu’au ${esc(fmtDay(/** @type {string} */ (i.garantie)))}</span>`;
    const value = i.valeur === null ? '' : `${i.quantite > 1 ? `${i.quantite} × ${fmtEuros(i.valeur)}` : fmtEuros(i.valeur)}`;
    const zones = s.plan.zones.filter((z) => z.roomId === i.roomId);
    /** @param {string} k @param {string} label @param {string} input */
    const f = (k, label, input) => field(label, input.replace('<input', `<input data-it="${k}" data-id="${esc(i.id)}"`).replace('<select', `<select data-it="${k}" data-id="${esc(i.id)}"`));
    const files = i.fichiers.map((x) => `<li><span class="chip">${esc(FILE_KINDS[x.kind])}</span> <a href="/api/inventory/files/${encodeURIComponent(x.id)}" target="_blank" rel="noopener">${esc(x.nom || FILE_KINDS[x.kind])}</a> <small>${fmtBytes(x.bytes)}</small> ${del('delItemFile', x.id, 'Retirer')}</li>`).join('');
    return `<article class="card item" id="it-${esc(i.id)}"><div class="card-h"><div><h3>${esc(i.nom)}</h3><span class="hint">${esc(CATEGORIES[/** @type {keyof typeof CATEGORIES} */ (i.categorie)] ?? i.categorie)}${i.marque ? ` · ${esc(i.marque)}` : ''}</span></div>${value ? `<b>${esc(value)}</b>` : ''}</div>
<p class="where">${esc(itemPlace(i, s.plan))}</p>${chip ? `<div class="row">${chip}</div>` : ''}
<details data-open="${esc(i.id)}"${s.open.has(i.id) ? ' open' : ''}><summary>Modifier, factures et notices${i.fichiers.length ? ` (${i.fichiers.length})` : ''}</summary>
<div class="g2">${f('nom', 'Nom', `<input value="${esc(i.nom)}" maxlength="80" required>`)}${f('categorie', 'Catégorie', `<select>${opt(CATEGORIES, i.categorie)}</select>`)}</div>
<div class="g2">${f('roomId', 'Pièce', `<select><option value="">—</option>${opt(Object.fromEntries(s.plan.rooms.map((r) => [r.id, r.nom])), i.roomId ?? '')}</select>`)}${f('zoneId', 'Zone', `<select><option value="">—</option>${opt(Object.fromEntries(zones.map((z) => [z.id, z.nom])), i.zoneId ?? '')}</select>`)}</div>
${f('rangement', 'Rangement', `<input value="${esc(i.rangement)}" maxlength="120" placeholder="Placard, étagère du haut…">`)}
<div class="g2">${f('quantite', 'Quantité', `<input type="number" min="0" max="100000" step="1" value="${i.quantite}">`)}${f('valeur', 'Valeur unitaire (€)', `<input type="number" min="0" step="0.01" inputmode="decimal" value="${i.valeur ?? ''}">`)}</div>
<div class="g2">${f('achat', 'Achat', `<input type="date" value="${esc(i.achat ?? '')}">`)}${f('garantie', 'Fin de garantie', `<input type="date" value="${esc(i.garantie ?? '')}">`)}</div>
${f('marque', 'Marque et modèle', `<input value="${esc(i.marque)}" maxlength="80">`)}${f('note', 'Note', `<input value="${esc(i.note)}" maxlength="500">`)}
${files ? `<ul class="files">${files}</ul>` : '<p class="hint">Aucune facture ni notice.</p>'}
<div class="row"><select id="kind-${esc(i.id)}" aria-label="Type de fichier">${opt(FILE_KINDS, 'facture')}</select>
<label class="btn ghost">+ Fichier<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" data-invfile="${esc(i.id)}" hidden></label>
<span class="grow"></span>${del('delItem', i.id, 'Supprimer l’objet')}</div></details></article>`;
  }).join('')}</div>`;
}

/**
 * The seasonal check-lists (« Entretien »): this season's lines first, the others folded; a line ticked is done
 * for its season (SPEC §3.13).
 * @param {{id: string, saison: import('/core/seasons.js').Saison, texte: string, dernier: string | null, fait: boolean}[]} lines
 * @param {string} today
 */
export function checklistHtml(lines, today) {
  const now = seasonOf(today);
  /** @param {typeof lines} ls */
  const list = (ls) => (ls.length ? `<ul class="chk">${ls.map((l) => `<li><label><input type="checkbox" data-chk="${esc(l.id)}"${l.fait ? ' checked' : ''}> ${esc(l.texte)}</label>${l.fait && l.dernier ? ` <small>fait le ${esc(fmtDay(l.dernier))}</small>` : ''}<button class="btn ghost danger" data-a="delChk" data-id="${esc(l.id)}" aria-label="Retirer « ${esc(l.texte)} »">×</button></li>`).join('')}</ul>` : '<p class="hint">Rien pour cette saison.</p>');
  const mine = lines.filter((l) => l.saison === now), left = mine.filter((l) => !l.fait).length;
  const others = /** @type {import('/core/seasons.js').Saison[]} */ (Object.keys(SAISONS)).filter((k) => k !== now);
  return `<article class="card"><div class="card-h"><h3>Check-list de saison : ${esc(SAISONS[now].toLowerCase())}</h3><span class="hint">${left ? `${left} à faire` : 'tout est fait'}</span></div>
${list(mine)}
${others.map((k) => `<details><summary>${esc(SAISONS[k])}</summary>${list(lines.filter((l) => l.saison === k))}</details>`).join('')}
<form class="add-task" id="add-chk"><input name="texte" placeholder="Nouvelle ligne" maxlength="120" required aria-label="Nouvelle ligne"><select name="saison" aria-label="Saison">${opt(SAISONS, now)}</select><button class="btn ghost">+ Ligne</button></form></article>`;
}

// --- scenes and automations (SPEC §2 #17, #18, §5.4f) ---

/**
 * @typedef {{id: string, roomId: string, type: string, nom: string, sourceId?: string | null}} BusDevice
 * @typedef {{rooms: {id: string, nom: string, usage?: string}[], zones: {id: string, roomId: string, nom: string}[], devices: BusDevice[]}} ScenePlan
 * @typedef {{deviceId: string, etat?: 'on' | 'off', niveau?: number, transition?: number}} Action
 * @typedef {{id: string, nom: string, actions: Action[], absence: boolean | null, heure: string | null, evenement: string | null}} SceneRow
 */

/** @param {BusDevice} d */
const controllable = (d) => d.type in CONTROLLABLE;

/**
 * The bus link's line, at the top of « Scènes ».
 * @param {{enabled: boolean, connected: boolean} | null | undefined} bus
 */
export function busLine(bus) {
  return !bus || !bus.enabled ? 'Le bus du hub n’est pas relié : les scènes et les automatisations sont décidées ici, mais aucune commande ne part.'
    : bus.connected ? 'Relié au bus du hub : les commandes partent vers les appareils qui ont une adresse.'
    : 'Le bus du hub ne répond pas : les commandes partiront à son retour (les automatisations réessaient à chaque passage).';
}

/** The reading types' names and units on screen. */
const MESURE = { temp: ['Température', '°C'], humidite: ['Humidité', '%'], lux: ['Lumière', 'lx'], co2: ['CO2', 'ppm'], bruit: ['Bruit', 'dB'] };

/**
 * What a zone's sensor measured last, each type with its value, its day and « capteur »; the light's category from the
 * lux (SPEC §3.16). Nothing without a reading in the zone.
 * @param {{zoneId?: string | null, type: string, valeur: number, date: string, source: string, recordedAt?: string}[]} readings
 * @param {string} zoneId
 */
export function measuredBox(readings, zoneId) {
  /** @type {Map<string, any>} */
  const last = new Map();
  for (const r of readings) {
    if (r.zoneId !== zoneId) continue;
    const b = last.get(r.type);
    if (!b || r.date > b.date || (r.date === b.date && (r.recordedAt ?? '') >= (b.recordedAt ?? ''))) last.set(r.type, r);
  }
  if (!last.size) return '';
  const lines = [...last.values()].map((r) => {
    const [name, unit] = MESURE[/** @type {keyof typeof MESURE} */ (r.type)] ?? [r.type, ''];
    const cat = r.type === 'lux' ? ` → <span class="chip l-${luxCategory(r.valeur)}">${luxCategory(r.valeur)}</span>` : '';
    return `<div class="cal"><span>${esc(name)}</span><span>${String(r.valeur).replace('.', ',')} ${unit}${cat} <small>${esc(fmtDay(r.date))}</small></span></div>`;
  });
  return `<div class="box"><b>Mesuré</b> <span class="chip">${esc(last.values().next().value.source)}</span>${lines.join('')}</div>`;
}

/**
 * The sensors (« Capteurs »): each Zigbee2MQTT device followed, where it stands (a room, a zone) and when it was last
 * heard; the devices heard that none follows, to place; a line on what the bus must allow.
 * @param {{capteurs: {id: string, source: string, nom: string, roomId: string | null, zoneId: string | null, lastSeen: string | null}[],
 *   detectes: {source: string, mesures: string[], vu: string}[]} | null} data
 * @param {ScenePlan} plan
 */
export function sensorsHtml(data, plan) {
  const d = data ?? { capteurs: [], detectes: [] };
  const zones = (/** @type {string | null} */ roomId, /** @type {string | null} */ sel) => `<option value="">—</option>${plan.zones.filter((z) => !roomId || z.roomId === roomId).map((z) => `<option value="${esc(z.id)}"${z.id === sel ? ' selected' : ''}>${esc(plan.rooms.find((r) => r.id === z.roomId)?.nom ?? '')} › ${esc(z.nom)}</option>`).join('')}`;
  const rooms = (/** @type {string | null} */ sel) => `<option value="">—</option>${plan.rooms.map((r) => `<option value="${esc(r.id)}"${r.id === sel ? ' selected' : ''}>${esc(r.nom)}</option>`).join('')}`;
  const cards = d.capteurs.map((s) => `<article class="card"><div class="card-h"><div><h3>${esc(s.nom)}</h3><span class="hint"><code>zigbee2mqtt/${esc(s.source)}</code></span></div><span class="chip">${s.lastSeen ? `vu ${esc(new Date(s.lastSeen).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}` : 'jamais entendu'}</span></div>
<div class="g2"><label class="f">Pièce<select data-sroom="${esc(s.id)}">${rooms(s.roomId)}</select></label><label class="f">Zone<select data-szone="${esc(s.id)}">${zones(s.roomId, s.zoneId)}</select></label></div>
<p class="hint">Déplacé dans une autre zone, ses mesures passées restent là où elles ont été prises.</p><div class="row"><span class="grow"></span>${del('delSensor', s.id, 'Retirer')}</div></article>`).join('');
  const found = d.detectes.map((x) => `<li><code>${esc(x.source)}</code> (${esc(x.mesures.join(', '))}) <button class="btn ghost" data-a="addSensor" data-src="${esc(x.source)}">Suivre</button></li>`).join('');
  return `<h2>Capteurs</h2><p class="hint">Les capteurs Zigbee passent par Zigbee2MQTT sur le Mosquitto du hub. Placé dans une zone, un capteur donne la mesure qui remplace l’estimation, et Maison la republie sur <code>maison/&lt;pièce&gt;/&lt;zone&gt;/&lt;mesure&gt;</code>.</p>
<div class="cards">${cards || '<p class="hint">Aucun capteur suivi.</p>'}</div>
${found ? `<p class="hint">Entendus sur le bus, pas encore suivis :</p><ul class="files">${found}</ul>` : '<p class="hint">Aucun appareil Zigbee entendu : Zigbee2MQTT doit tourner et le bus doit laisser Maison lire <code>zigbee2mqtt/#</code>.</p>'}
<form class="add-task add-item" id="add-sensor"><input name="source" placeholder="Nom Zigbee2MQTT (ex. salon_capteur)" maxlength="80" required aria-label="Nom Zigbee2MQTT"><select name="zoneId" aria-label="Zone">${zones(null, null)}</select><button class="btn ghost">+ Capteur</button></form>`;
}

/**
 * The appliances a scene can command, with their bus address (`<piece>/<appareil>`, its topic maison/<adresse>/set).
 * @param {ScenePlan} plan
 */
export function busDevicesHtml(plan) {
  const ds = plan.devices.filter(controllable);
  if (!ds.length) return '<p class="hint">Aucune lampe, humidificateur ou store sur le plan : pose-en un (« + Appareil »).</p>';
  return `<div class="card"><h3>Appareils sur le bus</h3><p class="hint">L’adresse est le sujet où Maison envoie ses commandes : <code>maison/&lt;adresse&gt;/set</code>. Vide : l’appareil n’est pas commandé.</p>
${ds.map((d) => {
    const room = plan.rooms.find((r) => r.id === d.roomId);
    return `<label class="f">${esc(d.nom)} <small>(${esc(DEVICE_NAME[d.type] ?? d.type)}, ${esc(room?.nom ?? '')})</small><input data-src="${esc(d.id)}" value="${esc(d.sourceId ?? '')}" placeholder="${esc(room ? suggestAddress(room, d) : '')}" spellcheck="false" autocapitalize="off"></label>`;
  }).join('')}</div>`;
}

/**
 * An action in words: « Lampe du bureau : allumée, 100 %, en 15 min ».
 * @param {Action} a
 * @param {ScenePlan} plan
 */
export function actionText(a, plan) {
  const d = plan.devices.find((x) => x.id === a.deviceId);
  const parts = [];
  if (a.etat) parts.push(d?.type === 'lampe' ? (a.etat === 'on' ? 'allumée' : 'éteinte') : a.etat === 'on' ? 'en marche' : 'arrêté');
  if (a.niveau !== undefined) parts.push(d?.type === 'store' ? (a.niveau === 0 ? 'baissé' : a.niveau === 100 ? 'levé' : `ouvert à ${a.niveau} %`) : `${a.niveau} %`);
  if (a.transition) parts.push(`en ${Math.round(a.transition / 60)} min`);
  return `${d?.nom ?? 'Appareil retiré'} : ${parts.join(', ')}`;
}

/** @param {SceneRow} s */
function trigger(s) {
  const t = [];
  if (s.heure) t.push(`chaque jour à ${s.heure.replace(':', ' h ')}`);
  if (s.evenement) t.push(`quand « ${TRIGGERS[/** @type {keyof typeof TRIGGERS} */ (s.evenement)] ?? s.evenement} »`);
  return t.length ? t.join(' et ') : 'à la main';
}

/**
 * The scenes: each with its actions, when it runs, « Lancer »; « Modifier » opens its fields and one line per
 * appliance; the plan's suggestions not yet made.
 * @param {SceneRow[]} scenes
 * @param {ScenePlan} plan
 * @param {{nom: string}[]} suggestions
 * @param {Set<string>} open the scenes whose fields are open
 */
export function scenesHtml(scenes, plan, suggestions, open) {
  const ds = plan.devices.filter(controllable);
  const sugg = suggestions.filter((x) => !scenes.some((s) => s.nom === x.nom));
  const cards = scenes.map((s) => {
    const rows = ds.map((d) => {
      const a = s.actions.find((x) => x.deviceId === d.id);
      const v = d.type === 'store' && a?.niveau !== undefined && !a.etat ? (a.niveau === 100 ? 'on' : a.niveau === 0 ? 'off' : 'niveau') : (a?.etat ?? (a?.niveau !== undefined ? 'niveau' : ''));
      return `<div class="g2 sa"><label class="f">${esc(d.nom)}<select data-sa="${esc(d.id)}">${opt({ '': '—', on: d.type === 'store' ? 'ouvrir' : 'allumer', off: d.type === 'store' ? 'fermer' : 'éteindre', niveau: 'niveau seul' }, v)}</select></label>
<label class="f">Niveau (%)<input type="number" min="0" max="100" data-sn="${esc(d.id)}" value="${a?.niveau ?? ''}"${a?.transition ? ` data-st="${a.transition}"` : ''}></label></div>`;
    }).join('');
    return `<article class="card"><div class="card-h"><div><h3>${esc(s.nom)}</h3><span class="hint">${esc(trigger(s))}${s.absence === true ? ' · active l’absence' : s.absence === false ? ' · termine l’absence' : ''}</span></div><button class="btn" data-a="runScene" data-id="${esc(s.id)}">Lancer</button></div>
${s.actions.length ? `<ul class="files">${s.actions.map((a) => `<li>${esc(actionText(a, plan))}</li>`).join('')}</ul>` : '<p class="hint">Aucun appareil.</p>'}
<details data-sopen="${esc(s.id)}"${open.has(s.id) ? ' open' : ''}><summary>Modifier</summary><form class="scene-f" data-scene="${esc(s.id)}">
${field('Nom', `<input name="nom" value="${esc(s.nom)}" maxlength="60" required>`)}
<div class="g2">${field('Chaque jour à', `<input name="heure" type="time" value="${esc(s.heure ?? '')}">`)}${field('Absence', `<select name="absence">${opt({ '': 'inchangée', true: 'l’activer', false: 'la terminer' }, s.absence === null ? '' : String(s.absence))}</select>`)}</div>
${field('Sur un événement', `<select name="evenement"><option value="">aucun</option>${opt(TRIGGERS, s.evenement ?? '')}</select>`)}
${rows}<div class="row"><button class="btn">Enregistrer</button><span class="grow"></span>${del('delScene', s.id, 'Supprimer')}</div></form></details></article>`;
  }).join('');
  return `<div class="cards">${cards}</div>
${sugg.length ? `<p class="hint">Suggérées d’après le plan : ${sugg.map((x) => `<button class="btn ghost" data-a="addSuggested" data-nom="${esc(x.nom)}">+ ${esc(x.nom)}</button>`).join(' ')}</p>` : ''}
<form class="add-task add-item" id="add-scene"><input name="nom" placeholder="Nouvelle scène" maxlength="60" required aria-label="Nouvelle scène"><span></span><button class="btn ghost">+ Scène</button></form>`;
}

/** @param {string} kind @param {'on' | 'off' | null} etat */
export function stateName(kind, etat) {
  if (etat === null) return 'pas encore décidé';
  if (kind === 'store') return etat === 'on' ? 'baissé' : 'levé';
  if (kind === 'aeration') return etat === 'on' ? 'à aérer' : 'air bon';
  if (kind === 'croissance') return etat === 'on' ? 'allumée' : 'éteinte';
  return etat === 'on' ? 'en marche' : 'arrêté';
}

/** @type {Record<string, [string, string, string][]>} The settings each kind shows: key, label, input type. */
const PARAMS = {
  croissance: [['debut', 'De', 'time'], ['fin', 'À', 'time']],
  humidite: [['seuil', 'Seuil (%)', 'number']],
  store: [['moisDebut', 'Du mois', 'number'], ['moisFin', 'Au mois', 'number']],
  aeration: [['seuil', 'Seuil de CO2 (ppm)', 'number']],
};

/**
 * The automations: what each commands, its state and the reason of its last decision; its settings and on/off;
 * a form to add one.
 * @param {{id: string, kind: keyof typeof KINDS, deviceId: string | null, zoneId: string | null, roomId: string | null,
 *   params: Record<string, number | string>, actif: boolean, etat: 'on' | 'off' | null, pourquoi: string, maj: string | null}[]} list
 * @param {ScenePlan} plan
 */
export function automationsHtml(list, plan) {
  const name = (/** @type {{id: string, nom: string}[]} */ xs, /** @type {string | null} */ id) => xs.find((x) => x.id === id)?.nom ?? '';
  const cards = list.map((a) => {
    const what = [name(plan.devices, a.deviceId), a.zoneId ? `zone « ${name(plan.zones, a.zoneId)} »` : '', a.roomId ? name(plan.rooms, a.roomId) : ''].filter(Boolean).join(' · ');
    const p = { ...DEFAULTS[a.kind], ...a.params };
    const inputs = (PARAMS[a.kind] ?? []).map(([k, l, t]) => field(l, `<input type="${t}" data-ap="${k}" data-id="${esc(a.id)}" value="${esc(p[/** @type {keyof typeof p} */ (k)])}"${t === 'number' ? ' step="1"' : ''}>`)).join('');
    return `<article class="card"><div class="card-h"><div><h3>${esc(KINDS[a.kind].nom)}</h3><span class="hint">${esc(what)}</span></div><span class="chip${a.etat === 'on' ? ' l-forte' : ''}">${esc(stateName(a.kind, a.etat))}</span></div>
<p class="why">${esc(a.pourquoi || 'La première décision vient au prochain passage (toutes les 5 minutes) ou avec « Vérifier maintenant ».')}</p>
<div class="g2">${inputs}</div>
<div class="row"><label class="row"><input type="checkbox" data-aon="${esc(a.id)}"${a.actif ? ' checked' : ''}> Active</label><span class="grow"></span>${del('delAuto', a.id, 'Supprimer')}</div></article>`;
  }).join('');
  const devices = Object.fromEntries(plan.devices.filter(controllable).map((d) => [d.id, d.nom]));
  return `<div class="cards">${cards}</div>
<form class="card auto-f" id="add-auto"><h3>Nouvelle automatisation</h3>
<div class="g2">${field('Type', `<select name="kind">${opt(Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.nom])), 'croissance')}</select>`)}${field('Appareil', `<select name="deviceId"><option value="">—</option>${opt(devices, '')}</select>`)}</div>
<div class="g2">${field('Zone (lampe, store)', `<select name="zoneId"><option value="">—</option>${opt(Object.fromEntries(plan.zones.map((z) => [z.id, z.nom])), '')}</select>`)}${field('Pièce (aération)', `<select name="roomId"><option value="">—</option>${opt(Object.fromEntries(plan.rooms.map((r) => [r.id, r.nom])), '')}</select>`)}</div>
<div class="row"><button class="btn ghost">+ Automatisation</button></div></form>`;
}
