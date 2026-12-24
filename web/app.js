// Maison's page: the plan screen (SPEC §2, features 1, 2, 4 and 10). The state lives here; what it looks like is
// view.js; every change goes to the API, whose answer (the whole plan) replaces the state.
import { ApiError, createApi } from '/api.js';
import { MOIS, absenceHtml, accountHtml, automationsHtml, busDevicesHtml, busLine, sensorsHtml, careHtml, checklistHtml, edlHtml, esc, guideHtml, guideText, heatLegend, inventoryHtml, inventorySummary, labelsHtml, morningHtml, obstaclesWith, panelHtml, planSvg, reminderHtml, photoConsentHtml, scanPreviewHtml, scenesHtml, templatesHtml } from '/view.js';
import { DOC_MAX, planImport, shrink } from '/plan-import.js';
import { outsideWire } from '/outside.js';
import { comfortWire } from '/comfort.js';
import { lightLayer, readingLayer, sunLayer } from '/core/heatmap.js';
import { sunDirection } from '/core/model3d.js';
import { deviceLabel, passkeysAvailable, registerPasskey, signInWithPasskey } from '/passkey.js';
import { currentSubscription, permission, pushSupported, subscribe, unsubscribe } from '/push.js';

/** The page's tabs, as their addresses (#plan, #entretien…) and their views' ids (v-plan, v-entretien…). */
const TABS = ['plan', 'entretien', 'scenes', 'confort', 'inventaire', 'etat-des-lieux', 'guide', 'compte'];
import { isLate, nextDate } from '/core/care.js';
import { zoneLight } from '/core/light.js';
import { snap, MIN_SIDE, toPolygon } from '/core/plan.js';
import { todayIn } from '/core/days.js';
import { headingOf, meanHeading, nordFromHeading } from '/core/compass.js';
import { hourLabel } from '/orbit.js';

const api = createApi();
const $ = (s) => document.querySelector(s);
const svg = $('#plan');

const state = {
  home: null,
  plan: { rooms: [], zones: [], windows: [], devices: [], doors: [], furniture: [] },
  month: new Date().getMonth() + 1,
  sel: null,
  mode: null,
  compass: { state: 'idle' },
  highlight: null,
  offline: false,
  dim: '2d',
  tab: 'plan',
  focus: null,
  scanned: false,
  edl: [],
  guide: {},
  readings: { readings: [], feelings: [] },
  me: null,
  hour: 12,
  /** the plan's display layer (SPEC §3.11): '', lumiere, soleil, temp or humidite */
  layer: '',
  /** the hour slider's player, while it runs */
  playing: 0,
  /** the daily reminder's state in « Compte » (view.js ReminderState), read when the tab first opens */
  reminder: null,
  /** the absence and the hub's bus link, in « Guide » */
  absence: null,
  bus: null,
  /** the inventory (« Inventaire »): its objects, the search typed, the cards whose fields are open */
  inventory: [],
  invQuery: '',
  invOpen: new Set(),
  /** the seasonal check-lists' lines, in « Entretien » */
  checklist: [],
  /** « Scènes »: the scenes, the plan's suggestions, the automations, the scenes whose fields are open */
  scenes: [],
  suggestions: [],
  automations: [],
  /** a scan or a photo plan previewed before it is saved: {scan, name, remplacer, image?} */
  scan: null,
  /** an image chosen for the photo plan, while its consent is asked: {name, blob, url, ai, sending} */
  photo: null,
  sceneOpen: new Set(),
  /** the sensors and the devices heard ({capteurs, detectes}), in « Domotique » */
  sensors: null,
};
/** The 3D view, made the first time « Vue 3D » opens (its module and three.js load only then). */
let view3d = null;
const today = () => todayIn();
/** The plan's parts the page keeps, from an answer of the API (the light and the month left out). */
const planOf = (p) => ({ rooms: p.rooms, zones: p.zones, windows: p.windows, devices: p.devices, doors: p.doors ?? [], furniture: p.furniture ?? [] });

function lightOf() {
  return Object.fromEntries(state.plan.zones.map((z) => [z.id, zoneLight(z, state.plan, state.home, state.month)]));
}

// --- status line ---

let toastTimer = 0;
function toast(message) {
  const e = $('#st');
  e.textContent = message;
  e.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => e.classList.remove('on'), 2600);
}
function fail(e) {
  if (e instanceof ApiError && e.field === 'x') return toast('Touche à l’intérieur d’une pièce');
  toast(e instanceof ApiError ? (e.status === 0 ? 'Hors ligne : modification non enregistrée' : `Refusé : ${e.message}`) : 'Erreur');
}

// --- drawing ---

/** The display layer the plan shows, from the core (SPEC §3.11), or null. */
function heatOf() {
  const { plan, home, month, hour } = state;
  if (state.layer === 'lumiere') return lightLayer(plan, home, month);
  if (state.layer === 'soleil') return sunLayer(plan, home, month, hour);
  if (state.layer === 'temp' || state.layer === 'humidite') return readingLayer(plan, state.readings.readings, state.layer);
  return null;
}
function draw() {
  if (!state.home) return;
  if (state.dim === '3d') return draw3d();
  const heat = heatOf();
  const v = planSvg(state.plan, { home: state.home, month: state.month, light: lightOf(), today: today(), sel: state.sel, highlight: state.highlight, heat });
  svg.setAttribute('viewBox', v.viewBox);
  svg.innerHTML = v.svg;
  const label = hourLabel(state.hour, sunDirection(state.home, state.month, state.hour));
  if (state.layer === 'soleil') $('#heureL').textContent = label;
  $('#calqueL').hidden = !heat;
  $('#calqueL').innerHTML = heat ? heatLegend(heat, { month: state.month, hourLabel: label.split(' · ')[0] }) : '';
}

/** « ▶ »: the hour slider runs from 6:00 to 22:00, a quarter of an hour at a time; pressed again, it stops. */
function play() {
  if (state.playing) { window.clearInterval(state.playing); state.playing = 0; $('#play').textContent = '▶'; return; }
  if (state.hour >= 21.75) state.hour = 6;
  $('#play').textContent = '⏸';
  state.playing = window.setInterval(() => {
    state.hour = Math.min(22, state.hour + 0.25);
    $('#heure').value = String(state.hour);
    if (state.dim === '3d') draw3d(); else draw();
    if (state.hour >= 22) play();
  }, 150);
}
function drawPanel() {
  if (!state.home) return;
  $('#side').innerHTML = panelHtml({ plan: state.plan, home: state.home, sel: state.sel, month: state.month, light: lightOf(), today: today(), compass: state.compass, readings: state.readings });
  $('#start').innerHTML = state.scan ? scanPreviewHtml(state.scan, { home: state.home, month: state.month, today: today() })
    : state.photo ? photoConsentHtml(state.photo) : templatesHtml(state.plan);
}
/** The 3D view of the plan, the month and the hour; the hour slider's label says where the sun is. */
async function draw3d() {
  if (!view3d) {
    try {
      const { create3d } = await import('/view3d.js');
      view3d ??= create3d($('#stage'));
    } catch {
      state.dim = '2d';
      toast('Vue 3D indisponible sur cet appareil');
      return render();
    }
  }
  if (state.dim !== '3d') return;
  const dark = document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const sun = view3d.update(state.plan, state.home, state.month, state.hour, lightOf(), dark);
  $('#heureL').textContent = hourLabel(state.hour, sun);
}
function drawDim() {
  const d3 = state.dim === '3d';
  for (const b of document.querySelectorAll('[data-a=dim]')) { const on = b.dataset.d === state.dim; b.classList.toggle('on', on); b.classList.toggle('ghost', !on); }
  svg.style.display = d3 ? 'none' : 'block';
  if (view3d) { view3d.canvas.style.display = d3 ? 'block' : 'none'; view3d.rose.hidden = !d3; }
  $('#zoom').hidden = !d3;
  $('#heureRow').hidden = !d3 && state.layer !== 'soleil';
  $('#calqueRow').hidden = d3;
  if (d3) $('#calqueL').hidden = true;
}
function drawTools() {
  drawDim();
  for (const b of document.querySelectorAll('[data-a=mode]')) b.classList.toggle('on', state.mode === b.dataset.m);
  $('#hint').textContent = state.dim === '3d' ? 'Glisse pour tourner autour, molette ou pincement pour zoomer. Le plan se modifie en 2D.'
    : state.mode === 'zone' ? 'Touche le plan pour poser la zone.' : state.mode === 'device' ? 'Touche le plan pour poser l’appareil.'
    : 'Glisse une pièce pour la déplacer, sa poignée jaune pour la redimensionner. Touche une pièce, une zone, une fenêtre ou un appareil pour le modifier.';
  $('#moisL').textContent = MOIS[state.month - 1];
  $('#titre').textContent = state.home?.nom || 'Maison';
  $('#sample').hidden = !state.home?.sample;
  $('#offline').hidden = !state.offline;
}
/** The tabs: which view shows, the late tasks' count on « Entretien ». */
function drawTabs() {
  for (const a of document.querySelectorAll('[data-tab]')) a.setAttribute('aria-selected', String(a.dataset.tab === state.tab));
  for (const t of TABS) $(`#v-${t}`).hidden = state.tab !== t;
  const late = state.plan.devices.flatMap((d) => d.taches).filter((t) => isLate(t, today())).length;
  $('#lateCount').hidden = !late;
  $('#lateCount').textContent = String(late);
}
/** The care screen and the labels sheet. */
function drawCare() {
  $('#care').innerHTML = careHtml(state.plan, today(), state.focus, state.scanned);
  $('#labels').innerHTML = labelsHtml(state.plan);
  $('#checklist').innerHTML = checklistHtml(state.checklist, today());
  if (state.focus) document.getElementById(`dev-${state.focus}`)?.scrollIntoView({ block: 'start' });
}
/** « Scènes »: the bus line, the scenes, the automations, the appliances' addresses (not while one is typed in). */
function drawScenes() {
  $('#bus-line').textContent = busLine(state.bus);
  const typing = (sel) => $(sel).contains(document.activeElement) && document.activeElement?.tagName === 'INPUT';
  if (!typing('#scenes')) $('#scenes').innerHTML = scenesHtml(state.scenes, state.plan, state.suggestions, state.sceneOpen);
  if (!typing('#automations')) $('#automations').innerHTML = automationsHtml(state.automations, state.plan);
  if (!typing('#bus-devices')) $('#bus-devices').innerHTML = busDevicesHtml(state.plan);
  if (!typing('#sensors')) $('#sensors').innerHTML = sensorsHtml(state.sensors, state.plan);
}
/** Loads « Scènes »' data (once the tab opens, and after the plan changed). */
async function loadScenes() {
  try {
    [state.scenes, state.suggestions, state.automations, state.bus, state.sensors] = await Promise.all([api.scenes(), api.sceneSuggestions(), api.automations(), api.bus(), api.sensors()]);
  } catch { /* offline: the tab says nothing is there */ }
  if (state.tab === 'scenes') { drawScenes(); outside.load(); }
}
/** The inventory: the summary, the room picker of « + Objet », the cards the search finds (not while one is typed in). */
function drawInventory() {
  $('#inv-sum').textContent = inventorySummary(state.inventory, today());
  const pick = $('#add-item-room'), was = pick.value;
  pick.innerHTML = `<option value="">Pièce…</option>${state.plan.rooms.map((r) => `<option value="${esc(r.id)}">${esc(r.nom)}</option>`).join('')}`;
  pick.value = state.plan.rooms.some((r) => r.id === was) ? was : '';
  if (!$('#inventory').contains(document.activeElement) || document.activeElement?.type === 'file') {
    $('#inventory').innerHTML = inventoryHtml({ items: state.inventory, plan: state.plan, query: state.invQuery, today: today(), open: state.invOpen });
  }
}
/** The move-in record and the guide (the guide only when it is not being typed in, so the caret stays). */
function drawEdl() {
  $('#edl').innerHTML = edlHtml(state.plan, state.edl);
}
function drawGuide() {
  if (!$('#absence').contains(document.activeElement)) $('#absence').innerHTML = absenceHtml(state.absence, state.bus);
  if (!$('#guide').contains(document.activeElement)) $('#guide').innerHTML = guideHtml(state.guide);
  $('#shareGuide').hidden = typeof navigator.share !== 'function';
}
function render() {
  drawTabs();
  if (state.tab === 'entretien') { drawCare(); drawTools(); return; }
  if (state.tab === 'inventaire') { drawInventory(); drawTools(); return; }
  if (state.tab === 'scenes') { drawScenes(); drawTools(); return; }
  if (state.tab === 'confort') { drawTools(); return; }
  if (state.tab === 'etat-des-lieux') { drawEdl(); drawTools(); return; }
  if (state.tab === 'guide') { drawGuide(); drawTools(); return; }
  if (state.tab === 'compte') {
    // not while the hour is being typed in, so the caret stays
    if (document.activeElement?.id !== 'reminder-time') $('#account').innerHTML = accountHtml(state.me ?? {}) + reminderHtml(state.reminder);
    if (!reminderAsked) { reminderAsked = true; loadReminder(); }
    drawTools();
    return;
  }
  draw();
  drawPanel();
  drawTools();
}

let reminderAsked = false;
/** The reminder's hour, the server's push key, this account's devices and whether this device is subscribed. */
async function loadReminder() {
  try {
    const [s, p, sub] = await Promise.all([api.settings(), api.push(), currentSubscription().catch(() => null)]);
    // a subscription the server no longer has (forgotten after a 410) counts as none
    state.reminder = { time: s.reminderTime, publicKey: p.publicKey, supported: pushSupported(), permission: permission(), subscribed: Boolean(sub) && p.devices.length > 0, devices: p.devices };
  } catch { state.reminder = null; }
  if (state.tab === 'compte') render();
}

/** Where the address points: /a/<id> (a label scanned) opens that appliance in Entretien; #entretien, #plan. */
function route() {
  const m = /^\/a\/([^/]+)$/.exec(location.pathname);
  if (m) {
    state.tab = 'entretien';
    state.focus = decodeURIComponent(m[1]);
    state.scanned = true;
    // the address becomes the app's own, so the tabs work from here on
    history.replaceState(null, '', '/#entretien');
  } else {
    const t = location.hash.slice(1);
    state.tab = TABS.includes(t) ? t : 'plan';
    if (state.tab !== 'entretien') state.focus = null;
  }
}
window.addEventListener('hashchange', () => { route(); render(); if (state.tab === 'scenes') loadScenes(); if (state.tab === 'confort') comfort.load(); });

async function refreshMorning() {
  try {
    $('#matin').innerHTML = morningHtml(await api.morning());
  } catch {
    /* the card keeps what it had */
  }
}

/** Runs a write: its answer (the plan, or the home) replaces the state; the morning card follows. */
async function write(p, { keepSel = true } = {}) {
  try {
    const out = await p;
    if (out && Array.isArray(out.rooms)) state.plan = planOf(out);
    else if (out && typeof out.latitude === 'number') state.home = out;
    if (!keepSel || (state.sel && !exists(state.sel))) state.sel = null;
    render();
    refreshMorning();
    if ($('#besoin').value) suggest();
    return out;
  } catch (e) {
    fail(e);
    render();
    return null;
  }
}
function exists(sel) {
  const list = { room: state.plan.rooms, zone: state.plan.zones, window: state.plan.windows, device: state.plan.devices, handle: state.plan.rooms, vertex: state.plan.rooms }[sel.k];
  const o = list?.find((x) => x.id === sel.id);
  return !!o && (sel.k !== 'vertex' || sel.i < (o.forme?.length ?? 0));
}

/** Saves a polygon room's outline, the room kept selected (or the vertex, when one is given). */
function saveForme(r, forme, vertex = null) {
  state.sel = vertex === null ? { k: 'room', id: r.id } : { k: 'vertex', id: r.id, i: vertex };
  return write(api.patch('rooms', r.id, { forme }));
}

// --- the plan by finger ---

function point(e) {
  const p = svg.createSVGPoint();
  p.x = e.clientX;
  p.y = e.clientY;
  return p.matrixTransform(svg.getScreenCTM().inverse());
}
let drag = null;

svg.addEventListener('pointerdown', async (e) => {
  const p = point(e), t = e.target.closest('[data-k]');
  if (state.mode) {
    const kind = state.mode === 'zone' ? 'zones' : 'devices';
    state.mode = null;
    const before = new Set(state.plan[kind].map((o) => o.id));
    const out = await write(api.add(kind, { x: snap(p.x), y: snap(p.y) }));
    const made = out?.[kind]?.find((o) => !before.has(o.id));
    if (made) { state.sel = { k: kind === 'zones' ? 'zone' : 'device', id: made.id }; render(); }
    return;
  }
  if (!t) { state.sel = null; render(); return; }
  const k = t.dataset.k, id = t.dataset.id;
  if (k === 'handle') {
    const r = state.plan.rooms.find((o) => o.id === id);
    drag = { k, r, p0: p, w0: r.w, h0: r.h, moved: false };
  } else if (k === 'vertex' || k === 'mid') {
    // a polygon's point to drag; a « + » adds one in the middle of its edge, dragged at once
    const r = state.plan.rooms.find((o) => o.id === id);
    let i = Number(t.dataset.i);
    const inserted = k === 'mid';
    if (inserted) {
      const a = r.forme[i], b = r.forme[(i + 1) % r.forme.length];
      r.forme = [...r.forme.slice(0, i + 1), [snap((a[0] + b[0]) / 2), snap((a[1] + b[1]) / 2)], ...r.forme.slice(i + 1)];
      i += 1;
    }
    state.sel = { k: 'vertex', id, i };
    drag = { k: 'vertex', r, i, p0: p, v0: [...r.forme[i]], moved: false, inserted };
  } else if (k === 'room') {
    const r = state.plan.rooms.find((o) => o.id === id);
    state.sel = { k, id };
    drag = { k, r, p0: p, x0: r.x, y0: r.y, f0: r.forme ? r.forme.map((v) => [...v]) : null, moved: false, kids: [...state.plan.zones, ...state.plan.devices].filter((o) => o.roomId === id).map((o) => ({ o, x: o.x, y: o.y })) };
  } else {
    state.sel = { k, id };
    const list = k === 'zone' ? state.plan.zones : k === 'device' ? state.plan.devices : null;
    const o = list?.find((x) => x.id === id);
    if (o) drag = { k, o, p0: p, x0: o.x, y0: o.y, moved: false };
  }
  svg.setPointerCapture(e.pointerId);
  render();
});

svg.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = point(e), dx = p.x - drag.p0.x, dy = p.y - drag.p0.y;
  if (Math.abs(dx) + Math.abs(dy) > 0.05) drag.moved = true;
  if (!drag.moved) return;
  if (drag.k === 'handle') {
    drag.r.w = Math.max(MIN_SIDE, snap(drag.w0 + dx));
    drag.r.h = Math.max(MIN_SIDE, snap(drag.h0 + dy));
  } else if (drag.k === 'vertex') {
    drag.r.forme[drag.i] = [snap(drag.v0[0] + dx), snap(drag.v0[1] + dy)];
  } else if (drag.k === 'room') {
    drag.r.x = snap(drag.x0 + dx);
    drag.r.y = snap(drag.y0 + dy);
    const mx = drag.r.x - drag.x0, my = drag.r.y - drag.y0;
    if (drag.f0) drag.r.forme = drag.f0.map(([x, y]) => [snap(x + mx), snap(y + my)]);
    for (const c of drag.kids) { c.o.x = snap(c.x + mx); c.o.y = snap(c.y + my); }
  } else {
    drag.o.x = snap(drag.x0 + dx);
    drag.o.y = snap(drag.y0 + dy);
  }
  draw();
});

svg.addEventListener('pointerup', () => {
  const d = drag;
  drag = null;
  if (d?.k === 'vertex' && (d.moved || d.inserted)) { saveForme(d.r, d.r.forme, d.i); return; }
  if (!d?.moved) return;
  if (d.k === 'handle') write(api.patch('rooms', d.r.id, { w: d.r.w, h: d.r.h }));
  else if (d.k === 'room') write(api.patch('rooms', d.r.id, { x: d.r.x, y: d.r.y }));
  else write(api.patch(d.k === 'zone' ? 'zones' : 'devices', d.o.id, { x: d.o.x, y: d.o.y }));
});
svg.addEventListener('pointercancel', () => { drag = null; render(); });

// --- tools, panel, slider ---

const confirmTwice = (b, text) => {
  if (b.dataset.c) return true;
  b.dataset.c = '1';
  b.textContent = text;
  return false;
};

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const a = b.dataset.a, id = b.dataset.id;
  if (a === 'dim') { state.dim = b.dataset.d; state.mode = null; render(); }
  else if (a === 'play') play();
  else if (a === 'goCare') { state.focus = id; state.scanned = false; location.hash = '#entretien'; }
  else if (a === 'printLabels') { document.body.classList.add('print-labels'); window.print(); document.body.classList.remove('print-labels'); }
  else if (a === 'done') {
    try {
      const r = await api.taskDone(id);
      toast(`Noté. Prochaine fois le ${new Date(`${nextDate(r.task)}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' })}`);
      await write(api.plan());
    } catch (er) { fail(er); }
  }
  else if (a === 'delTask') { if (confirmTwice(b, 'Confirmer')) write(api.removeTask(b.dataset.dev, id)); }
  else if (a === 'addKey') {
    try {
      await registerPasskey(api, { deviceLabel: deviceLabel() });
      state.me = await api.me();
      render();
      toast('Passkey ajoutée sur cet appareil');
    } catch (er) { if (er instanceof ApiError) fail(er); else toast('Ajout annulé'); }
  }
  else if (a === 'logout') {
    try { await api.authPost('logout'); } catch { /* the session ends anyway */ }
    api.forget();
    signin('Déconnecté.');
  }
  else if (a === 'delAccount') {
    if (!confirmTwice(b, 'Confirmer : tout supprimer')) return;
    try { await api.deleteAccount(); api.forget(); signin('Compte supprimé, avec son logement.'); } catch (er) { fail(er); }
  }
  else if (a === 'saveAbsence') {
    const actif = $('#abs-actif').checked, debut = $('#abs-debut').value || today(), fin = $('#abs-fin').value || null;
    try {
      state.absence = await api.putAbsence({ actif, debut, fin });
      state.bus = await api.bus().catch(() => state.bus);
      b.blur();
      drawGuide();
      toast(actif ? `Absence notée${fin ? ` jusqu’au ${new Date(`${fin}T12:00:00Z`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' })}` : ''}` : 'Retour noté');
    } catch (er) { fail(er); }
  }
  else if (a === 'pushOn') {
    try {
      await subscribe(api, state.reminder.publicKey, deviceLabel());
      await loadReminder();
      toast('Rappel activé sur cet appareil');
    } catch (er) { if (er instanceof ApiError) fail(er); else { await loadReminder(); toast(permission() === 'denied' ? 'Notifications refusées' : 'Activation impossible sur cet appareil'); } }
  }
  else if (a === 'pushOff') {
    try { await unsubscribe(api); await loadReminder(); toast('Rappel désactivé sur cet appareil'); } catch (er) { fail(er); }
  }
  else if (a === 'pushTest') {
    try {
      const r = await api.testPush();
      toast(r.sent ? `Essai envoyé à ${r.sent} appareil${r.sent > 1 ? 's' : ''}` : r.dropped ? 'Abonnement expiré : réactive le rappel' : 'Essai non envoyé : le service de notification n’a pas répondu');
      await loadReminder();
    } catch (er) { fail(er); }
  }
  else if (a === 'runScene') {
    try {
      const r = await api.runScene(id);
      const parts = [`${r.sent} commande${r.sent > 1 ? 's' : ''} envoyée${r.sent > 1 ? 's' : ''}`];
      if (r.sansAdresse.length) parts.push(`sans adresse : ${r.sansAdresse.join(', ')}`);
      if (r.echecs) parts.push(`${r.echecs} non envoyée${r.echecs > 1 ? 's' : ''} (bus)`);
      if (r.absence) { state.absence = r.absence; parts.push(r.absence.actif ? 'absence activée' : 'absence terminée'); }
      toast(parts.join(' · '));
    } catch (er) { fail(er); }
  }
  else if (a === 'delScene') {
    if (!confirmTwice(b, 'Confirmer')) return;
    try { state.scenes = await api.removeScene(id); state.sceneOpen.delete(id); drawScenes(); } catch (er) { fail(er); }
  }
  else if (a === 'addSuggested') {
    const s = state.suggestions.find((x) => x.nom === b.dataset.nom);
    if (!s) return;
    try { state.scenes = await api.addScene(s); drawScenes(); toast(`Scène « ${s.nom} » ajoutée`); } catch (er) { fail(er); }
  }
  else if (a === 'addSensor') {
    try { state.sensors = await api.addSensor({ source: b.dataset.src }); drawScenes(); toast('Capteur suivi : place-le dans une zone'); } catch (er) { fail(er); }
  }
  else if (a === 'delSensor') {
    if (!confirmTwice(b, 'Confirmer')) return;
    try { state.sensors = await api.removeSensor(id); drawScenes(); } catch (er) { fail(er); }
  }
  else if (a === 'delAuto') {
    if (!confirmTwice(b, 'Confirmer')) return;
    try { state.automations = await api.removeAutomation(id); drawScenes(); } catch (er) { fail(er); }
  }
  else if (a === 'checkAutos') {
    try { state.automations = await api.checkAutomations(); drawScenes(); toast('Automatisations vérifiées'); } catch (er) { fail(er); }
  }
  else if (a === 'delItem') {
    if (!confirmTwice(b, 'Confirmer : supprimer avec ses fichiers')) return;
    try { state.inventory = await api.removeItem(id); state.invOpen.delete(id); drawInventory(); toast('Objet supprimé'); } catch (er) { fail(er); }
  }
  else if (a === 'delItemFile') {
    if (!confirmTwice(b, 'Confirmer')) return;
    try { state.inventory = await api.removeItemFile(id); drawInventory(); } catch (er) { fail(er); }
  }
  else if (a === 'delChk') {
    if (!confirmTwice(b, 'Confirmer')) return;
    try { state.checklist = await api.removeChecklist(id); drawCare(); } catch (er) { fail(er); }
  }
  else if (a === 'delEdl') {
    if (!confirmTwice(b, 'Confirmer')) return;
    try { state.edl = await api.removeEdl(id); drawEdl(); } catch (er) { fail(er); }
  }
  else if (a === 'copyGuide' || a === 'shareGuide') {
    const text = guideText(state.home?.nom ?? 'Maison', state.guide);
    try {
      if (a === 'shareGuide') await navigator.share({ title: 'Guide du logement', text });
      else { await navigator.clipboard.writeText(text); toast('Guide copié'); $('#guideOut').hidden = true; }
    } catch {
      if (a !== 'copyGuide') return;
      // the browser refused the clipboard: the text is shown, selected, to copy by hand
      const out = $('#guideOut');
      out.value = text;
      out.hidden = false;
      out.focus();
      out.select();
      toast('Copie refusée : le texte est sélectionné, copie-le à la main');
    }
  }
  else if (a === 'mesure') {
    const num = (sel) => { const v = $(sel).value.trim(); return v === '' ? undefined : Number(v.replace(',', '.')); };
    const r = { roomId: id, temp: num('#m-t'), humidite: num('#m-h'), ressenti: $('#m-r').value.trim() || undefined };
    if (r.temp === undefined && r.humidite === undefined && !r.ressenti) return toast('Saisis une température, une humidité ou un ressenti');
    try {
      await api.addReading(r);
      state.readings = await api.readings();
      drawPanel();
      refreshMorning();
      toast('Mesure notée');
    } catch (er) { fail(er); }
  }
  else if (a === 'luxZone') {
    const v = $('#m-lux').value.trim();
    if (v === '') return toast('Saisis la lumière lue, en lux');
    try {
      await api.addReading({ roomId: b.dataset.room, zoneId: id, lux: Number(v.replace(',', '.')) });
      [state.readings, state.home] = await Promise.all([api.readings(), api.home()]);
      render();
      toast(state.home.calage ? `Mesure notée : lumière calée (×${String(state.home.calage.facteur).replace('.', ',')})` : 'Mesure notée');
    } catch (er) { fail(er); }
  }
  else if (a === 'zoom') view3d?.zoom(Number(b.dataset.f));
  else if (a === 'mode') { state.mode = state.mode === b.dataset.m ? null : b.dataset.m; if (state.dim === '3d') state.dim = '2d'; render(); }
  else if (a === 'addRoom') {
    const x1 = Math.max(0, ...state.plan.rooms.map((r) => r.x + r.w));
    const before = new Set(state.plan.rooms.map((r) => r.id));
    const out = await write(api.add('rooms', { x: snap(x1), y: 0, w: 3, h: 3 }));
    const made = out?.rooms?.find((r) => !before.has(r.id));
    if (made) { state.sel = { k: 'room', id: made.id }; render(); }
  }
  else if (a === 'template') write(api.template(b.dataset.g), { keepSel: false });
  else if (a === 'scanCancel' || a === 'photoCancel') { dropPhoto(); state.scan = null; drawPanel(); }
  else if (a === 'photoSend') sendPhoto();
  else if (a === 'delFurniture') write(api.removeFurniture(id));
  else if (a === 'delDoor') write(api.removeDoor(id));
  else if (a === 'scanAdd' || a === 'scanReplace') {
    if (a === 'scanReplace' && !confirmTwice(b, 'Confirmer : remplacer les pièces')) return;
    const s = state.scan;
    if (!s) return;
    const out = await write(api.scanImport({ mode: a === 'scanReplace' ? 'remplacer' : 'ajouter', scan: s.scan }), { keepSel: false });
    if (out) { dropPhoto(); state.scan = null; drawPanel(); toast(`${s.scan.source === 'photo' ? 'Plan ajouté' : 'Scan importé'} : ${s.scan.rooms.length} pièce${s.scan.rooms.length > 1 ? 's' : ''}`); }
  }
  else if (a === 'clearSample') { if (confirmTwice(b, 'Confirmer : effacer l’exemple')) write(api.clearSample(), { keepSel: false }).then(() => api.load().then((s) => { state.home = s.home; render(); })); }
  else if (a === 'addWindow') write(api.add('windows', { roomId: id, mur: 'n', pos: 0.5, largeur: 1.2 }));
  else if (a === 'toPolygon') { const r = state.plan.rooms.find((o) => o.id === id); if (r) saveForme(r, toPolygon(r)); }
  else if (a === 'toRect') { const r = state.plan.rooms.find((o) => o.id === id); if (r) saveForme(r, null); }
  else if (a === 'delVertex') {
    const r = state.plan.rooms.find((o) => o.id === id), i = Number(b.dataset.i);
    if (r?.forme && r.forme.length > 3) saveForme(r, r.forme.filter((_, j) => j !== i));
  }
  else if (a === 'selRoom') { state.sel = { k: 'room', id }; render(); }
  else if (a === 'delWindow') write(api.remove('windows', id));
  else if (a === 'delZone') write(api.remove('zones', id), { keepSel: false });
  else if (a === 'delRoom') { if (confirmTwice(b, 'Confirmer la suppression')) write(api.remove('rooms', id), { keepSel: false }); }
  else if (a === 'delDevice') { if (confirmTwice(b, 'Confirmer la suppression')) write(api.remove('devices', id), { keepSel: false }); }
  else if (a === 'locate') locate();
  else if (a === 'compass') readCompass();
  else if (a === 'compassApply' && state.compass.heading != null) {
    const nord = nordFromHeading(state.compass.heading);
    state.compass = { state: 'idle' };
    await write(api.patchHome({ nord }));
    toast(`Orientation enregistrée : ${nord}°`);
  }
});

const ROUTES = { room: 'rooms', zone: 'zones', device: 'devices' };
$('#side').addEventListener('change', (e) => {
  const t = e.target, d = t.dataset;
  const v = t.type === 'number' || t.type === 'range' ? Number(t.value) : t.value;
  if (d.home) write(api.patchHome({ [d.home]: d.home === 'longitude' && t.value === '' ? null : v }));
  else if (d.window) write(api.patch('windows', d.id, { [d.window]: d.window === 'arete' ? Number(v) : v }));
  else if (d.obstacle) {
    const w = state.plan.windows.find((o) => o.id === d.id);
    if (w) write(api.patch('windows', d.id, { obstacles: obstaclesWith(w.obstacles, d.obstacle, t.value) }));
  }
  else for (const k of Object.keys(ROUTES)) {
    if (d[k] && state.sel?.k === k) {
      const value = (d[k] === 'w' || d[k] === 'h') ? Math.max(MIN_SIDE, v) : v;
      write(api.patch(ROUTES[k], state.sel.id, { [d[k]]: value }));
    }
  }
});
// The slider of orientation and a window's position redraw while they move; the change event saves them.
$('#side').addEventListener('input', (e) => {
  const d = e.target.dataset;
  if (d.home === 'nord') { state.home = { ...state.home, nord: Number(e.target.value) }; draw(); }
  else if (d.window === 'pos') { const w = state.plan.windows.find((o) => o.id === d.id); if (w) { w.pos = Number(e.target.value); draw(); } }
});

$('#mois').addEventListener('input', (e) => { state.month = Number(e.target.value); render(); });
$('#heure').addEventListener('input', (e) => { state.hour = Number(e.target.value); if (state.dim === '3d') draw3d(); else if (state.layer === 'soleil') draw(); });
$('#calque').addEventListener('change', (e) => { state.layer = e.target.value; render(); });
// The suggestions follow the month the slider shows (and the plan's changes).
$('#mois').addEventListener('change', () => suggest());

/** « Où mettre une plante ? »: the zones whose light matches the need in the month shown, ringed on the plan. */
async function suggest() {
  const v = $('#besoin').value;
  if (!v) { state.highlight = null; draw(); $('#besoinL').textContent = ''; return; }
  try {
    const r = await api.placement(v, state.month);
    state.highlight = Object.fromEntries(r.fits.map((f) => [f.zoneId, f.fit]));
    $('#besoinL').textContent = r.fits.length ? `${r.fits.length} zone${r.fits.length > 1 ? 's' : ''} en ${MOIS[state.month - 1]} (cercle plein : oui, pointillé : possible) · estimation` : `Aucune zone ne convient en ${MOIS[state.month - 1]}`;
    draw();
  } catch (er) { fail(er); }
}
$('#besoin').addEventListener('change', () => suggest());

// --- latitude and compass: on the device only, nothing sent anywhere but this app's API ---

function locate() {
  if (!navigator.geolocation) return toast('Position indisponible sur cet appareil');
  navigator.geolocation.getCurrentPosition(
    (pos) => write(api.patchHome({ latitude: Math.round(pos.coords.latitude * 100) / 100, longitude: Math.round(pos.coords.longitude * 100) / 100 }))
      .then(() => toast('Latitude et longitude enregistrées')),
    () => toast('Position refusée : saisis la latitude et la longitude à la main'),
    { enableHighAccuracy: false, timeout: 10000 },
  );
}

async function readCompass() {
  const E = window.DeviceOrientationEvent;
  if (!E) { state.compass = { state: 'none', message: 'Pas de boussole ici : règle l’orientation au curseur.' }; return drawPanel(); }
  if (typeof E.requestPermission === 'function') {
    try {
      if ((await E.requestPermission()) !== 'granted') { state.compass = { state: 'none', message: 'Boussole refusée ou absente : règle l’orientation au curseur.' }; return drawPanel(); }
    } catch { state.compass = { state: 'none', message: 'Boussole indisponible : règle l’orientation au curseur.' }; return drawPanel(); }
  }
  const seen = [];
  const on = (ev) => { const h = headingOf(ev); if (h !== null) seen.push(h); };
  window.addEventListener('deviceorientationabsolute', on);
  window.addEventListener('deviceorientation', on);
  state.compass = { state: 'reading' };
  drawPanel();
  setTimeout(() => {
    window.removeEventListener('deviceorientationabsolute', on);
    window.removeEventListener('deviceorientation', on);
    const m = meanHeading(seen);
    state.compass = m === null ? { state: 'none', message: 'La boussole ne répond pas sur cet appareil : règle l’orientation au curseur.' } : { state: 'ready', heading: m };
    drawPanel();
  }, 1500);
}

// --- start ---

// --- care: a task's frequency changed, a task added ---

$('#care').addEventListener('change', (e) => {
  const t = e.target, d = t.dataset;
  if (d.task === 'jours') write(api.patchTask(d.dev, d.id, { jours: Number(t.value) }));
});
$('#care').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target, data = new FormData(f);
  write(api.addTask(f.dataset.dev, { t: String(data.get('t') ?? ''), jours: Number(data.get('jours')) }));
});

// --- the plan's imports (a LiDAR scan, a photo read by Claude) and the photos shrunk here: web/plan-import.js ---

const { dropPhoto, sendPhoto } = planImport({ state, api, render, drawPanel, toast });

// --- « Dehors et présence » in « Domotique »: web/outside.js ---

const outside = outsideWire({ api, toast, fail });

// --- « Confort »: the crossed alerts, the comfort score, the ideal bedroom: web/comfort.js ---

const comfort = comfortWire({ api, fail });

// --- the move-in record: a photo resized on the device, then sent; a note saved as it is left ---

$('#edl').addEventListener('change', async (e) => {
  const t = e.target, d = t.dataset;
  if (d.edl) {
    const file = t.files?.[0];
    if (!file) return;
    toast('Envoi de la photo…');
    try {
      const s = await shrink(file);
      state.edl = await api.uploadEdl({ roomId: d.edl, phase: $(`#ph-${CSS.escape(d.edl)}`).value, width: s.width, height: s.height }, s.blob);
      drawEdl();
      toast('Photo ajoutée');
    } catch (er) {
      if (er instanceof ApiError) fail(er);
      else toast('Photo illisible');
    }
  } else if (d.note) {
    try { state.edl = await api.patchEdl(d.note, { note: t.value }); toast('Note enregistrée'); } catch (er) { fail(er); }
  }
});

// --- the inventory: each field saved as it is left; a file chosen (never the camera) goes at once ---

/** A field's value as the API takes it: a number, a whole number, null for an empty value. */
function itemValue(k, el) {
  const v = el.value.trim();
  if (k === 'quantite') return v === '' ? 1 : Number(v);
  if (k === 'valeur') return v === '' ? null : Number(v.replace(',', '.'));
  if (['roomId', 'zoneId', 'achat', 'garantie'].includes(k)) return v || null;
  return v;
}

$('#inventory').addEventListener('change', async (e) => {
  const t = e.target, d = t.dataset;
  if (d.it) {
    try {
      state.inventory = await api.patchItem(d.id, { [d.it]: itemValue(d.it, t) });
      t.blur();
      drawInventory();
      toast('Enregistré');
    } catch (er) { fail(er); drawInventory(); }
  } else if (d.invfile) {
    const file = t.files?.[0];
    if (!file) return;
    toast('Envoi du fichier…');
    try {
      const body = file.type === 'application/pdf' ? file : (await shrink(file, DOC_MAX)).blob;
      state.inventory = await api.uploadItemFile(d.invfile, { kind: $(`#kind-${CSS.escape(d.invfile)}`).value, nom: file.name.slice(0, 120) }, body);
      drawInventory();
      toast('Fichier ajouté');
    } catch (er) {
      if (er instanceof ApiError) fail(er);
      else toast('Fichier illisible');
    }
  }
});
// the cards whose fields are open stay open when the list is drawn again
$('#inventory').addEventListener('toggle', (e) => {
  const id = e.target.dataset?.open;
  if (!id) return;
  if (e.target.open) state.invOpen.add(id); else state.invOpen.delete(id);
}, true);
$('#inv-q').addEventListener('input', (e) => { state.invQuery = e.target.value; drawInventory(); });
$('#add-item').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, nom = f.nom.value.trim();
  if (!nom) return;
  try {
    const before = new Set(state.inventory.map((i) => i.id));
    state.inventory = await api.addItem({ nom, roomId: f.roomId.value || null });
    // the new object opens, to fill in its value, warranty and invoice
    for (const i of state.inventory) if (!before.has(i.id)) state.invOpen.add(i.id);
    f.nom.value = '';
    state.invQuery = '';
    $('#inv-q').value = '';
    drawInventory();
    toast('Objet ajouté');
  } catch (er) { fail(er); }
});

// --- « Scènes »: the appliances' addresses and the automations' settings saved as they are left; the forms ---

$('#v-scenes').addEventListener('change', async (e) => {
  const t = e.target, d = t.dataset;
  try {
    if (d.src) {
      const plan = await api.patch('devices', d.src, { sourceId: t.value.trim() || null });
      state.plan = planOf(plan);
      t.blur();
      toast(t.value.trim() ? `Adresse maison/${t.value.trim()}/set` : 'Appareil retiré du bus');
    } else if (d.ap) {
      const v = t.type === 'number' ? Number(t.value) : t.value;
      state.automations = await api.patchAutomation(d.id, { params: { [d.ap]: v } });
      t.blur();
      toast('Enregistré');
    } else if (d.sroom || d.szone) {
      state.sensors = await api.patchSensor(d.sroom || d.szone, d.sroom ? { roomId: t.value || null } : { zoneId: t.value || null });
      toast('Capteur placé');
    } else if (d.aon) {
      state.automations = await api.patchAutomation(d.aon, { actif: t.checked });
    } else return;
    drawScenes();
  } catch (er) { fail(er); drawScenes(); }
});
$('#v-scenes').addEventListener('toggle', (e) => {
  const id = e.target.dataset?.sopen;
  if (!id) return;
  if (e.target.open) state.sceneOpen.add(id); else state.sceneOpen.delete(id);
}, true);
$('#v-scenes').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    if (f.id === 'add-sensor') {
      state.sensors = await api.addSensor({ source: f.source.value.trim(), zoneId: f.zoneId.value || null });
      f.source.value = '';
      toast('Capteur suivi');
    } else if (f.id === 'add-scene') {
      const before = new Set(state.scenes.map((s) => s.id));
      state.scenes = await api.addScene({ nom: f.nom.value.trim() });
      for (const s of state.scenes) if (!before.has(s.id)) state.sceneOpen.add(s.id);
      f.nom.value = '';
    } else if (f.id === 'add-auto') {
      const v = (k) => f[k].value || null;
      state.automations = await api.addAutomation({ kind: f.kind.value, deviceId: v('deviceId'), zoneId: v('zoneId'), roomId: v('roomId') });
      toast('Automatisation ajoutée');
    } else if (f.dataset.scene) {
      // one action per appliance whose line says something: on, off, or a level alone
      const actions = [];
      for (const sel of f.querySelectorAll('[data-sa]')) {
        const n = f.querySelector(`[data-sn="${CSS.escape(sel.dataset.sa)}"]`), niveau = n.value === '' ? undefined : Number(n.value);
        if (!sel.value || (sel.value === 'niveau' && niveau === undefined)) continue;
        // a blind is set by its opening: open 100, closed 0, or the level given
        if (state.plan.devices.find((x) => x.id === sel.dataset.sa)?.type === 'store') { actions.push({ deviceId: sel.dataset.sa, niveau: sel.value === 'niveau' ? niveau : sel.value === 'on' ? 100 : 0 }); continue; }
        actions.push({ deviceId: sel.dataset.sa, ...(sel.value !== 'niveau' && { etat: sel.value }), ...(niveau !== undefined && { niveau }), ...(n.dataset.st && { transition: Number(n.dataset.st) }) });
      }
      const absence = f.absence.value === '' ? null : f.absence.value === 'true';
      state.scenes = await api.patchScene(f.dataset.scene, { nom: f.nom.value.trim(), heure: f.heure.value || null, evenement: f.evenement.value || null, absence, actions });
      toast('Scène enregistrée');
    } else return;
    drawScenes();
  } catch (er) { fail(er); }
});

// --- the seasonal check-lists: a box ticked is done today, unticked undone ---

$('#checklist').addEventListener('change', async (e) => {
  const id = e.target.dataset.chk;
  if (!id) return;
  try { state.checklist = await api.checklistDone(id, e.target.checked); drawCare(); } catch (er) { fail(er); drawCare(); }
});
$('#checklist').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, texte = f.texte.value.trim();
  if (!texte) return;
  try { state.checklist = await api.addChecklist({ saison: f.saison.value, texte }); drawCare(); toast('Ligne ajoutée'); } catch (er) { fail(er); }
});

// --- the guide: each field saved as it is left ---

$('#account').addEventListener('change', async (e) => {
  if (e.target.id !== 'reminder-time' || !e.target.value) return;
  try {
    const s = await api.patchSettings({ reminderTime: e.target.value });
    if (state.reminder) state.reminder.time = s.reminderTime;
    toast(`Rappel vers ${s.reminderTime}`);
  } catch (er) { fail(er); }
});

$('#guide').addEventListener('change', async (e) => {
  const d = e.target.dataset;
  if (!d.gd) return;
  try { state.guide = await api.putGuide({ [d.gd]: e.target.value }); toast('Guide enregistré'); } catch (er) { fail(er); }
});

// --- sign-in (passkey mode: the network profile) ---

/** The sign-in screen in place of the app: a passkey to use, or an account to create. */
function signin(note = '') {
  $('#v-signin').hidden = false;
  $('#tabs').hidden = true;
  for (const t of TABS) $(`#v-${t}`).hidden = true;
  $('#sample').hidden = true;
  $('#matin').innerHTML = '<li><span>Maison</span><span>Connecte-toi pour retrouver ton logement</span></li>';
  $('#signin-note').textContent = note || (passkeysAvailable() ? '' : 'Les passkeys demandent une adresse sécurisée (https, ou localhost sur ce PC).');
}

$('#signin').addEventListener('click', async () => {
  try {
    await signInWithPasskey(api);
    await start();
  } catch (e) {
    $('#signin-note').textContent = e instanceof ApiError ? e.message : 'Connexion annulée.';
  }
});
$('#signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await registerPasskey(api, { displayName: $('#signup-name').value.trim(), deviceLabel: deviceLabel() });
    await start();
  } catch (err) {
    $('#signin-note').textContent = err instanceof ApiError ? err.message : 'Création annulée.';
  }
});

async function start() {
  route();
  $('#mois').value = String(state.month);
  try {
    const s = await api.load();
    $('#v-signin').hidden = true;
    $('#tabs').hidden = false;
    Object.assign(state, { home: s.home, plan: planOf(s.plan), offline: s.offline });
    $('#matin').innerHTML = morningHtml(s.morning);
    // the screens' other data and who is signed in; offline, they stay empty and say nothing is there
    try { [state.edl, state.guide, state.readings, state.me, state.absence, state.bus] = await Promise.all([api.edl(), api.guide(), api.readings(), api.me(), api.absence(), api.bus()]); } catch { /* offline */ }
    try { [state.inventory, state.checklist] = await Promise.all([api.inventory(), api.checklist()]); } catch { /* offline */ }
    if (state.tab === 'scenes') loadScenes();
    // the alerts' count on « Confort » from the start
    comfort.load(true);
    render();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return signin();
    $('#side').innerHTML = `<p class="hint">${esc(e instanceof ApiError ? e.message : 'Le serveur ne répond pas.')}</p>`;
  }
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();
