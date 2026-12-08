// Minimal WebAuthn (passkey) checks using only node:crypto. The browser's getPublicKey() hands us the
// key as a standard SPKI document, so no CBOR parsing is needed. Attestation is not requested.
import { createPublicKey, createHash, verify, timingSafeEqual } from 'node:crypto';

export const ALGS = [-7, -257];                                  // ES256, RS256
const sha256 = (b) => createHash('sha256').update(b).digest();
export const b64u = (b) => Buffer.from(b).toString('base64url');
export const fromB64u = (s) => Buffer.from(s, 'base64url');
const fail = (m) => { throw new Error(m); };

export function checkClientData(b64, type, challenge, origin) {
  const raw = fromB64u(b64);
  const cd = JSON.parse(raw.toString('utf8'));
  if (cd.type !== type) fail('wrong type');
  if (cd.challenge !== challenge) fail('wrong challenge');
  if (cd.origin !== origin) fail('wrong origin');
  return raw;
}

export function checkAuthData(buf, rpId, { attested = false } = {}) {
  if (buf.length < 37) fail('short authenticator data');
  if (!timingSafeEqual(buf.subarray(0, 32), sha256(rpId))) fail('wrong rp id');
  const flags = buf[32];
  if (!(flags & 0x01)) fail('user not present');
  if (!(flags & 0x04)) fail('user not verified');                // fingerprint, face, or PIN is required
  const out = { counter: buf.readUInt32BE(33) };
  if (attested) {
    if (!(flags & 0x40) || buf.length < 55) fail('no credential data');
    const len = buf.readUInt16BE(53);
    out.credentialId = buf.subarray(55, 55 + len);
  }
  return out;
}

export function loadKey(publicKeyB64, alg) {
  const key = createPublicKey({ key: fromB64u(publicKeyB64), format: 'der', type: 'spki' });
  const expect = alg === -7 ? 'ec' : alg === -257 ? 'rsa' : null;
  if (!expect || key.asymmetricKeyType !== expect) fail('unsupported key');
  return key;
}

export function verifyAssertion({ publicKey, alg, authData, clientDataRaw, signature }) {
  const signed = Buffer.concat([authData, sha256(clientDataRaw)]);
  return verify('sha256', signed, loadKey(publicKey, alg), signature);
}
