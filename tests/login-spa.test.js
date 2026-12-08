import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ fetch, missingTemplate = false, failAsset = false } = {}) {
  const source = readFileSync(new URL('../public/js/login-admin-spa.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/render\(h\(LocationProvider,[\s\S]*$/, 'globalThis.DashboardRoute = DashboardRoute; globalThis.LoginRoute = LoginRoute;');
  const appended = [], routes = [];
  let styleRemoved = false;
  const page = {
    title: 'Dashboard · Numbers',
    getElementById(id) {
      if (id === 'dashboard-template' && missingTemplate) return null;
      return id === 'dashboard-template' ? { id, content: {} } : { id };
    }
  };
  const context = {
    Component: class { setState(update) { Object.assign(this.state, update); } },
    h: (type, props) => ({ type, props }),
    LoginPage: function LoginPage() {},
    useLocation: () => ({ route: (...args) => routes.push(args) }),
    fetch: fetch ?? (async () => ({ ok: true, text: async () => '<html></html>' })),
    DOMParser: class { parseFromString() { return page; } },
    document: {
      title: 'Sign in',
      head: { append(element) { queueMicrotask(() => failAsset ? element.onerror() : element.onload()); } },
      body: { className: 'login-page', append(...nodes) { appended.push(...nodes); } },
      createElement: () => ({}),
      importNode: (node) => ({ ...node }),
      getElementById: () => ({ remove() { styleRemoved = true; } })
    },
    installHistoryFallback() {},
    location: { pathname: '/login.html', reload() {} }
  };
  runInNewContext(source, context);
  return {
    dashboard: new context.DashboardRoute(),
    login: context.LoginRoute(),
    appended, routes, document: context.document,
    isStyleRemoved: () => styleRemoved
  };
}

test('sign-in replaces the login history entry with the dashboard route', () => {
  const app = setup();
  app.login.props.onSuccess();
  assert.deepEqual(app.routes, [['/', true]]);
});

test('dashboard shell is prepared before the authenticated gate is mounted', async () => {
  const app = setup();
  await app.dashboard.componentDidMount();
  assert.deepEqual(app.appended.map((node) => node.id), ['lock', 'dashboard-root', 'dashboard-template']);
  assert.equal(app.dashboard.state.ready, true);
  assert.equal(app.document.body.className, 'dashboard-page');
  assert.equal(app.isStyleRemoved(), true);
});

test('an incomplete shell or a failed asset displays an error instead of mounting', async () => {
  for (const options of [{ missingTemplate: true }, { failAsset: true }]) {
    const app = setup(options);
    await app.dashboard.componentDidMount();
    assert.equal(app.appended.length, 0);
    assert.equal(app.dashboard.state.ready, false);
    assert.match(app.dashboard.state.error, /Unable to open the dashboard/);
  }
});

test('a cancelled shell load does not add dashboard elements or load assets', async () => {
  let finish;
  const app = setup({ fetch: () => new Promise((resolve) => { finish = resolve; }) });
  const loading = app.dashboard.componentDidMount();
  app.dashboard.componentWillUnmount();
  finish({ ok: true, text: async () => '<html></html>' });
  await loading;
  assert.equal(app.appended.length, 0);
  assert.equal(app.dashboard.state.ready, false);
  assert.equal(app.isStyleRemoved(), false);
});

