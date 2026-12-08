import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup({ api, role = 'admin', sharedReadings = false, authProvider } = {}) {
  const source = readFileSync(new URL('../public/js/admin-page.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') +
    '\nglobalThis.AdminPage = AdminPage; globalThis.Accounts = Accounts; globalThis.AddPerson = AddPerson;';
  const events = [], errors = [], redirects = [];
  const context = {
    Component: class {
      constructor(props) { this.props = props; }
      setState(update) { Object.assign(this.state, update); }
    },
    h: (type, props, ...children) => ({ type, props, children }),
    Header: () => {},
    api: api ?? (async () => []),
    FormData: class { constructor(form) { return form.entries; } },
    showNavigation: () => () => events.push('remove-navigation'),
    wireSignOut() {},
    confirm: () => true,
    location: { replace: (path) => redirects.push(path) },
    console: { error: (...args) => errors.push(args) }
  };
  runInNewContext(source, context);
  const profile = { id: 1, role, sharedReadings, authProvider };
  const page = new context.AdminPage({ profile, session: {}, onAdminDenied: () => events.push('denied') });
  return { page, context, profile, events, errors, redirects };
}

test('admin controls wait for an authorized account list', async () => {
  let release;
  const { page } = setup({ api: () => new Promise((resolve) => { release = resolve; }) });
  page.componentDidMount();
  assert.equal(page.state.users, null);
  release([{ id: 1, role: 'admin' }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.state.users.length, 1);
  page.componentWillUnmount();
});

test('member and revoked admin access are denied; offline failure is visible', async () => {
  const member = setup({ role: 'member' });
  member.page.componentDidMount();
  assert.deepEqual(member.events, ['denied']);
  const revoked = setup({ api: async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); } });
  await revoked.page.loadUsers();
  assert.deepEqual(revoked.events, ['denied']);
  const offline = setup({ api: async () => { throw Object.assign(new Error('offline'), { offline: true }); } });
  await offline.page.loadUsers();
  assert.equal(offline.page.state.users, null);
  assert.match(offline.page.state.usersError, /Connect to the internet/);
});

test('create and remove refresh accounts and report failures', async () => {
  const requests = [];
  const { page } = setup({ api: async (path, options) => {
    requests.push({ path, options });
    if (path.endsWith('/2')) throw new Error('Cannot remove');
    return [];
  } });
  let reset = false;
  const form = { entries: [['email', 'member@example.test'], ['password', 'synthetic-password']], reset() { reset = true; } };
  await page.addUser({ preventDefault() {}, currentTarget: form });
  assert.equal(requests[0].options.body.email, 'member@example.test');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(reset, true);
  assert.equal(requests[1].path, '/admin/users');
  await page.removeUser({ id: 2, name: 'Member', email: 'member@example.test' });
  assert.equal(page.state.usersError, 'Cannot remove');
});

test('Cloudflare Access account creation does not request or submit a password', async () => {
  const requests = [];
  const { page, context, profile } = setup({
    authProvider: 'cloudflare-access',
    api: async (path, options) => { requests.push({ path, options }); return []; }
  });
  const panel = context.AddPerson({ busy: false, cloudflareAccess: true, onSubmit() {} });
  const form = panel.children[1];
  assert.equal(form.children.some((field) => field?.children?.some((child) => child?.props?.name === 'password')), false);
  assert.match(panel.children[2].children[0], /Cloudflare Access/);

  await page.addUser({
    preventDefault() {},
    currentTarget: {
      entries: [['email', 'member@example.test'], ['name', 'Member'], ['role', 'member']],
      reset() {}
    }
  });
  assert.deepEqual(Object.keys(requests[0].options.body), ['email', 'name', 'role']);
  assert.equal(profile.authProvider, 'cloudflare-access');
});

test('protected account removal controls are disabled', () => {
  const { context, profile } = setup({ sharedReadings: '2' });
  const users = [
    { id: 1, name: 'Self', role: 'admin' },
    { id: 2, name: 'Source', role: 'member' },
    { id: 3, name: 'Member', role: 'member' }
  ];
  const section = context.Accounts({ users, profile, busy: false, onRemove() {} });
  const rows = section.children[2].children[0].children[0];
  const buttons = rows.map((row) => row.children[3].children[0]);
  assert.equal(buttons[0].props.disabled, true);
  assert.equal(buttons[1].props.disabled, true);
  assert.equal(buttons[2].props.disabled, false);
  assert.match(buttons[1].props.title, /source account/);
});

test('late user responses do not update a page after navigation', async () => {
  let release;
  const { page, events } = setup({ api: () => new Promise((resolve) => { release = resolve; }) });
  page.componentDidMount();
  page.componentWillUnmount();
  release([{ id: 1 }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(page.state.users, null);
  assert.deepEqual(events, ['remove-navigation']);
});
