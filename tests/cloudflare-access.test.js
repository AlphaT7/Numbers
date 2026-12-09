import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { verifyAccessAssertion } from '../cloudflare/access.js';

test('verifies Access signatures and required issuer, audience and expiry', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const key = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256' };
  const resolver = createLocalJWKSet({ keys: [key] });
  const env = { CF_ACCESS_TEAM_DOMAIN: 'https://test.cloudflareaccess.com', CF_ACCESS_AUD: 'numbers-audience' };
  const now = Math.floor(Date.now() / 1000);
  const sign = (claims) => new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .sign(privateKey);
  const request = (token) => new Request('https://example.test/', {
    headers: token ? { 'cf-access-jwt-assertion': token } : {}
  });
  const claims = { iss: env.CF_ACCESS_TEAM_DOMAIN, aud: env.CF_ACCESS_AUD, exp: now + 60, email: 'user@example.test' };
  assert.equal((await verifyAccessAssertion(request(await sign(claims)), env, resolver)).email, claims.email);
  assert.equal(await verifyAccessAssertion(request(), env, resolver), null);
  for (const invalid of [
    { ...claims, iss: 'https://other.cloudflareaccess.com' },
    { ...claims, aud: 'other-audience' },
    { ...claims, exp: now - 1 },
    { ...claims, exp: undefined },
    { ...claims, nbf: now + 60 }
  ]) {
    assert.equal(await verifyAccessAssertion(request(await sign(invalid)), env, resolver), null);
  }
  const { privateKey: otherKey } = await generateKeyPair('RS256');
  const forged = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).sign(otherKey);
  assert.equal(await verifyAccessAssertion(request(forged), env, resolver), null);
  await assert.rejects(verifyAccessAssertion(request(await sign(claims)), {
    ...env, CF_ACCESS_TEAM_DOMAIN: 'https://attacker.example'
  }, resolver), /CF_ACCESS_TEAM_DOMAIN/);
});
