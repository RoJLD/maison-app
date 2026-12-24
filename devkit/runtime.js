/* The hub kit's runtime adapter (kit 0.3.0, hub-apps ADR-014): a page's actions through whichever channels it
   has, several live at once, each action taken by the first channel that offers it.

   Channels, in order:
     desktop   the Claude desktop app, when the page runs there as an installed artifact (window.claude.use
               ('desktop')) with the full access granted: the app's verb script run through its spawn, and a free
               command line (exec), which no other channel offers;
     bridge    the local bridge (hub.ps1 serve): POST /api/<verb> on 127.0.0.1 with the token the opened URL gave
               (#k=...), kept in this tab only (sessionStorage) and taken off the address bar;
     snapshot  read-only: the last snapshot the page carries or loads (snapshot.js), dated; it answers only the
               reads it holds, never a change.
   A verb is a name and a JSON object of arguments; the answer is { ok, code, out, err, via, stale?, at? }, or
   { ok: false, unavailable: true, err: why } when no channel offers it. The verbs and their arguments are the app's
   (for the hub, lib\bridge.ps1); this file knows none of them.

   Use:
     const rt = HubRuntime.create({ channels: [
       HubRuntime.desktop({ root: () => 'C:\\apps\\my-app', script: 'tools\\verb.ps1' }),
       HubRuntime.bridge({}),
       HubRuntime.snapshot({ data: window.HUB_SNAPSHOT, reads: { list: d => d.list } })
     ] });
     await rt.ready;
     rt.can('list', {})            // a channel offers it now (or on a click: { gesture: true })
     rt.why('config', {...})       // why none does, for a greyed control
     await rt.call('list', {})     // { ok, out, via: 'bridge' | 'desktop' | 'snapshot', ... }
     rt.state()                    // [{ id, label, state: 'on' | 'ask' | 'off', why }]
     rt.on(() => redraw())         // a channel came up or went down
*/
(function () {
  'use strict';
  const txt = c => typeof c === 'string' ? c : new TextDecoder().decode(c);
  function b64enc(s) {
    const bytes = new TextEncoder().encode(s); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const b64dec = b => new TextDecoder().decode(Uint8Array.from(atob(String(b).trim()), c => c.charCodeAt(0)));
  const lastLine = s => String(s || '').trim().split('\n').pop().trim();

  function spawnRun(d, exe, args, cwd) {
    return new Promise(res => {
      let out = '', err = '';
      try {
        const cp = d.childProcess.spawn(exe, args, { cwd });
        cp.stdout.on('data', c => { out += txt(c); }); cp.stderr.on('data', c => { err += txt(c); });
        cp.on('exit', code => res({ code, out, err }));
        cp.on('error', e => res({ code: -1, out, err: String(e && e.message || e) }));
      } catch (e) { res({ code: -1, out, err: String(e && e.message || e) }); }
    });
  }

  /* desktop: the installed artifact's spawn. The verb script prints one line, the base64 of its JSON envelope. */
  function desktop(o) {
    const ch = { id: 'desktop', label: o.label || 'App Claude', state: 'off', why: '', d: null };
    const root = () => typeof o.root === 'function' ? o.root() : o.root;
    ch.probe = async () => {
      let d = null;
      try { d = window.claude && window.claude.use ? await window.claude.use('desktop') : null; } catch (_) { d = null; }
      ch.d = d && d.childProcess ? d : null;
      if (!ch.d) { ch.state = 'off'; ch.why = 'la page ne tourne pas dans l\'app Claude installée'; return; }
      const st = await ch.d.permissions.state('full-access').catch(() => 'unavailable');
      ch.state = st === 'granted' ? 'on' : st === 'prompt' ? 'ask' : 'off';
      ch.why = ch.state === 'ask' ? 'accès complet à accorder (au premier clic)' : ch.state === 'off' ? 'accès complet refusé dans l\'app Claude' : '';
    };
    ch.grant = async () => {
      if (ch.state !== 'ask') return ch.state === 'on';
      const r = await ch.d.permissions.request(['full-access']).catch(() => null);
      ch.state = r && r['full-access'] === 'granted' ? 'on' : 'off';
      if (ch.state === 'off') ch.why = 'accès complet refusé dans l\'app Claude';
      return ch.state === 'on';
    };
    ch.offers = () => !!o.script;
    ch.call = async (verb, args) => {
      const r = await spawnRun(ch.d, 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', root() + '\\' + o.script,
        'verb', verb, '-Value', b64enc(JSON.stringify(args || {}))], root());
      try { return JSON.parse(b64dec(lastLine(r.out))); }
      catch (_) { return { ok: false, code: r.code, out: r.out, err: r.err || 'réponse illisible' }; }
    };
    ch.exec = (cmd, cwd) => spawnRun(ch.d, 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], cwd || root());
    return ch;
  }

  /* the token of the local bridge: from the opened URL's #k=..., kept for this tab only */
  function takeToken() {
    let k = null;
    const m = location.hash.match(/^#k=([A-Za-z0-9_-]{20,128})(?:&(.*))?$/);
    if (m) {
      k = m[1];
      try { sessionStorage.setItem('hubkit:k', k); } catch (_) { }
      history.replaceState(null, '', location.pathname + location.search + (m[2] ? '#' + m[2] : ''));
    }
    if (!k) { try { k = sessionStorage.getItem('hubkit:k'); } catch (_) { } }
    return k;
  }

  /* bridge: hub.ps1 serve, same origin only (the bridge refuses any other) */
  function bridge(o) {
    const ch = { id: 'bridge', label: o.label || 'Pont local', state: 'off', why: '', verbs: null, info: null };
    const local = /^https?:$/.test(location.protocol) && location.hostname === '127.0.0.1';
    const base = o.base || (local ? location.origin : null);
    const token = o.token || (local ? takeToken() : null);
    async function post(verb, args) {
      const r = await fetch(base + '/api/' + verb, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token },
        body: JSON.stringify(args || {}), cache: 'no-store', credentials: 'omit' });
      let j = null; try { j = await r.json(); } catch (_) { }
      if (r.status === 401 || r.status === 403) { ch.state = 'off'; ch.why = 'jeton refusé : rouvre la page avec hub.ps1 open'; throw Object.assign(new Error(ch.why), { transport: true }); }
      if (!j) return { ok: false, code: -1, err: 'réponse ' + r.status };
      if (j.refused) return { ok: false, code: -1, refused: j.refused, err: 'refusé par le pont : ' + j.refused };
      return j;
    }
    ch.probe = async () => {
      if (!base) { ch.state = 'off'; ch.why = 'la page n\'est pas servie par hub.ps1 serve (ouvre-la avec hub.ps1 open)'; return; }
      if (!token) { ch.state = 'off'; ch.why = 'pas de jeton : ouvre la page avec hub.ps1 open'; return; }
      try {
        const j = await post('info', {});
        if (!j.ok) throw new Error(j.err || 'info');
        ch.info = JSON.parse(j.out); ch.verbs = new Set((ch.info.verbs || []).map(v => v.name));
        ch.state = 'on'; ch.why = '';
      } catch (e) { if (ch.state !== 'off' || !ch.why) { ch.state = 'off'; ch.why = 'pont injoignable : relance hub.ps1 open'; } }
    };
    ch.offers = verb => !!(ch.verbs && ch.verbs.has(verb));
    ch.call = async (verb, args) => {
      try { return await post(verb, args); }
      catch (e) {
        if (!e.transport) { ch.state = 'off'; ch.why = 'pont injoignable : relance hub.ps1 open'; }
        throw Object.assign(e, { transport: true });
      }
    };
    return ch;
  }

  /* snapshot: the reads the last snapshot holds; a read answers its JSON text, marked stale with its date */
  function snapshot(o) {
    const ch = { id: 'snapshot', label: o.label || 'Instantané', state: o.data ? 'on' : 'off', why: o.data ? '' : 'aucun instantané', at: o.data && o.data.at };
    ch.probe = async () => { };
    ch.offers = (verb, args) => { if (!o.data || !o.reads || !o.reads[verb]) return false; try { return o.reads[verb](o.data, args || {}) != null; } catch (_) { return false; } };
    ch.call = async (verb, args) => {
      const v = o.reads[verb](o.data, args || {});
      return { ok: true, code: 0, out: typeof v === 'string' ? v : JSON.stringify(v), err: '', stale: true, at: ch.at };
    };
    return ch;
  }

  function create(opts) {
    const chans = opts.channels.filter(Boolean), subs = [];
    const fire = () => subs.forEach(f => { try { f(); } catch (_) { } });
    const usable = (c, verb, args, g) => (c.state === 'on' || (c.state === 'ask' && g)) && c.offers(verb, args);
    const rt = {
      channels: chans,
      ready: Promise.all(chans.map(c => c.probe().catch(() => { c.state = 'off'; }))).then(fire),
      on(f) { subs.push(f); },
      state() { return chans.map(c => ({ id: c.id, label: c.label, state: c.state, why: c.why, at: c.at })); },
      pick(verb, args, o2) { return chans.find(c => usable(c, verb, args, o2 && o2.gesture)) || null; },
      can(verb, args, o2) { return !!rt.pick(verb, args, o2); },
      live(verb, args, o2) { const c = rt.pick(verb, args, o2); return !!c && c.id !== 'snapshot'; },
      why(verb, args) {
        const live = chans.filter(c => c.id !== 'snapshot');
        const r = live.map(c => c.label + ' : ' + (c.state === 'on' && !c.offers(verb, args) ? 'ne l\'offre pas' : c.why || c.state)).join(' ; ');
        return 'indisponible ici (' + r + ')';
      },
      async call(verb, args, o2) {
        for (const c of chans) {
          if (!usable(c, verb, args, o2 && o2.gesture)) continue;
          if (c.state === 'ask' && !(await c.grant())) { fire(); continue; }
          try { const r = await c.call(verb, args || {}); r.via = c.id; return r; }
          catch (e) { fire(); }
        }
        return { ok: false, code: -1, unavailable: true, err: rt.why(verb, args), out: '' };
      },
      canExec(o2) { const d = chans.find(c => c.id === 'desktop'); return !!d && (d.state === 'on' || (d.state === 'ask' && o2 && o2.gesture)); },
      async exec(cmd, cwd) {
        const d = chans.find(c => c.id === 'desktop');
        if (!d || (d.state === 'ask' && !(await d.grant()))) return { code: -1, out: '', err: 'une ligne de commande libre ne passe que par l\'app Claude installée' };
        return d.exec(cmd, cwd);
      }
    };
    return rt;
  }

  window.HubRuntime = { create, desktop, bridge, snapshot, takeToken, b64enc, b64dec };
})();
