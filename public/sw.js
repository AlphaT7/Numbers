// Caches the app shell only. API responses are never cached here; readings live in IndexedDB.
// Bump VERSION whenever any file in SHELL changes.
const VERSION = 'mt-v56';
// Keep the legacy login script cached for devices with an older HTML shell.
const SHELL = ['/', '/index.html', '/index.html?gate=1', '/login.html', '/reports.html', '/css/app.css', '/css/dashboard.css', '/css/dashboard.css?gate=1', '/css/reports.css', '/js/api.js', '/js/app.js', '/js/dashboard-gate.js', '/js/protected-app.js', '/js/protected-app.js?settings=1', '/js/protected-app.js?admin=1', '/js/protected-app.js?dashboard=1', '/js/protected-spa.js', '/js/protected-settings-spa.js', '/js/protected-admin-spa.js', '/js/protected-admin-spa.js?dashboard=1', '/js/spa-routes.js', '/js/settings-routes.js', '/js/admin-routes.js', '/js/report-page.js', '/js/report-page.js?settings=1', '/js/report-page.js?dashboard=1', '/js/settings-page.js', '/js/admin-page.js', '/js/dashboard-page.js', '/js/dashboard-chart.js', '/js/install-state.js', '/js/data.js', '/js/data.js?spa=reports', '/js/login.js', '/js/login-preact.js', '/js/login-page.js', '/js/login-spa.js', '/js/login-reports-spa.js', '/js/login-settings-spa.js', '/js/login-admin-spa.js', '/js/login-admin-spa.js?dashboard=1', '/js/dashboard.js', '/js/dashboard.js?gate=1', '/js/dashboard.js?spa=reports', '/js/chart-data.js', '/js/reports.js', '/js/security.js', '/js/report-data.js',
  '/js/register-sw.js', '/js/notifications.js', '/js/readings-storage.js', '/js/navigation.js', '/js/navigation.js?spa=reports', '/js/signout.js', '/js/signout.js?spa=reports', '/js/account.js', '/js/offline-lock.js', '/js/webauthn-local.js', '/js/passkey.js', '/js/showpw.js', '/js/admin.js', '/js/vendor/chart.umd.js', '/js/vendor/preact.mjs', '/js/vendor/preact-router.mjs', '/js/vendor/tinybase/tinybase.js',
  '/js/vendor/tinybase/persister-indexed-db.js', '/js/vendor/tinybase/synchronizer-ws-client.js',
  '/manifest.webmanifest', '/favicon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  const adminPage = url.pathname === '/admin.html' || url.pathname === '/admin';
  const settingsPage = url.pathname === '/security.html' || url.pathname === '/security';
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate' && url.pathname === '/dashboard.html') {
    e.respondWith(Response.redirect(new URL('/' + url.search, url.origin), 302));
    return;
  }
  if (req.mode === 'navigate') {            // pages: try the network, fall back to the cached shell
    e.respondWith(fetch(req).then((res) => {
      if (res.ok && !adminPage && !settingsPage) { const copy = res.clone(); e.waitUntil(caches.open(VERSION).then((c) => c.put(req, copy))); } return res;
    }).catch(async () => (adminPage || settingsPage) ? caches.match('/') : (await caches.match(req)) ||
      (await caches.match(url.pathname + '.html')) || (await caches.match('/'))));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => {
    const net = fetch(req).then(async (res) => {
      if (res.ok) await (await caches.open(VERSION)).put(req, res.clone());
      return res;
    });
    if (hit) { e.waitUntil(net.catch((err) => console.warn('Unable to refresh cached asset:', err))); return hit; }
    return net;
  }));
});
