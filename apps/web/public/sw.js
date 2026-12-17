/*
 * FiberCore service worker (FC-P9-004 §4, D134). Caches the application's own
 * files so the app opens fast and installs as an app; it never touches the API
 * (/api, /socket.io), so no network data is stored on the device and every
 * reading on screen is live.
 *  - Page loads: network first; the last good index.html when offline.
 *  - /assets/* (content-hashed, immutable): cache first, at most 80 kept.
 *  - Icons and the manifest: cache, refreshed in the background.
 */
const SHELL = 'fc-shell-v1';
const ASSETS = 'fc-assets-v1';
const KEEP = [SHELL, ASSETS];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/index.html', '/manifest.webmanifest', '/favicon.svg'])).catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => !KEEP.includes(n)).map((n) => caches.delete(n)))).then(() => self.clients.claim()));
});

async function trim(cache, max) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/(api|socket\.io|health|metrics)(\/|$)/.test(url.pathname)) return;

  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); void caches.open(SHELL).then((c) => c.put('/index.html', copy)); }
      return res;
    }).catch(async () => (await caches.match('/index.html')) ?? Response.error()));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(req).then((hit) => hit ?? fetch(req).then(async (res) => {
      if (res.ok) { const c = await caches.open(ASSETS); await c.put(req, res.clone()); await trim(c, 80); }
      return res;
    })));
    return;
  }
  if (/^\/(manifest\.webmanifest|favicon\.svg|icon-[a-z0-9-]+\.png)$/.test(url.pathname)) {
    e.respondWith(caches.open(SHELL).then(async (c) => {
      const hit = await c.match(req);
      const fresh = fetch(req).then((res) => { if (res.ok) void c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit ?? fresh;
    }));
  }
});
