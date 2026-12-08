// Checks a passkey signature in the browser (WebCrypto), for unlocking while offline.
// Pure functions, no DOM, so the same code can be tested in Node.
const text = new TextEncoder();

export const bytesToB64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const b64uToBytes = (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const fail = (m) => { throw new Error(m); };

// Passkeys sign ECDSA as ASN.1 DER; WebCrypto wants the raw r||s form.
function derToRaw(der, size = 32) {
  let i = 2;                                                      // skip 0x30 and the length byte
  if (der[0] !== 0x30) fail('bad signature');
  if (der[1] & 0x80) i += der[1] & 0x7f;
  const part = () => {
    if (der[i++] !== 0x02) fail('bad signature');
    let len = der[i++], v = der.subarray(i, i + len); i += len;
    while (v.length > size && v[0] === 0) v = v.subarray(1);
    const out = new Uint8Array(size); out.set(v, size - v.length); return out;
  };
  const r = part(), s = part();
  return Uint8Array.from([...r, ...s]);
}

// record: { publicKey (base64url SPKI), alg }. response: the three byte arrays from navigator.credentials.get().
export async function verifyLocalAssertion({ record, challenge, response, origin, rpId }) {
  const clientRaw = new Uint8Array(response.clientDataJSON);
  const cd = JSON.parse(new TextDecoder().decode(clientRaw));
  if (cd.type !== 'webauthn.get') fail('wrong type');
  if (cd.challenge !== bytesToB64u(challenge)) fail('wrong challenge');
  if (cd.origin !== origin) fail('wrong origin');

  const ad = new Uint8Array(response.authenticatorData);
  if (ad.length < 37) fail('short data');
  const expectHash = await sha256(text.encode(rpId));
  if (!expectHash.every((v, i) => v === ad[i])) fail('wrong site');
  if (!(ad[32] & 0x01) || !(ad[32] & 0x04)) fail('not verified by fingerprint, face or PIN');

  const spki = b64uToBytes(record.publicKey);
  let key, algo, sig = new Uint8Array(response.signature);
  if (record.alg === -7) {
    key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    algo = { name: 'ECDSA', hash: 'SHA-256' }; sig = derToRaw(sig);
  } else if (record.alg === -257) {
    key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    algo = { name: 'RSASSA-PKCS1-v1_5' };
  } else fail('unsupported key');

  const data = Uint8Array.from([...ad, ...(await sha256(clientRaw))]);
  if (!(await crypto.subtle.verify(algo, key, sig, data))) fail('signature does not match');
  return true;
}
