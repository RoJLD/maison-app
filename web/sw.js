// Maison's service worker: the app shell from its cache, so the app opens offline; the API is never cached here
// (web/api.js keeps the last plan). Raise VERSION with any change of the shell's files.
const VERSION = 'maison-shell-v18';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.js',
  '/api.js',
  '/view.js',
  '/plan-import.js',
  '/outside.js',
  '/comfort.js',
  '/passkey.js',
  '/push.js',
  '/orbit.js',
  '/view3d.js',
  '/core/model3d.js',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/devkit/devkit.js',
  '/core/automations.js',
  '/core/care.js',
  '/core/compass.js',
  '/core/days.js',
  '/core/heatmap.js',
  '/core/inventory.js',
  '/core/light.js',
  '/core/outside.js',
  '/core/plan.js',
  '/core/polygon.js',
  '/core/scan.js',
  '/core/scenes.js',
  '/core/seasons.js',
  '/core/sensors.js',
  '/core/sun.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  // The shell: the network first (a fresh page when online), the cache when offline; a navigation falls back to /.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(event.request).then((hit) => hit || (event.request.mode === 'navigate' ? caches.match('/') : Response.error())),
      ),
  );
});

// The daily reminder (SPEC §5.6): the server's message {title, body, url, tag}, shown as one notification; a new one
// with the same tag replaces the day before's.
self.addEventListener('push', (event) => {
  let m;
  try { m = event.data ? event.data.json() : {}; } catch { m = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(
    self.registration.showNotification(m.title || 'Maison', {
      body: m.body || '',
      tag: m.tag || 'maison',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: m.url || '/' },
    }),
  );
});

// A tap opens the app where the message points (its own origin only), in a window already open when there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin + '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const open = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) return open.focus().then((c) => (c && 'navigate' in c ? c.navigate(url) : c));
      return self.clients.openWindow(url);
    }),
  );
});
