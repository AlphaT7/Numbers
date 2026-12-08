import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { handleApi } from '../cloudflare/api.js';
import { hashPassword, verifyPassword } from '../server/crypto.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../cloudflare/schema.sql', import.meta.url), 'utf8'));
after(() => db.close());
const revokedSessions = [];
const passwordOperations = [];
let revokeStatus = 204;
const env = {
  SHARED_READINGS_SOURCE_ID: '1',
  PASSWORD_CRYPTO: {
    idFromName: (name) => name,
    get: (name) => ({
      async hash(password) {
        passwordOperations.push({ name, operation: 'hash' });
        return hashPassword(password);
      },
      async verify(password, hash) {
        passwordOperations.push({ name, operation: 'verify' });
        return verifyPassword(password, hash);
      }
    })
  },
  DB: { prepare(query) {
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
async function login(email, password) {
  const res = await call('/login', { method: 'POST', data: { email, password } });
  assert.equal(res.status, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const me = await (await call('/me', { cookie })).json();
  return { cookie, csrf: me.csrf, me };
}
const encode = (value) => Buffer.from(value).toString('base64url');
function authData(flags, counter = 0, credentialId) {
  const header = Buffer.alloc(37);
  createHash('sha256').update('example.test').digest().copy(header);
  header[32] = flags;
  header.writeUInt32BE(counter, 33);
  if (!credentialId) return header;
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credentialId.length);
  return Buffer.concat([header, Buffer.alloc(16), length, credentialId]);
}

test('Cloudflare Access maps authenticated emails to existing app accounts', async () => {
  db.prepare('INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,?)')
    .run('access-user@example.test', 'Access User', 'unused', 'admin');
  const identity = { email: 'ACCESS-USER@example.test' };
  const response = await call('/me', { accessIdentity: identity });
  assert.equal(response.status, 200);
  const user = await response.json();
  assert.equal(user.email, 'access-user@example.test');
  assert.equal(user.role, 'admin');
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);

  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/admin/users', { cookie, accessIdentity: identity })).status, 200);
  assert.equal((await call('/admin/users', {
    cookie, accessIdentity: { email: 'other@example.test' }
  })).status, 401);
  assert.equal((await call('/me', { accessIdentity: { email: 'unknown@example.test' } })).status, 403);
  assert.equal((await call('/login', {
    method: 'POST', data: { email: identity.email, password: 'anything' }, accessIdentity: identity
  })).status, 403);
  const loggedOut = await call('/logout', {
    method: 'POST', cookie, csrf: user.csrf, accessIdentity: identity
  });
  assert.equal((await loggedOut.json()).accessLogout, true);
});

test('prototype migration preserves accounts and supports explicit creation timestamps', () => {
  const previous = new DatabaseSync(':memory:');
  try {
    previous.exec(`CREATE TABLE users (
      id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
    INSERT INTO users VALUES (1, 'existing@example.test', 'Existing', 'hash', 'admin', 1);
    INSERT INTO sessions VALUES ('session', 1, 'csrf', 9999999999999);`);
    const migration = readFileSync(new URL('../cloudflare/migrations/001_application_apis.sql', import.meta.url), 'utf8');
    previous.exec(migration);
    previous.exec(migration);
    assert.equal(previous.prepare('SELECT email FROM users WHERE id=1').get().email, 'existing@example.test');
    assert.equal(previous.prepare('SELECT user_id FROM sessions WHERE id_hash=?').get('session').user_id, 1);
    previous.prepare('INSERT INTO users (email,display_name,password_hash,role,created_at) VALUES (?,?,?,?,?)')
      .run('new@example.test', 'New', 'hash', 'member', Date.now());
    assert.equal(previous.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('login_attempts','passkeys','challenges')").get().n, 3);
  } finally {
    previous.close();
  }
});

test('D1 APIs implement login, admin authorization, CSRF, passkeys and logout', async () => {
  const password = 'test-password-123';
  const hash = await hashPassword(password);
  db.prepare("INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,'admin')").run('admin@example.test', 'Admin', hash);
  assert.equal((await call('/me')).status, 401);
  assert.equal((await call('/login', { method: 'POST', data: { email: 'admin@example.test', password: 'bad' } })).status, 401);
  assert.equal((await call('/login', { method: 'POST', data: { email: 'missing@example.test', password: 'bad' } })).status, 401);
  const admin = await login('admin@example.test', password);
  assert.equal(admin.me.role, 'admin');
  assert.equal((await call('/admin/users', { method: 'POST', cookie: admin.cookie, data: {} })).status, 403);
  assert.equal((await call('/admin/users', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, origin: 'https://other.test', data: {} })).status, 403);
  const memberData = { email: 'member@example.test', name: 'Member', password, role: 'member' };
  assert.equal((await call('/admin/users', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: memberData })).status, 201);
  assert.ok(passwordOperations.some((op) => op.name === 'missing@example.test' && op.operation === 'verify'));
  assert.ok(passwordOperations.some((op) => op.name === memberData.email && op.operation === 'hash'));
  assert.equal((await call('/admin/users', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: memberData })).status, 409);
  const member = await login(memberData.email, password);
  assert.equal((await call('/admin/users', { cookie: member.cookie })).status, 403);
  assert.equal((await call(`/admin/users/${member.me.id}`, {
    method: 'DELETE', cookie: member.cookie, csrf: member.csrf
  })).status, 403);
  const selfDelete = await call(`/admin/users/${admin.me.id}`, {
    method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf
  });
  assert.equal(selfDelete.status, 409);
  assert.equal((await selfDelete.json()).error, 'You cannot remove your own account.');
  assert.equal((await (await call('/admin/users', { cookie: admin.cookie })).json()).length, 3);

  assert.equal((await call('/passkey/register/options', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: {} })).status, 400);
  assert.equal((await call('/passkey/register/options', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: { password: 'wrong' } })).status, 401);
  const options = await (await call('/passkey/register/options', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: { password } })).json();
  const credential = Buffer.from('synthetic-credential');
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const registration = {
    challengeId: options.challengeId, id: encode(credential), publicKeyAlgorithm: -7,
    clientDataJSON: encode(JSON.stringify({ type: 'webauthn.create', challenge: options.options.challenge, origin: 'https://example.test' })),
    authenticatorData: encode(authData(0x45, 0, credential)),
    publicKey: encode(pair.publicKey.export({ type: 'spki', format: 'der' })), label: 'Test device'
  };
  const otherSession = await login('admin@example.test', password);
  assert.equal((await call('/passkey/register/verify', { method: 'POST', cookie: otherSession.cookie, csrf: otherSession.csrf, data: registration })).status, 400);
  assert.equal((await call('/passkey/register/verify', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: registration })).status, 201);
  assert.equal((await call('/passkey/register/verify', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, data: registration })).status, 400);
  assert.equal((await (await call('/passkeys', { cookie: admin.cookie })).json()).length, 1);
  assert.equal((await call('/passkeys/' + registration.id, { method: 'DELETE', cookie: member.cookie, csrf: member.csrf })).status, 404);
  const authOptions = await (await call('/passkey/login/options', { method: 'POST' })).json();
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: authOptions.options.challenge, origin: 'https://example.test' }));
  const auth = authData(0x05, 1);
  const signed = Buffer.concat([auth, createHash('sha256').update(clientData).digest()]);
  const assertion = { challengeId: authOptions.challengeId, id: registration.id, clientDataJSON: encode(clientData),
    authenticatorData: encode(auth), signature: encode(sign('sha256', signed, pair.privateKey)) };
  assert.equal((await call('/passkey/login/verify', { method: 'POST', data: assertion })).status, 200);
  assert.equal((await call('/passkey/login/verify', { method: 'POST', data: assertion })).status, 401);
  assert.equal((await call('/passkeys/' + registration.id, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf })).status, 200);
  assert.equal((await call(`/admin/users/${member.me.id}`, {
    method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf
  })).status, 200);
  assert.ok(revokedSessions.some((entry) => entry.id === 'user:1' &&
    entry.hash === createHash('sha256').update(member.cookie.slice('mt_sid='.length)).digest('hex')));
  assert.equal((await call('/me', { cookie: member.cookie })).status, 401);
  assert.equal((await (await call('/admin/users', { cookie: admin.cookie })).json()).length, 2);
  assert.equal((await call('/admin/users/not-an-id', {
    method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf
  })).status, 404);
  assert.equal((await call('/logout', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf })).status, 200);
  const loggedOutToken = admin.cookie.slice('mt_sid='.length);
  const revoked = revokedSessions.pop();
  assert.equal(revoked.id, 'user:1');
  assert.equal(revoked.hash, createHash('sha256').update(loggedOutToken).digest('hex'));
  assert.equal(Number(revoked.expiresAt) > Date.now(), true);
  assert.equal(revoked.sessionExists, true);
  assert.equal((await call('/me', { cookie: admin.cookie })).status, 401);
});

test('preserves the database session when Durable Object revocation fails', async () => {
  const password = 'another-test-password';
  const hash = await hashPassword(password);
  db.prepare("INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,'member')")
    .run('revocation-failure@example.test', 'Revocation Failure', hash);
  const account = await login('revocation-failure@example.test', password);
  const token = account.cookie.slice('mt_sid='.length);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  revokeStatus = 503;
  try {
    await assert.rejects(
      call('/logout', { method: 'POST', cookie: account.cookie, csrf: account.csrf }),
      /Unable to revoke synchronization session/
    );
    assert.ok(db.prepare('SELECT 1 FROM sessions WHERE id_hash=?').get(tokenHash));
  } finally {
    revokeStatus = 204;
  }
});

test('requires a valid source and protects the source account from removal', async () => {
  const password = 'another-admin-password';
  const hash = await hashPassword(password);
  db.prepare("INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,'admin')")
    .run('other-admin@example.test', 'Other Admin', hash);
  const admin = await login('other-admin@example.test', password);
  const response = await call('/admin/users/1', { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /source account/);
  env.SHARED_READINGS_SOURCE_ID = '999999';
  try {
    await assert.rejects(call('/me', { cookie: admin.cookie }), /source account does not exist/);
  } finally {
    env.SHARED_READINGS_SOURCE_ID = '1';
  }
});

test('passkey enrollment reauthentication is rate limited across sessions', async () => {
  const password = 'reauth-test-password';
  const hash = await hashPassword(password);
  db.prepare("INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,'member')")
    .run('reauth@example.test', 'Reauth', hash);
  const first = await login('reauth@example.test', password);
  const second = await login('reauth@example.test', password);
  const options = (session, value) => call('/passkey/register/options', {
    method: 'POST', cookie: session.cookie, csrf: session.csrf, data: { password: value }
  });
  const results = await Promise.all(Array.from({ length: 6 }, (_, index) => options(index % 2 ? first : second, 'wrong')));
  assert.equal(results.filter((response) => response.status === 401).length, 5);
  assert.equal(results.filter((response) => response.status === 429).length, 1);
  assert.equal((await options(first, password)).status, 429);
  db.prepare('UPDATE login_attempts SET attempted_at=? WHERE email=?').run(Date.now() - 900001, `reauth:${first.me.id}`);
  assert.equal((await options(first, password)).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM login_attempts WHERE email=?').get(`reauth:${first.me.id}`).n, 0);
});
