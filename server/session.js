import { COOKIE } from './config.js';
import { db } from './db.js';
import { sha256, randomToken } from './crypto.js';

export function getSession(sid) {
  if (!sid) return null;
  return db.prepare(
    `SELECT s.csrf, u.id, u.email, u.display_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id_hash = ? AND s.expires_at > ?`).get(sha256(sid), Date.now()) ?? null;
}

export function startSession(reply, cookieOptions, userId) {
  const sid = randomToken();
  db.prepare('INSERT INTO sessions (id_hash, user_id, csrf, expires_at) VALUES (?,?,?,?)')
    .run(sha256(sid), userId, randomToken(), Date.now() + 30 * 864e5);
  reply.setCookie(COOKIE, sid, cookieOptions);
}
