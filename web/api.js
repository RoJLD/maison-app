// Maison's API client: the user API (SPEC §5.1), with a copy of the last plan kept in the browser so the page opens
// offline on what it last saw. Writes need the network: a failed write throws, and the page says so.

export class ApiError extends Error {
  /** @param {number} status @param {string} message @param {string} [field] */
  constructor(status, message, field) {
    super(message);
    this.status = status; // 0 when the network or the server did not answer
    this.field = field;
  }
}

const SNAPSHOT = 'maison:snapshot';

/**
 * @param {{fetch?: typeof globalThis.fetch, storage?: Pick<Storage, 'getItem' | 'setItem'>, base?: string, timeoutMs?: number,
 *   now?: () => Date}} [o]
 */
export function createApi({ fetch = globalThis.fetch.bind(globalThis), storage = globalThis.localStorage, base = '', timeoutMs = 8000, now = () => new Date() } = {}) {
  /**
   * A call: a body is sent as JSON, a Blob (a photo) as it is, with its own type. `o.headers` adds headers, `o.timeout`
   * replaces the default wait (a Claude reading takes up to a minute or two).
   * @param {string} method @param {string} path @param {unknown} [body]
   * @param {{headers?: Record<string, string>, timeout?: number}} [o] @returns {Promise<any>}
   */
  async function call(method, path, body, o = {}) {
    const ctl = new AbortController();
    const raw = typeof Blob !== 'undefined' && body instanceof Blob;
    const timer = setTimeout(() => ctl.abort(), o.timeout ?? (raw ? timeoutMs * 4 : timeoutMs));
    let res;
    try {
      res = await fetch(base + path, {
        method,
        credentials: 'same-origin',
        headers: { ...(body === undefined ? {} : { 'content-type': raw ? body.type || 'application/octet-stream' : 'application/json' }), ...o.headers },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch {
      throw new ApiError(0, 'hors ligne : le serveur ne répond pas');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 204) return null;
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* a body that is not JSON */
    }
    if (!res.ok) throw new ApiError(res.status, (data && data.error) || `erreur ${res.status}`, data && data.field);
    return data;
  }

  const readSnapshot = () => {
    try {
      return JSON.parse(storage.getItem(SNAPSHOT) ?? 'null');
    } catch {
      return null;
    }
  };
  /** @param {unknown} s */
  const writeSnapshot = (s) => {
    try {
      storage.setItem(SNAPSHOT, JSON.stringify(s));
    } catch {
      /* storage full or refused: the app still works online */
    }
  };
  const q = encodeURIComponent;

  return {
    /** The home, the plan and the morning card. Offline (no answer, a 5xx): the last copy, marked offline. */
    async load() {
      try {
        const [home, plan, morning] = await Promise.all([call('GET', '/api/home'), call('GET', '/api/plan'), call('GET', '/api/morning')]);
        const snap = { home, plan, morning, savedAt: now().toISOString() };
        writeSnapshot(snap);
        return { ...snap, offline: false };
      } catch (e) {
        const snap = readSnapshot();
        if (e instanceof ApiError && (e.status === 0 || e.status >= 500) && snap) return { ...snap, offline: true };
        throw e;
      }
    },
    /** @param {number} [month] */
    plan: (month) => call('GET', month ? `/api/plan?mois=${month}` : '/api/plan'),
    morning: () => call('GET', '/api/morning'),
    /** @param {Record<string, unknown>} p */
    patchHome: (p) => call('PATCH', '/api/home', p),
    /** The home with its light calibration (SPEC §3.3b). */
    home: () => call('GET', '/api/home'),
    /** @param {string} gabarit */
    template: (gabarit) => call('POST', '/api/plan/template', { gabarit }),
    clearSample: () => call('POST', '/api/sample/clear'),
    /** @param {string} kind @param {Record<string, unknown>} body */
    add: (kind, body) => call('POST', `/api/${kind}`, body),
    /** @param {string} kind @param {string} id @param {Record<string, unknown>} p */
    patch: (kind, id, p) => call('PATCH', `/api/${kind}/${q(id)}`, p),
    /** @param {string} kind @param {string} id */
    remove: (kind, id) => call('DELETE', `/api/${kind}/${q(id)}`),
    /** Who is signed in: {mode, user, passkeys}; a 401 when nobody is (passkey mode). */
    me: () => call('GET', '/auth/me'),
    /** @param {string} path @param {object} [body] */
    authPost: (path, body = {}) => call('POST', `/auth/${path}`, body),
    deleteAccount: () => call('DELETE', '/api/account'),
    /** The reminder hour and the household's settings. */
    settings: () => call('GET', '/api/settings'),
    /** @param {Record<string, unknown>} p */
    patchSettings: (p) => call('PATCH', '/api/settings', p),
    /** The server's push key (null when not set up) and this account's devices. */
    push: () => call('GET', '/api/push'),
    /** @param {{endpoint: string, keys: object, deviceLabel: string}} s */
    addPush: (s) => call('POST', '/api/push', s),
    /** @param {string} endpoint */
    removePush: (endpoint) => call('DELETE', '/api/push', { endpoint }),
    /** A notification now to this account's devices. */
    testPush: () => call('POST', '/api/push/test'),
    /** Forgets the offline copy (after a sign-out or an erasure: it was that account's). */
    forget: () => {
      try {
        storage.setItem(SNAPSHOT, 'null');
      } catch {
        /* nothing kept */
      }
    },
    edl: () => call('GET', '/api/edl'),
    /**
     * A move-in photo, already resized.
     * @param {{roomId: string, phase: string, width: number, height: number}} p @param {Blob} photo
     */
    uploadEdl: (p, photo) => call('POST', `/api/edl?room=${q(p.roomId)}&phase=${q(p.phase)}&w=${p.width}&h=${p.height}`, photo),
    /** @param {string} id @param {Record<string, unknown>} p */
    patchEdl: (id, p) => call('PATCH', `/api/edl/${q(id)}`, p),
    /** @param {string} id */
    removeEdl: (id) => call('DELETE', `/api/edl/${q(id)}`),
    guide: () => call('GET', '/api/guide'),
    absence: () => call('GET', '/api/absence'),
    /** @param {{actif: boolean, debut: string, fin: string | null}} a */
    putAbsence: (a) => call('PUT', '/api/absence', a),
    /** The hub's bus link: {enabled, connected, why, tournee}. */
    bus: () => call('GET', '/api/bus'),
    /** @param {Record<string, string>} g */
    putGuide: (g) => call('PUT', '/api/guide', g),
    readings: () => call('GET', '/api/readings'),
    /** @param {{roomId: string, temp?: number, humidite?: number, ressenti?: string}} r */
    addReading: (r) => call('POST', '/api/readings', r),
    /** « Fait »: {task, history}. @param {string} id */
    taskDone: (id) => call('POST', `/api/tasks/${q(id)}/done`),
    /** @param {string} deviceId @param {{t: string, jours: number}} body */
    addTask: (deviceId, body) => call('POST', `/api/devices/${q(deviceId)}/tasks`, body),
    /** @param {string} deviceId @param {string} id @param {Record<string, unknown>} p */
    patchTask: (deviceId, id, p) => call('PATCH', `/api/devices/${q(deviceId)}/tasks/${q(id)}`, p),
    /** @param {string} deviceId @param {string} id */
    removeTask: (deviceId, id) => call('DELETE', `/api/devices/${q(deviceId)}/tasks/${q(id)}`),
    /** The inventory's objects, each with its files. */
    inventory: () => call('GET', '/api/inventory'),
    /** @param {Record<string, unknown>} body */
    addItem: (body) => call('POST', '/api/inventory', body),
    /** @param {string} id @param {Record<string, unknown>} p */
    patchItem: (id, p) => call('PATCH', `/api/inventory/${q(id)}`, p),
    /** @param {string} id */
    removeItem: (id) => call('DELETE', `/api/inventory/${q(id)}`),
    /**
     * An invoice, a manual or a photo for an object: a PDF as it is, an image already resized.
     * @param {string} id @param {{kind: string, nom: string}} p @param {Blob} file
     */
    uploadItemFile: (id, p, file) => call('POST', `/api/inventory/${q(id)}/files?kind=${q(p.kind)}&nom=${q(p.nom)}`, file),
    /** @param {string} fileId */
    removeItemFile: (fileId) => call('DELETE', `/api/inventory/files/${q(fileId)}`),
    /** The seasonal check-lists' lines. */
    checklist: () => call('GET', '/api/checklist'),
    /** @param {{saison: string, texte: string}} body */
    addChecklist: (body) => call('POST', '/api/checklist', body),
    /** « Fait » or undone. @param {string} id @param {boolean} done */
    checklistDone: (id, done) => call(done ? 'POST' : 'DELETE', `/api/checklist/${q(id)}/done`),
    /** @param {string} id */
    removeChecklist: (id) => call('DELETE', `/api/checklist/${q(id)}`),
    /** The scenes, and those the plan suggests. */
    scenes: () => call('GET', '/api/scenes'),
    sceneSuggestions: () => call('GET', '/api/scenes/suggestions'),
    /** @param {Record<string, unknown>} body */
    addScene: (body) => call('POST', '/api/scenes', body),
    /** @param {string} id @param {Record<string, unknown>} p */
    patchScene: (id, p) => call('PATCH', `/api/scenes/${q(id)}`, p),
    /** @param {string} id */
    removeScene: (id) => call('DELETE', `/api/scenes/${q(id)}`),
    /** Runs a scene: {sent, sansAdresse, echecs, absence}. @param {string} id */
    runScene: (id) => call('POST', `/api/scenes/${q(id)}/run`),
    automations: () => call('GET', '/api/automations'),
    /** @param {Record<string, unknown>} body */
    addAutomation: (body) => call('POST', '/api/automations', body),
    /** @param {string} id @param {Record<string, unknown>} p */
    patchAutomation: (id, p) => call('PATCH', `/api/automations/${q(id)}`, p),
    /** @param {string} id */
    removeAutomation: (id) => call('DELETE', `/api/automations/${q(id)}`),
    /** Decides the automations now, answers them with their reasons. */
    checkAutomations: () => call('POST', '/api/automations/check'),
    /** @param {string} lumiere @param {number} [month] */
    placement: (lumiere, month) => call('GET', `/api/placement?lumiere=${q(lumiere)}${month ? `&mois=${month}` : ''}`),
    /** The sensors followed and the Zigbee2MQTT devices heard that none follows: {capteurs, detectes}. */
    sensors: () => call('GET', '/api/sensors'),
    /** @param {{source: string, nom?: string, roomId?: string | null, zoneId?: string | null}} body */
    addSensor: (body) => call('POST', '/api/sensors', body),
    /** @param {string} id @param {Record<string, unknown>} p */
    patchSensor: (id, p) => call('PATCH', `/api/sensors/${q(id)}`, p),
    /** @param {string} id */
    removeSensor: (id) => call('DELETE', `/api/sensors/${q(id)}`),
    /** Whether a scan may replace the plan's rooms: {remplacer}. */
    scanInfo: () => call('GET', '/api/scan'),
    /** A scan parsed and previewed on the page: {mode: ajouter | remplacer, scan}; answers the plan. @param {object} body */
    scanImport: (body) => call('POST', '/api/scan/import', body),
    /** @param {string} id */
    removeFurniture: (id) => call('DELETE', `/api/furniture/${q(id)}`),
    /** @param {string} id */
    removeDoor: (id) => call('DELETE', `/api/doors/${q(id)}`),
    /** The outdoor weather, the day's sun, the phones followed (SPEC §5.9). */
    outside: () => call('GET', '/api/outside'),
    /** @param {{meteo: boolean}} p */
    patchOutside: (p) => call('PATCH', '/api/outside', p),
    /** @param {{nom: string, mac: string}} body */
    addPhone: (body) => call('POST', '/api/phones', body),
    /** @param {string} id */
    removePhone: (id) => call('DELETE', `/api/phones/${q(id)}`),
    /** « Confort »: the crossed alerts, the comfort score per room, the ideal bedroom (SPEC §3.20). */
    comfort: () => call('GET', '/api/comfort'),
    /** Whether the photo plan is on: {enabled, why, model, cap, used}. */
    ai: () => call('GET', '/api/ai'),
    /**
     * An image sent to Claude, once its user agreed (the consent header): {scan}, a plan to preview, saved nowhere.
     * @param {Blob} image
     */
    photoPlan: (image) => call('POST', '/api/photo-plan', image, { headers: { 'x-maison-consent': 'claude' }, timeout: 180_000 }),
  };
}
