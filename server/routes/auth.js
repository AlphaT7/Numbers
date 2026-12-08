import { db } from '../db.js';
import { verifyPassword, sha256 } from '../crypto.js';
import { COOKIE } from '../config.js';
import { startSession } from '../session.js';

const MAX_ATTEMPTS = 5;     // per email, per window
const WINDOW_MIN = 15;
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';

export default async function auth(app) {
  app.post('/login', {
    schema: {
      body: {
        type: 'object', required: ['email', 'password'], additionalProperties: false,
        properties: { email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 200 } }
      }
    }
  }, async (req, reply) => {
    const email = req.body.email.trim().toLowerCase();
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM login_attempts WHERE attempted_at < ?').run(now - 24 * 60 * 60_000);

    const { n } = db.prepare('SELECT count(*) AS n FROM login_attempts WHERE email = ? AND attempted_at > ?')
      .get(email, now - WINDOW_MIN * 60_000);
    if (n >= MAX_ATTEMPTS) {
      return reply.code(429).send({ error: `Too many attempts. Try again in ${WINDOW_MIN} minutes.` });
    }

    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
    // Verify against a dummy hash when the user is unknown so timing does not reveal accounts.
    let ok = false;
    try { ok = await verifyPassword(req.body.password, user?.password_hash ?? DUMMY_HASH); } catch { ok = false; }
    if (!user || !ok) {
      db.prepare('INSERT INTO login_attempts (email, ip, attempted_at) VALUES (?,?,?)').run(email, req.ip, now);
      return reply.code(401).send({ error: 'Email or password is incorrect.' });
    }

    db.prepare('DELETE FROM login_attempts WHERE email = ?').run(email);
    startSession(reply, app.cookieOptions, user.id);
    return { ok: true };
  });

  app.post('/logout', async (req, reply) => {
    const sid = req.cookies[COOKIE];
    if (sid) db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(sid));
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', { preHandler: app.requireUser }, async (req) => ({
    id: req.user.id, name: req.user.display_name, email: req.user.email,
    role: req.user.role, csrf: req.session.csrf, sharedReadings: false
  }));
}
