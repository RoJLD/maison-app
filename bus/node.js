// The bus for an app's Node server (hub-apps docs/bus.md): publish under its own prefix, subscribe, read states.
// Off when HUB_BUS_URL is not set or the `mqtt` package is not installed: every call then does nothing and says so,
// so the app keeps working without the bus. The broker's ACL is the real guard; the checks here fail early.
import { canPublish, decode, encode, envelope, eventTopic, matches, retained, stateTopic, validate } from './bus.js';

/**
 * @param {{app: string, url?: string, username?: string, password?: string, grants?: string[],
 *   mqtt?: {connect: Function}, log?: (line: string) => void}} opts
 * `grants`: the manifest's extra `bus.publishes` (Maison: `maison/#`); `mqtt`: the module, for tests.
 */
export async function connectBus(opts) {
  const { app, grants = [], log = () => {} } = opts;
  const url = opts.url ?? process.env.HUB_BUS_URL;
  const off = why => ({
    enabled: false, why,
    async publish() { return false; }, async setState() { return false; }, async send() { return false; },
    subscribe() { return () => {}; }, async close() {},
  });
  if (!url) return off('HUB_BUS_URL is not set');
  let mqtt = opts.mqtt;
  if (!mqtt) {
    try { mqtt = await import('mqtt'); } catch { return off('the mqtt package is not installed'); }
  }
  const client = (mqtt.connect ?? mqtt.default?.connect)(url, {
    username: opts.username ?? process.env.HUB_BUS_USER ?? app,
    password: opts.password ?? process.env.HUB_BUS_PASSWORD,
    clientId: `${app}-${Math.random().toString(36).slice(2, 10)}`,
    reconnectPeriod: 5000, connectTimeout: 5000,
  });
  const handlers = new Set();
  client.on('error', e => log(`bus: ${e.message}`));
  client.on('message', (topic, payload, packet) => {
    const d = decode(payload, topic);
    for (const h of handlers) if (matches(h.filter, topic)) {
      try { h.fn({ topic, msg: d.msg, ok: d.ok, errors: d.errors, retained: !!packet?.retain }); } catch (e) { log(`bus: handler: ${e.message}`); }
    }
  });

  /** Publishes a full message on any topic the app holds. Resolves true once the broker took it (QoS 1). */
  function send(topic, msg) {
    if (!canPublish(app, topic, grants)) return Promise.reject(new Error(`bus: ${app} may not publish on ${topic}`));
    const v = validate(msg, topic);
    if (!v.ok) return Promise.reject(new Error(`bus: ${v.errors.join('; ')}`));
    return new Promise(ok => client.publish(topic, encode(msg), { qos: 1, retain: retained(topic) }, e => ok(!e)));
  }
  return {
    enabled: true, why: '',
    get connected() { return client.connected; },
    /** `hub/<app>/<evenement>`. */
    publish: (evenement, data = {}, o = {}) => send(eventTopic(app, evenement), envelope(app, evenement, data, o)),
    /** `hub/<app>/etat/<sujet>`, retained. */
    setState: (sujet, data = {}, o = {}) => send(stateTopic(app, sujet), envelope(app, `etat/${sujet}`, data, o)),
    send,
    /** Calls fn({topic, msg, ok, errors, retained}) for each message under the filter; returns the unsubscribe. */
    subscribe(filter, fn) {
      const h = { filter, fn };
      handlers.add(h);
      client.subscribe(filter, { qos: 1 });
      return () => { handlers.delete(h); if (![...handlers].some(x => x.filter === filter)) client.unsubscribe(filter); };
    },
    close: () => new Promise(ok => client.end(false, {}, () => ok())),
  };
}
