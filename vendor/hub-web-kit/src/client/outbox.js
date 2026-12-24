// The page's offline outbox (hub-apps ADR-028): what the user does offline is queued in IndexedDB, each event with
// its own client id, and replayed once the network is back. A browser module, plain JavaScript with its types in
// JSDoc, so the app's server serves it as it is: the web template mounts this folder at /kit
// (`import { createOutbox, indexedDbStore, jsonSender } from "/kit/outbox.js"`). Plantes' queue of the round
// (web/api.js), with IndexedDB instead of localStorage and one flush at a time.
//
// Replayed once: a flush sends the queue in one call and removes each event the server answered (applied, duplicate
// or refused; a refused event would be refused again); an event it did not answer stays for the next flush. Only one
// flush runs at a time: a second call while one is running gets the same result, so a reconnection and a click never
// send the same queue twice. The server's part: it applies each id once (an event sent again, after an answer lost
// on the way, is a duplicate), and answers { results: [{ id, status }] }.

/**
 * An event in the queue: the app's own fields, plus its client id and when it was noted.
 * @typedef {{ id: string, at: string } & Record<string, unknown>} OutboxEvent
 */

/**
 * The server's answer for one event.
 * @typedef {{ id: string, status: "applied" | "duplicate" | "refused" } & Record<string, unknown>} OutboxResult
 */

/**
 * Where the queue lives: in order of arrival.
 * @typedef {{
 *   all(): Promise<OutboxEvent[]>,
 *   add(event: OutboxEvent): Promise<void>,
 *   remove(ids: readonly string[]): Promise<void>,
 * }} OutboxStore
 */

/**
 * Sends a batch; answers the server's results. Throws when the network or the server fails: the queue stays.
 * @typedef {(events: OutboxEvent[]) => Promise<{ results: OutboxResult[] }>} OutboxSender
 */

/** A send that did not reach the server, or that the server failed (status 0: no answer). */
export class OutboxSendError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.name = "OutboxSendError";
    this.status = status;
  }
}

/**
 * A sender that POSTs { events } as JSON to the app's endpoint (same origin, its cookies) and reads { results }.
 * @param {string} url e.g. "/api/events"
 * @param {{ fetch?: typeof globalThis.fetch }} [deps]
 * @returns {OutboxSender}
 */
export function jsonSender(url, { fetch = globalThis.fetch.bind(globalThis) } = {}) {
  return async (events) => {
    let res;
    try {
      res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ events }) });
    } catch {
      throw new OutboxSendError(0, "offline: the server did not answer");
    }
    if (!res.ok) throw new OutboxSendError(res.status, `the server answered ${res.status}`);
    const body = await res.json();
    if (!body || !Array.isArray(body.results)) throw new OutboxSendError(res.status, "the server's answer has no results");
    return body;
  };
}

/**
 * The queue in memory: for the tests, and a browser without IndexedDB (lost with the page).
 * @returns {OutboxStore}
 */
export function memoryStore() {
  /** @type {OutboxEvent[]} */
  let events = [];
  return {
    all: async () => events.slice(),
    add: async (e) => {
      events.push(e);
    },
    remove: async (ids) => {
      const gone = new Set(ids);
      events = events.filter((e) => !gone.has(e.id));
    },
  };
}

/**
 * @template T
 * @param {IDBRequest<T>} req
 * @returns {Promise<T>}
 */
function done(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * The queue in IndexedDB: the database `name`, its store `events` keyed by arrival (autoIncrement), so `all` is in
 * order; it survives a closed tab, a reboot and the app's updates.
 * @param {string} name e.g. "<app>-outbox"
 * @param {{ indexedDB?: IDBFactory }} [deps]
 * @returns {OutboxStore}
 */
export function indexedDbStore(name, { indexedDB = globalThis.indexedDB } = {}) {
  /** @type {Promise<IDBDatabase> | null} */
  let opened = null;
  const db = () => {
    if (!opened) {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("events")) req.result.createObjectStore("events", { autoIncrement: true });
      };
      opened = done(req);
    }
    return opened;
  };
  /** @param {IDBTransactionMode} mode */
  const store = async (mode) => (await db()).transaction("events", mode).objectStore("events");
  return {
    all: async () => /** @type {OutboxEvent[]} */ (await done((await store("readonly")).getAll())),
    add: async (e) => {
      await done((await store("readwrite")).add(e));
    },
    remove: async (ids) => {
      const gone = new Set(ids);
      const s = await store("readwrite");
      const [keys, values] = await Promise.all([done(s.getAllKeys()), done(s.getAll())]);
      await Promise.all(keys.filter((_, i) => gone.has(/** @type {OutboxEvent} */ (values[i]).id)).map((k) => done(s.delete(k))));
    },
  };
}

/**
 * The outbox: `add` queues an event, `flush` sends the queue, `watch` flushes when the browser is back online.
 * @param {{ send: OutboxSender, store?: OutboxStore, newId?: () => string, now?: () => Date }} options
 */
export function createOutbox({ send, store = memoryStore(), newId = () => crypto.randomUUID(), now = () => new Date() }) {
  /** @type {Promise<{ sent: OutboxResult[], refused: OutboxResult[], left: number }> | null} */
  let running = null;

  async function flushOnce() {
    const queue = await store.all();
    if (!queue.length) return { sent: [], refused: [], left: 0 };
    const { results } = await send(queue);
    const queued = new Set(queue.map((e) => e.id));
    const answered = results.filter((r) => queued.has(r.id));
    await store.remove(answered.map((r) => r.id));
    return { sent: answered, refused: answered.filter((r) => r.status === "refused"), left: (await store.all()).length };
  }

  const outbox = {
    /**
     * Queues an event with a new client id (kept when the event has one) and the time; answers the queued event.
     * @param {Record<string, unknown>} event
     * @returns {Promise<OutboxEvent>}
     */
    async add(event) {
      const e = /** @type {OutboxEvent} */ ({ ...event, id: typeof event.id === "string" ? event.id : newId(), at: typeof event.at === "string" ? event.at : now().toISOString() });
      await store.add(e);
      return e;
    },

    /** The events waiting, in order. */
    pending: () => store.all(),

    /**
     * Sends the queue once: one flush at a time (a call while one runs answers the same). Answers what the server
     * answered, the refused among them and how many are left; throws as the sender does, the queue kept.
     */
    flush() {
      if (!running) running = flushOnce().finally(() => (running = null));
      return running;
    },

    /**
     * Flushes on the window's `online` event (a failure waits for the next one); answers the function that stops it.
     * @param {Pick<EventTarget, "addEventListener" | "removeEventListener">} [target]
     * @param {(error: unknown) => void} [onError]
     */
    watch(target = globalThis, onError = () => undefined) {
      const onOnline = () => {
        outbox.flush().catch(onError);
      };
      target.addEventListener("online", onOnline);
      return () => target.removeEventListener("online", onOnline);
    },
  };
  return outbox;
}
