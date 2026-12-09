import { createRemoteJWKSet, errors, jwksCache, jwtVerify } from 'jose';

const keyCaches = new Map();
const invalidTokenCodes = new Set([
  'ERR_JOSE_ALG_NOT_ALLOWED', 'ERR_JWS_INVALID', 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED',
  'ERR_JWT_CLAIM_VALIDATION_FAILED', 'ERR_JWT_EXPIRED', 'ERR_JWT_INVALID',
  'ERR_JWKS_NO_MATCHING_KEY'
]);

export async function verifyAccessAssertion(request, env, keyResolver) {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;

  const issuer = typeof env.CF_ACCESS_TEAM_DOMAIN === 'string'
    ? env.CF_ACCESS_TEAM_DOMAIN.replace(/\/$/, '')
    : '';
  const audience = env.CF_ACCESS_AUD;
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/i.test(issuer) ||
      typeof audience !== 'string' || !audience.trim()) {
    throw new Error('CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD must identify the Access application.');
  }

  if (!keyResolver) {
    if (!keyCaches.has(issuer)) keyCaches.set(issuer, {});
    keyResolver = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
      [jwksCache]: keyCaches.get(issuer)
    });
  }
  try {
    const { payload } = await jwtVerify(token, keyResolver, {
      issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp']
    });
    if (!Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.exp * 1000)) return null;
    return payload;
  } catch (error) {
    if (error instanceof errors.JOSEError && invalidTokenCodes.has(error.code)) return null;
    throw error;
  }
}
