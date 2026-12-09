import { sharedReadingsId } from './shared-readings.js';

export function sessionCookie(header) {
  const cookies = header.split(';').map((part) => part.trim());
  const matches = cookies.filter((part) => part.startsWith('mt_sid='));
  if (matches.length !== 1) return null;
  const token = matches[0].slice('mt_sid='.length);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

export async function hashToken(token) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function syncRequest(request, env, accessIdentity) {
  const url = new URL(request.url);
  if (url.pathname !== '/sync/shared') return new Response('Not found', { status: 404 });
  const accessEmail = accessIdentity?.email;
  const accessExpiresAt = accessIdentity?.exp * 1000;
  if (typeof accessEmail !== 'string' || !accessEmail.trim() ||
      !Number.isSafeInteger(accessExpiresAt) || accessExpiresAt <= Date.now()) {
    return new Response('Unauthorized', { status: 401 });
  }
  if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('WebSocket upgrade required', { status: 426 });
  }
  if (request.headers.get('Origin') !== url.origin) return new Response('Forbidden', { status: 403 });
  const token = sessionCookie(request.headers.get('Cookie') || '');
  if (!token) return new Response('Unauthorized', { status: 401 });
  const session = await env.numbers.prepare(
    `SELECT s.user_id, s.expires_at, u.email FROM sessions s
      JOIN users u ON u.id=s.user_id WHERE s.id_hash = ? AND s.expires_at > ?`
  ).bind(await hashToken(token), Date.now()).first();
  if (!session) return new Response('Unauthorized', { status: 401 });
  if (session.email.toLowerCase() !== accessEmail.trim().toLowerCase()) {
    return new Response('Forbidden', { status: 403 });
  }
  const id = env.READINGS.idFromName(`user:${await sharedReadingsId(env)}`);
  const headers = new Headers(request.headers);
  headers.set('x-mt-session-hash', await hashToken(token));
  headers.set('x-mt-session-expires', String(Math.min(session.expires_at, accessExpiresAt)));
  headers.set('x-mt-user-id', String(session.user_id));
  return env.READINGS.get(id).fetch(new Request(request, { headers }));
}
