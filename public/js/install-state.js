let installPrompt;
let installed = window.matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;
const listeners = new Set();

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
});

window.addEventListener('appinstalled', () => {
  installed = true;
  installPrompt = null;
  for (const listener of listeners) listener();
});

export const isInstalled = () => installed;

export function watchInstall(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function promptInstall() {
  if (!installPrompt) return 'Use your browser menu to install the app or add it to your home screen.';
  const prompt = installPrompt;
  installPrompt = null;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  return outcome === 'accepted' ? 'Installation started.' : 'Installation was dismissed.';
}
