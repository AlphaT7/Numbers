// TinyBase's IndexedDB persister uses version 3 and stores mergeable content in "m".
const VERSION = 3, STORES = ['t', 'v', 'm'];

export function prepareReadingsDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, VERSION);
    let failure, blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Close other Numbers tabs and try again to open your saved readings.'));
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      if (blocked) {
        request.transaction.abort();
        return;
      }
      if ((!db.objectStoreNames.contains('m') && db.objectStoreNames.length) ||
          (db.objectStoreNames.contains('m') && request.transaction.objectStore('m').keyPath !== 'k')) {
        failure = new Error('The saved readings database has an unexpected schema. Its existing data was not changed.');
        request.transaction.abort();
        return;
      }
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'k' });
      }
    };
    request.onerror = () => reject(failure || request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        if (blocked) { db.close(); return; }
        if (!db.objectStoreNames.contains('m')) {
          throw new Error('The saved readings database has an unexpected schema. Its existing data was not changed.');
        }
        const tx = db.transaction(STORES.filter((store) => db.objectStoreNames.contains(store)));
        const mergeable = tx.objectStore('m');
        if (mergeable.keyPath !== 'k') {
          throw new Error('The saved readings database has an unexpected schema. Its existing data was not changed.');
        }
        const tables = mergeable.get('t');
        const oldStores = ['t', 'v'].filter((store) => db.objectStoreNames.contains(store))
          .map((store) => tx.objectStore(store).count());
        tx.oncomplete = () => {
          db.close();
          if (tables.result === undefined && oldStores.some((count) => count.result > 0)) {
            reject(new Error('The saved readings database contains older data that needs recovery. Its existing data was not changed.'));
          } else resolve();
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(tx.error || new Error('Unable to inspect saved readings on this device.'));
        };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}
