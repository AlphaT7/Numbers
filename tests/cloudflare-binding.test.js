import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseD1Binding } from '../cloudflare/binding-config.js';

const fragment = '"d1_databases": [{"binding":"numbers","database_name":"test-db","database_id":"01234567-89ab-cdef-0123-456789abcdef"}]';

test('parses the D1 config fragment without exposing its contents', () => {
  assert.deepEqual(parseD1Binding(fragment), {
    binding: 'numbers', database_name: 'test-db', database_id: '01234567-89ab-cdef-0123-456789abcdef'
  });
  assert.equal(parseD1Binding(fragment + ',').binding, 'numbers');
});

test('rejects invalid fragments and unexpected binding configuration', () => {
  for (const value of [
    'not JSON', '"d1_databases":[]', fragment.replace('"numbers"', '"OTHER"'),
    fragment.replace('01234567-89ab-cdef-0123-456789abcdef', 'invalid'),
    fragment.replace('"test-db"', '""'), fragment + ', "unexpected": true',
    fragment.replace('"binding":"numbers"', '"binding":"numbers","remote":true')
  ]) assert.throws(() => parseD1Binding(value), /D1 binding/);
});

test('Cloudflare build uses the configured binding and accepts valid overrides', { timeout: 60000 }, () => {
  const script = fileURLToPath(new URL('../scripts/cloudflare.js', import.meta.url));
  const run = (binding) => {
    const env = { ...process.env };
    if (binding === undefined) delete env.CLOUDFLARE_D1_BINDING;
    else env.CLOUDFLARE_D1_BINDING = binding;
    return spawnSync(process.execPath, [script, 'check'], {
      encoding: 'utf8', env, timeout: 55000
    });
  };
  const configured = run(undefined);
  assert.equal(configured.status, 0, configured.stderr || configured.stdout);
  const good = run(fragment);
  assert.equal(good.status, 0, good.stderr || good.stdout);
  const bad = run('');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /D1 binding/);
});
