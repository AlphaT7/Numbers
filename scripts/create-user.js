// Usage: npm run create-user -- email "Display Name" password [admin|member]
// Run it where the SQLite file lives (set DATA_DIR if it is not ./data).
import { db } from '../server/db.js';
import { hashPassword } from '../server/crypto.js';

const [email, name, password, role = 'member'] = process.argv.slice(2);
if (!email || !name || !password || password.length < 10 || !['admin', 'member'].includes(role)) {
  console.error('Usage: create-user <email> "<name>" <password (10+ chars)> [admin|member]');
  process.exit(1);
}
try {
  db.prepare('INSERT INTO users (email, display_name, password_hash, role) VALUES (?,?,?,?)')
    .run(email.trim().toLowerCase(), name, await hashPassword(password), role);
  console.log('created', email);
} catch (e) {
  if (String(e.message).includes('UNIQUE')) {
    console.error(`${email} already has an account. To set a new password, run:\n  npm run reset-password -- ${email} "new-password"`);
    process.exit(1);
  }
  throw e;
}
