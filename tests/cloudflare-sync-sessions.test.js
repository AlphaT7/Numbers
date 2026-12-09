import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  attachSession,
  closeExpiredOrRevokedSockets,
  closeUntrackedSessions,
  expireSessions,
  filterSyncSockets,
  revokeSession,
  scheduleSessionExpiry,
  validateSessionMessage
} from '../cloudflare/sync-sessions.js';

function socket(clientId, session = null, readyState = 1) {
  if (session?.__mtSession) session.__mtSession.accessBound = true;
  else if (session?.hash) session.accessBound = true;
  return {
    clientId,
    readyState,
    session,
    closed: null,
    messages: [],
    serializeAttachment(value) { this.session = structuredClone(value); },
    deserializeAttachment() { return this.session ?? null; },
    send(message) {
      if (this.readyState !== 1) throw new Error('socket is not open');
      this.messages.push(message);
    },
    close(code, reason) {
      this.closed = { code, reason };
      this.readyState = 3;
    }
  };
}

function context(sockets) {
  const alarms = [];
  const revoked = new Set();
  return {
    alarms,
    revoked,
    getWebSockets: () => sockets,
    getTags: (webSocket) => [webSocket.clientId, 'sync/shared'],
    storage: {
      async setAlarm(at) { alarms.push(['set', at]); },
      async deleteAlarm() { alarms.push(['delete']); },
      sql: { exec(_sql, hash) { return { toArray: () => revoked.has(hash) ? [{ 1: 1 }] : [] }; } }
    }
  };
}

test('stores per-session metadata on the matching hibernating socket', () => {
  const sockets = [socket('client-a'), socket('client-b')];
  const ctx = context(sockets);
  const session = { hash: 'a'.repeat(64), userId: 42, expiresAt: Date.now() + 60_000, accessBound: true };

  assert.equal(attachSession(ctx, 'client-b', session), true);
  assert.equal(sockets[0].deserializeAttachment(), null);
  assert.deepEqual(sockets[1].deserializeAttachment().__mtSession, session);
  assert.equal(attachSession(ctx, 'missing-client', session), false);
  assert.deepEqual(sockets[1].deserializeAttachment().__mtSession, session);
});

test('preserves previous socket attachment metadata when adding session data', () => {
  const sockets = [socket('client', { tinybase: 'metadata' })];
  const ctx = context(sockets);
  attachSession(ctx, 'client', { hash: 'a'.repeat(64), userId: 42, expiresAt: Date.now() + 60_000, accessBound: true });
  const stored = sockets[0].deserializeAttachment();
  assert.equal(stored.tinybase, 'metadata');
  assert.equal(stored.__mtSession.hash, 'a'.repeat(64));
});

test('schedules the earliest connected session expiry and clears empty alarms', async () => {
  const now = Date.now();
  const ctx = context([
    socket('a', { hash: 'a'.repeat(64), userId: 42, expiresAt: now + 60_000 }),
    socket('b', { hash: 'b'.repeat(64), userId: 42, expiresAt: now + 30_000 }),
    socket('closed', { hash: 'c'.repeat(64), userId: 42, expiresAt: now + 10_000 }, 3),
    socket('untracked')
  ]);
  await scheduleSessionExpiry(ctx);
  assert.deepEqual(ctx.alarms, [['set', now + 30_000]]);

  const empty = context([]);
  await scheduleSessionExpiry(empty);
  assert.deepEqual(empty.alarms, [['delete']]);
});

test('logout closes only sockets for the matching session and retains other session alarms', async () => {
  const now = Date.now();
  const sockets = [
    socket('signed-out', { hash: 'a'.repeat(64), userId: 42, expiresAt: now + 60_000 }),
    socket('other-session', { hash: 'b'.repeat(64), userId: 42, expiresAt: now + 30_000 })
  ];
  const ctx = context(sockets);
  await revokeSession(ctx, 'a'.repeat(64));

  assert.deepEqual(sockets[0].closed, { code: 1008, reason: 'Session signed out' });
  assert.equal(sockets[1].closed, null);
  assert.deepEqual(ctx.alarms, [['set', now + 30_000]]);
});

test('alarm closes expired sessions while leaving other sessions connected', async () => {
  const now = Date.now();
  const sockets = [
    socket('expired', { hash: 'a'.repeat(64), userId: 42, expiresAt: now - 1 }),
    socket('active', { hash: 'b'.repeat(64), userId: 42, expiresAt: now + 30_000 })
  ];
  const ctx = context(sockets);
  await expireSessions(ctx, now);

  assert.deepEqual(sockets[0].closed, { code: 1008, reason: 'Session expired' });
  assert.equal(sockets[1].closed, null);
  assert.deepEqual(ctx.alarms, [['set', now + 30_000]]);
});

test('closes legacy sockets without persisted session metadata', async () => {
  const legacy = socket('legacy', { __mtSession: { hash: 'a'.repeat(64), userId: 42, expiresAt: Date.now() + 60_000 } });
  delete legacy.session.__mtSession.accessBound;
  const sockets = [legacy];
  const ctx = context(sockets);
  await closeUntrackedSessions(ctx);
  assert.deepEqual(sockets[0].closed, { code: 1008, reason: 'Session authorization required' });
  assert.deepEqual(ctx.alarms, [['delete']]);
});

test('checks current database and revocation state on every message', async () => {
  const now = Date.now();
  const hash = 'a'.repeat(64);
  const session = { hash, userId: 42, expiresAt: now + 60_000 };
  const ctx = context([socket('client', { __mtSession: session })]);
  const db = { prepare() { return { bind() { return { async first() {
    return { user_id: 42, expires_at: session.expiresAt + 60_000 };
  } }; } }; } };

  assert.equal(await validateSessionMessage(ctx, db, ctx.getWebSockets()[0], now), true);
  ctx.revoked.add(hash);
  assert.equal(await validateSessionMessage(ctx, db, ctx.getWebSockets()[0], now), false);
  ctx.revoked.clear();
  assert.equal(await validateSessionMessage(ctx, db, ctx.getWebSockets()[0], session.expiresAt), false);
  assert.equal(await validateSessionMessage(ctx, { prepare() { return { bind() { return { async first() { return null; } }; } }; } },
    ctx.getWebSockets()[0], now), false);
});

test('closes expired and revoked sockets before an outgoing broadcast', () => {
  const now = Date.now();
  const expired = socket('expired', { __mtSession: { hash: 'a'.repeat(64), userId: 42, expiresAt: now } });
  const revoked = socket('revoked', { __mtSession: { hash: 'b'.repeat(64), userId: 42, expiresAt: now + 60_000 } });
  const active = socket('active', { __mtSession: { hash: 'c'.repeat(64), userId: 42, expiresAt: now + 60_000 } });
  const ctx = context([expired, revoked, active]);
  const expiredSend = expired.send;
  const revokedSend = revoked.send;
  ctx.revoked.add('b'.repeat(64));

  closeExpiredOrRevokedSockets(ctx, now);

  assert.deepEqual(expired.closed, { code: 1008, reason: 'Session expired' });
  assert.deepEqual(revoked.closed, { code: 1008, reason: 'Session revoked' });
  assert.equal(active.closed, null);
  assert.equal(expired.send, expiredSend);
  assert.equal(revoked.send, revokedSend);
  const clientContext = filterSyncSockets(ctx);
  assert.deepEqual(clientContext.getWebSockets(), [active]);
  for (const recipient of clientContext.getWebSockets()) recipient.send('broadcast');
  assert.deepEqual(active.messages, ['broadcast']);
  assert.deepEqual(expired.messages, []);
  assert.deepEqual(revoked.messages, []);
});
