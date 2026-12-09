import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTransportSecurity } from '../cloudflare/security-headers.js';

test('adds HSTS to HTTPS responses without changing status, body, or existing headers', async () => {
  const response = withTransportSecurity(new Request('https://example.test/api/me'),
    new Response('unauthorized', { status: 401, headers: { 'cache-control': 'no-store' } }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('strict-transport-security'),
    'max-age=63072000; includeSubDomains; preload');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), 'unauthorized');
});

test('allows Cloudflare analytics without enabling arbitrary inline code', () => {
  const response = withTransportSecurity(new Request('https://example.test/'), new Response('ok'));
  const directives = Object.fromEntries(response.headers.get('content-security-policy').split(';')
    .map((directive) => {
      const [name, ...values] = directive.trim().split(/\s+/);
      return [name, values];
    }));
  assert.deepEqual(directives['style-src'], ["'self'", 'https://fonts.googleapis.com']);
  assert.deepEqual(directives['style-src-attr'], ["'unsafe-inline'"]);
  assert.deepEqual(directives['script-src'], [
    "'self'", 'https://static.cloudflareinsights.com/beacon.min.js',
    'https://static.cloudflareinsights.com/beacon.min.js/'
  ]);
  assert.deepEqual(directives['connect-src'], ["'self'"]);
  assert.equal(response.headers.get('permissions-policy'),
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
});

test('leaves HTTP and WebSocket upgrade responses untouched', () => {
  const http = new Response('local');
  const websocket = { status: 101 };
  assert.equal(withTransportSecurity(new Request('http://localhost/health'), http), http);
  assert.equal(withTransportSecurity(new Request('https://example.test/sync/1'), websocket), websocket);
});
