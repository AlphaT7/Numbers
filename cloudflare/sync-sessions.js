const attachment = (socket) => {
  try {
    return socket.deserializeAttachment();
  } catch {
    return null;
  }
};

const isOpen = (socket) => socket.readyState === 1;
const validSession = (session) =>
  session &&
  /^[a-f0-9]{64}$/.test(session.hash) &&
  session.accessBound === true &&
  Number.isSafeInteger(session.expiresAt) &&
  Number.isSafeInteger(session.userId) && session.userId > 0;

export function getSessionAttachment(socket) {
  const value = attachment(socket);
  if (value?.__mtSession) return value.__mtSession;
  return validSession(value) ? value : null;
}

export async function validateSessionMessage(ctx, db, socket, now = Date.now()) {
  const session = getSessionAttachment(socket);
  const [, pathId] = ctx.getTags(socket) || [];
  if (!validSession(session) || session.expiresAt <= now || pathId !== 'sync/shared' ||
      ctx.storage.sql.exec(
        'SELECT 1 FROM mt_session_revocations WHERE id_hash = ? AND expires_at > ?',
        session.hash, now
      ).toArray().length > 0) {
    return false;
  }
  const active = await db.prepare(
    'SELECT user_id, expires_at FROM sessions WHERE id_hash = ? AND expires_at > ?'
  ).bind(session.hash, now).first();
  return Boolean(active && active.user_id === session.userId &&
    active.expires_at >= session.expiresAt && active.expires_at > now);
}

export function isSyncSocketEligible(ctx, socket, now = Date.now()) {
  if (!isOpen(socket)) return false;
  const session = getSessionAttachment(socket);
  if (!validSession(session) || ctx.getTags(socket)?.[1] !== 'sync/shared' || session.expiresAt <= now) return false;
  return ctx.storage.sql.exec(
    'SELECT 1 FROM mt_session_revocations WHERE id_hash = ? AND expires_at > ?',
    session.hash, now
  ).toArray().length === 0;
}

export function filterSyncSockets(ctx) {
  return new Proxy(ctx, {
    get(target, property) {
      if (property === 'getWebSockets') {
        return (...args) => target.getWebSockets(...args)
          .filter((socket) => isSyncSocketEligible(target, socket));
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

export function closeExpiredOrRevokedSockets(ctx, now = Date.now()) {
  for (const socket of ctx.getWebSockets()) {
    if (!isOpen(socket)) continue;
    const session = getSessionAttachment(socket);
    if (!session) continue;
    if (session.expiresAt <= now) {
      socket.close(1008, 'Session expired');
      continue;
    }
    const revoked = ctx.storage.sql.exec(
      'SELECT 1 FROM mt_session_revocations WHERE id_hash = ? AND expires_at > ?',
      session.hash, now
    ).toArray().length > 0;
    if (revoked) socket.close(1008, 'Session revoked');
  }
}

export function attachSession(ctx, clientId, session) {
  const socket = ctx.getWebSockets().find((candidate) => ctx.getTags(candidate)?.[0] === clientId);
  if (!socket || !validSession(session)) return false;
  const previous = attachment(socket);
  const metadata = previous && typeof previous === 'object' && !Array.isArray(previous)
    ? previous
    : previous === null ? {} : { __mtPreviousAttachment: previous };
  socket.serializeAttachment({ ...metadata, __mtSession: session });
  return true;
}

export async function scheduleSessionExpiry(ctx, additionalExpiries = []) {
  const now = Date.now();
  const expiries = ctx.getWebSockets()
    .filter(isOpen)
    .map(getSessionAttachment)
    .filter((session) => validSession(session) && session.expiresAt > now)
    .map((session) => session.expiresAt);
  const allExpiries = expiries.concat(additionalExpiries.filter((expiry) =>
    Number.isSafeInteger(expiry) && expiry > now
  ));
  if (allExpiries.length) {
    await ctx.storage.setAlarm(Math.min(...allExpiries));
  } else {
    await ctx.storage.deleteAlarm();
  }
}

export async function revokeSession(ctx, hash) {
  for (const socket of ctx.getWebSockets()) {
    if (isOpen(socket) && getSessionAttachment(socket)?.hash === hash) {
      socket.close(1008, 'Session signed out');
    }
  }
  await scheduleSessionExpiry(ctx);
}

export async function expireSessions(ctx, now = Date.now()) {
  for (const socket of ctx.getWebSockets()) {
    const session = getSessionAttachment(socket);
    if (isOpen(socket) && validSession(session) && session.expiresAt <= now) {
      socket.close(1008, 'Session expired');
    }
  }
  await scheduleSessionExpiry(ctx);
}

export async function closeUntrackedSessions(ctx) {
  const now = Date.now();
  for (const socket of ctx.getWebSockets()) {
    const session = getSessionAttachment(socket);
    if (isOpen(socket) && !validSession(session)) {
      socket.close(1008, 'Session authorization required');
    } else if (isOpen(socket) && session.expiresAt <= now) {
      socket.close(1008, 'Session expired');
    }
  }
  await scheduleSessionExpiry(ctx);
}
