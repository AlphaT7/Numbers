import { randomToken } from '../server/crypto.js';
import * as wa from '../server/webauthn.js';
import { hashToken, sessionCookie } from './sync-route.js';
import { sharedReadingsId } from './shared-readings.js';

const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
const error = (message, status) => json({ error: message }, status);
const sql = (db, query, ...args) => db.prepare(query).bind(...args);
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';
const cookie = (value, secure, age) => `mt_sid=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`;
const passwordCrypto = (env, email) => env.PASSWORD_CRYPTO.get(env.PASSWORD_CRYPTO.idFromName(email));

export async function getSession(request, db) {
  const token = sessionCookie(request.headers.get('Cookie') || '');
  if (!token) return null;
  return sql(db, `SELECT s.csrf, s.expires_at, u.id, u.email, u.display_name, u.role
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=? AND s.expires_at>?`,
    await hashToken(token), Date.now()).first();
}

export async function getAccessUser(identity, db) {
  const email = identity?.email;
  if (typeof email !== 'string' || !email.trim()) return null;
  return sql(db, `SELECT id, email, display_name, role FROM users WHERE lower(email)=?`,
    email.trim().toLowerCase()).first();
}

export async function hasValidSession(request, db) {
  return !!(await getSession(request, db));
}

async function createAppSession(db, userId) {
  const token = randomToken();
  const csrf = randomToken();
  const expiresAt = Date.now() + 30 * 86400000;
  await sql(db, 'INSERT INTO sessions (id_hash,user_id,csrf,expires_at) VALUES (?,?,?,?)',
    await hashToken(token), userId, csrf, expiresAt).run();
  return { token, csrf, expiresAt };
}

async function startSession(db, userId, secure) {
  const session = await createAppSession(db, userId);
  return json({ ok: true }, 200, { 'set-cookie': cookie(session.token, secure, 30 * 86400) });
}

async function body(request, shape) {
  let value;
  try { value = await request.json(); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).some((key) => !(key in shape))) return null;
  for (const [key, spec] of Object.entries(shape)) {
    const item = value[key];
    if (item === undefined && spec.optional) continue;
    if (spec.type === 'integer' ? !Number.isInteger(item) : typeof item !== spec.type) return null;
    if (spec.max && item.length > spec.max) return null;
    if (spec.min && item.length < spec.min) return null;
  }
  return value;
}
const str = (max, min = 0, optional = false) => ({ type: 'string', max, min, optional });

async function challenge(db, purpose, userId = null) {
  const now = Date.now();
  await sql(db, 'DELETE FROM challenges WHERE expires_at < ?', now).run();
  const count = await sql(db, 'SELECT count(*) AS n FROM challenges').first();
  if (count.n >= 500) return null;
  const id = randomToken(), value = randomToken();
  await sql(db, 'INSERT INTO challenges (id,challenge,user_id,purpose,expires_at) VALUES (?,?,?,?,?)',
    id, value, userId, purpose, now + 300000).run();
  return { id, value };
}
const consume = (db, id, purpose) => sql(db,
  'DELETE FROM challenges WHERE id=? AND purpose=? AND expires_at>? RETURNING challenge,user_id',
  id, purpose, Date.now()).first();

export async function handleApi(request, env, accessIdentity) {
  const db = env.DB, url = new URL(request.url), path = url.pathname, method = request.method;
  const secure = url.protocol === 'https:';
  if (!['GET', 'HEAD'].includes(method)) {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return error('Invalid request origin.', 403);
  }
  if (accessIdentity && (path === '/api/login' || path.startsWith('/api/passkey/login/'))) {
    return error('Sign in through Cloudflare Access.', 403);
  }
  if (path === '/api/login' && method === 'POST') {
    const input = await body(request, { email: str(254), password: str(200) });
    if (!input) return error('Invalid login details.', 400);
    const email = input.email.trim().toLowerCase(), now = Date.now();
    const attempts = await sql(db, 'SELECT count(*) AS n FROM login_attempts WHERE email=? AND attempted_at>?', email, now - 900000).first();
    if (attempts.n >= 5) return error('Too many attempts. Try again in 15 minutes.', 429);
    const user = await sql(db, 'SELECT id,password_hash FROM users WHERE email=?', email).first();
    const ok = await passwordCrypto(env, email).verify(input.password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) {
      await sql(db, 'INSERT INTO login_attempts (email,ip,attempted_at) VALUES (?,?,?)',
        email, request.headers.get('CF-Connecting-IP') || '', now).run();
      return error('Email or password is incorrect.', 401);
    }
    await sql(db, 'DELETE FROM login_attempts WHERE email=?', email).run();
    return startSession(db, user.id, secure);
  }
  if (accessIdentity && path === '/api/me' && method === 'GET') {
    const account = await getAccessUser(accessIdentity, db);
    if (!account) return error('Your Cloudflare Access email is not linked to an application account.', 403);
    const current = await getSession(request, db);
    if (current?.id === account.id) {
      return json({
        id: account.id, name: account.display_name, email: account.email, role: account.role,
        csrf: current.csrf, sharedReadings: await sharedReadingsId(env)
      });
    }
    const session = await createAppSession(db, account.id);
    return json({
      id: account.id, name: account.display_name, email: account.email, role: account.role,
      csrf: session.csrf, sharedReadings: await sharedReadingsId(env)
    }, 200, { 'set-cookie': cookie(session.token, secure, 30 * 86400) });
  }
  if (path === '/api/passkey/login/options' && method === 'POST') {
    const ch = await challenge(db, 'login');
    if (!ch) return error('Too many requests. Try again later.', 429);
    return json({ challengeId: ch.id, options: { challenge: ch.value, rpId: url.hostname, userVerification: 'required', timeout: 60000, allowCredentials: [] } });
  }
  if (path === '/api/passkey/login/verify' && method === 'POST') {
    const input = await body(request, { challengeId: str(100), id: str(1400), clientDataJSON: str(4000), authenticatorData: str(4000), signature: str(2000) });
    if (!input) return error('Invalid passkey response.', 400);
    const key = `passkey:${request.headers.get('CF-Connecting-IP') || 'unknown'}`, now = Date.now();
    const attempts = await sql(db, 'SELECT count(*) AS n FROM login_attempts WHERE email=? AND attempted_at>?', key, now - 900000).first();
    if (attempts.n >= 10) return error('Too many attempts. Try again later.', 429);
    const ch = await consume(db, input.challengeId, 'login');
    const pk = await sql(db, 'SELECT * FROM passkeys WHERE id=?', input.id).first();
    let counter;
    try {
      if (!ch || !pk) throw new Error('Invalid challenge or credential');
      const clientDataRaw = wa.checkClientData(input.clientDataJSON, 'webauthn.get', ch.challenge, url.origin);
      const authData = wa.fromB64u(input.authenticatorData);
      counter = wa.checkAuthData(authData, url.hostname).counter;
      if (!wa.verifyAssertion({ publicKey: pk.public_key, alg: pk.alg, authData, clientDataRaw, signature: wa.fromB64u(input.signature) })) throw new Error('Invalid signature');
      if ((counter !== 0 || pk.counter !== 0) && counter <= pk.counter) throw new Error('Invalid counter');
    } catch {
      await sql(db, 'INSERT INTO login_attempts (email,ip,attempted_at) VALUES (?,?,?)', key, '', now).run();
      return error('Fingerprint or face sign-in failed. Use your password instead.', 401);
    }
    const updated = await sql(db, 'UPDATE passkeys SET counter=?,last_used_at=? WHERE id=? AND counter=?',
      counter, now, pk.id, pk.counter).run();
    if (!updated.meta.changes) return error('Fingerprint or face sign-in failed. Use your password instead.', 401);
    return startSession(db, pk.user_id, secure);
  }
  const user = await getSession(request, db);
  if (!user) return error('Sign in to continue.', 401);
  if (accessIdentity && accessIdentity.email?.trim().toLowerCase() !== user.email.toLowerCase()) {
    return error('Your app session does not match your Cloudflare Access identity. Reload the page.', 401);
  }
  if (!['GET', 'HEAD'].includes(method) && request.headers.get('x-csrf-token') !== user.csrf) return error('Session check failed. Reload the page.', 403);
  if (path === '/api/me' && method === 'GET') return json({ id: user.id, name: user.display_name, email: user.email, role: user.role, csrf: user.csrf, sharedReadings: await sharedReadingsId(env) });
  if (path === '/api/logout' && method === 'POST') {
    const token = sessionCookie(request.headers.get('Cookie') || '');
    const tokenHash = await hashToken(token);
    const id = env.READINGS.idFromName(`user:${await sharedReadingsId(env)}`);
    const revoked = await env.READINGS.get(id).fetch(new Request('https://readings.internal/_session/revoke', {
      method: 'POST',
      headers: {
        'x-mt-session-hash': tokenHash,
        'x-mt-session-expires': String(user.expires_at)
      }
    }));
    if (!revoked.ok) throw new Error('Unable to revoke synchronization session');
    await sql(db, 'DELETE FROM sessions WHERE id_hash=?', tokenHash).run();
    return json({ ok: true, accessLogout: !!accessIdentity }, 200, { 'set-cookie': cookie('', secure, 0) });
  }
  if (path === '/api/admin/users') {
    if (user.role !== 'admin') return error('Admins only.', 403);
    if (method === 'GET') {
      const result = await sql(db, 'SELECT id,email,display_name AS name,role FROM users ORDER BY id').all();
      return json(result.results);
    }
    if (method === 'POST') {
      const input = await body(request, { email: str(254, 1), name: str(80, 1), password: str(200, 10), role: str(10, 0, true) });
      if (!input || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email.trim()) || !input.name.trim() ||
          !['admin', 'member'].includes(input.role ?? 'member')) return error('Invalid account details.', 400);
      const email = input.email.trim().toLowerCase();
      const result = await sql(db, 'INSERT INTO users (email,display_name,password_hash,role,created_at) VALUES (?,?,?,?,?) ON CONFLICT(email) DO NOTHING',
        email, input.name.trim(), await passwordCrypto(env, email).hash(input.password), input.role ?? 'member', Date.now()).run();
      return result.meta.changes ? json({ ok: true }, 201) : error('That email already has an account.', 409);
    }
  }
  const adminUserMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(path);
  if (adminUserMatch) {
    if (user.role !== 'admin') return error('Admins only.', 403);
    if (method !== 'DELETE') return error('Not found.', 404);
    if (!/^[1-9]\d*$/.test(adminUserMatch[1])) return error('User not found.', 404);
    const id = Number(adminUserMatch[1]);
    if (!Number.isSafeInteger(id)) return error('User not found.', 404);
    const target = await sql(db, 'SELECT id FROM users WHERE id=?', id).first();
    if (!target) return error('User not found.', 404);
    if (id === user.id) return error('You cannot remove your own account.', 409);
    if (String(id) === await sharedReadingsId(env)) return error('The shared readings source account cannot be removed.', 409);
    const sessions = await sql(db, 'SELECT id_hash,expires_at FROM sessions WHERE user_id=? AND expires_at>?', id, Date.now()).all();
    const readings = env.READINGS.get(env.READINGS.idFromName(`user:${await sharedReadingsId(env)}`));
    for (const session of sessions.results) {
      const revoked = await readings.fetch(new Request('https://readings.internal/_session/revoke', {
        method: 'POST',
        headers: { 'x-mt-session-hash': session.id_hash, 'x-mt-session-expires': String(session.expires_at) }
      }));
      if (!revoked.ok) throw new Error('Unable to revoke synchronization session');
    }
    const result = await sql(db, `DELETE FROM users
      WHERE id=? AND (role != 'admin' OR EXISTS (
        SELECT 1 FROM users AS remaining WHERE remaining.role='admin' AND remaining.id != users.id
      ))`, id).run();
    if (result.meta.changes) return json({ ok: true });
    const stillExists = await sql(db, 'SELECT 1 FROM users WHERE id=?', id).first();
    return stillExists ? error('You cannot remove the last admin.', 409) : error('User not found.', 404);
  }
  if (path === '/api/passkeys' && method === 'GET') {
    const result = await sql(db, 'SELECT id,label,public_key AS publicKey,alg,created_at AS createdAt,last_used_at AS lastUsedAt FROM passkeys WHERE user_id=? ORDER BY created_at', user.id).all();
    return json(result.results.map((entry) => ({ ...entry, rpId: url.hostname })));
  }
  if (path.startsWith('/api/passkeys/') && method === 'DELETE') {
    let id;
    try { id = decodeURIComponent(path.slice('/api/passkeys/'.length)); } catch { return error('Invalid credential ID.', 400); }
    const result = await sql(db, 'DELETE FROM passkeys WHERE id=? AND user_id=?', id, user.id).run();
    return result.meta.changes ? json({ ok: true }) : error('Not found.', 404);
  }
  if (path === '/api/passkey/register/options' && method === 'POST') {
    const input = await body(request, { password: str(200, 1) });
    if (!input) return error('Enter your password to add a sign-in method.', 400);
    const now = Date.now(), key = `reauth:${user.id}`;
    await sql(db, 'DELETE FROM login_attempts WHERE email=? AND attempted_at<=?', key, now - 900000).run();
    const attempt = await sql(db, `INSERT INTO login_attempts (email,ip,attempted_at)
      SELECT ?,?,? WHERE (SELECT count(*) FROM login_attempts WHERE email=? AND attempted_at>?) < 5 RETURNING id`,
      key, request.headers.get('CF-Connecting-IP') || '', now, key, now - 900000).first();
    if (!attempt) return error('Too many attempts. Try again in 15 minutes.', 429);
    const account = await sql(db, 'SELECT password_hash FROM users WHERE id=?', user.id).first();
    if (!account || !await passwordCrypto(env, user.email).verify(input.password, account.password_hash)) {
      return error('Password is incorrect.', 401);
    }
    await sql(db, 'DELETE FROM login_attempts WHERE id=?', attempt.id).run();
    const purpose = `register:${await hashToken(sessionCookie(request.headers.get('Cookie') || ''))}`;
    const ch = await challenge(db, purpose, user.id);
    if (!ch) return error('Too many requests. Try again later.', 429);
    const ids = await sql(db, 'SELECT id FROM passkeys WHERE user_id=?', user.id).all();
    return json({ challengeId: ch.id, options: {
      rp: { name: 'Numbers', id: url.hostname },
      user: { id: wa.b64u(`u${user.id}`), name: user.email, displayName: user.display_name },
      challenge: ch.value, pubKeyCredParams: wa.ALGS.map((alg) => ({ type: 'public-key', alg })),
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
      excludeCredentials: ids.results.map(({ id }) => ({ type: 'public-key', id })), timeout: 60000, attestation: 'none'
    } });
  }
  if (path === '/api/passkey/register/verify' && method === 'POST') {
    const input = await body(request, { challengeId: str(100), id: str(1400), clientDataJSON: str(4000),
      authenticatorData: str(4000), publicKey: str(2000), publicKeyAlgorithm: { type: 'integer' }, label: str(60, 0, true) });
    if (!input) return error('Invalid passkey response.', 400);
    const purpose = `register:${await hashToken(sessionCookie(request.headers.get('Cookie') || ''))}`;
    const ch = await consume(db, input.challengeId, purpose);
    let ad;
    try {
      if (!ch || ch.user_id !== user.id) throw new Error('Invalid challenge');
      wa.checkClientData(input.clientDataJSON, 'webauthn.create', ch.challenge, url.origin);
      ad = wa.checkAuthData(wa.fromB64u(input.authenticatorData), url.hostname, { attested: true });
      if (!ad.credentialId.equals(wa.fromB64u(input.id))) throw new Error('Invalid credential');
      wa.loadKey(input.publicKey, input.publicKeyAlgorithm);
    } catch { return error('That fingerprint or face sign-in could not be verified.', 400); }
    const result = await sql(db, 'INSERT INTO passkeys (id,user_id,public_key,alg,counter,label,created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
      input.id, user.id, input.publicKey, input.publicKeyAlgorithm, ad.counter, (input.label || 'This device').trim(), Date.now()).run();
    return result.meta.changes ? json({ ok: true }, 201) : error('This device is already set up.', 409);
  }
  return error('Not found.', 404);
}
