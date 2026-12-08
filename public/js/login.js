import './register-sw.js';
import { api } from './api.js';
import { wireShowPassword } from './showpw.js';
import { passkeysSupported, loginWithPasskey, friendlyError } from './passkey.js';

wireShowPassword();
const err = document.getElementById('err');

document.getElementById('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  err.textContent = '';
  const f = new FormData(e.target);
  try {
    await api('/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
    location.href = '/';
  } catch (ex) { err.textContent = ex.message; }
});

const btn = document.getElementById('passkey-login');
if (await passkeysSupported()) {
  btn.hidden = false;
  btn.addEventListener('click', async () => {
    err.textContent = '';
    try { await loginWithPasskey(); location.href = '/'; }
    catch (ex) { err.textContent = friendlyError(ex); }
  });
}
