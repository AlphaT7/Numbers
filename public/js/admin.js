import { api, setCsrf } from './api.js';
import { wireShowPassword } from './showpw.js';
import { showNavigation } from './navigation.js';
import { openStore } from './data.js';
import { wireSignOut } from './signout.js';
wireShowPassword();
const $ = (id) => document.getElementById(id);
let session;
let me;
wireSignOut(() => session);

async function list() {
  const users = await api('/admin/users');
  const adminCount = users.filter((account) => account.role === 'admin').length;
  $('users').replaceChildren(...users.map((u) => {
    const tr = document.createElement('tr');
    for (const t of [u.name, u.email, u.role]) { const td = document.createElement('td'); td.textContent = t; tr.append(td); }
    const actions = document.createElement('td');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'action-button secondary-button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${u.name}`);
    const source = me.sharedReadings && String(u.id) === me.sharedReadings;
    remove.disabled = u.id === me.id || source || (u.role === 'admin' && adminCount === 1);
    if (source) remove.title = 'The shared readings source account cannot be removed.';
    remove.addEventListener('click', () => removeUser(u));
    actions.append(remove);
    tr.append(actions);
    return tr;
  }));
}

try {
  me = await api('/me');
  if (me.role !== 'admin') throw Object.assign(new Error('Admins only.'), { status: 403 });
  setCsrf(me.csrf);
  showNavigation(me.role);
  session = await openStore(me.id, () => {}, me.sharedReadings);
  await list();
} catch (e) { location.href = e.status === 401 ? '/login.html' : '/'; }

async function removeUser(user) {
  if (!confirm(`Remove ${user.name} (${user.email})? This cannot be undone.`)) return;
  $('users-error').textContent = '';
  try {
    await api(`/admin/users/${user.id}`, { method: 'DELETE' });
    await list();
  } catch (e) {
    $('users-error').textContent = e.message;
  }
}

$('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('err').textContent = '';
  const f = Object.fromEntries(new FormData(e.target));
  try { await api('/admin/users', { method: 'POST', body: f }); e.target.reset(); await list(); }
  catch (ex) { $('err').textContent = ex.message; }
});
