// Fingerprint / face / PIN sign-in using the browser's WebAuthn support. Biometric data stays on the device.
import { api } from './api.js';

const enc = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const dec = (s) => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

export async function passkeysSupported() {
  try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); }
  catch { return false; }
}

export function friendlyError(e) {
  if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return 'Cancelled, or your device did not confirm it.';
  if (e?.name === 'InvalidStateError') return 'This device is already set up.';
  return e?.message || 'Something went wrong.';
}

export const deviceLabel = () => /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone or iPad'
  : /Android/.test(navigator.userAgent) ? 'Android phone' : /Mac/.test(navigator.userAgent) ? 'Mac'
  : /Windows/.test(navigator.userAgent) ? 'Windows PC' : 'This device';

export async function registerPasskey(password, label = deviceLabel()) {
  const { challengeId, options } = await api('/passkey/register/options', { method: 'POST', body: { password } });
  const cred = await navigator.credentials.create({ publicKey: {
    ...options,
    challenge: dec(options.challenge),
    user: { ...options.user, id: dec(options.user.id) },
    excludeCredentials: options.excludeCredentials.map((c) => ({ ...c, id: dec(c.id) }))
  } });
  const r = cred.response;
  await api('/passkey/register/verify', { method: 'POST', body: {
    challengeId, id: cred.id, label,
    clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.getAuthenticatorData()),
    publicKey: enc(r.getPublicKey()), publicKeyAlgorithm: r.getPublicKeyAlgorithm()
  } });
}

export async function loginWithPasskey() {
  const { challengeId, options } = await api('/passkey/login/options', { method: 'POST', body: {} });
  const cred = await navigator.credentials.get({ publicKey: { ...options, challenge: dec(options.challenge) } });
  const r = cred.response;
  await api('/passkey/login/verify', { method: 'POST', body: {
    challengeId, id: cred.id,
    clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature)
  } });
}
