import { createMergeableStore } from 'tinybase';
import { createDurableObjectSqlStoragePersister } from 'tinybase/persisters/persister-durable-object-sql-storage';
import { WsServerDurableObject } from 'tinybase/synchronizers/synchronizer-ws-server-durable-object';
import { syncRequest } from './sync-route.js';
import { attachSession, closeExpiredOrRevokedSockets, closeUntrackedSessions, expireSessions, filterSyncSockets, revokeSession, scheduleSessionExpiry, validateSessionMessage } from './sync-sessions.js';
import { getAccessUser, handleApi } from './api.js';
import { withTransportSecurity } from './security-headers.js';
import { verifyAccessAssertion } from './access.js';

export class ReadingsDurableObject extends WsServerDurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.runtimeCtx = ctx;
    this.ctx = filterSyncSockets(ctx);
    this.db = env.numbers;
    this.runtimeCtx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS mt_session_revocations (
      id_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    )`);
    this.runtimeCtx.blockConcurrencyWhile(() => closeUntrackedSessions(this.runtimeCtx));
  }

  createPersister() {
    return createDurableObjectSqlStoragePersister(createMergeableStore(), this.ctx.storage.sql);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/_session/revoke' && request.method === 'POST') {
      const hash = request.headers.get('x-mt-session-hash') || '';
      const expiresAt = Number(request.headers.get('x-mt-session-expires'));
      if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
        return new Response('Bad request', { status: 400 });
      }
      this.runtimeCtx.storage.sql.exec(
        'INSERT INTO mt_session_revocations (id_hash, expires_at) VALUES (?, ?) ON CONFLICT(id_hash) DO UPDATE SET expires_at = excluded.expires_at',
        hash, expiresAt
      );
      await revokeSession(this.runtimeCtx, hash);
      await this.scheduleSessionAlarm();
      return new Response(null, { status: 204 });
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const hash = request.headers.get('x-mt-session-hash') || '';
      const expiresAt = Number(request.headers.get('x-mt-session-expires'));
      const userId = Number(request.headers.get('x-mt-user-id'));
      if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
          !Number.isSafeInteger(userId) || userId < 1) {
        return new Response('Unauthorized', { status: 401 });
      }

      return this.ctx.blockConcurrencyWhile(async () => {
        const revoked = this.runtimeCtx.storage.sql.exec(
          'SELECT 1 FROM mt_session_revocations WHERE id_hash = ? AND expires_at > ?',
          hash, Date.now()
        ).toArray().length > 0;
        const session = await this.db.prepare(
          'SELECT user_id, expires_at FROM sessions WHERE id_hash = ? AND expires_at > ?'
        ).bind(hash, Date.now()).first();
        if (revoked || url.pathname !== '/sync/shared' || !session || session.user_id !== userId ||
            session.expires_at < expiresAt || session.expires_at <= Date.now()) {
          return new Response('Unauthorized', { status: 401 });
        }

        const response = super.fetch(request);
        if (response.status === 101) {
          const clientId = request.headers.get('sec-websocket-key');
          if (!attachSession(this.runtimeCtx, clientId, { hash, expiresAt, userId, accessBound: true })) {
            this.runtimeCtx.getWebSockets().find((socket) => this.runtimeCtx.getTags(socket)?.[0] === clientId)
              ?.close(1011, 'Unable to track session');
          }
          await this.scheduleSessionAlarm();
        }
        return response;
      });
    }

    return super.fetch(request);
  }

  async alarm() {
    this.runtimeCtx.storage.sql.exec('DELETE FROM mt_session_revocations WHERE expires_at <= ?', Date.now());
    await expireSessions(this.runtimeCtx);
    await this.scheduleSessionAlarm();
  }

  async webSocketMessage(client, message) {
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        for (const socket of this.runtimeCtx.getWebSockets()) {
          if (socket.readyState === 1 && !await validateSessionMessage(this.runtimeCtx, this.db, socket)) {
            socket.close(1008, 'Session expired or revoked');
          }
        }
        if (client.readyState !== 1) return;
        super.webSocketMessage(client, message);
      } catch (error) {
        this.onIgnoredError(error);
        client.close(1011, 'Session validation unavailable');
      }
    });
  }

  webSocketClose(client, code, reason, wasClean) {
    super.webSocketClose(client, code, reason, wasClean);
    client.close(code, reason);
    this.ctx.waitUntil(this.scheduleSessionAlarm().catch((error) => this.onIgnoredError(error)));
  }

  onMessage(fromClientId, toClientId, remainder) {
    closeExpiredOrRevokedSockets(this.runtimeCtx);
    super.onMessage(fromClientId, toClientId, remainder);
  }

  async scheduleSessionAlarm() {
    const expiries = this.runtimeCtx.storage.sql.exec(
      'SELECT MIN(expires_at) AS expires_at FROM mt_session_revocations WHERE expires_at > ?',
      Date.now()
    ).toArray();
    const expiry = expiries[0]?.expires_at;
    await scheduleSessionExpiry(this.runtimeCtx, Number.isSafeInteger(expiry) ? [expiry] : []);
  }

  onIgnoredError(error) {
    console.error('TinyBase synchronization error', error);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const localDevelopment = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    let accessIdentity;
    try {
      accessIdentity = localDevelopment && typeof env.CF_ACCESS_TEST_EMAIL === 'string'
        ? { email: env.CF_ACCESS_TEST_EMAIL, exp: Math.floor(Date.now() / 1000) + 3600 }
        : await verifyAccessAssertion(request, env);
    } catch (error) {
      console.error('Cloudflare Access verification error', error);
      return withTransportSecurity(request, Response.json(
        { error: 'Cloudflare Access verification is unavailable.' },
        { status: 503, headers: { 'cache-control': 'no-store' } }
      ));
    }
    if (!accessIdentity && !localDevelopment) {
      return withTransportSecurity(request, Response.json(
        { error: 'Cloudflare Access authentication is required.' },
        { status: 403, headers: { 'cache-control': 'no-store' } }
      ));
    }
    if (accessIdentity && (typeof accessIdentity.email !== 'string' || !accessIdentity.email.trim())) {
      return withTransportSecurity(request, Response.json(
        { error: 'Cloudflare Access did not provide an email identity.' },
        { status: 403, headers: { 'cache-control': 'no-store' } }
      ));
    }
    const response = await handleRequest(request, env, accessIdentity);
    return withTransportSecurity(request, response);
  }
};

async function handleRequest(request, env, accessIdentity) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/sync/')) return syncRequest(request, env, accessIdentity);
  if (url.pathname.startsWith('/api/')) {
    try { return await handleApi(request, env, accessIdentity); }
    catch (error) {
      console.error('Cloudflare API error', error);
      return Response.json({ error: 'Unable to process the request.' }, { status: 500, headers: { 'cache-control': 'no-store' } });
    }
  }
  if (url.pathname === '/health' && request.method === 'GET') return Response.json({ ok: true });
  if (url.pathname === '/login' || url.pathname === '/login.html') {
    return Response.redirect(new URL('/', url), 302);
  }
  if (['/admin', '/reports', '/security'].includes(url.pathname)) {
    url.pathname += '.html';
    return new Response(null, { status: 302, headers: { location: url.pathname + url.search } });
  }
  if (url.pathname === '/admin.html') {
    try {
      const user = accessIdentity ? await getAccessUser(accessIdentity, env.numbers) : null;
      if (!user) {
        return Response.json({ error: 'Your Access email is not linked to an application account.' }, { status: 403 });
      }
      if (user.role !== 'admin') {
        return new Response(null, { status: 302, headers: { location: new URL('/', url).toString(), 'cache-control': 'no-store' } });
      }
      const response = await env.ASSETS.fetch(request);
      const headers = new Headers(response.headers);
      headers.set('cache-control', 'no-store');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      console.error('Cloudflare admin page auth error', error);
      return Response.json({ error: 'Unable to verify your session.' }, { status: 500, headers: { 'cache-control': 'no-store' } });
    }
  }
  if (url.pathname === '/security.html') {
    try {
      const hasAccessUser = accessIdentity ? await getAccessUser(accessIdentity, env.numbers) : null;
      if (!hasAccessUser) {
        return Response.json({ error: 'Your Access email is not linked to an application account.' }, { status: 403 });
      }
    } catch (error) {
      console.error('Cloudflare security page auth error', error);
      return Response.json({ error: 'Unable to verify your session.' }, { status: 500, headers: { 'cache-control': 'no-store' } });
    }
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set('cache-control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    if (accessIdentity && !await getAccessUser(accessIdentity, env.numbers)) {
      return Response.json({ error: 'Your Access email is not linked to an application account.' }, { status: 403 });
    }
    if (url.pathname === '/') {
      url.pathname = '/index.html';
      return env.ASSETS.fetch(new Request(url, request));
    }
  }
  return env.ASSETS.fetch(request);
}
