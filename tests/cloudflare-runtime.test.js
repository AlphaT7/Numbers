import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createMergeableStore } from 'tinybase';
import { createWsSynchronizer } from 'tinybase/synchronizers/synchronizer-ws-client';
import WebSocket from 'ws';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

async function unusedPort() {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

test('local Worker requires Access for APIs and rejects the retired sign-in routes', { timeout: 90000 }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'meridian-cf-auth-test-'));
  let child;
  let output = '';
  try {
    const config = JSON.parse(await readFile(join(root, 'cloudflare', 'wrangler.jsonc'), 'utf8'));
    delete config.$schema;
    config.main = join(root, 'cloudflare', config.main);
    config.assets.directory = join(root, 'public');
    config.d1_databases = [{ binding: 'numbers', database_name: 'synthetic', database_id: '00000000-0000-0000-0000-000000000001' }];
    config.vars = { SHARED_READINGS_SOURCE_ID: '1', CF_ACCESS_TEST_EMAIL: 'admin@example.test' };
    const configPath = join(temporary, 'wrangler.json');
    const state = join(temporary, 'state');
    await writeFile(configPath, JSON.stringify(config));
    const execute = (...args) => {
      const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'synthetic', '--local',
        '--config', configPath, '--persist-to', state, ...args], { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    };
    execute('--file', join(root, 'cloudflare', 'schema.sql'));
    execute('--command', `INSERT INTO users (email,display_name,role,created_at)
      VALUES ('admin@example.test','Admin','admin',1)`);
    const port = await unusedPort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [wrangler, 'dev', '--config', configPath, '--persist-to', state,
      '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`Worker exited: ${output}`);
      try {
        const health = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) });
        if (health.ok) { ready = true; break; }
      } catch {
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    assert.ok(ready, `Worker did not start: ${output}`);

    assert.equal((await fetch(base + '/')).status, 200);
    for (const path of ['/login', '/login.html']) {
      assert.equal(new URL((await fetch(base + path, { redirect: 'manual' })).headers.get('location')).pathname, '/');
    }
    const profileResponse = await fetch(base + '/api/me');
    assert.equal(profileResponse.status, 200);
    const profile = await profileResponse.json();
    assert.equal(profile.authProvider, 'cloudflare-access');
    const cookie = profileResponse.headers.get('set-cookie').split(';')[0];
    const headers = { cookie, 'x-csrf-token': profile.csrf, 'content-type': 'application/json' };
    const sockets = [], synchronizers = [];
    const connect = async (store) => {
      const ws = new WebSocket(base.replace('http:', 'ws:') + '/sync/shared', {
        headers: { Cookie: cookie, Origin: base }
      });
      sockets.push(ws);
      const sync = await Promise.race([
        createWsSynchronizer(store, ws),
        new Promise((_, reject) => {
          ws.once('error', reject);
          ws.once('close', () => reject(new Error('WebSocket closed before sync started')));
          setTimeout(() => reject(new Error('WebSocket sync timed out')), 10000).unref();
        })
      ]);
      synchronizers.push(sync);
      await sync.startSync();
      return sync;
    };
    const waitFor = async (predicate) => {
      for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await new Promise((done) => setTimeout(done, 100));
      }
      throw new Error('TinyBase changes did not synchronize');
    };
    try {
      const first = createMergeableStore(), second = createMergeableStore();
      const firstSync = await connect(first);
      await connect(second);
      first.setCell('readings', 'synthetic', 'value', 123);
      await waitFor(() => second.getCell('readings', 'synthetic', 'value') === 123);
      await firstSync.destroy();
      first.setCell('readings', 'synthetic', 'value', 124);
      await connect(first);
      await waitFor(() => second.getCell('readings', 'synthetic', 'value') === 124);
      const third = createMergeableStore();
      await connect(third);
      await waitFor(() => third.getCell('readings', 'synthetic', 'value') === 124);
    } finally {
      for (const sync of synchronizers) await sync.destroy();
      for (const ws of sockets) ws.close();
    }
    for (const [path, body] of [
      ['/api/login', { email: 'admin@example.test', password: 'legacy-password' }],
      ['/api/passkey/login/options', {}],
      ['/api/passkey/register/options', {}]
    ]) {
      const response = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
      assert.equal(response.status, 404, path);
    }
    for (const path of ['/admin.html', '/security.html']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('cache-control'), 'no-store', path);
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
