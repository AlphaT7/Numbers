import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spaScope, spaPaths, installHistoryFallback } from '../public/js/spa-routes.js';
import { spaScope as settingsScope, spaPaths as settingsPaths } from '../public/js/settings-routes.js';
import { spaScope as adminScope, spaPaths as adminPaths } from '../public/js/admin-routes.js';

test('router scope includes migrated pages and leaves other pages to the browser', () => {
  for (const path of ['/', '/index.html', '/#quick-log', '/reports', '/reports.html?source=test']) {
    assert.equal(spaScope.test(path), true, path);
  }
  for (const path of ['/login.html', '/security.html', '/admin.html', '/api/me']) {
    assert.equal(spaScope.test(path), false, path);
  }
  assert.deepEqual(spaPaths, ['/', '/index.html', '/reports', '/reports.html']);
});

test('new router includes settings without changing the old router scope', () => {
  for (const path of ['/security', '/security.html?source=test']) assert.equal(settingsScope.test(path), true);
  assert.equal(settingsScope.test('/admin.html'), false);
  assert.ok(settingsPaths.includes('/security.html'));
  assert.equal(spaScope.test('/security.html'), false);
});

test('admin router adds admin routes without changing older router scopes', () => {
  for (const path of ['/admin', '/admin.html?source=test']) assert.equal(adminScope.test(path), true);
  assert.equal(settingsScope.test('/admin.html'), false);
  assert.ok(adminPaths.includes('/admin.html'));
});

test('history entries outside migrated pages use a full navigation', () => {
  let handler, capture, reloads = 0, stopped = false;
  globalThis.addEventListener = (name, callback, options) => { handler = callback; capture = options; };
  globalThis.location = { pathname: '/reports.html', reload() { reloads++; } };
  installHistoryFallback();
  assert.equal(capture, true);
  handler({ stopImmediatePropagation() { stopped = true; } });
  assert.equal(reloads, 0);
  location.pathname = '/login.html';
  handler({ stopImmediatePropagation() { stopped = true; } });
  assert.equal(stopped, true);
  assert.equal(reloads, 1);
});
