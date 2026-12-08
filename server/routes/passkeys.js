import { randomBytes } from 'node:crypto';
import { db } from '../db.js';
import { randomToken, sha256, verifyPassword } from '../crypto.js';
import { COOKIE } from '../config.js';
import { startSession } from '../session.js';
import * as wa from '../webauthn.js';

const TTL = 5 * 60_000, WINDOW = 15 * 60_000, MAX_FAILS = 10;
const s = (max) => ({ type: 'string', maxLength: max });

// Set RP_ID (your domain, e.g. numbers.wasmer.app) and ORIGIN (https://...) in production if detection is wrong.
function rp(req) {
  const host = req.headers.host || '';
  return { rpId: process.env.RP_ID || host.split(':')[0], origin: process.env.ORIGIN || `${req.protocol}://${host}` };
}

function newChallenge(purpose, userId = null) {
  const now = Date.now();
  db.prepare('DELETE FROM challenges WHERE expires_at < ?').run(now);
  if (db.prepare('SELECT count(*) AS n FROM challenges').get().n > 500) throw Object.assign(new Error('Busy'), { statusCode: 429 });
  const id = randomToken(), challenge = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO challenges (id, challenge, user_id, purpose, expires_at) VALUES (?,?,?,?,?)')
    .run(id, challenge, userId, purpose, now + TTL);
  return { id, challenge };
}
// Single use: reading a challenge deletes it, so a recorded response cannot be replayed.
const consume = (id, purpose) =>
  db.prepare('DELETE FROM challenges WHERE id = ? AND purpose = ? AND expires_at > ? RETURNING challenge, user_id')
    .get(id, purpose, Date.now());

export default async function passkeys(app) {
  const guard = { preHandler: app.requireUser };

  // Public keys are not secret. The browser keeps a copy so it can unlock offline (see public/js/offline-lock.js).
  app.get('/passkeys', guard, async (req) => {
    const { rpId } = rp(req);
    return db.prepare('SELECT id, label, public_key AS publicKey, alg, created_at AS createdAt, last_used_at AS lastUsedAt FROM passkeys WHERE user_id = ? ORDER BY created_at')
      .all(req.user.id).map((r) => ({ ...r, rpId }));
  });

  app.delete('/passkeys/:id', guard, async (req, reply) => {
    const r = db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    return r.changes ? { ok: true } : reply.code(404).send({ error: 'Not found.' });
  });

  app.post('/passkey/register/options', {
    ...guard,
    schema: { body: { type: 'object', additionalProperties: false, required: ['password'],
      properties: { password: { type: 'string', minLength: 1, maxLength: 200 } } } }
  }, async (req, reply) => {
    const now = Date.now(), key = `reauth:${req.user.id}`;
    db.prepare('DELETE FROM login_attempts WHERE email=? AND attempted_at<=?').run(key, now - WINDOW);
    const attempt = db.prepare(`INSERT INTO login_attempts (email,ip,attempted_at)
      SELECT ?,?,? WHERE (SELECT count(*) FROM login_attempts WHERE email=? AND attempted_at>?) < 5 RETURNING id`)
      .get(key, req.ip, now, key, now - WINDOW);
    if (!attempt) return reply.code(429).send({ error: 'Too many attempts. Try again in 15 minutes.' });
    const account = db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
    if (!account || !await verifyPassword(req.body.password, account.password_hash)) {
      return reply.code(401).send({ error: 'Password is incorrect.' });
    }
    db.prepare('DELETE FROM login_attempts WHERE id=?').run(attempt.id);
    const { rpId } = rp(req);
    const { id, challenge } = newChallenge(`register:${sha256(req.cookies[COOKIE])}`, req.user.id);
    return {
      challengeId: id,
      options: {
        rp: { name: 'Numbers', id: rpId },
        user: { id: wa.b64u(`u${req.user.id}`), name: req.user.email, displayName: req.user.display_name },
        challenge,
        pubKeyCredParams: wa.ALGS.map((alg) => ({ type: 'public-key', alg })),
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
        excludeCredentials: db.prepare('SELECT id FROM passkeys WHERE user_id = ?').all(req.user.id).map((r) => ({ type: 'public-key', id: r.id })),
        timeout: 60000, attestation: 'none'
      }
    };
  });

  app.post('/passkey/register/verify', {
    ...guard,
    schema: { body: { type: 'object', additionalProperties: false,
      required: ['challengeId', 'id', 'clientDataJSON', 'authenticatorData', 'publicKey', 'publicKeyAlgorithm'],
      properties: { challengeId: s(100), id: s(1400), clientDataJSON: s(4000), authenticatorData: s(4000),
        publicKey: s(2000), publicKeyAlgorithm: { type: 'integer' }, label: s(60) } } }
  }, async (req, reply) => {
    const b = req.body, ch = consume(b.challengeId, `register:${sha256(req.cookies[COOKIE])}`);
    const bad = () => reply.code(400).send({ error: 'That fingerprint or face sign-in could not be verified.' });
    if (!ch || ch.user_id !== req.user.id) return bad();
    const { rpId, origin } = rp(req);
    try {
      wa.checkClientData(b.clientDataJSON, 'webauthn.create', ch.challenge, origin);
      const ad = wa.checkAuthData(wa.fromB64u(b.authenticatorData), rpId, { attested: true });
      if (!ad.credentialId.equals(wa.fromB64u(b.id))) throw new Error('id mismatch');
      wa.loadKey(b.publicKey, b.publicKeyAlgorithm);
      db.prepare('INSERT INTO passkeys (id, user_id, public_key, alg, counter, label, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(b.id, req.user.id, b.publicKey, b.publicKeyAlgorithm, ad.counter, (b.label || 'This device').trim(), Date.now());
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return reply.code(409).send({ error: 'This device is already set up.' });
      return bad();
    }
    return reply.code(201).send({ ok: true });
  });

  // Sign-in does not need a password or email: the device offers the passkey it holds for this site.
  app.post('/passkey/login/options', async (req) => {
    const { rpId } = rp(req);
    const { id, challenge } = newChallenge('login');
    return { challengeId: id, options: { challenge, rpId, userVerification: 'required', timeout: 60000, allowCredentials: [] } };
  });

  app.post('/passkey/login/verify', {
    schema: { body: { type: 'object', additionalProperties: false,
      required: ['challengeId', 'id', 'clientDataJSON', 'authenticatorData', 'signature'],
      properties: { challengeId: s(100), id: s(1400), clientDataJSON: s(4000), authenticatorData: s(4000), signature: s(2000) } } }
  }, async (req, reply) => {
    const key = `passkey:${req.ip}`, now = Date.now();
    const fails = db.prepare('SELECT count(*) AS n FROM login_attempts WHERE email = ? AND attempted_at > ?').get(key, now - WINDOW).n;
    if (fails >= MAX_FAILS) return reply.code(429).send({ error: 'Too many attempts. Try again later.' });
    const refuse = () => {
      db.prepare('INSERT INTO login_attempts (email, ip, attempted_at) VALUES (?,?,?)').run(key, req.ip, now);
      return reply.code(401).send({ error: 'Fingerprint or face sign-in failed. Use your password instead.' });
    };

    const b = req.body, ch = consume(b.challengeId, 'login');
    const pk = db.prepare('SELECT * FROM passkeys WHERE id = ?').get(b.id);
    if (!ch || !pk) return refuse();
    const { rpId, origin } = rp(req);
    try {
      const clientDataRaw = wa.checkClientData(b.clientDataJSON, 'webauthn.get', ch.challenge, origin);
      const authData = wa.fromB64u(b.authenticatorData);
      const ad = wa.checkAuthData(authData, rpId);
      if (!wa.verifyAssertion({ publicKey: pk.public_key, alg: pk.alg, authData, clientDataRaw, signature: wa.fromB64u(b.signature) })) throw new Error('bad signature');
      // Many device passkeys always report 0. If a counter is in use it must increase, or the key may be cloned.
      if ((ad.counter !== 0 || pk.counter !== 0) && ad.counter <= pk.counter) throw new Error('counter');
      db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?').run(ad.counter, now, pk.id);
    } catch { return refuse(); }

    startSession(reply, app.cookieOptions, pk.user_id);
    return { ok: true };
  });
}
