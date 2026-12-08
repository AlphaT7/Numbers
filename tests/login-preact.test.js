import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ api = async () => {}, supported = async () => false, passkey = async () => {}, onSuccess } = {}) {
  const source = readFileSync(new URL('../public/js/login-page.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, '') + '\nglobalThis.LoginPage = LoginPage;';
  const location = { href: '/login.html' };
  const context = {
    Component: class {
      constructor(props = {}) { this.props = props; }
      setState(update) { Object.assign(this.state, update); }
    },
    h: (type, props, ...children) => ({ type, props, children }),
    api, passkeysSupported: supported, loginWithPasskey: passkey,
    friendlyError: (error) => error.name === 'NotAllowedError' ? 'Cancelled, or your device did not confirm it.' : error.message,
    FormData: class { constructor(form) { this.form = form; } get(name) { return this.form[name]; } },
    location
  };
  runInNewContext(source, context);
  return { page: new context.LoginPage({ onSuccess }), location };
}

test('password sign-in reports errors and submits the form on retry', async () => {
  let attempts = 0, request;
  const { page, location } = setup({ api: async (path, options) => {
    request = { path, options };
    if (++attempts === 1) throw new Error('Invalid credentials');
  } });
  let prevented = false;
  const event = { currentTarget: { email: 'test@example.test', password: 'synthetic' },
    preventDefault() { prevented = true; } };
  await page.submit(event);
  assert.equal(prevented, true);
  assert.equal(page.state.error, 'Invalid credentials');
  assert.equal(location.href, '/login.html');
  await page.submit(event);
  assert.equal(page.state.error, '');
  assert.equal(request.path, '/login');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.body.email, 'test@example.test');
  assert.equal(request.options.body.password, 'synthetic');
  assert.equal(location.href, '/');
});

test('passkey availability and sign-in errors are reflected in the page', async () => {
  let fail = true;
  const { page, location } = setup({
    supported: async () => true,
    passkey: async () => { if (fail) throw Object.assign(new Error(), { name: 'NotAllowedError' }); }
  });
  await page.componentDidMount();
  assert.equal(page.state.passkeysAvailable, true);
  await page.signInWithPasskey();
  assert.equal(page.state.error, 'Cancelled, or your device did not confirm it.');
  assert.equal(location.href, '/login.html');
  fail = false;
  await page.signInWithPasskey();
  assert.equal(page.state.error, '');
  assert.equal(location.href, '/');
});

test('show-password control updates the login form', () => {
  const { page } = setup();
  const form = page.render()[1].children.find((child) => typeof child.type === 'function');
  assert.equal(form.props.showPassword, false);
  form.props.onShowPassword({ currentTarget: { checked: true } });
  const updatedForm = page.render()[1].children.find((child) => typeof child.type === 'function');
  assert.equal(updatedForm.props.showPassword, true);
});

test('welcome section contains the greeting without the decorative mark', () => {
  const { page } = setup();
  const welcome = page.render()[1].children.find((child) => child.props?.class === 'welcome');
  assert.equal(welcome.children.some((child) => child.props?.class === 'welcome-mark-wrap'), false);
  assert.equal(welcome.children.find((child) => child.type === 'h1').children[0], 'Welcome back');
});

test('successful password and passkey sign-ins use the supplied navigation callback', async () => {
  let navigations = 0;
  const { page, location } = setup({ onSuccess: () => { navigations++; } });
  await page.submit({ currentTarget: { email: 'test@example.test', password: 'synthetic' }, preventDefault() {} });
  await page.signInWithPasskey();
  assert.equal(navigations, 2);
  assert.equal(location.href, '/login.html');
});

test('only one sign-in runs and completion after unmount does not navigate', async () => {
  let release, requests = 0, passkeyRequests = 0, navigations = 0;
  const { page } = setup({
    api: () => { requests++; return new Promise((resolve) => { release = resolve; }); },
    passkey: async () => { passkeyRequests++; },
    onSuccess: () => { navigations++; }
  });
  const event = { currentTarget: { email: 'test@example.test', password: 'synthetic' }, preventDefault() {} };
  const pending = page.submit(event);
  await page.submit(event);
  await page.signInWithPasskey();
  assert.equal(requests, 1);
  assert.equal(passkeyRequests, 0);
  assert.equal(page.state.busy, true);
  page.componentWillUnmount();
  release();
  await pending;
  assert.equal(navigations, 0);
});
