import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { handleApi } from '../cloudflare/api.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../cloudflare/schema.sql', import.meta.url), 'utf8'));
after(() => db.close());
const revokedSessions = [];
let revokeStatus = 204;
const env = {
  SHARED_READINGS_SOURCE_ID: '1',
  numbers: { prepare(query) {
    return { bind(...args) {
      const statement = db.prepare(query);
      return {
        async first() { return statement.get(...args) ?? null; },
        async all() { return { results: statement.all(...args) }; },
        async run() { return { meta: { changes: Number(statement.run(...args).changes) } }; }
      };
    } };
  } },
  READINGS: {
    idFromName(name) { return name; },
    get(id) { return { async fetch(request) {
      const hash = request.headers.get('x-mt-session-hash');
      revokedSessions.push({
        id,
        hash,
        expiresAt: request.headers.get('x-mt-session-expires'),
        sessionExists: Boolean(db.prepare('SELECT 1 FROM sessions WHERE id_hash=?').get(hash))
      });
      return new Response(null, { status: revokeStatus });
    } }; }
  }
};

async function call(path, { method = 'GET', data, cookie, csrf, origin, accessIdentity } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  if (origin) headers.Origin = origin;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  return handleApi(new Request('https://example.test/api' + path, {
    method, headers, ...(data !== undefined ? { body: JSON.stringify(data) } : {})
  }), env, accessIdentity);
}

function addUser(email, role = 'member') {
  return db.prepare('INSERT INTO users (email,display_name,role) VALUES (?,?,?)')
    .run(email, email.split('@')[0], role).lastInsertRowid;
}

async function accessSession(email, cookie) {
  const response = await call('/me', { accessIdentity: { email }, cookie });
  assert.equal(response.status, 200);
  const profile = await response.json();
  return {
    cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie,
    csrf: profile.csrf,
    profile
  };
}

test('Cloudflare Access is required and old password/passkey endpoints are unavailable', async () => {
  addUser('admin@example.test', 'admin');
  const admin = await accessSession('admin@example.test');
  assert.equal(admin.profile.email, 'admin@example.test');
  assert.equal(admin.profile.authProvider, 'cloudflare-access');
  assert.equal(admin.profile.sharedReadings, '1');
  assert.equal((await call('/me', { cookie: admin.cookie })).status, 401);
  assert.equal((await call('/login', {
    method: 'POST', data: { email: 'admin@example.test', password: 'legacy-password' },
    accessIdentity: { email: 'admin@example.test' }
  })).status, 401);
  assert.equal((await call('/passkey/login/options', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf, accessIdentity: { email: 'admin@example.test' }
  })).status, 404);
  assert.equal((await call('/passkey/register/options', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf, accessIdentity: { email: 'admin@example.test' }
  })).status, 404);
  assert.equal((await call('/me', { accessIdentity: { email: 'missing@example.test' } })).status, 403);
  assert.equal(db.prepare('PRAGMA table_info(users)').all().some((column) => column.name === 'password_hash'), false);
});

test('Access email authorizes account administration, CSRF, and session revocation', async () => {
  const adminId = addUser('owner@example.test', 'admin');
  const admin = await accessSession('owner@example.test');
  const extraAdmin = await call('/admin/users', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
    accessIdentity: { email: 'owner@example.test' },
    data: { email: 'other-admin@example.test', name: 'Other Admin', role: 'admin' }
  });
  assert.equal(extraAdmin.status, 201);

  const memberData = { email: 'member@example.test', name: 'Member', role: 'member' };
  assert.equal((await call('/admin/users', {
    method: 'POST', cookie: admin.cookie, accessIdentity: { email: 'owner@example.test' }, data: memberData
  })).status, 403);
  assert.equal((await call('/admin/users', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf, origin: 'https://other.test',
    accessIdentity: { email: 'owner@example.test' }, data: memberData
  })).status, 403);
  assert.equal((await call('/admin/users', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
    accessIdentity: { email: 'owner@example.test' }, data: { ...memberData, password: 'legacy-password' }
  })).status, 400);
  assert.equal((await call('/admin/users', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
    accessIdentity: { email: 'owner@example.test' }, data: memberData
  })).status, 201);
  assert.equal((await call('/admin/users', {
    method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
    accessIdentity: { email: 'owner@example.test' }, data: memberData
  })).status, 409);

  const memberId = db.prepare('SELECT id FROM users WHERE email=?').get(memberData.email).id;
  const member = await accessSession(memberData.email);
  assert.equal((await call('/admin/users', {
    cookie: member.cookie, accessIdentity: { email: memberData.email }
  })).status, 403);
  assert.equal((await call('/admin/users', {
    cookie: member.cookie, accessIdentity: { email: 'owner@example.test' }
  })).status, 401);
  assert.equal((await call(`/admin/users/${adminId}`, {
    method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf, accessIdentity: { email: 'owner@example.test' }
  })).status, 409);
  assert.match((await (await call('/admin/users/1', {
    method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf, accessIdentity: { email: 'owner@example.test' }
  })).json()).error, /source account/);

  const deleted = await call(`/admin/users/${memberId}`, {
    method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf, accessIdentity: { email: 'owner@example.test' }
  });
  assert.equal(deleted.status, 200);
  assert.ok(revokedSessions.some((entry) => entry.id === 'user:1' &&
    entry.hash === createHash('sha256').update(member.cookie.slice('mt_sid='.length)).digest('hex')));
  assert.equal((await call('/me', { cookie: member.cookie, accessIdentity: { email: memberData.email } })).status, 403);

  const otherAdmin = await accessSession('other-admin@example.test');
  assert.equal((await call(`/admin/users/${adminId}`, {
    method: 'DELETE', cookie: otherAdmin.cookie, csrf: otherAdmin.csrf,
    accessIdentity: { email: 'other-admin@example.test' }
  })).status, 200);
  const otherAdminId = db.prepare('SELECT id FROM users WHERE email=?').get('other-admin@example.test').id;
  assert.equal((await call(`/admin/users/${otherAdminId}`, {
    method: 'DELETE', cookie: otherAdmin.cookie, csrf: otherAdmin.csrf,
    accessIdentity: { email: 'other-admin@example.test' }
  })).status, 409);
});

test('logout revokes synchronization before deleting the Access-bound app session', async () => {
  addUser('logout@example.test', 'admin');
  const account = await accessSession('logout@example.test');
  revokeStatus = 503;
  try {
    await assert.rejects(call('/logout', {
      method: 'POST', cookie: account.cookie, csrf: account.csrf,
      accessIdentity: { email: 'logout@example.test' }
    }), /Unable to revoke synchronization session/);
    const tokenHash = createHash('sha256').update(account.cookie.slice('mt_sid='.length)).digest('hex');
    assert.ok(db.prepare('SELECT 1 FROM sessions WHERE id_hash=?').get(tokenHash));
  } finally {
    revokeStatus = 204;
  }

  const response = await call('/logout', {
    method: 'POST', cookie: account.cookie, csrf: account.csrf,
    accessIdentity: { email: 'logout@example.test' }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).accessLogout, true);
  assert.equal(response.headers.get('set-cookie').includes('Max-Age=0'), true);
  const tokenHash = createHash('sha256').update(account.cookie.slice('mt_sid='.length)).digest('hex');
  assert.equal(db.prepare('SELECT 1 FROM sessions WHERE id_hash=?').get(tokenHash), undefined);
});

test('Access migration preserves account roles and sessions while dropping legacy credentials', () => {
  const previous = new DatabaseSync(':memory:');
  try {
    previous.exec(`CREATE TABLE users (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE login_attempts (id INTEGER PRIMARY KEY);
    CREATE TABLE passkeys (id TEXT PRIMARY KEY);
    CREATE TABLE challenges (id TEXT PRIMARY KEY);
    INSERT INTO users VALUES (1, 'existing@example.test', 'Existing', 'hash', 'admin', 1);
    INSERT INTO sessions VALUES ('session', 1, 'csrf', 9999999999999);`);
    previous.exec(readFileSync(new URL('../cloudflare/migrations/002_access_only_auth.sql', import.meta.url), 'utf8'));
    assert.equal(previous.prepare('SELECT email,role FROM users WHERE id=1').get().email, 'existing@example.test');
    assert.equal(previous.prepare('SELECT role FROM users WHERE id=1').get().role, 'admin');
    assert.equal(previous.prepare('SELECT user_id FROM sessions WHERE id_hash=?').get('session').user_id, 1);
    assert.equal(previous.prepare('PRAGMA table_info(users)').all().some((column) => column.name === 'password_hash'), false);
    assert.equal(previous.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('login_attempts','passkeys','challenges')").get().n, 0);
    previous.prepare('INSERT INTO users (email,display_name,role,created_at) VALUES (?,?,?,?)')
      .run('new@example.test', 'New', 'member', Date.now());
  } finally {
    previous.close();
  }
});
