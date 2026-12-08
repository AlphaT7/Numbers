import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { runInNewContext } from 'node:vm';
import WebSocket from 'ws';
import { createMergeableStore } from 'tinybase';
import { createWsSynchronizer } from 'tinybase/synchronizers/synchronizer-ws-client';
import { hashPassword } from '../server/crypto.js';
import { addReading } from '../public/js/data.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

async function unusedPort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

test('local Worker serves the app and authenticated APIs together', { timeout: 90000 }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'meridian-cf-test-'));
  const clients = [];
  let child;
  let output = '';
  try {
    const config = JSON.parse(await readFile(join(root, 'cloudflare', 'wrangler.jsonc'), 'utf8'));
    delete config.$schema;
    const main = join(root, 'cloudflare', config.main);
    config.main = join(root, 'tests', 'fixtures', 'legacy-readings-worker.js');
    config.assets.directory = resolve(root, 'cloudflare', config.assets.directory);
    config.d1_databases = [{ binding: 'DB', database_name: 'synthetic', database_id: '00000000-0000-0000-0000-000000000001' }];
    config.vars = { SHARED_READINGS_SOURCE_ID: '1' };
    const configPath = join(temporary, 'wrangler.json');
    const state = join(temporary, 'state');
    await writeFile(configPath, JSON.stringify(config));
    const execute = (...args) => {
      const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--local',
        '--config', configPath, '--persist-to', state, ...args], { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    };
    execute('--file', join(root, 'cloudflare', 'schema.sql'));
    const hash = await hashPassword('synthetic-password-123');
    execute('--command', `INSERT INTO users (email,display_name,password_hash,role,created_at)
      VALUES ('admin@example.test','Admin','${hash}','admin',1)`);
    const port = await unusedPort();
    const base = `http://127.0.0.1:${port}`;
    async function startWorker() {
      child = spawn(process.execPath, [wrangler, 'dev', '--config', configPath, '--persist-to', state,
        '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (data) => { output += data; });
      child.stderr.on('data', (data) => { output += data; });
      for (let i = 0; i < 100; i++) {
        if (child.exitCode !== null) throw new Error(`Worker exited: ${output}`);
        try {
          if ((await fetch(base + '/health', { signal: AbortSignal.timeout(1000) })).ok) return;
        } catch {
          await new Promise((done) => setTimeout(done, 100));
        }
      }
      assert.fail(`Worker did not start: ${output}`);
    }
    await startWorker();
    const legacyWs = new WebSocket(base.replace('http:', 'ws:') + '/sync/1');
    const legacyStore = createMergeableStore();
    const legacySync = await createWsSynchronizer(legacyStore, legacyWs);
    await legacySync.startSync();
    legacyStore.setRow('readings', 'legacy', { value: 111, measuredAt: '2026-01-01T00:00:00.000Z' });
    const observerWs = new WebSocket(base.replace('http:', 'ws:') + '/sync/1');
    const observerStore = createMergeableStore();
    const observerSync = await createWsSynchronizer(observerStore, observerWs);
    await observerSync.startSync();
    for (let i = 0; i < 100 && observerStore.getRow('readings', 'legacy').value !== 111; i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(observerStore.getRow('readings', 'legacy').value, 111);
    await legacySync.destroy();
    legacyWs.close();
    await observerSync.destroy();
    observerWs.close();
    const legacyExited = new Promise((done) => child.once('exit', done));
    child.kill('SIGKILL');
    await legacyExited;
    config.main = main;
    await writeFile(configPath, JSON.stringify(config));
    await startWorker();
    for (const path of ['/', '/index.html', '/index.html?gate=1', '/login.html', '/reports.html',
      '/css/dashboard.css?gate=1',
      '/sw.js', '/manifest.webmanifest', '/favicon.svg', '/js/navigation.js', '/js/login-preact.js',
      '/js/login-page.js', '/js/login-spa.js', '/js/dashboard-gate.js', '/js/dashboard.js?gate=1',
      '/js/login-reports-spa.js', '/js/protected-spa.js', '/js/protected-app.js',
      '/js/login-settings-spa.js', '/js/protected-settings-spa.js', '/js/protected-app.js?settings=1',
      '/js/settings-routes.js', '/js/settings-page.js', '/js/install-state.js', '/js/report-page.js?settings=1',
      '/js/admin-routes.js', '/js/admin-page.js', '/js/login-admin-spa.js', '/js/protected-admin-spa.js', '/js/protected-app.js?admin=1',
      '/js/dashboard-page.js', '/js/dashboard-chart.js', '/js/report-page.js?dashboard=1',
      '/js/login-admin-spa.js?dashboard=1', '/js/protected-admin-spa.js?dashboard=1', '/js/protected-app.js?dashboard=1',
      '/js/spa-routes.js', '/js/report-page.js', '/js/dashboard.js?spa=reports', '/js/navigation.js?spa=reports', '/js/data.js?spa=reports', '/js/readings-storage.js', '/js/signout.js?spa=reports',
      '/js/vendor/preact.mjs', '/js/vendor/preact-router.mjs']) {
      const response = await fetch(base + path, { redirect: 'manual' });
      assert.equal(response.status, 200, path);
      if (path.endsWith('.mjs')) assert.match(response.headers.get('content-type'), /javascript/);
    }
    const securityRedirect = await fetch(base + '/security.html?tab=test', { redirect: 'manual' });
    assert.equal(securityRedirect.status, 302);
    assert.equal(new URL(securityRedirect.headers.get('location')).pathname, '/login.html');
    const adminRedirect = await fetch(base + '/admin.html?tab=test', { redirect: 'manual' });
    assert.equal(adminRedirect.status, 302, await adminRedirect.clone().text());
    assert.equal(new URL(adminRedirect.headers.get('location')).pathname, '/login.html');
    const redirect = await fetch(base + '/dashboard.html?tab=test', { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), '/?tab=test');
    for (const page of ['login', 'admin', 'reports', 'security']) {
      const legacy = await fetch(`${base}/${page}?source=test`, { redirect: 'manual' });
      assert.equal(legacy.status, 302, page);
      assert.equal(legacy.headers.get('location'), `/${page}.html?source=test`, page);
      const followed = await fetch(`${base}/${page}?source=test`);
      assert.equal(followed.status, 200, page);
      assert.equal(new URL(followed.url).pathname, ['security', 'admin'].includes(page) ? '/login.html' : `/${page}.html`, page);
      assert.equal(new URL(followed.url).search, ['security', 'admin'].includes(page) ? '' : '?source=test', page);
    }
    assert.equal((await fetch(base + '/missing-file.js')).status, 404);
    assert.equal((await fetch(base + '/api/me')).status, 401);
    for (const email of ['admin@example.test', 'missing@example.test']) {
      const badLogin = await fetch(base + '/api/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'wrong-password' })
      });

      assert.equal(badLogin.status, 401);
    }
    const login = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'synthetic-password-123' })
    });
    assert.equal(login.status, 200, await login.clone().text());
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const securityPage = await fetch(base + '/security.html', { headers: { cookie }, redirect: 'manual' });
    assert.equal(securityPage.status, 200);
    assert.equal(securityPage.headers.get('cache-control'), 'no-store');
    const me = await fetch(base + '/api/me', { headers: { cookie } });
    const account = await me.json();
    assert.equal(account.role, 'admin');
    assert.equal(account.sharedReadings, '1');
    const adminPage = await fetch(base + '/admin.html', { headers: { cookie }, redirect: 'manual' });
    assert.equal(adminPage.status, 200);
    assert.equal(adminPage.headers.get('cache-control'), 'no-store');
    const registration = async (password) => fetch(base + '/api/passkey/register/options', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': account.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ password })
    });
    assert.equal((await registration('incorrect')).status, 401);
    const registrationOptions = await registration('synthetic-password-123');
    assert.equal(registrationOptions.status, 200, await registrationOptions.clone().text());
    assert.ok((await registrationOptions.json()).challengeId);
    const create = await fetch(base + '/api/admin/users', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': account.csrf, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'member@example.test', name: 'Member', password: 'synthetic-password-123' })
    });
    assert.equal(create.status, 201, await create.clone().text());
    const member = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'member@example.test', password: 'synthetic-password-123' })
    });
    assert.equal(member.status, 200, await member.clone().text());
    const memberCookie = member.headers.get('set-cookie').split(';')[0];
    const memberPage = await fetch(base + '/admin.html', { headers: { cookie: memberCookie }, redirect: 'manual' });
    assert.equal(memberPage.status, 302);
    assert.equal(new URL(memberPage.headers.get('location')).pathname, '/');
    const secondLogin = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.test', password: 'synthetic-password-123' })
    });
    assert.equal(secondLogin.status, 200);
    const secondCookie = secondLogin.headers.get('set-cookie').split(';')[0];
    for (const sessionCookie of [cookie, secondCookie, memberCookie]) {
      const ws = new WebSocket(base.replace('http:', 'ws:') + '/sync/shared', {
        headers: { Origin: base, Cookie: sessionCookie }
      });
      const store = createMergeableStore();
      const sync = await createWsSynchronizer(store, ws);
      clients.push({ ws, store, sync });
      await sync.startSync();
    }
    for (let i = 0; i < 100 && clients[2].store.getRow('readings', 'legacy').value !== 111; i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(clients[2].store.getRow('readings', 'legacy').value, 111);
    const memberProfile = await (await fetch(base + '/api/me', { headers: { cookie: memberCookie } })).json();
    const notifications = [];
    const notificationContext = {
      Notification: { permission: 'granted' }, indexedDB: {},
      localStorage: { getItem: () => JSON.stringify({ id: memberProfile.id }) },
      navigator: { serviceWorker: { getRegistration: async () => ({ showNotification: async (_title, options) => notifications.push(options.body) }) } },
      claim: async () => true, preference: async () => true, console
    };
    const notificationSource = (await readFile(join(root, 'public', 'js', 'notifications.js'), 'utf8'))
      .replace(/^export /gm, '') +
      '\nclaimReading = globalThis.claim; notificationPreference = globalThis.preference; globalThis.start = startReadingNotifications;';
    runInNewContext(notificationSource, notificationContext);
    const watchNotifications = notificationContext.start(clients[2].store, memberProfile.id);
    watchNotifications.start();
    const sameAccountNotifications = [];
    const sameAccountContext = {
      ...notificationContext,
      localStorage: { getItem: () => JSON.stringify({ id: account.id }) },
      navigator: { serviceWorker: { getRegistration: async () => ({ showNotification: async (_title, options) => sameAccountNotifications.push(options.body) }) } }
    };
    runInNewContext(notificationSource, sameAccountContext);
    const watchSameAccount = sameAccountContext.start(clients[1].store, account.id);
    watchSameAccount.start();
    addReading(clients[0].store, { value: 124, measuredAt: '2026-01-02T03:04:00.000Z', createdBy: account.id });
    for (let i = 0; i < 100 && (!notifications.length || !sameAccountNotifications.length); i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(notifications.length, 1);
    assert.match(notifications[0], /^124 mg\/dL · /);
    assert.equal(sameAccountNotifications.length, 1);
    assert.match(sameAccountNotifications[0], /^124 mg\/dL · /);
    watchNotifications.stop();
    watchSameAccount.stop();
    clients[0].store.setRow('readings', 'synthetic', { value: 123, measuredAt: new Date().toISOString(), notes: 'Synthetic note\nSecond line' });
    for (let i = 0; i < 100 && clients[1].store.getCell('readings', 'synthetic', 'notes') !== 'Synthetic note\nSecond line'; i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(clients[1].store.getRow('readings', 'synthetic').value, 123);
    assert.equal(clients[1].store.getCell('readings', 'synthetic', 'notes'), 'Synthetic note\nSecond line');
    clients[0].store.setCell('readings', 'synthetic', 'value', 145);
    clients[0].store.setCell('readings', 'synthetic', 'notes', 'Updated note');
    for (let i = 0; i < 100 && (clients[1].store.getRow('readings', 'synthetic').value !== 145 ||
      clients[1].store.getCell('readings', 'synthetic', 'notes') !== 'Updated note'); i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(clients[1].store.getRow('readings', 'synthetic').value, 145);
    assert.equal(clients[1].store.getCell('readings', 'synthetic', 'notes'), 'Updated note');
    clients[0].store.delCell('readings', 'synthetic', 'notes');
    for (let i = 0; i < 100 && clients[1].store.hasCell('readings', 'synthetic', 'notes'); i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(clients[1].store.hasCell('readings', 'synthetic', 'notes'), false);
    clients[0].store.delRow('readings', 'synthetic');
    for (let i = 0; i < 100 && clients[1].store.hasRow('readings', 'synthetic'); i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(clients[1].store.hasRow('readings', 'synthetic'), false);
    const closed = new Promise((done) => clients[0].ws.once('close', done));
    const logout = await fetch(base + '/api/logout', {
      method: 'POST', headers: { cookie, 'x-csrf-token': account.csrf }
    });
    assert.equal(logout.status, 200, await logout.clone().text());
    let timeout;
    try {
      await Promise.race([closed, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Revoked WebSocket did not close')), 5000);
      })]);
    } finally {
      clearTimeout(timeout);
    }
    assert.equal(clients[1].ws.readyState, WebSocket.OPEN);
    assert.equal((await fetch(base + '/api/me', { headers: { cookie } })).status, 401);
    assert.equal((await fetch(base + '/api/me', { headers: { cookie: secondCookie } })).status, 200);
    clients[1].store.setRow('readings', 'after-revocation', { value: 130, measuredAt: new Date().toISOString() });
    for (let i = 0; i < 100 && clients[2].store.getRow('readings', 'after-revocation').value !== 130; i++) {
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(clients[2].store.getRow('readings', 'after-revocation').value, 130);
    const memberClosed = new Promise((done) => clients[2].ws.once('close', done));
    const secondMe = await (await fetch(base + '/api/me', { headers: { cookie: secondCookie } })).json();
    const memberMe = await (await fetch(base + '/api/me', { headers: { cookie: memberCookie } })).json();
    const removeMember = await fetch(base + `/api/admin/users/${memberMe.id}`, {
      method: 'DELETE', headers: { cookie: secondCookie, 'x-csrf-token': secondMe.csrf }
    });
    assert.equal(removeMember.status, 200, await removeMember.clone().text());
    let memberTimeout;
    try {
      await Promise.race([memberClosed, new Promise((_, reject) => {
        memberTimeout = setTimeout(() => reject(new Error('Removed member WebSocket did not close')), 5000);
      })]);
    } finally {
      clearTimeout(memberTimeout);
    }
    assert.equal(clients[1].ws.readyState, WebSocket.OPEN);
  } finally {
    for (const client of clients) {
      await client.sync.destroy();
      client.ws.close();
    }
    if (child && child.exitCode === null) {
      const exited = new Promise((done) => child.once('exit', done));
      child.kill('SIGKILL');
      await exited;
    }
    await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});

test('default Cloudflare HTML routing does not loop on page URLs', { timeout: 90000 }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'meridian-cf-assets-test-'));
  let child;
  let output = '';
  try {
    const configPath = join(temporary, 'wrangler.json');
    await writeFile(configPath, JSON.stringify({
      name: 'meridian-assets-test',
      compatibility_date: '2026-08-04',
      assets: { directory: join(root, 'public') }
    }));
    const port = await unusedPort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [wrangler, 'dev', '--config', configPath,
      '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0'],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`Assets server exited: ${output}`);
      try {
        await fetch(base + '/', { signal: AbortSignal.timeout(1000) });
        ready = true;
        break;
      } catch {
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    assert.ok(ready, `Assets server did not start: ${output}`);
    for (const page of ['login', 'admin', 'reports', 'security']) {
      const response = await fetch(`${base}/${page}.html?source=test`);
      assert.equal(response.status, 200, page);
      assert.equal(new URL(response.url).pathname, `/${page}`, page);
      assert.equal(new URL(response.url).search, '?source=test', page);
      assert.match(response.headers.get('content-type'), /text\/html/, page);
      assert.equal((await fetch(`${base}/${page}`)).status, 200, page);
    }
  } finally {
    if (child && child.exitCode === null) {
      const exited = new Promise((done) => child.once('exit', done));
      child.kill('SIGKILL');
      await exited;
    }
    await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
