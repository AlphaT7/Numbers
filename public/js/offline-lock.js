// Offline unlock. While online, the app keeps a copy of this person's passkey PUBLIC keys in IndexedDB.
// While offline, opening the app asks for fingerprint / face / PIN and checks the signature locally.
// This is a lock on the app, not encryption: readings on the device are stored unencrypted.
import { verifyLocalAssertion } from './webauthn-local.js';
import { friendlyError } from './passkey.js';

const DB = 'meridian-tally-lock', STORE = 'passkeys';
const open = () => new Promise((resolve, reject) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const tx = async (mode, fn) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode), out = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(out?.result); };
    t.onerror = () => reject(t.error);
  });
};
const all = () => tx('readonly', (s) => s.getAll());

// Replace this person's saved keys with the server's current list (call while online).
export async function mirrorPasskeys(userId, list) {
  const existing = await all();
  await tx('readwrite', (s) => {
    for (const r of existing) if (r.userId === userId) s.delete(r.id);
    for (const p of list) s.put({ id: p.id, userId, publicKey: p.publicKey, alg: p.alg, rpId: p.rpId, label: p.label });
  });
}
export const clearLock = () => tx('readwrite', (s) => s.clear());

async function unlockOnce(records, userId) {
  const challenge = crypto.getRandomValues(new Uint8Array(32));   // made here: nothing to ask the server
  const { rpId } = records[0];
  const cred = await navigator.credentials.get({ publicKey: {
    challenge, rpId, userVerification: 'required', timeout: 60000, allowCredentials: []
  } });
  const record = records.find((r) => r.id === cred.id);
  if (!record || record.userId !== userId) throw new Error('That fingerprint or face is not set up for this account.');
  await verifyLocalAssertion({ record, challenge, response: cred.response, origin: location.origin, rpId });
}

// Resolves true when the app may open. If this person never turned on fingerprint/face sign-in, it opens as before.
export async function unlockIfNeeded(userId) {
  const records = (await all().catch(() => [])).filter((r) => r.userId === userId);
  if (!records.length) return true;

  const box = document.getElementById('lock'), btn = document.getElementById('unlock'), err = document.getElementById('lock-err');
  box.hidden = false;
  addEventListener('online', () => location.reload(), { once: true });   // back online: use normal sign-in
  return new Promise((resolve) => {
    btn.addEventListener('click', async () => {
      err.textContent = '';
      try { await unlockOnce(records, userId); box.hidden = true; resolve(true); }
      catch (e) { err.textContent = friendlyError(e); }
    });
  });
}
