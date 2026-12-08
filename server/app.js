import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { COOKIE } from './config.js';
import { getSession } from './session.js';
import authRoutes from './routes/auth.js';
import passkeyRoutes from './routes/passkeys.js';
import adminRoutes from './routes/admin.js';

const isProd = process.env.NODE_ENV === 'production';

export async function buildApp() {
  const app = Fastify({ logger: true, trustProxy: true });

  await app.register(helmet);
  await app.register(cookie);
  await app.register(fastifyStatic, { root: join(dirname(fileURLToPath(import.meta.url)), '..', 'public') });

  app.decorate('cookieOptions', { httpOnly: true, secure: isProd, sameSite: 'strict', path: '/', maxAge: 60 * 60 * 24 * 30 });
  app.decorateRequest('user', null);
  app.decorateRequest('session', null);

  app.addHook('onRequest', async (req, reply) => {
    const s = getSession(req.cookies[COOKIE]);
    if (s) { req.session = { csrf: s.csrf }; req.user = s; }
    const path = req.url.split('?')[0];
    if (path === '/admin.html') {
      if (!s) return reply.redirect('/login.html');
      if (s.role !== 'admin') return reply.redirect('/');
    }
    if (path === '/security.html') {
      if (!s) return reply.redirect('/login.html');
    }
  });
  app.addHook('onSend', async (req, reply, payload) => {
    if (['/admin.html', '/security.html'].includes(req.url.split('?')[0])) reply.header('cache-control', 'no-store');
    return payload;
  });

  app.decorate('requireUser', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in to continue.' });
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-csrf-token'] !== req.session.csrf) {
      return reply.code(403).send({ error: 'Session check failed. Reload the page.' });
    }
  });
  app.decorate('requireAdmin', async (req, reply) => {
    await app.requireUser(req, reply);
    if (!reply.sent && req.user.role !== 'admin') return reply.code(403).send({ error: 'Admins only.' });
  });

  app.get('/health', async () => ({ ok: true }));
  app.get('/dashboard.html', async (req, reply) => {
    const query = req.raw.url.includes('?') ? req.raw.url.slice(req.raw.url.indexOf('?')) : '';
    return reply.redirect('/' + query);
  });
  await app.register(authRoutes, { prefix: '/api' });
  await app.register(passkeyRoutes, { prefix: '/api' });
  await app.register(adminRoutes, { prefix: '/api' });
  return app;
}
