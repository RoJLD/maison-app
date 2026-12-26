/* The hub kit's dev switch and review layer (hub kit, ADR-006). Load it last in any web page of an app:
 *   <script src="devkit/devkit.js" data-app="maison" data-version="0.5.0"><\/script>
 *   (the closing tag is escaped in this comment so the file can be inlined into a one-file page, an artifact's)
 * - The use face is the default. The dev switch (bottom right) turns the dev face on: <html data-dev="on"> and a
 *   "hubkit:dev" event, so the app shows its dev panels ([data-dev-only] elements are hidden otherwise).
 * - The hub decides where the switch lives (machine file dev.switch): the hub's parameter =hub hides it in the app, the hub's parameter =on
 *   opens the app with the dev face on, the hub's parameter =apps shows it again. The choice is kept per browser.
 * - Review: pin any frame or object, comment it, then "Send to Claude" builds a review record. The app sends it with
 *   window.hubKit.sendReview(record) when it defines one (its backend drops it in the bucket's inbox); in a Claude
 *   artifact that declares the db capability, data-reviews="<collection>" on this script tag adds the record to that
 *   collection of the artifact's database (Claude reads it with the artifact's db tools); otherwise the record is
 *   copied to the clipboard and kept in this browser. Nothing is sent without the button.
 * - Day/night (ADR-008): a button beside the dev switch sets <html data-theme="light|dark"> and its color-scheme,
 *   and sends a "hubkit:theme" event. With no choice, the page follows the system (no data-theme). The hub passes the
 *   machine's ui.theme as ?hubtheme=light|dark (the default until the user chooses) and hides the button with
 *   ?hubthemetoggle=hide. The user's choice is kept per browser; window.hubKit.setTheme('auto') forgets it.
 *   Style the app with :root[data-theme=dark] (or light-dark() under color-scheme) so the button takes effect.
 */
(() => {
  const me = document.currentScript;
  const APP = (me && me.dataset.app) || document.title || 'app';
  const VERSION = (me && me.dataset.version) || '';
  const REVIEWS = (me && me.dataset.reviews) || '';
  // The artifact database's review collection (kit 0.4.0): null when the page is not an artifact with db.
  const artifactReviews = async () => {
    if (!REVIEWS || !window.claude || typeof window.claude.use !== 'function') return null;
    const db = await window.claude.use('db');
    return db ? db.collection(REVIEWS) : null;
  };
  const store = { get: k => { try { return localStorage.getItem('hubkit:' + k) } catch (_) { return null } },
                  set: (k, v) => { try { localStorage.setItem('hubkit:' + k, v) } catch (_) {} } };
  const param = new URLSearchParams(location.search).get('hub' + 'dev');
  if (param === 'hub' || param === 'apps') store.set('switch', param);
  if (param === 'on') store.set('dev', '1');
  const switchHere = store.get('switch') !== 'hub';
  let dev = store.get('dev') === '1';
  const qs = new URLSearchParams(location.search);
  const tParam = qs.get('hubtheme'), tgParam = qs.get('hubthemetoggle');
  if (tParam === 'light' || tParam === 'dark' || tParam === 'auto') store.set('theme-default', tParam);
  if (tgParam === 'show' || tgParam === 'hide') store.set('theme-toggle', tgParam);
  const themeHere = store.get('theme-toggle') !== 'hide';
  const dark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let reviewing = false;
  const pins = [];

  const css = `
  [data-dev-only]{display:none!important}
  html[data-dev=on] [data-dev-only]{display:revert!important}
  .hk-bar{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;gap:8px;font:600 14px/1.2 system-ui,sans-serif}
  .hk-bar button{min-height:40px;padding:0 14px;border-radius:999px;border:2px solid #111;background:#fff;color:#111;cursor:pointer}
  .hk-bar button[aria-pressed=true]{background:#111;color:#fff}
  .hk-bar button:focus-visible{outline:3px solid #0a5cff;outline-offset:2px}
  .hk-hover{outline:2px dashed #0a5cff!important;outline-offset:2px!important;cursor:crosshair!important}
  .hk-pin{outline:3px solid #e6261f!important;outline-offset:2px!important}
  .hk-panel{position:fixed;right:16px;bottom:68px;z-index:2147483000;width:min(380px,calc(100vw - 32px));max-height:60vh;overflow:auto;background:#fff;color:#111;border:2px solid #111;border-radius:12px;padding:12px;font:14px/1.45 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.18)}
  .hk-panel h2{font-size:16px;margin:0 0 8px}
  .hk-panel ol{margin:0 0 10px;padding-left:20px}
  .hk-panel li{margin-bottom:8px}
  .hk-panel code{font-size:12px;overflow-wrap:anywhere;background:#f2f2f2;padding:0 4px;border-radius:4px}
  .hk-panel textarea{width:100%;min-height:52px;font:inherit;font-size:16px;margin-top:4px;border:1px solid #999;border-radius:6px;padding:6px}
  .hk-panel .hk-actions{display:flex;gap:8px;flex-wrap:wrap}
  .hk-panel .hk-actions button{min-height:40px;padding:0 12px;border-radius:8px;border:2px solid #111;background:#111;color:#fff;font:inherit;font-weight:600;cursor:pointer}
  .hk-panel .hk-actions button.hk-ghost{background:#fff;color:#111}
  .hk-msg{margin-top:8px;font-weight:600}
  .hk-bar button.hk-theme{min-width:40px;padding:0 10px;font-size:17px;line-height:1}
  html[data-theme=dark] .hk-bar button{border-color:#eee;background:#111;color:#eee}
  html[data-theme=dark] .hk-bar button[aria-pressed=true]{background:#eee;color:#111}`;
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  const bar = document.createElement('div'); bar.className = 'hk-bar';
  const bDev = button('Dev', () => setDev(!dev));
  const bRev = button('Review', () => setReview(!reviewing));
  const bTheme = button('', () => setTheme(resolved() === 'dark' ? 'light' : 'dark'));
  bTheme.className = 'hk-theme'; bTheme.hidden = !themeHere;
  bar.append(bTheme, bRev, bDev);
  const panel = document.createElement('div'); panel.className = 'hk-panel'; panel.hidden = true;
  document.body.append(panel, bar);

  function button(label, onClick) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    b.setAttribute('aria-pressed', 'false'); b.addEventListener('click', onClick); return b;
  }
  function setDev(on) {
    dev = on; store.set('dev', on ? '1' : '0');
    document.documentElement.dataset.dev = on ? 'on' : 'off';
    bDev.setAttribute('aria-pressed', String(on));
    bDev.hidden = !switchHere && !on;
    bRev.hidden = !on; if (!on) setReview(false);
    bar.hidden = bDev.hidden && bTheme.hidden;
    document.dispatchEvent(new CustomEvent('hubkit:dev', { detail: { on } }));
  }
  // The theme: the user's choice, else the machine's default (?hubtheme), else the system.
  function chosen() { const t = store.get('theme') || store.get('theme-default'); return t === 'light' || t === 'dark' ? t : 'auto'; }
  function resolved() { const t = chosen(); return t !== 'auto' ? t : (dark && dark.matches ? 'dark' : 'light'); }
  function setTheme(t) {
    if (t === 'light' || t === 'dark') store.set('theme', t);
    else { try { localStorage.removeItem('hubkit:theme') } catch (_) {} }
    applyTheme();
  }
  function applyTheme() {
    const t = chosen(), r = resolved(), root = document.documentElement;
    if (t === 'auto') { delete root.dataset.theme; root.style.colorScheme = ''; }
    else { root.dataset.theme = t; root.style.colorScheme = t; }
    bTheme.textContent = r === 'dark' ? '☀' : '☾';
    const label = r === 'dark' ? 'Switch to day (light theme)' : 'Switch to night (dark theme)';
    bTheme.setAttribute('aria-label', label); bTheme.title = label;
    bTheme.setAttribute('aria-pressed', String(r === 'dark'));
    document.dispatchEvent(new CustomEvent('hubkit:theme', { detail: { theme: t, resolved: r } }));
  }
  if (dark && dark.addEventListener) dark.addEventListener('change', () => { if (chosen() === 'auto') applyTheme(); });
  function setReview(on) {
    reviewing = on; bRev.setAttribute('aria-pressed', String(on));
    panel.hidden = !on && pins.length === 0; draw();
  }
  function inKit(el) { return el.closest && (el.closest('.hk-bar') || el.closest('.hk-panel')); }
  function selector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 6; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break; }
      const sibs = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [];
      parts.unshift(n.tagName.toLowerCase() + (sibs.length > 1 ? `:nth-of-type(${sibs.indexOf(n) + 1})` : ''));
    }
    return parts.join(' > ');
  }
  let hovered = null;
  document.addEventListener('mouseover', e => {
    if (!reviewing || inKit(e.target)) return;
    if (hovered) hovered.classList.remove('hk-hover');
    hovered = e.target; hovered.classList.add('hk-hover');
  }, true);
  document.addEventListener('click', e => {
    if (!reviewing || inKit(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.target; el.classList.remove('hk-hover'); el.classList.add('hk-pin');
    pins.push({ el, selector: selector(el), text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 200), comment: '' });
    draw();
  }, true);
  function draw() {
    if (panel.hidden) return;
    panel.textContent = '';
    const h = document.createElement('h2'); h.textContent = `Review of ${APP} (${pins.length} pin${pins.length === 1 ? '' : 's'})`;
    const ol = document.createElement('ol');
    pins.forEach((p, i) => {
      const li = document.createElement('li');
      const c = document.createElement('code'); c.textContent = p.selector;
      const t = document.createElement('div'); t.textContent = p.text ? '« ' + p.text.slice(0, 80) + ' »' : '';
      const ta = document.createElement('textarea'); ta.value = p.comment; ta.placeholder = 'Comment';
      ta.id = 'hk-comment-' + i; ta.addEventListener('input', () => { p.comment = ta.value; });
      li.append(c, t, ta); ol.append(li);
    });
    const help = document.createElement('p'); help.textContent = pins.length ? '' : 'Click any frame or object of the page to pin it.';
    const actions = document.createElement('div'); actions.className = 'hk-actions';
    const send = document.createElement('button'); send.type = 'button'; send.textContent = 'Send to Claude'; send.disabled = pins.length === 0;
    const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'hk-ghost'; clear.textContent = 'Clear';
    const msg = document.createElement('div'); msg.className = 'hk-msg'; msg.setAttribute('role', 'status');
    send.addEventListener('click', async () => {
      const record = { kind: 'hubkit.review/v1', app: APP, kit_version: VERSION, url: location.href, title: document.title,
        created: new Date().toISOString(), viewport: { w: innerWidth, h: innerHeight },
        pins: pins.map(p => ({ selector: p.selector, text: p.text, comment: p.comment })) };
      store.set('last-review', JSON.stringify(record));
      try {
        const col = (window.hubKit && typeof window.hubKit.sendReview === 'function') ? null : await artifactReviews();
        if (!col && window.hubKit && typeof window.hubKit.sendReview === 'function') { await window.hubKit.sendReview(record); msg.textContent = 'Sent to the app\'s inbox.'; }
        else if (col) { await col.add(JSON.parse(JSON.stringify(Object.assign({}, record, { status: 'open' })))); msg.textContent = 'Sent to the artifact\'s ' + REVIEWS + ' collection.'; }
        else { await navigator.clipboard.writeText(JSON.stringify(record, null, 2)); msg.textContent = 'Copied: paste it to Claude, or drop it in the bucket\'s inbox.'; }
      } catch (err) { msg.textContent = 'Kept in this browser; copy refused (' + err.message + ').'; }
    });
    clear.addEventListener('click', () => { pins.splice(0).forEach(p => p.el.classList.remove('hk-pin')); setReview(false); });
    actions.append(send, clear);
    panel.append(h, help, ol, actions, msg);
  }
  window.hubKit = Object.assign(window.hubKit || {}, { setDev, setTheme, theme: () => ({ theme: chosen(), resolved: resolved() }), version: VERSION, app: APP });
  applyTheme();
  setDev(dev);
})();
