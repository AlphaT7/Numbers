import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('install prompt captured before settings navigation remains available and is consumed once', async () => {
  const source = readFileSync(new URL('../public/js/install-state.js', import.meta.url), 'utf8')
    .replace(/^export /gm, '') + '\nglobalThis.install = { isInstalled, watchInstall, promptInstall };';
  const handlers = {};
  const context = {
    window: { matchMedia: () => ({ matches: false }), addEventListener: (name, handler) => { handlers[name] = handler; } },
    navigator: {}
  };
  runInNewContext(source, context);
  let prevented = false, prompts = 0, installs = 0;
  handlers.beforeinstallprompt({ preventDefault() { prevented = true; }, async prompt() { prompts++; },
    userChoice: Promise.resolve({ outcome: 'accepted' }) });
  const remove = context.install.watchInstall(() => installs++);
  assert.equal(await context.install.promptInstall(), 'Installation started.');
  assert.equal(prevented, true);
  assert.equal(prompts, 1);
  assert.match(await context.install.promptInstall(), /browser menu/);
  handlers.appinstalled();
  assert.equal(context.install.isInstalled(), true);
  assert.equal(installs, 1);
  remove();
  handlers.appinstalled();
  assert.equal(installs, 1);
});
