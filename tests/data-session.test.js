import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ synchronizer, api = async () => ({}), loadError, initialSaveError } = {}) {
  const source = readFileSync(new URL('../public/js/data.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, '') + '\nglobalThis.openStore = openStore;';
  const events = [];
  const listeners = new Map(), documentListeners = new Map(), sockets = [];
  let onPersistenceError, failSave = false, autoSaveStarted = false;
  const persister = {
    async startAutoLoad() { if (loadError) onPersistenceError(loadError); },
    async startAutoSave() {
      autoSaveStarted = true;
      if (initialSaveError) onPersistenceError(initialSaveError);
    },
    async stopAutoLoad() { events.push('stop-load'); },
    async save() {
      events.push('save');
      if (failSave) onPersistenceError(new Error('disk full'));
    },
    async destroy() { events.push('destroy-persister'); }
  };
  class Socket {
    constructor() { sockets.push(this); this.listeners = new Map(); }
    addEventListener(type, callback) { this.listeners.set(type, callback); }
    close() {
      if (!this.closed) {
        this.closed = true;
        this.listeners.get('close')?.();
      }
    }
  }
  const context = {
    createMergeableStore: () => ({}),
    prepareReadingsDatabase: async () => {},
    startReadingNotifications: () => ({ start() {}, stop() {} }),
    createIndexedDbPersister: (store, name, interval, onError) => {
      onPersistenceError = onError;
      return persister;
    },
    createWsSynchronizer: synchronizer ?? (async () => ({
      async startSync() {},
      async destroy() { events.push('destroy-sync'); }
    })),
    WebSocket: Socket,
    setTimeout() {},
    api,
    location: { protocol: 'https:', host: 'example.test', href: '/' },
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: (type, callback) => {
      if (listeners.get(type) === callback) listeners.delete(type);
    },
    document: {
      hidden: false,
      addEventListener: (type, callback) => documentListeners.set(type, callback),
      removeEventListener: (type, callback) => {
        if (documentListeners.get(type) === callback) documentListeners.delete(type);
      }
    },
    indexedDB: {
      deleteDatabase(name) {
        events.push(`delete:${name}`);
        const request = {};
        queueMicrotask(() => request.onsuccess());
        return request;
      }
    },
    console: { error() {}, warn() {} }
  };
  runInNewContext(source, context);
  return {
    open: (onStatus = () => {}) => context.openStore('user', onStatus),
    events, listeners, documentListeners, sockets, location: context.location,
    autoSaveStarted: () => autoSaveStarted,
    failSave: (value) => { failSave = value; }
  };
}

test('a failed initial load is surfaced before autosave can overwrite local readings', async () => {
  const harness = setup({ loadError: new Error('read failed') });
  await assert.rejects(harness.open(), (error) => {
    assert.match(error.message, /Do not clear browser data/);
    assert.equal(error.cause.message, 'read failed');
    return true;
  });
  assert.equal(harness.autoSaveStarted(), false);
  assert.deepEqual(harness.events, ['destroy-persister']);
  assert.equal(harness.sockets.length, 0);
});

test('a failed initial save prevents opening a session', async () => {
  const harness = setup({ initialSaveError: new Error('write failed') });
  await assert.rejects(harness.open(), (error) => error.cause.message === 'write failed');
  assert.deepEqual(harness.events, ['destroy-persister']);
  assert.equal(harness.sockets.length, 0);
});

test('closing a session saves readings and stops sync without deleting the database', async () => {
  const harness = setup();
  const statuses = [];
  const session = await harness.open((status) => statuses.push(status));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.status(), 'online');
  await session.close();
  assert.deepEqual(harness.events, ['destroy-sync', 'stop-load', 'save', 'destroy-persister']);
  assert.equal(harness.sockets[0].closed, true);
  assert.equal(harness.listeners.size, 0);
  assert.equal(harness.documentListeners.size, 0);
  assert.deepEqual(statuses, ['online']);
});

test('closing during sync initialization disposes a late synchronizer', async () => {
  let resolveSync, destroyed = 0;
  const harness = setup({ synchronizer: () => new Promise((resolve) => { resolveSync = resolve; }) });
  const session = await harness.open();
  await session.close();
  resolveSync({ async startSync() {}, async destroy() { destroyed++; } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(destroyed, 1);
  assert.equal(harness.sockets.length, 1);
  assert.deepEqual(harness.events, ['stop-load', 'save', 'destroy-persister']);
});

test('closing while sync is starting does not publish a late online status', async () => {
  let finishStart, destroyed = 0;
  const harness = setup({ synchronizer: async () => ({
    startSync: () => new Promise((resolve) => { finishStart = resolve; }),
    async destroy() { destroyed++; }
  }) });
  const statuses = [];
  const session = await harness.open((status) => statuses.push(status));
  await new Promise((resolve) => setImmediate(resolve));
  await session.close();
  finishStart();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(destroyed, 1);
  assert.deepEqual(statuses, []);
});

test('closing during a session check prevents a stale redirect', async () => {
  let rejectCheck;
  const harness = setup({
    synchronizer: async () => { throw new Error('disconnected'); },
    api: () => new Promise((resolve, reject) => { rejectCheck = reject; })
  });
  const session = await harness.open();
  await new Promise((resolve) => setImmediate(resolve));
  await session.close();
  rejectCheck(Object.assign(new Error('signed out'), { status: 401 }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.location.href, '/');
  assert.equal(harness.sockets.length, 1);
});

test('a failed final save is reported and the persister remains available for retry', async () => {
  const harness = setup();
  const session = await harness.open();
  harness.failSave(true);
  await assert.rejects(session.close(), /disk full/);
  assert.equal(harness.events.includes('destroy-persister'), false);
  harness.failSave(false);
  await session.close();
  assert.equal(harness.events.at(-1), 'destroy-persister');
});

test('sign-out still deletes the local database', async () => {
  const harness = setup();
  const session = await harness.open();
  await session.wipe();
  assert.equal(harness.events.at(-1), 'delete:meridian-tally-user');
  assert.equal(harness.events.includes('save'), false);
});
