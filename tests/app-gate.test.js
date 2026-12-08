import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ api, cached = null, unlock = async () => true, start = async () => {} }) {
  const source = readFileSync(new URL('../public/js/dashboard-gate.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, '')
    .replace("await import('./dashboard.js?gate=1')", 'await loadDashboard()')
    + '\nglobalThis.App = App;';
  const mounted = [];
  const saved = new Map(cached ? [['mt-me', JSON.stringify(cached)]] : []);
  const location = { hash: '', replace(path) { this.redirect = path; } };
  let csrf;
  const root = {
    append(node) { mounted.push(node); },
    replaceChildren() { mounted.length = 0; }
  };
  const context = {
    Component: class {
      setState(update) { Object.assign(this.state, update); }
    },
    api, unlockIfNeeded: unlock,
    setCsrf(value) { csrf = value; },
    localStorage: {
      getItem(key) { return saved.get(key) ?? null; },
      setItem(key, value) { saved.set(key, value); }
    },
    document: {
      getElementById(id) {
        if (id === 'dashboard-root') return root;
        if (id === 'dashboard-template') return { content: { cloneNode: () => 'dashboard' } };
        return null;
      },
      querySelector() { return null; }
    },
    location,
    loadDashboard: async () => ({ startDashboard: start })
  };
  runInNewContext(source, context);
  return { app: new context.App(), mounted, saved, location, getCsrf: () => csrf };
}

test('router handles dashboard aliases without intercepting legacy pages or section links', () => {
  const source = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '');
  const LocationProvider = () => {}, Router = () => {};
  let tree;
  runInNewContext(source, {
    Component: class {},
    App: class {},
    LocationProvider, Router,
    h: (type, props, ...children) => ({ type, props, children }),
    render: (node) => { tree = node; },
    document: { getElementById: () => ({}) }
  });
  assert.equal(tree.type, LocationProvider);
  assert.equal(tree.children[0].type, Router);
  assert.deepEqual(Array.from(tree.children[0].children, (route) => route.props.path), ['/', '/index.html']);
  for (const path of ['/', '/index.html', '/index.html?from=link']) assert.equal(tree.props.scope.test(path), true, path);
  for (const path of ['/login.html', '/reports.html', '/security.html', '/admin.html', '/#quick-log']) {
    assert.equal(tree.props.scope.test(path), false, path);
  }
});

test('dashboard stays unmounted while checking the session and redirects on 401', async () => {
  let reject;
  const pending = new Promise((resolve, rejectPromise) => { reject = rejectPromise; });
  const gate = setup({ api: () => pending });
  const loading = gate.app.componentDidMount();
  assert.equal(gate.mounted.length, 0);
  reject(Object.assign(new Error('Sign in'), { status: 401 }));
  await loading;
  assert.equal(gate.mounted.length, 0);
  assert.equal(gate.location.redirect, '/login.html');
});

test('authenticated session mounts the dashboard and caches no CSRF token', async () => {
  const profile = { id: 1, name: 'Test', csrf: 'secret', sharedReadings: false };
  let started;
  const gate = setup({ api: async () => profile, start: async (...args) => { started = args; } });
  await gate.app.componentDidMount();
  assert.equal(gate.mounted.length, 1);
  assert.deepEqual(started, [profile, false]);
  assert.equal(gate.getCsrf(), 'secret');
  assert.equal(JSON.parse(gate.saved.get('mt-me')).csrf, undefined);
});

test('offline dashboard waits for unlock and requires a cached profile', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const offline = async () => { throw Object.assign(new Error('offline'), { offline: true }); };
  const gate = setup({ api: offline, cached: { id: 1, sharedReadings: false }, unlock: () => pending });
  const loading = gate.app.componentDidMount();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(gate.mounted.length, 0);
  release(true);
  await loading;
  assert.equal(gate.mounted.length, 1);

  const noProfile = setup({ api: offline });
  await noProfile.app.componentDidMount();
  assert.equal(noProfile.mounted.length, 0);
  assert.match(noProfile.app.state.message, /Connect to the internet/);
});

test('server and dashboard startup failures remain visible without a dashboard', async () => {
  const failedAccount = setup({ api: async () => { throw new Error('server error'); } });
  await failedAccount.app.componentDidMount();
  assert.equal(failedAccount.mounted.length, 0);
  assert.match(failedAccount.app.state.message, /server error/);

  const failedDashboard = setup({
    api: async () => ({ id: 1, csrf: 'token', sharedReadings: false }),
    start: async () => { throw new Error('store error'); }
  });
  await failedDashboard.app.componentDidMount();
  assert.equal(failedDashboard.mounted.length, 0);
  assert.match(failedDashboard.app.state.message, /store error/);
});
