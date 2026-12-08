import { api } from './api.js';
import { mirrorPasskeys } from './offline-lock.js';
import { passkeysSupported, registerPasskey, friendlyError } from './passkey.js';

const $ = (id) => document.getElementById(id);
const pendingSyncs = new Map();
let syncPaused = false;

export function syncPasskeys(userId) {
  const sync = async () => {
    if (syncPaused) throw new Error('Sign-out is in progress.');
    const list = await api('/passkeys');
    if (syncPaused) throw new Error('Sign-out is in progress.');
    await mirrorPasskeys(userId, list);
    return list;
  };
  const previous = pendingSyncs.get(userId) || Promise.resolve();
  const current = previous.then(sync, sync);
  pendingSyncs.set(userId, current);
  return current.finally(() => {
    if (pendingSyncs.get(userId) === current) pendingSyncs.delete(userId);
  });
}

export function pausePasskeySync() {
  syncPaused = true;
  return Promise.allSettled(pendingSyncs.values());
}

export function resumePasskeySync() {
  syncPaused = false;
}

async function refresh(userId) {
  const list = await syncPasskeys(userId);
  $('passkey-list').replaceChildren(...list.map((p) => {
    const li = document.createElement('li');
    li.textContent = `${p.label}, added ${new Date(p.createdAt).toLocaleDateString()} `;
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'link'; rm.textContent = 'Remove';
    rm.addEventListener('click', async () => {
      try { await api('/passkeys/' + encodeURIComponent(p.id), { method: 'DELETE' }); await refresh(userId); }
      catch (e) { $('passkey-msg').textContent = e.message; }
    });
    li.append(rm);
    return li;
  }));
}

export async function initPasskeyPanel(userId) {
  if (!(await passkeysSupported())) {
    $('security-status').textContent = 'Fingerprint or face sign-in is not supported on this device or browser.';
    return;
  }
  $('signin-panel').hidden = false;
  $('passkey-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('passkey-msg').textContent = '';
    const password = event.currentTarget.elements.namedItem('password');
    const value = password.value;
    password.value = '';
    $('passkey-add').disabled = true;
    try { await registerPasskey(value); await refresh(userId); $('passkey-msg').textContent = 'Done. You can now sign in with your fingerprint or face on this device.'; }
    catch (e) { $('passkey-msg').textContent = friendlyError(e); }
    finally { $('passkey-add').disabled = false; }
  });
  try { await refresh(userId); }
  catch (error) { $('passkey-msg').textContent = error.offline ? 'Connect to the internet to manage sign-in methods.' : error.message; }
}
