const DB = 'meridian-tally-notifications', STORE = 'preferences';

function openPreferences() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(request.error);
    request.onblocked = () => { blocked = true; reject(new Error('Close other Numbers tabs and try again.')); };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function updatePreference(userId, update) {
  const db = await openPreferences();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE);
    const request = store.get(String(userId));
    let result;
    request.onsuccess = () => {
      const current = request.result || { enabled: false, seen: [] };
      const next = update(current);
      result = next.result;
      if (next.value) store.put(next.value, String(userId));
    };
    tx.oncomplete = () => { db.close(); resolve(result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('Unable to access notification settings.')); };
  });
}

export function notificationsSupported() {
  return 'Notification' in globalThis && 'serviceWorker' in navigator && 'indexedDB' in globalThis;
}

export function notificationPreference(userId) {
  return updatePreference(userId, (current) => ({ result: current.enabled }));
}

export function setNotificationPreference(userId, enabled) {
  return updatePreference(userId, (current) => ({ value: { ...current, enabled } }));
}

export async function clearNotificationPreferences(userId) {
  const db = await openPreferences();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    if (userId === undefined) tx.objectStore(STORE).clear();
    else tx.objectStore(STORE).delete(String(userId));
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('Unable to clear notification settings.')); };
  });
}

function isCurrentAccount(userId) {
  const profile = JSON.parse(localStorage.getItem('mt-me') || 'null');
  return profile?.id !== undefined && String(profile.id) === String(userId);
}

async function claimReading(userId, readingId) {
  return updatePreference(userId, (current) => {
    if (!current.enabled || current.seen.includes(readingId)) return { result: false };
    return { result: true, value: { ...current, seen: [...current.seen.slice(-255), readingId] } };
  });
}

export function startReadingNotifications(store, userId) {
  let listener, stopped = false;
  const openedAt = Date.now();
  return {
    start() {
      if (stopped || listener !== undefined) return;
      const seen = new Set(store.getRowIds('readings'));
      listener = store.addRowListener('readings', null, (changed, table, id) => {
        if (stopped || seen.has(id) || !changed.hasRow(table, id)) return;
        const row = changed.getRow(table, id);
        seen.add(id);
        console.log('Reading notification: new reading detected.');
        if (!notificationsSupported()) {
          console.log('Reading notification: notifications are not supported.');
          return;
        }
        if (Notification.permission !== 'granted') {
          console.log('Reading notification: browser permission is not granted.');
          return;
        }
        if (typeof row.createdBy !== 'string' || !row.createdBy ||
            typeof row.createdAt !== 'number' || row.createdAt < openedAt ||
            typeof row.value !== 'number' || typeof row.measuredAt !== 'string') {
          console.log('Reading notification: reading is old or missing required information.');
          return;
        }
        const date = new Date(row.measuredAt);
        if (!Number.isFinite(date.getTime())) {
          console.log('Reading notification: reading date is invalid.');
          return;
        }
        (async () => {
          if (!isCurrentAccount(userId)) {
            console.log('Reading notification: account is no longer active.');
            return;
          }
          if (!await claimReading(userId, id)) {
            console.log('Reading notification: disabled in settings or already claimed.');
            return;
          }
          if (stopped || Notification.permission !== 'granted') {
            console.log('Reading notification: session stopped or browser permission changed.');
            return;
          }
          const registration = await navigator.serviceWorker.getRegistration();
          if (!registration) throw new Error('The app service worker is not available.');
          if (stopped || Notification.permission !== 'granted' || !await notificationPreference(userId) ||
              !isCurrentAccount(userId)) {
            console.log('Reading notification: session, permission, account or preference changed before delivery.');
            return;
          }
          console.log('Reading notification: requesting delivery.');
          await registration.showNotification('New reading', {
            body: `${row.value} mg/dL · ${date.toLocaleString()}`,
            icon: '/favicon.svg',
            tag: `reading-${id}`
          });
          console.log('Reading notification: browser accepted the request.');
        })().catch((error) => console.error('Unable to show reading notification:', error));
      });
    },
    stop() {
      stopped = true;
      if (listener !== undefined) store.delListener(listener);
    }
  };
}
