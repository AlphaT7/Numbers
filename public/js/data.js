// Browser data layer: a TinyBase MergeableStore, saved to IndexedDB and synced to the server over a WebSocket.
// Changes made offline are kept locally and merge automatically when the connection returns.
import { createMergeableStore } from './vendor/tinybase/tinybase.js';
import { createIndexedDbPersister } from './vendor/tinybase/persister-indexed-db.js';
import { createWsSynchronizer } from './vendor/tinybase/synchronizer-ws-client.js';
import { api } from './api.js';
import { startReadingNotifications } from './notifications.js';
import { prepareReadingsDatabase } from './readings-storage.js';

export const DEFAULT_TARGET = { low: 70, high: 130 };

export const listReadings = (store) =>
  Object.entries(store.getTable('readings'))
    .map(([id, r]) => ({ id, value: r.value, measuredAt: r.measuredAt, context: r.context, notes: r.notes }))
    .filter((r) => typeof r.value === 'number' && typeof r.measuredAt === 'string');

const READINGS_EXPORT_FORMAT = 'meridian-tally-readings';
const RESERVED_READING_IDS = new Set(['__proto__', 'constructor', 'prototype']);

export function serializeReadings(store) {
  const readings = listReadings(store);
  if (readings.some(({ value }) => !Number.isFinite(value))) {
    throw new Error('Some saved readings have invalid values and cannot be exported.');
  }
  return JSON.stringify({
    format: READINGS_EXPORT_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    readings
  }, null, 2);
}

export function importReadings(store, contents) {
  let backup;
  try {
    backup = JSON.parse(contents);
  } catch (error) {
    throw new Error('The selected file is not valid JSON.', { cause: error });
  }
  if (!backup || backup.format !== READINGS_EXPORT_FORMAT || backup.version !== 1 || !Array.isArray(backup.readings)) {
    throw new Error('The selected file is not a supported Numbers readings export.');
  }

  const ids = new Set();
  const readings = backup.readings.map((reading) => {
    if (!reading || typeof reading !== 'object' || Array.isArray(reading) ||
        typeof reading.id !== 'string' || !reading.id || reading.id.length > 200 ||
        RESERVED_READING_IDS.has(reading.id) ||
        !Number.isFinite(reading.value) || typeof reading.measuredAt !== 'string' ||
        (reading.context !== undefined && typeof reading.context !== 'string') ||
        (reading.notes !== undefined && typeof reading.notes !== 'string')) {
      throw new Error('The selected file contains an invalid reading. No readings were imported.');
    }
    if (ids.has(reading.id)) {
      throw new Error('The selected file contains duplicate reading IDs. No readings were imported.');
    }
    ids.add(reading.id);
    return {
      id: reading.id,
      row: {
        value: reading.value,
        measuredAt: reading.measuredAt,
        ...(reading.context && { context: reading.context }),
        ...(reading.notes && { notes: reading.notes })
      }
    };
  });

  const contentKey = ({ value, measuredAt, context, notes }) =>
    JSON.stringify([value, measuredAt, context || '', notes || '']);
  const existingContent = new Set(listReadings(store).map(contentKey));
  let imported = 0, skipped = 0;
  store.transaction(() => {
    for (const { id, row } of readings) {
      let rowId = id;
      if (store.hasRow('readings', rowId)) {
        const existingRow = store.getRow('readings', rowId);
        if (contentKey(existingRow) === contentKey(row) || existingContent.has(contentKey(row))) {
          skipped++;
          continue;
        }
        do { rowId = crypto.randomUUID(); } while (store.hasRow('readings', rowId));
      }
      store.setRow('readings', rowId, row);
      existingContent.add(contentKey(row));
      imported++;
    }
  });
  return { imported, skipped };
}

export const addReading = (store, { value, measuredAt, context, notes, createdBy }) =>
  store.setRow('readings', crypto.randomUUID(), { value, measuredAt, ...(context && { context }), ...(notes && { notes }),
    ...(createdBy !== undefined && { createdBy: String(createdBy), createdAt: Date.now() }) });

export function updateReading(store, id, { value, measuredAt, context, notes }) {
  if (!store.hasRow('readings', id)) return false;
  store.transaction(() => {
    store.setPartialRow('readings', id, { value, measuredAt });
    if (context) store.setCell('readings', id, 'context', context);
    else store.delCell('readings', id, 'context');
    if (notes !== undefined) {
      if (notes) store.setCell('readings', id, 'notes', notes);
      else store.delCell('readings', id, 'notes');
    }
  });
  return true;
}

export const deleteReading = (store, id) => store.delRow('readings', id);

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

export async function openStore(userId, onStatus, sharedReadings = false) {
  const store = createMergeableStore();
  const dbName = `meridian-tally-${sharedReadings ? `shared-${sharedReadings}-` : ''}${userId}`;
  await prepareReadingsDatabase(dbName);
  let persistenceError;
  const persister = createIndexedDbPersister(store, dbName, 1, (error) => {
    persistenceError = error;
    console.warn('IndexedDB persister reported an error:', error);
  });
  try {
    await persister.startAutoLoad();
    if (persistenceError) throw persistenceError;
    await persister.startAutoSave();
    if (persistenceError) throw persistenceError;
  } catch (error) {
    await persister.destroy();
    throw new Error('Unable to open saved readings on this device. Do not clear browser data; try again or seek help.', { cause: error });
  }
  const notifications = startReadingNotifications(store, userId);
  notifications.start();

  let stopped = false, wake = () => {}, status = 'offline', socket;
  let stopLoop;
  const stoppedPromise = new Promise((resolve) => { stopLoop = resolve; });
  const setStatus = (s) => { if (!stopped) { status = s; onStatus(s); } };
  const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync/${sharedReadings ? 'shared' : userId}`;

  async function sessionGone() {
    try { await api('/me'); return false; } catch (e) { return e.status === 401; }
  }

  // Keep one synchronizer connected; retry with a growing delay, or immediately when the network returns.
  const loop = (async function loop() {
    let delay = 1;
    while (!stopped) {
      let ws, sync, resolvedSync, attemptEnded = false;
      try {
        socket = ws = new WebSocket(wsUrl);
        const closed = new Promise((res) => ws.addEventListener('close', res, { once: true }));
        const creating = createWsSynchronizer(store, ws);
        // A synchronizer can finish initializing after the socket has been closed.
        creating.then((lateSync) => {
          resolvedSync = lateSync;
          if (attemptEnded) {
            lateSync.destroy().catch((error) => console.error('Unable to stop sync:', error));
          }
        }, () => {});
        sync = await Promise.race([
          creating,
          closed.then(() => { throw new Error('closed'); }),
          sleep(10).then(() => { throw new Error('timeout'); }),
          stoppedPromise
        ]);
        if (stopped) throw new Error('Sync stopped');
        await Promise.race([sync.startSync(), stoppedPromise]);
        if (stopped) throw new Error('Sync stopped');
        setStatus('online'); delay = 1;
        await Promise.race([closed, stoppedPromise]);
      } catch { /* fall through to retry */ }
      attemptEnded = true;
      setStatus('offline');
      try { await (sync || resolvedSync)?.destroy(); } catch (error) { console.error('Unable to stop sync:', error); }
      try { ws?.close(); } catch (error) { console.error('Unable to close sync socket:', error); }
      if (socket === ws) socket = undefined;
      if (stopped) return;
      const gone = await Promise.race([sessionGone(), stoppedPromise]);
      if (stopped) return;
      if (gone) { location.href = '/login.html'; return; }
      await Promise.race([sleep(delay), new Promise((r) => { wake = r; }), stoppedPromise]);
      delay = Math.min(delay * 2, 30);
    }
  })();

  const onOnline = () => wake();
  const onVisibilityChange = () => { if (!document.hidden) wake(); };
  addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisibilityChange);

  async function stop() {
    if (!stopped) {
      stopped = true;
      notifications.stop();
      removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      stopLoop();
      wake();
      try { socket?.close(); } catch (error) { console.error('Unable to close sync socket:', error); }
    }
    await loop;
  }

  return {
    store,
    userId,
    status: () => status,
    // Route changes must preserve unsynced readings on this device.
    async close() {
      await stop();
      await persister.stopAutoLoad();
      persistenceError = undefined;
      await persister.save();
      if (persistenceError) throw persistenceError;
      await persister.destroy();
    },
    // Sign-out: stop syncing and remove this user's data from the device.
    async wipe() {
      await stop();
      await persister.destroy();
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(dbName);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Close other Numbers tabs and try again to remove local readings.'));
      });
    }
  };
}
