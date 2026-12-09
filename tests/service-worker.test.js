import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup(fetch) {
  const handlers = {};
  const cache = new Map([['/', new Response('cached dashboard')], ['/css/app.css', new Response('cached css')]]);
  const warnings = [];
  const caches = {
    async open() {
      return {
        async put(request, response) { cache.set(request.url || request, response); },
        async addAll(paths) { for (const path of paths) cache.set(path, new Response(path)); }
      };
    },
    async match(request) { return cache.get(request.url || request)?.clone(); },
    async keys() { return []; }
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: { addEventListener(name, callback) { handlers[name] = callback; }, async skipWaiting() {} },
    caches, fetch, Request, Response, URL, location: { origin: 'https://example.test' },
    console: { warn: (...args) => warnings.push(args) }
  });
  return { handlers, cache, warnings };
}

async function dispatch(handler, request) {
  const pending = [];
  let response;
  handler({ request, respondWith(promise) { response = promise; }, waitUntil(promise) { pending.push(promise); } });
  const result = await response;
  await Promise.all(pending);
  return result;
}

test('pages request the Access-protected manifest with credentials', () => {
  for (const page of ['index', 'login', 'admin', 'reports', 'security']) {
    const html = readFileSync(new URL(`../public/${page}.html`, import.meta.url), 'utf8');
    assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest"\s+crossorigin="use-credentials"\s*\/?>/, page);
  }
});

test('service worker does not cache the admin page and preserves cached assets offline', async () => {
  const worker = setup(async () => { throw new Error('offline'); });
  let installation;
  worker.handlers.install({ waitUntil(promise) { installation = promise; } });
  await installation;
  assert.equal(worker.cache.has('/admin.html'), false);
  for (const asset of ['/index.html?gate=1', '/css/dashboard.css?gate=1',
    '/js/app.js', '/js/dashboard-gate.js', '/js/dashboard.js', '/js/dashboard.js?gate=1',
    '/js/protected-app.js', '/js/protected-spa.js', '/js/spa-routes.js', '/js/report-page.js',
    '/js/dashboard.js?spa=reports', '/js/navigation.js?spa=reports', '/js/data.js?spa=reports', '/js/signout.js?spa=reports',
    '/js/login.js', '/js/login-preact.js', '/js/login-page.js', '/js/login-spa.js', '/js/login-reports-spa.js',
    '/js/login-settings-spa.js', '/js/protected-settings-spa.js', '/js/protected-app.js?settings=1',
    '/js/settings-routes.js', '/js/settings-page.js', '/js/install-state.js', '/js/report-page.js?settings=1',
    '/js/admin-routes.js', '/js/admin-page.js', '/js/login-admin-spa.js', '/js/protected-admin-spa.js', '/js/protected-app.js?admin=1',
    '/js/dashboard-page.js', '/js/dashboard-chart.js', '/js/report-page.js?dashboard=1',
    '/js/login-admin-spa.js?dashboard=1', '/js/protected-admin-spa.js?dashboard=1', '/js/protected-app.js?dashboard=1',
    '/js/notifications.js', '/js/readings-storage.js', '/js/vendor/preact.mjs', '/js/vendor/preact-router.mjs']) {
    assert.equal(worker.cache.has(asset), true, asset);
  }
  const request = new Request('https://example.test/css/app.css');
  worker.cache.set(request.url, new Response('cached css'));
  const response = await dispatch(worker.handlers.fetch, request);
  assert.equal(await response.text(), 'cached css');
  assert.equal(worker.warnings.length, 1);
});

test('service worker never caches the admin page after an authenticated network load', async () => {
  const worker = setup(async () => new Response('admin page'));
  const request = { url: 'https://example.test/admin.html', method: 'GET', mode: 'navigate' };
  assert.equal(await (await dispatch(worker.handlers.fetch, request)).text(), 'admin page');
  assert.equal(worker.cache.has(request.url), false);
});

test('service worker does not replace a cached page with a server error', async () => {
  const worker = setup(async () => new Response('server error', { status: 500 }));
  const request = { url: 'https://example.test/reports.html', method: 'GET', mode: 'navigate' };
  worker.cache.set(request.url, new Response('cached report'));
  assert.equal((await dispatch(worker.handlers.fetch, request)).status, 500);
  assert.equal(await worker.cache.get(request.url).text(), 'cached report');
});

test('clean page URLs fall back to their cached HTML shell when offline', async () => {
  const worker = setup(async () => { throw new Error('offline'); });
  let installation;
  worker.handlers.install({ waitUntil(promise) { installation = promise; } });
  await installation;
  for (const page of ['login', 'admin', 'reports', 'security']) {
    const request = { url: `https://example.test/${page}?source=test`, method: 'GET', mode: 'navigate' };
    const response = await dispatch(worker.handlers.fetch, request);
    assert.equal(await response.text(), page === 'admin' || page === 'security' ? '/' : `/${page}.html`, page);
  }
});

test('settings navigation never caches a login redirect or replaces the offline shell', async () => {
  const worker = setup(async () => new Response('login page'));
  const request = { url: 'https://example.test/security.html', method: 'GET', mode: 'navigate' };
  await dispatch(worker.handlers.fetch, request);
  assert.equal(worker.cache.has(request.url), false);
  const offline = setup(async () => { throw new Error('offline'); });
  offline.cache.set(request.url, new Response('old login redirect'));
  assert.equal(await (await dispatch(offline.handlers.fetch, request)).text(), 'cached dashboard');
});
