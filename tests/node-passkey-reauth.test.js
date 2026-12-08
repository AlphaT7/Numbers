import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '../server/crypto.js';

test('Node passkey enrollment requires a password and binds the challenge to the session', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'meridian-passkey-'));
  process.env.DATA_DIR = directory;
  const { db } = await import('../server/db.js');
  const { buildApp } = await import('../server/app.js');
  const app = await buildApp();
  try {
    const password = 'synthetic-password-123';
    const hash = await hashPassword(password);
    db.prepare("INSERT INTO users (email,display_name,password_hash,role) VALUES (?,?,?,'member')")
      .run('test@example.test', 'Test', hash);
    async function login() {
      const response = await app.inject({ method: 'POST', url: '/api/login', payload: { email: 'test@example.test', password } });
      assert.equal(response.statusCode, 200);
      const cookie = response.headers['set-cookie'].split(';')[0];
      const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      return { cookie, csrf: me.json().csrf };
    }
    const first = await login(), second = await login();
    const post = (session, path, payload) => app.inject({ method: 'POST', url: '/api' + path,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf }, payload });
    assert.equal((await post(first, '/passkey/register/options', {})).statusCode, 400);
    assert.equal((await post(first, '/passkey/register/options', { password: 'wrong' })).statusCode, 401);
    const options = await post(first, '/passkey/register/options', { password });
    assert.equal(options.statusCode, 200);
    const payload = { challengeId: options.json().challengeId, id: 'id', clientDataJSON: 'data',
      authenticatorData: 'data', publicKey: 'key', publicKeyAlgorithm: -7 };
    assert.equal((await post(second, '/passkey/register/verify', payload)).statusCode, 400);
    assert.ok(db.prepare('SELECT 1 FROM challenges WHERE id=?').get(payload.challengeId));
    for (let i = 0; i < 4; i++) {
      assert.equal((await post(second, '/passkey/register/options', { password: 'wrong' })).statusCode, 401);
    }
    assert.equal((await post(first, '/passkey/register/options', { password })).statusCode, 429);
    db.prepare("UPDATE login_attempts SET attempted_at=? WHERE email='reauth:1'").run(Date.now() - 900001);
    assert.equal((await post(first, '/passkey/register/options', { password })).statusCode, 200);
  } finally {
    await app.close();
    db.close();
    delete process.env.DATA_DIR;
    rmSync(directory, { recursive: true, force: true });
  }
});
