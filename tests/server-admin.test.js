import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = await mkdtemp(join(tmpdir(), 'meridian-server-admin-'));
process.env.DATA_DIR = dataDir;
const [{ buildApp }, { db }, { hashPassword }] = await Promise.all([
  import('../server/app.js'),
  import('../server/db.js'),
  import('../server/crypto.js')
]);
const app = await buildApp();
const password = 'server-admin-test-password';
const passwordHash = await hashPassword(password);
db.prepare('INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,?)')
  .run('admin@example.test', 'Admin', passwordHash, 'admin');
db.prepare('INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,?)')
  .run('member@example.test', 'Member', passwordHash, 'member');

async function login(email) {
  const response = await app.inject({ method: 'POST', url: '/api/login', payload: { email, password } });
  assert.equal(response.statusCode, 200);
  const cookie = response.headers['set-cookie'].split(';')[0];
  const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  return { cookie, csrf: me.json().csrf, id: me.json().id };
}

after(async () => {
  await app.close();
  db.close();
  await rm(dataDir, { recursive: true, force: true });
});

test('users page and account deletion are admin-only', async () => {
  const anonymousPage = await app.inject({ method: 'GET', url: '/admin.html' });
  assert.equal(anonymousPage.statusCode, 302);
  assert.equal(anonymousPage.headers.location, '/login.html');

  const admin = await login('admin@example.test');
  const member = await login('member@example.test');
  const adminPage = await app.inject({ method: 'GET', url: '/admin.html', headers: { cookie: admin.cookie } });
  assert.equal(adminPage.statusCode, 200);
  assert.equal(adminPage.headers['cache-control'], 'no-store');
  const memberPage = await app.inject({ method: 'GET', url: '/admin.html', headers: { cookie: member.cookie } });
  assert.equal(memberPage.statusCode, 302);
  assert.equal(memberPage.headers.location, '/');

  const memberDelete = await app.inject({
    method: 'DELETE', url: `/api/admin/users/${member.id}`,
    headers: { cookie: member.cookie, 'x-csrf-token': member.csrf }
  });
  assert.equal(memberDelete.statusCode, 403);
  const selfDelete = await app.inject({
    method: 'DELETE', url: `/api/admin/users/${admin.id}`,
    headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf }
  });
  assert.equal(selfDelete.statusCode, 409);

  const deletion = await app.inject({
    method: 'DELETE', url: `/api/admin/users/${member.id}`,
    headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf }
  });
  assert.equal(deletion.statusCode, 200);
  const revokedMember = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: member.cookie } });
  assert.equal(revokedMember.statusCode, 401);
});
