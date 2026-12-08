// SQLite via Node's built-in node:sqlite (no native add-on). Holds accounts and sessions;
// each user's readings live in their own TinyBase store, which server/sync.js saves into this same file.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashPassword } from './crypto.js';

export const DATA_DIR = resolve(process.env.DATA_DIR || './data');
mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, 'meridian.db'));
try { db.exec('PRAGMA journal_mode = WAL'); } catch { /* some volumes cannot do WAL; default mode is fine */ }
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  created_at    INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash    TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  email        TEXT NOT NULL,
  ip           TEXT,
  attempted_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS passkeys (
  id           TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   TEXT NOT NULL,
  alg          INTEGER NOT NULL,
  counter      INTEGER NOT NULL DEFAULT 0,
  label        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS challenges (
  id         TEXT PRIMARY KEY,
  challenge  TEXT NOT NULL,
  user_id    INTEGER,
  purpose    TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_attempts_email_time ON login_attempts (email, attempted_at);
`);

// Lets you create the first account without a shell (handy on Wasmer): set ADMIN_EMAIL and ADMIN_PASSWORD once.
export async function bootstrapAdmin(log) {
  const { ADMIN_EMAIL: email, ADMIN_NAME: name = 'Admin', ADMIN_PASSWORD: password } = process.env;
  if (!email || !password) return;
  if (db.prepare('SELECT count(*) AS n FROM users').get().n > 0) return;
  if (password.length < 10) { log.warn('ADMIN_PASSWORD must be at least 10 characters; no admin created.'); return; }
  db.prepare('INSERT INTO users (email, display_name, password_hash, role) VALUES (?,?,?,?)')
    .run(email.trim().toLowerCase(), name, await hashPassword(password), 'admin');
  log.info(`Created admin ${email}. Remove ADMIN_PASSWORD from the environment now.`);
}
