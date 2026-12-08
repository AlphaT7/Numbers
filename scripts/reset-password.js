// Usage: npm run reset-password -- email "new password (10+ chars)"
// Also signs the person out everywhere and clears any sign-in lockout.
import { db } from '../server/db.js';
import { hashPassword } from '../server/crypto.js';

const [emailArg, password] = process.argv.slice(2);
if (!emailArg || !password || password.length < 10) {
  console.error('Usage: reset-password <email> "<new password (10+ chars)>"');
  process.exit(1);
}
const email = emailArg.trim().toLowerCase();
const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
if (!user) { console.error(`No account for ${email}. Create one with: npm run create-user`); process.exit(1); }
db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), user.id);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
db.prepare('DELETE FROM login_attempts WHERE email = ?').run(email);
console.log(`Password updated for ${email}. You can sign in now.`);
