import { readFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseD1Binding } from '../cloudflare/binding-config.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cloudflare = join(root, 'cloudflare');
const mode = process.argv[2];
if (!['dev', 'check', 'deploy', 'db'].includes(mode)) throw new Error('Use cloudflare:dev, cloudflare:check, cloudflare:deploy, or cloudflare:db.');
const forwarded = process.argv.slice(3);
if (mode === 'db' && (forwarded.includes('--local') === forwarded.includes('--remote'))) {
  throw new Error('Specify exactly one of --local or --remote for D1 operations.');
}

let content = process.env.CLOUDFLARE_D1_BINDING;
if (content === undefined) {
  try {
    content = await readFile(join(cloudflare, '.env'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Provide CLOUDFLARE_D1_BINDING or create cloudflare/.env; see the README.');
    throw error;
  }
}
const binding = parseD1Binding(content);
if (mode === 'dev' && process.env.CLOUDFLARE_D1_REMOTE === '1') binding.remote = true;
const config = JSON.parse(await readFile(join(cloudflare, 'wrangler.jsonc'), 'utf8'));
config.main = join(cloudflare, config.main);
config.assets.directory = resolve(cloudflare, config.assets.directory);
config.d1_databases = [binding];
delete config.$schema;
const temporaryRoot = join(cloudflare, '.wrangler');
await mkdir(temporaryRoot, { recursive: true });
const temporary = await mkdtemp(join(temporaryRoot, 'config-'));
const configPath = join(temporary, 'wrangler.json');

try {
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  let args;
  if (mode === 'check' || mode === 'deploy') {
    args = ['deploy', '--config', configPath];
    if (mode === 'check') args.push('--dry-run', '--outdir', join(temporary, 'build'));
  } else {
    args = mode === 'dev' ? ['dev'] : ['d1', 'execute', 'DB'];
    args.push('--config', configPath);
    if ((mode === 'dev' || forwarded.includes('--local')) &&
        !forwarded.some((arg) => arg === '--persist-to' || arg.startsWith('--persist-to='))) {
      args.push('--persist-to', join(temporaryRoot, 'state'));
    }
  }
  const child = spawn(process.execPath, [join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args, ...forwarded], { stdio: 'inherit', cwd: root });
  const forward = (signal) => { if (!child.killed) child.kill(signal); };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  const exitCode = await new Promise((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit(code ?? (signal ? 1 : 0)));
  });
  process.exitCode = exitCode;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
