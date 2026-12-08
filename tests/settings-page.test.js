import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup(overrides = {}) {
  const source = readFileSync(new URL('../public/js/settings-page.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\nglobalThis.SettingsPage = SettingsPage;';
  const events = [], errors = [];
  const context = {
    Component: class {
      constructor(props) { this.props = props; }
      setState(update) { Object.assign(this.state, update); }
    },
    h: (type, props, ...children) => ({ type, props, children }),
    Header: () => {},
    api: overrides.api ?? (async (path) => { events.push(path); }),
    syncPasskeys: overrides.syncPasskeys ?? (async () => [{ id: 'key/1', label: 'Test', createdAt: 0 }]),
    passkeysSupported: overrides.passkeysSupported ?? (async () => true),
    registerPasskey: overrides.registerPasskey ?? (async (password) => { events.push(password); }),
    friendlyError: (error) => error.name === 'NotAllowedError' ? 'Cancelled, or your device did not confirm it.' : error.message,
    isInstalled: () => false,
    watchInstall: () => () => events.push('remove-install-listener'),
    promptInstall: overrides.promptInstall ?? (async () => 'Installation started.'),
    showNavigation: () => () => events.push('remove-navigation'),
    wireSignOut() {},
    notificationsSupported: overrides.notificationsSupported ?? (() => true),
    notificationPreference: overrides.notificationPreference ?? (async () => false),
    setNotificationPreference: overrides.setNotificationPreference ?? (async () => {}),
    Notification: overrides.Notification ?? { permission: 'granted', requestPermission: async () => 'granted' },
    navigator: { serviceWorker: { getRegistration: async () => ({}) } },
    console: { error: (...args) => errors.push(args) }
  };
  runInNewContext(source, context);
  const page = new context.SettingsPage({ profile: {
    id: 'synthetic', email: 'user@example.com', role: 'member', authProvider: overrides.authProvider
  }, session: {}, offline: false });
  return { page, events, errors };
}

test('settings adds and removes passkeys and clears the password', async () => {
  const { page, events } = setup();
  await page.initializePasskeys();
  assert.equal(page.state.passkeys.length, 1);
  const input = { value: 'test-password' };
  await page.addPasskey({ preventDefault() {}, currentTarget: { elements: { namedItem: () => input } } });
  assert.equal(input.value, '');
  assert.equal(events[0], 'test-password');
  assert.match(page.state.passkeyMessage, /^Done/);
  await page.removePasskey('key/1');
  assert.equal(events[1], '/passkeys/key%2F1');
  assert.equal(page.state.passkeyBusy, false);
});

test('Cloudflare Access settings do not expose passkey account sign-in controls', async () => {
  let syncCalls = 0;
  const { page } = setup({
    authProvider: 'cloudflare-access',
    syncPasskeys: async () => { syncCalls++; return []; }
  });
  assert.match(page.state.status, /Cloudflare Access/);
  page.componentDidMount();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(syncCalls, 0);
  assert.equal(page.state.supported, false);
  page.componentWillUnmount();
});

test('passkey password form identifies the signed-in account for autofill', async () => {
  const { page } = setup();
  await page.initializePasskeys();
  const passkeyPanel = page.render()[2].children[0].children[4];
  const form = passkeyPanel.type(passkeyPanel.props).children[3];
  const username = form.children[0];
  assert.equal(username.props.autocomplete, 'username');
  assert.equal(username.props.value, 'user@example.com');
  assert.equal(username.props.style, 'display: none');
  assert.equal(form.children[1].children[1].props.autocomplete, 'current-password');
});

test('settings reports cancellation and offline errors', async () => {
  const { page } = setup({
    syncPasskeys: async () => { throw Object.assign(new Error('offline'), { offline: true }); },
    registerPasskey: async () => { throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' }); }
  });
  await page.initializePasskeys();
  assert.match(page.state.passkeyMessage, /Connect to the internet/);
  await page.addPasskey({ preventDefault() {}, currentTarget: { elements: { namedItem: () => ({ value: 'pw' }) } } });
  assert.match(page.state.passkeyMessage, /Cancelled/);
});

test('settings unsubscribes on unmount and does not update from late async work', async () => {
  let release;
  const { page, events } = setup({ syncPasskeys: () => new Promise((resolve) => { release = resolve; }) });
  page.componentDidMount();
  await new Promise((resolve) => setImmediate(resolve));
  page.componentWillUnmount();
  release([{ id: 'key' }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.state.passkeys.length, 0);
  assert.deepEqual(events, ['remove-navigation', 'remove-install-listener']);
});

test('unsupported authenticators show the existing message', async () => {
  const { page } = setup({ passkeysSupported: async () => false });
  await page.initializePasskeys();
  assert.equal(page.state.supported, false);
  assert.match(page.state.status, /not supported/);
});

test('notification preference is loaded, changed and reports denied permission', async () => {
  const saved = [];
  const notification = { permission: 'granted', requestPermission: async () => notification.permission };
  const { page } = setup({ Notification: notification, notificationPreference: async () => true,
    setNotificationPreference: async (id, value) => saved.push([id, value]) });
  await page.initializeNotifications();
  assert.equal(page.state.notificationEnabled, true);
  await page.changeNotifications({ currentTarget: { checked: false } });
  assert.equal(page.state.notificationEnabled, false);
  notification.permission = 'denied';
  await page.changeNotifications({ currentTarget: { checked: true } });
  assert.equal(page.state.notificationEnabled, false);
  assert.match(page.state.notificationMessage, /Allow notifications/);
  notification.permission = 'granted';
  await page.changeNotifications({ currentTarget: { checked: true } });
  assert.equal(page.state.notificationEnabled, true);
  assert.deepEqual(saved, [['synthetic', false], ['synthetic', true]]);
});

test('unsupported notifications disable the checkbox and provide iOS Home Screen guidance', async () => {
  const { page } = setup({ notificationsSupported: () => false });
  await page.initializeNotifications();
  const main = page.render()[2];
  const notificationPanel = main.children[0].children[2];
  const panel = notificationPanel.type(notificationPanel.props);
  assert.match(panel.children[1].props.class, /\binline\b/);
  assert.equal(panel.children[1].children[1].props.disabled, true);
  assert.match(panel.children[3].children[0], /not supported.*Share > Add to Home Screen/);
});

test('a permission request finishing during sign-out does not re-enable notifications', async () => {
  let finishPermission;
  const saved = [];
  const { page } = setup({
    Notification: { permission: 'default', requestPermission: () => new Promise((resolve) => { finishPermission = resolve; }) },
    setNotificationPreference: async (_id, enabled) => saved.push(enabled)
  });
  await page.initializeNotifications();
  const change = page.changeNotifications({ currentTarget: { checked: true } });
  page.signingOut = true;
  finishPermission('granted');
  await change;
  assert.deepEqual(saved, []);
});
