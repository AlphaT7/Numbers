import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('sign-out marks the SPA busy until a failed request is reported', async () => {
  const source = readFileSync(new URL('../public/js/signout.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\nglobalThis.wireSignOut = wireSignOut;';
  let reject, handler, resumed = false;
  const busy = [], button = { addEventListener(name, callback) { handler = callback; } }, error = { textContent: '' };
  const context = {
    api: () => new Promise((resolve, rejectPromise) => { reject = rejectPromise; }),
    account: { pausePasskeySync: () => Promise.resolve(), resumePasskeySync() { resumed = true; } },
    clearNotificationPreferences: async () => {},
    clearLock() {}, confirm: () => true,
    document: { getElementById: (id) => id === 'logout' ? button : error }
  };
  runInNewContext(source, context);
  context.wireSignOut(() => ({ status: () => 'online' }), (value) => busy.push(value));
  const request = handler();
  assert.deepEqual(busy, [true]);
  assert.equal(button.disabled, true);
  reject(new Error('server unavailable'));
  await request;
  assert.deepEqual(busy, [true, false]);
  assert.equal(button.disabled, false);
  assert.equal(resumed, true);
  assert.match(error.textContent, /server unavailable/);
});

test('sign-out waits for passkey mirroring before clearing the offline lock', async () => {
  const source = readFileSync(new URL('../public/js/signout.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\nglobalThis.wireSignOut = wireSignOut;';
  let handler, finishMirror;
  const events = [], mirror = new Promise((resolve) => { finishMirror = resolve; });
  const button = { addEventListener(name, callback) { handler = callback; } }, error = { textContent: '' };
  const context = {
    api: async () => events.push('logout'),
    account: { pausePasskeySync: () => { events.push('pause'); return mirror; }, resumePasskeySync: () => events.push('resume') },
    clearNotificationPreferences: async (id) => events.push(`clear-notifications:${id}`),
    clearLock: async () => events.push('clear-lock'), confirm: () => true,
    localStorage: { removeItem: () => events.push('clear-profile') },
    location: {},
    document: { getElementById: (id) => id === 'logout' ? button : error }
  };
  runInNewContext(source, context);
  context.wireSignOut(() => ({ userId: 42, status: () => 'online', wipe: async () => events.push('wipe') }));
  const request = handler();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ['pause', 'logout', 'clear-notifications:42']);
  finishMirror();
  await request;
  assert.deepEqual(events, ['pause', 'logout', 'clear-notifications:42', 'wipe', 'clear-profile', 'clear-lock']);
  assert.equal(context.location.href, '/login.html');
});

test('Access sign-out redirects through Cloudflare after clearing local state', async () => {
  const source = readFileSync(new URL('../public/js/signout.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\nglobalThis.wireSignOut = wireSignOut;';
  let handler;
  const button = { addEventListener(name, callback) { handler = callback; } }, error = { textContent: '' };
  const context = {
    api: async () => ({ accessLogout: true }),
    account: { pausePasskeySync: () => Promise.resolve(), resumePasskeySync() {} },
    clearNotificationPreferences: async () => {},
    clearLock: async () => {},
    confirm: () => true,
    localStorage: { removeItem() {} },
    location: {},
    document: { getElementById: (id) => id === 'logout' ? button : error }
  };
  runInNewContext(source, context);
  context.wireSignOut(() => ({ userId: 42, status: () => 'online', wipe: async () => {} }));
  await handler();
  assert.equal(context.location.href, '/cdn-cgi/access/logout');
});
