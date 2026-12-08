import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ api, openStore, unlock = async () => true, cached = null } = {}) {
  const source = readFileSync(new URL('../public/js/protected-app.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
    .replace("await import('./dashboard-page.js')", 'await loadDashboardPage()') + '\nglobalThis.ProtectedApp = ProtectedApp;';
  const saved = new Map(cached ? [['mt-me', JSON.stringify(cached)]] : []);
  const style = {};
  const nodes = { app: {}, 'dashboard-root': {}, 'report-style': style, 'dashboard-template': {} };
  const nav = {};
  const location = { pathname: '/reports.html', replace(path) { this.redirect = path; } };
  const session = { status: () => 'offline', async close() {} };
  let opened = 0, onStatus;
  const context = {
    Component: class {
      constructor(props) { this.props = props; }
      setState(update) { Object.assign(this.state, update); }
    },
    h: (type, props, ...children) => ({ type, props, children }),
    ReportPage: class {},
    loadDashboardPage: async () => ({ DashboardPage: class {} }),
    api: api ?? (async () => ({ id: 'synthetic', name: 'Test', role: 'member', csrf: 'token', sharedReadings: false })),
    setCsrf() {}, unlockIfNeeded: unlock,
    openStore: (...args) => { opened++; onStatus = args[1]; return openStore ? openStore(...args) : Promise.resolve(session); },
    localStorage: { getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    location,
    document: {
      body: { className: '', append(element) { nodes[element.id] = element; } }, title: '',
      getElementById: (id) => nodes[id] ?? null,
      querySelector: () => nav,
      createElement: () => ({
        setAttribute(name, value) { this[name] = value; },
        remove() { delete nodes[this.id]; }
      })
    },
    console
  };
  runInNewContext(source, context);
  return { app: new context.ProtectedApp({ path: '/reports.html' }), session, location, saved, style, nodes, nav,
    opened: () => opened, status: (value) => onStatus(value) };
}

test('direct reports links wait for authentication and redirect on 401', async () => {
  let reject;
  const gate = setup({ api: () => new Promise((resolve, rejectPromise) => { reject = rejectPromise; }) });
  const loading = gate.app.componentDidMount();
  assert.equal(gate.app.state.profile, null);
  assert.equal(gate.opened(), 0);
  reject(Object.assign(new Error('Sign in'), { status: 401 }));
  await loading;
  assert.equal(gate.location.redirect, '/login.html');
  assert.equal(gate.opened(), 0);
});

test('direct settings links never render settings before authentication', async () => {
  let reject;
  const gate = setup({ api: () => new Promise((resolve, rejectPromise) => { reject = rejectPromise; }) });
  gate.app.props = { path: '/security.html' };
  const loading = gate.app.componentDidMount();
  assert.equal(gate.app.render().type, 'main');
  assert.equal(gate.app.state.settingsPage, null);
  reject(Object.assign(new Error('Sign in'), { status: 401 }));
  await loading;
  assert.equal(gate.location.redirect, '/login.html');
  assert.equal(gate.opened(), 0);
});

test('direct admin links never render account controls before authentication', async () => {
  let reject;
  const gate = setup({ api: () => new Promise((resolve, rejectPromise) => { reject = rejectPromise; }) });
  gate.app.props = { path: '/admin.html' };
  const loading = gate.app.componentDidMount();
  assert.equal(gate.app.render().type, 'main');
  assert.equal(gate.app.state.adminPage, null);
  reject(Object.assign(new Error('Sign in'), { status: 401 }));
  await loading;
  assert.equal(gate.location.redirect, '/login.html');
  assert.equal(gate.opened(), 0);
});

test('the Preact dashboard is loaded only after the account gate', async () => {
  let release;
  const gate = setup({ api: () => new Promise((resolve) => { release = resolve; }) });
  gate.app.props = { path: '/', preactDashboard: true };
  const loading = gate.app.componentDidMount();
  assert.equal(gate.app.state.dashboardPage, null);
  release({ id: 1, csrf: 'token', role: 'member', sharedReadings: false });
  await loading;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof gate.app.state.dashboardPage, 'function');
  assert.equal(gate.opened(), 1);
});

test('dashboard and reports share the authenticated readings session', async () => {
  const gate = setup();
  await gate.app.componentDidMount();
  assert.equal(gate.opened(), 1);
  assert.equal(gate.app.state.session, gate.session);
  assert.equal(JSON.parse(gate.saved.get('mt-me')).csrf, undefined);
  let status;
  const unsubscribe = gate.app.subscribeStatus((value) => { status = value; });
  gate.status('online');
  assert.equal(status, 'online');
  unsubscribe();
  gate.app.props = { path: '/' };
  gate.app.componentDidUpdate({ path: '/reports.html' });
  assert.equal(gate.opened(), 1);
  assert.equal(gate.style.media, 'not all');
});

test('offline reports wait for the local unlock before opening readings', async () => {
  let release;
  const gate = setup({
    api: async () => { throw Object.assign(new Error('offline'), { offline: true }); },
    cached: { id: 'synthetic', sharedReadings: false },
    unlock: () => new Promise((resolve) => { release = resolve; })
  });

  const loading = gate.app.componentDidMount();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gate.opened(), 0);
  release(true);
  await loading;
  assert.equal(gate.opened(), 1);
  assert.equal(gate.app.state.offline, true);
});

test('offline settings wait for local unlock before opening the shared session', async () => {
  let release, loaded = false;
  const gate = setup({
    api: async () => { throw Object.assign(new Error('offline'), { offline: true }); },
    cached: { id: 'synthetic', sharedReadings: false },
    unlock: () => new Promise((resolve) => { release = resolve; })
  });
  gate.app.props = { path: '/security.html' };
  gate.app.ensureSettingsPage = () => { loaded = true; };
  const loading = gate.app.componentDidMount();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gate.opened(), 0);
  assert.equal(loaded, false);
  assert.equal(gate.app.render().type, 'main');
  release(true);
  await loading;
  assert.equal(gate.opened(), 1);
  assert.equal(loaded, true);
});

test('a session finishing after unmount is closed without rendering the page', async () => {
  let resolveSession, closes = 0;
  const gate = setup({ openStore: () => new Promise((resolve) => { resolveSession = resolve; }) });
  const loading = gate.app.componentDidMount();
  await new Promise((resolve) => setImmediate(resolve));
  gate.app.componentWillUnmount();
  resolveSession({ async close() { closes++; } });
  await loading;
  assert.equal(closes, 1);
  assert.equal(gate.app.state.session, null);
});

test('sign-out blocks SPA interactions and preserves errors after a route change', () => {
  const gate = setup();
  gate.app.onSignOutBusy(true);
  assert.equal(gate.nodes.app.inert, true);
  assert.equal(gate.nodes['dashboard-root'].inert, true);
  assert.equal(gate.nav.inert, true);
  assert.equal(gate.nodes['signout-progress'].role, 'status');
  gate.app.onSignOutBusy(false, { isConnected: false, textContent: 'Sign-out failed.' });
  assert.equal(gate.nodes.app.inert, false);
  assert.equal(gate.nav.inert, false);
  assert.equal(gate.nodes['signout-progress'].role, 'alert');
  assert.equal(gate.nodes['signout-progress'].textContent, 'Sign-out failed.');
});
