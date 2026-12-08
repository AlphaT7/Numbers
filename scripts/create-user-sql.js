// Interactive: prints an INSERT for a password-backed SQLite account, or an Access account with --cloudflare.
// It never touches the database. To save the SQL: node scripts/create-user-sql.js --out new-user.sql
import readline from 'node:readline';
import { writeFileSync } from 'node:fs';
import { hashPassword } from '../server/crypto.js';

const cloudflareAccess = process.argv.includes('--cloudflare');
const say = (s = '') => process.stdout.write(s + '\n');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });

// Queue lines so answers are never lost, even when input is piped in.
const lines = [], waiting = [];
rl.on('line', (l) => (waiting.length ? waiting.shift()(l) : lines.push(l)));
rl.on('close', () => waiting.splice(0).forEach((w) => w('')));

let muted = false;
const write = rl._writeToOutput?.bind(rl);
rl._writeToOutput = (s) => { if (!muted && write) write(s); };       // hides typed characters while muted

function ask(prompt, hidden = false) {
  process.stdout.write(prompt);
  muted = hidden;
  return new Promise((resolve) => {
    const done = (l) => { muted = false; if (hidden) say(); resolve(l); };
    lines.length ? done(lines.shift()) : waiting.push(done);
  });
}
const secret = (prompt) => ask(prompt, true);

const quote = (s) => "'" + s.replaceAll("'", "''") + "'";            // SQL string literal

const email = (await ask('Email: ')).trim().toLowerCase();
const name = (await ask('Display name: ')).trim();
const roleInput = (await ask('Role (admin/member) [member]: ')).trim().toLowerCase() || 'member';
const password = cloudflareAccess ? '' : await secret('Password (10+ characters): ');
const again = cloudflareAccess ? '' : await secret('Repeat password: ');
rl.close();

const problems = [];
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) problems.push('Enter a valid email address.');
if (!name) problems.push('Enter a display name.');
if (!['admin', 'member'].includes(roleInput)) problems.push('Role must be admin or member.');
if (!cloudflareAccess && password.length < 10) problems.push('Password must be at least 10 characters.');
if (!cloudflareAccess && password !== again) problems.push('The two passwords do not match.');
if (problems.length) { problems.forEach((p) => say('Error: ' + p)); process.exit(1); }

const sql = cloudflareAccess
  ? `INSERT INTO users (email, display_name, role, created_at)\nVALUES (${quote(email)}, ${quote(name)}, ${quote(roleInput)}, CAST(strftime('%s','now') AS INTEGER) * 1000);`
  : `INSERT INTO users (email, display_name, password_hash, role, created_at)\nVALUES (${quote(email)}, ${quote(name)}, ${quote(await hashPassword(password))}, ${quote(roleInput)}, CAST(strftime('%s','now') AS INTEGER) * 1000);`;
say(`\nRun this SQL against the ${cloudflareAccess ? 'Cloudflare D1' : 'SQLite'} database:\n`);
say(sql);
const out = process.argv[process.argv.indexOf('--out') + 1];
if (process.argv.includes('--out') && out) { writeFileSync(out, sql + '\n'); say(`\nAlso saved to ${out}`); }
