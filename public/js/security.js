import './register-sw.js';
import { api, setCsrf } from './api.js';
import { unlockIfNeeded } from './offline-lock.js';
import { openStore } from './data.js';
import { showNavigation } from './navigation.js';
import { initPasskeyPanel } from './account.js';
import { wireSignOut } from './signout.js';

const $ = (id) => document.getElementById(id);
let session;
wireSignOut(() => session);

const installButton = $('install-app');
const installStatus = $('install-status');
let installPrompt;
let installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
});

window.addEventListener('appinstalled', () => {
  installed = true;
  installPrompt = null;
  installButton.disabled = true;
  installButton.textContent = 'Installed';
  installStatus.textContent = 'Numbers is installed on this device.';
});

if (installed) {
  installButton.disabled = true;
  installButton.textContent = 'Installed';
  installStatus.textContent = 'Numbers is installed on this device.';
}

installButton.addEventListener('click', async () => {
  if (!installPrompt) {
    installStatus.textContent = 'Use your browser menu to install the app or add it to your home screen.';
    return;
  }

  const prompt = installPrompt;
  installPrompt = null;
  installButton.disabled = true;
  try {
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    installStatus.textContent = outcome === 'accepted'
      ? 'Installation started.'
      : 'Installation was dismissed.';
  } catch (error) {
    installStatus.textContent = `Unable to start installation: ${error.message}`;
  } finally {
    installButton.disabled = installed;
  }
});

async function init() {
  let profile, offline = false;
  try {
    profile = await api('/me');
    setCsrf(profile.csrf);
    const { csrf, ...cachedProfile } = profile;
    try { localStorage.setItem('mt-me', JSON.stringify(cachedProfile)); } catch {}
  } catch (error) {
    if (!error.offline) {
      if (error.status === 401) { location.href = '/login.html'; return; }
      $('security-status').textContent = `Unable to load your account: ${error.message}`;
      return;
    }
    offline = true;
    try { profile = JSON.parse(localStorage.getItem('mt-me')); } catch { profile = null; }
    if (!profile?.id || profile.sharedReadings === undefined) {
      $('security-status').textContent = 'Connect to the internet and sign in to view security settings.';
      return;
    }
  }
  if (offline && !(await unlockIfNeeded(profile.id))) return;
  showNavigation(profile.role);
  session = await openStore(profile.id, () => {}, profile.sharedReadings);
  $('security-status').textContent = offline ? 'Connect to the internet to manage sign-in methods.' : '';
  await initPasskeyPanel(profile.id);
}

init().catch((error) => { $('security-status').textContent = `Unable to load security settings: ${error.message}`; });
