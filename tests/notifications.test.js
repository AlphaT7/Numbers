import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createMergeableStore } from 'tinybase';
import { addReading } from '../public/js/data.js';

test('new readings from any user produce one notification across listeners', async () => {
  const source = readFileSync(new URL('../public/js/notifications.js', import.meta.url), 'utf8')
    .replace(/^export /gm, '') +
    '\nclaimReading = globalThis.claim; notificationPreference = globalThis.preference; globalThis.start = startReadingNotifications;';
  const shown = [], logs = [], claims = new Set();
  let enabled = false;
  const context = {
    Notification: { permission: 'granted' }, indexedDB: {},
    localStorage: { getItem: () => JSON.stringify({ id: 'viewer' }) },
    navigator: { serviceWorker: { getRegistration: async () => ({ showNotification: async (title, options) => shown.push({ title, options }) }) } },
    claim: async (_user, id) => {
      if (!enabled || claims.has(id)) return false;
      claims.add(id);
      return true;
    },
    preference: async () => enabled,
    console: { log: (message) => logs.push(message), error: (...args) => { throw new Error(args.join(' ')); } }
  };
  runInNewContext(source, context);
  const store = createMergeableStore();
  const reading = (createdBy, value = 110) => ({ value, measuredAt: '2026-01-02T03:04:00.000Z',
    ...(createdBy && { createdBy, createdAt: Date.now() }) });
  store.setRow('readings', 'previous', reading('other'));
  const first = context.start(store, 'viewer'), second = context.start(store, 'viewer');
  first.start(); second.start();
  store.setRow('readings', 'previously-created', { ...reading('other'), createdAt: Date.now() - 60000 });
  store.setRow('readings', 'disabled', reading('other'));
  await new Promise((resolve) => setImmediate(resolve));
  enabled = true;
  store.setRow('readings', 'own', reading('viewer'));
  store.setRow('readings', 'unknown', reading(''));
  const remote = createMergeableStore();
  addReading(remote, { value: 115, measuredAt: '2026-01-02T03:04:00.000Z', createdBy: 'viewer' });
  addReading(remote, { value: 125, measuredAt: '2026-01-02T03:04:00.000Z', createdBy: 'other' });
  const [sameUserId, newId] = remote.getRowIds('readings');
  store.merge(remote);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 3);
  assert.ok(logs.includes('Reading notification: disabled in settings or already claimed.'));
  assert.ok(logs.includes('Reading notification: reading is old or missing required information.'));
  assert.ok(logs.includes('Reading notification: browser accepted the request.'));
  assert.ok(logs.every((message) => !message.includes('viewer') && !message.includes('125')));
  assert.equal(shown[0].title, 'New reading');
  assert.deepEqual(shown.map(({ options }) => options.body.split(' mg/dL')[0]).sort(), ['110', '115', '125']);
  assert.ok(shown.every(({ options }) => /2026/.test(options.body)));
  store.setCell('readings', sameUserId, 'value', 118);
  store.setCell('readings', newId, 'value', 130);
  first.stop(); second.stop();
  store.setRow('readings', 'after-stop', reading('other'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 3);
});

test('notification delivery failures are logged', async () => {
  const source = readFileSync(new URL('../public/js/notifications.js', import.meta.url), 'utf8')
    .replace(/^export /gm, '') +
    '\nclaimReading = globalThis.claim; notificationPreference = globalThis.preference; globalThis.start = startReadingNotifications;';
  const logs = [], errors = [];
  const context = {
    Notification: { permission: 'granted' }, indexedDB: {},
    localStorage: { getItem: () => JSON.stringify({ id: 'viewer' }) },
    navigator: { serviceWorker: { getRegistration: async () => ({ showNotification: async () => { throw new Error('delivery failed'); } }) } },
    claim: async () => true,
    preference: async () => true,
    console: { log: (message) => logs.push(message), error: (...args) => errors.push(args) }
  };
  runInNewContext(source, context);
  const store = createMergeableStore();
  const listener = context.start(store, 'viewer');
  listener.start();
  addReading(store, { value: 123, measuredAt: '2026-01-02T03:04:00.000Z', createdBy: 'viewer' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(logs.includes('Reading notification: requesting delivery.'));
  assert.ok(!logs.includes('Reading notification: browser accepted the request.'));
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], 'Unable to show reading notification:');
  assert.match(errors[0][1].message, /delivery failed/);
  listener.stop();
});
