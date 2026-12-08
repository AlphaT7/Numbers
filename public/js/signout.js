import { api } from './api.js';
import { clearLock } from './offline-lock.js';
import * as account from './account.js';
import { clearNotificationPreferences } from './notifications.js';

export function wireSignOut(getSession, onBusyChange = () => {}) {
  const button = document.getElementById('logout');
  const error = document.getElementById('logout-err');
  button.addEventListener('click', async () => {
    const session = getSession();
    if (!session) {
      error.textContent = 'Your account is still loading. Please try again.';
      return;
    }
    if (session.status() !== 'online' && !confirm('Readings that have not synced will be lost. Sign out anyway?')) return;
    button.disabled = true;
    error.textContent = '';
    let passkeySyncPaused = false;
    try {
      onBusyChange(true);
      if (!account.pausePasskeySync || !account.resumePasskeySync) {
        throw new Error('Reload the app to finish updating before signing out.');
      }
      const pendingPasskeys = account.pausePasskeySync();
      passkeySyncPaused = true;
      const logout = await api('/logout', { method: 'POST' });
      await clearNotificationPreferences(session.userId);
      await pendingPasskeys;
      await session.wipe();
      localStorage.removeItem('mt-me');
      await clearLock();
      location.href = logout.accessLogout ? '/cdn-cgi/access/logout' : '/login.html';
    } catch (ex) {
      if (passkeySyncPaused) account.resumePasskeySync();
      error.textContent = ex.offline ? 'Connect to the internet to sign out.' : `Unable to complete sign out: ${ex.message}`;
      button.disabled = false;
      onBusyChange(false, error);
    }
  });
}
