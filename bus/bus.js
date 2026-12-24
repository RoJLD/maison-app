// The hub's bus contract (hub-apps docs/bus.md, ADR-015): topics, the message envelope, who may publish where.
// Plain ES module, no dependency, the same file in a page, a Node server and the hub's bridge (hub-apps bus/).
// An app keeps working without the bus: nothing here opens a connection (see node.js and web.js for that).

/** @typedef {{type: string, source: string, ts: string, version: number, data: Record<string, unknown>}} Message */
/** @typedef {{kind: 'event'|'state', app: string, name: string}
 *   | {kind: 'mesure', piece: string, zone: string, mesure: string}
 *   | {kind: 'appareil', piece: string, appareil: string, action: 'etat'|'set'}} Topic */

export const CONTRACT = 1; // the contract's own version (docs/bus.md); a breaking change needs 2

const SEG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A topic segment: lowercase letters, digits, `-` and `_`, at most 64 characters, never `+`, `#` or `/`. */
export const isSegment = s => typeof s === 'string' && SEG.test(s);

/** A readable name as a segment: « Salle de bain » → `salle-de-bain`. Empty when nothing is left. */
export function slug(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
}

function need(...segs) {
  for (const s of segs) if (!isSegment(s)) throw new TypeError(`bus: not a topic segment: ${JSON.stringify(s)}`);
}

/** `hub/<app>/<evenement>`: what just happened, not retained. */
export function eventTopic(app, evenement) {
  need(app, evenement);
  if (evenement === 'etat') throw new TypeError('bus: « etat » is the states\' segment, not an event');
  return `hub/${app}/${evenement}`;
}
/** `hub/<app>/etat/<sujet>`: the last known state, retained. */
export function stateTopic(app, sujet) { need(app, sujet); return `hub/${app}/etat/${sujet}`; }
/** `maison/<piece>/<zone>/<mesure>`: a measurement, retained. */
export function mesureTopic(piece, zone, mesure) { need(piece, zone, mesure); return `maison/${piece}/${zone}/${mesure}`; }
/** `maison/<piece>/<appareil>/etat` (retained) or `/set` (a command, not retained). */
export function appareilTopic(piece, appareil, action) {
  need(piece, appareil);
  if (action !== 'etat' && action !== 'set') throw new TypeError('bus: an appliance topic ends in etat or set');
  return `maison/${piece}/${appareil}/${action}`;
}

/** What a topic is, or null when it is outside the contract. @returns {Topic|null} */
export function parseTopic(topic) {
  const p = String(topic).split('/');
  if (!p.every(isSegment)) return null;
  if (p[0] === 'hub') {
    if (p.length === 3 && p[2] !== 'etat') return { kind: 'event', app: p[1], name: p[2] };
    if (p.length === 4 && p[2] === 'etat') return { kind: 'state', app: p[1], name: p[3] };
    return null;
  }
  if (p[0] === 'maison' && p.length === 4) {
    if (p[3] === 'etat' || p[3] === 'set') return { kind: 'appareil', piece: p[1], appareil: p[2], action: p[3] };
    return { kind: 'mesure', piece: p[1], zone: p[2], mesure: p[3] };
  }
  return null;
}

/** States and measurements are retained (a late subscriber gets the last one); events and commands are not. */
export function retained(topic) {
  const t = parseTopic(topic);
  return !!t && (t.kind === 'state' || t.kind === 'mesure' || (t.kind === 'appareil' && t.action === 'etat'));
}

/** MQTT filter matching: `+` one segment, `#` the rest (and the parent itself). */
export function matches(filter, topic) {
  const f = String(filter).split('/'), t = String(topic).split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return i === f.length - 1;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

/** The type a topic's message carries: the topic after `hub/<app>/` (`soif`, `etat/tournee`), or the last segment
 * of a `maison/` topic (`temp`, `etat`, `set`). */
export function typeOf(topic) {
  const t = parseTopic(topic);
  if (!t) return null;
  if (t.kind === 'event') return t.name;
  if (t.kind === 'state') return `etat/${t.name}`;
  return t.kind === 'mesure' ? t.mesure : t.action;
}

/** A message: `{type, source, ts, version, data}`; `ts` an ISO 8601 UTC instant, `version` the type's schema version. */
export function envelope(source, type, data = {}, { version = 1, ts = new Date() } = {}) {
  return { type, source, ts: (ts instanceof Date ? ts : new Date(ts)).toISOString(), version, data };
}

/** The known types, their schema version and the data fields they require (docs/bus.md, « Catalogue »).
 * A type not listed here is accepted on its envelope alone, so an app adds one without the kit. */
export const CATALOGUE = {
  'plantes/soif': { version: 1, data: ['plantId', 'nom'] },
  'plantes/arrosee': { version: 1, data: ['plantId', 'nom'] },
  'plantes/quarantaine': { version: 1, data: ['plantId', 'nom', 'actif'] },
  'plantes/etat/tournee': { version: 1, data: ['date', 'aVerifier', 'plantes'] },
  'maison/absence': { version: 1, data: ['actif', 'debut'] },
};

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** Checks a message, and against its topic when given. @returns {{ok: boolean, errors: string[]}} */
export function validate(msg, topic) {
  const errors = [];
  if (!isObj(msg)) return { ok: false, errors: ['not a JSON object'] };
  if (typeof msg.type !== 'string' || !msg.type) errors.push('type: a non-empty string');
  if (!isSegment(msg.source)) errors.push('source: an app id (a topic segment)');
  if (typeof msg.ts !== 'string' || !ISO.test(msg.ts) || Number.isNaN(Date.parse(msg.ts))) errors.push('ts: an ISO 8601 instant');
  if (!Number.isInteger(msg.version) || msg.version < 1) errors.push('version: an integer from 1');
  if (!isObj(msg.data)) errors.push('data: an object');
  if (topic !== undefined) {
    const t = parseTopic(topic);
    if (!t) errors.push(`topic: outside the contract (${topic})`);
    else {
      if (msg.type !== typeOf(topic)) errors.push(`type: ${JSON.stringify(typeOf(topic))} on this topic`);
      if ((t.kind === 'event' || t.kind === 'state') && msg.source !== t.app) errors.push(`source: ${t.app} on this topic`);
      const c = t.kind === 'event' || t.kind === 'state' ? CATALOGUE[`${t.app}/${typeOf(topic)}`] : null;
      if (c && isObj(msg.data) && msg.version === c.version) {
        for (const k of c.data) if (!(k in msg.data)) errors.push(`data.${k}: required by ${t.app}/${msg.type} v${c.version}`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** The payload text of a message. */
export const encode = msg => JSON.stringify(msg);

/** A payload (string, Buffer or Uint8Array) back to a message, with its checks. */
export function decode(payload, topic) {
  let text = payload;
  if (typeof text !== 'string') text = new TextDecoder().decode(payload);
  let msg;
  try { msg = JSON.parse(text); } catch { return { msg: null, ok: false, errors: ['not JSON'] }; }
  return { msg, ...validate(msg, topic) };
}

/** The topics an app may publish on: `hub/<app>/#` always, plus its manifest's `bus.publishes` grants. */
export function grantsOf(app, extra = []) { need(app); return [`hub/${app}/#`, ...extra]; }

/** Whether an app may publish on a topic: it is inside the contract and under one of the app's grants. */
export function canPublish(app, topic, extra = []) {
  return parseTopic(topic) !== null && !String(topic).includes('+') && !String(topic).includes('#')
    && grantsOf(app, extra).some(g => matches(g, topic));
}
