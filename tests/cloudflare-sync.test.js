import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { syncRequest } from '../cloudflare/sync-route.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const token = 'a'.repeat(43);
const digest = createHash('sha256').update(token).digest('hex');
const url = 'https://app.example/sync/shared';
const identity = (email = 'user@example.test', exp = Math.floor(Date.now() / 1000) + 60) => ({ email, exp });

function environment(session = { user_id: 42, email: 'user@example.test', expires_at: Date.now() + 60_000 }) {
  const calls = [];
  return {
    calls,
    SHARED_READINGS_SOURCE_ID: '1',
    numbers: { prepare(sql) {
      calls.push(['query', sql]);
      return { bind(...args) {
        calls.push(['bind', ...args]);
        return { async first() { return sql.includes('SELECT id FROM users') ? { id: 1 } : session; } };
      } };
    } },
    READINGS: {
      idFromName(name) { calls.push(['object', name]); return name; },
      get(id) { return { async fetch(request) { calls.push(['forward', id, request.url, request.headers]); return new Response('forwarded'); } }; }
    }
  };
}

function request(path = url, headers = {}) {
  return new Request(path, { headers: {
    Upgrade: 'websocket', Origin: 'https://app.example', Cookie: `mt_sid=${token}`, ...headers
  } });
}

test('authenticates, scopes and forwards an authorized websocket', async () => {
  const env = environment();
  const response = await syncRequest(request(), env, identity());
  assert.equal(await response.text(), 'forwarded');
  assert.equal(env.calls.find((call) => call[0] === 'bind')[1], digest);
  assert.equal(env.calls.find((call) => call[0] === 'object')[1], 'user:1');
  const forwardedHeaders = env.calls.find((call) => call[0] === 'forward')[3];
  assert.equal(forwardedHeaders.get('x-mt-session-hash'), digest);
  assert.equal(Number(forwardedHeaders.get('x-mt-session-expires')) > Date.now(), true);
  assert.equal(forwardedHeaders.get('x-mt-user-id'), '42');
});

test('rejects invalid requests without reaching a durable object', async () => {
  for (const [req, session, expected, accessEmail] of [
    [request('https://app.example/sync/0'), { user_id: 42 }, 404, 'user@example.test'],
    [request(url, { Upgrade: 'other' }), { user_id: 42 }, 426, 'user@example.test'],
    [request(url, { Origin: 'https://other.example' }), { user_id: 42 }, 403, 'user@example.test'],
    [request(url, { Origin: '' }), { user_id: 42 }, 403, 'user@example.test'],
    [request(url, { Cookie: '' }), { user_id: 42 }, 401, 'user@example.test'],
    [request(url, { Cookie: `mt_sid=${token}; mt_sid=${token}` }), { user_id: 42 }, 401, 'user@example.test'],
    [request(), null, 401, 'user@example.test'],
    [request('https://app.example/sync/42'), { user_id: 42 }, 404, 'user@example.test'],
    [request(), { user_id: 42 }, 401, null]
  ]) {
    const env = environment(session);
    assert.equal((await syncRequest(req, env, accessEmail ? identity(accessEmail) : null)).status, expected);
    assert.equal(env.calls.some((call) => call[0] === 'object'), false);
  }
});

test('checks expiry against the database on every new connection', async () => {
  const env = environment();
  await syncRequest(request(), env, identity());
  assert.match(env.calls[0][1], /expires_at > \?/);
  assert.ok(Math.abs(Date.now() - env.calls[1][2]) < 1000);
});

test('rejects a session belonging to a different Access identity', async () => {
  const env = environment({ user_id: 42, expires_at: Date.now() + 60_000, email: 'other@example.test' });
  assert.equal((await syncRequest(request(), env, identity())).status, 403);
  assert.equal(env.calls.some((call) => call[0] === 'object'), false);
});

test('limits sync connection lifetime to the Access token expiry', async () => {
  const env = environment();
  const access = identity('user@example.test', Math.floor(Date.now() / 1000) + 10);
  assert.equal((await syncRequest(request(), env, access)).status, 200);
  const headers = env.calls.find((call) => call[0] === 'forward')[3];
  assert.equal(Number(headers.get('x-mt-session-expires')), access.exp * 1000);
  assert.equal((await syncRequest(request(), environment(), identity('user@example.test', 1))).status, 401);
});
