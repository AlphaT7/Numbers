import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup(api, mirrorPasskeys) {
  const source = readFileSync(new URL('../public/js/account.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') +
    '\nglobalThis.account = { syncPasskeys, pausePasskeySync, resumePasskeySync };';
  const context = { api, mirrorPasskeys };
  runInNewContext(source, context);
  return context.account;
}

test('passkey refreshes serialize so a newer list cannot be overwritten by an older one', async () => {
  let release, calls = 0;
  const mirrored = [];
  const account = setup(async () => {
    calls++;
    if (calls === 1) return new Promise((resolve) => { release = resolve; });
    return ['new'];
  }, async (userId, list) => { mirrored.push(list[0]); });
  const first = account.syncPasskeys(1), second = account.syncPasskeys(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  release(['old']);
  await Promise.all([first, second]);
  assert.deepEqual(mirrored, ['old', 'new']);
});

test('pausing sync prevents late mirrors and waits for writes already in progress', async () => {
  let releaseFetch, releaseWrite, writes = 0;
  const account = setup(() => new Promise((resolve) => { releaseFetch = resolve; }),
    () => { writes++; return new Promise((resolve) => { releaseWrite = resolve; }); });
  const request = account.syncPasskeys(1);
  await new Promise((resolve) => setImmediate(resolve));
  const paused = account.pausePasskeySync();
  releaseFetch(['key']);
  await assert.rejects(request, /Sign-out is in progress/);
  await paused;
  assert.equal(writes, 0);
  await assert.rejects(account.syncPasskeys(1), /Sign-out is in progress/);
  account.resumePasskeySync();
  const next = account.syncPasskeys(1);
  await new Promise((resolve) => setImmediate(resolve));
  releaseFetch(['key']);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes, 1);
  let finished = false;
  const waiting = account.pausePasskeySync().then(() => { finished = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false);
  releaseWrite();
  await Promise.all([next, waiting]);
  assert.equal(finished, true);
});
