import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup(initialStores = {}) {
  const source = readFileSync(new URL('../public/js/readings-storage.js', import.meta.url), 'utf8')
    .replace(/^export /gm, '') + '\nglobalThis.prepare = prepareReadingsDatabase;';
  const stores = new Map(Object.entries(initialStores));
  const names = { contains: (name) => stores.has(name), get length() { return stores.size; } };
  let closed = false, aborted = false, opened;
  const db = {
    objectStoreNames: names,
    createObjectStore(name, options) { stores.set(name, { keyPath: options.keyPath }); },
    transaction() {
      const tx = { objectStore(name) {
        const store = stores.get(name);
        return { keyPath: store.keyPath, get: () => ({ result: store.tables }), count: () => ({ result: store.count || 0 }) };
      } };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
    close() { closed = true; }
  };
  const request = { result: db, transaction: { abort() { aborted = true; }, objectStore: (name) => stores.get(name) } };
  const context = { indexedDB: { open(name, version) { opened = { name, version }; return request; } } };
  runInNewContext(source, context);
  return { request, stores, open: () => context.prepare('synthetic'), opened: () => opened,
    closed: () => closed, aborted: () => aborted };
}

test('a fresh or previously empty database is prepared before loading', async () => {
  const harness = setup();
  const pending = harness.open();
  harness.request.onupgradeneeded();
  harness.request.onsuccess();
  await pending;
  assert.deepEqual(harness.opened(), { name: 'synthetic', version: 3 });
  assert.deepEqual([...harness.stores.keys()], ['t', 'v', 'm']);
  assert.equal(harness.stores.get('m').keyPath, 'k');
  assert.equal(harness.closed(), true);
});

test('an existing incompatible database is rejected without replacing its stores', async () => {
  const original = { keyPath: 'k', syntheticData: 123 };
  const harness = setup({ t: original });
  const pending = harness.open();
  harness.request.onupgradeneeded();
  assert.equal(harness.aborted(), true);
  harness.request.onerror();
  await assert.rejects(pending, /unexpected schema/);
  assert.equal(harness.stores.get('t'), original);
  assert.equal(harness.stores.size, 1);
});

test('a version 3 database with an invalid mergeable store is rejected', async () => {
  const harness = setup({ m: { keyPath: 'wrong' } });
  const pending = harness.open();
  harness.request.onsuccess();
  await assert.rejects(pending, /unexpected schema/);
  assert.equal(harness.closed(), true);
});

test('older content is not treated as an empty mergeable database', async () => {
  const harness = setup({ m: { keyPath: 'k' }, t: { keyPath: 'k', count: 1 } });
  const pending = harness.open();
  harness.request.onsuccess();
  await assert.rejects(pending, /older data that needs recovery/);
  assert.equal(harness.stores.get('t').count, 1);
  assert.equal(harness.closed(), true);
});

test('existing mergeable data remains usable even if older stores also contain data', async () => {
  const harness = setup({ m: { keyPath: 'k', tables: { k: 't', v: {} } }, t: { keyPath: 'k', count: 1 } });
  const pending = harness.open();
  harness.request.onsuccess();
  await pending;
  assert.equal(harness.stores.get('t').count, 1);
});

test('a blocked upgrade cannot later modify the database', async () => {
  const harness = setup();
  const pending = harness.open();
  harness.request.onblocked();
  harness.request.onupgradeneeded();
  await assert.rejects(pending, /Close other Numbers tabs/);
  assert.equal(harness.aborted(), true);
  assert.equal(harness.stores.size, 0);
});
