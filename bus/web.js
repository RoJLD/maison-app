// The bus for a page with no server of its own (hub-apps docs/bus.md): reads through the hub's bridge (hub-bus),
// never MQTT. The bridge must list the page's origin (HUB_BUS_ORIGINS) and the page's CSP allow it (connect-src).
// Without the bridge, every call answers « off » and the page carries on.
import { decode } from './bus.js';

const DEFAULT = 'http://127.0.0.1:8795';

/** The last state of each topic under a filter: [{topic, msg, receivedAt}], or null when the bridge is out of reach. */
export async function busStates(filter, { bridge = DEFAULT } = {}) {
  try {
    const r = await fetch(`${bridge}/api/etat?topic=${encodeURIComponent(filter)}`);
    return r.ok ? (await r.json()).states : null;
  } catch { return null; }
}

/** Calls fn({topic, msg, ok, receivedAt}) for each new message under the filter; returns the close function. */
export function busEvents(filter, fn, { bridge = DEFAULT } = {}) {
  if (typeof EventSource === 'undefined') return () => {};
  const es = new EventSource(`${bridge}/api/events?topic=${encodeURIComponent(filter)}`);
  es.onmessage = e => {
    try {
      const x = JSON.parse(e.data), d = decode(JSON.stringify(x.msg), x.topic);
      fn({ topic: x.topic, msg: x.msg, ok: d.ok, receivedAt: x.receivedAt });
    } catch { /* a line the page cannot read is skipped */ }
  };
  return () => es.close();
}
