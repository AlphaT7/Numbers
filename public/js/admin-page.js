import { Component, h } from './vendor/preact.mjs';
import { Header } from './report-page.js?settings=1';
import { api } from './api.js';
import { showNavigation } from './navigation.js?spa=reports';
import { wireSignOut } from './signout.js?spa=reports';

function Accounts({ users, profile, busy, error, onRemove }) {
  const adminCount = users.filter((user) => user.role === 'admin').length;
  return h('section', { class: 'panel' }, h('h2', null, 'Accounts'),
    h('p', { class: 'error', id: 'users-error', role: 'alert' }, error),
    h('table', { id: 'users' }, h('tbody', null, users.map((user) => {
      const source = profile.sharedReadings && String(user.id) === profile.sharedReadings;
      return h('tr', { key: user.id },
        h('td', null, user.name), h('td', null, user.email), h('td', null, user.role),
        h('td', null, h('button', { type: 'button', class: 'action-button secondary-button',
          'aria-label': `Remove ${user.name}`, title: source ? 'The shared readings source account cannot be removed.' : undefined,
          disabled: busy || user.id === profile.id || source || (user.role === 'admin' && adminCount === 1),
          onClick: () => onRemove(user) }, 'Remove')));
    }))));
}

function AddPerson({ busy, showPassword, onShowPassword, onSubmit, error, cloudflareAccess }) {
  return h('section', { class: 'panel' }, h('h2', null, 'Add a person'),
    h('form', { id: 'add', class: 'row', onSubmit },
      h('label', null, 'Email ', h('input', { name: 'email', type: 'email', required: true })),
      h('label', null, 'Name ', h('input', { name: 'name', required: true })),
      !cloudflareAccess && h('label', null, 'Password (10+ characters) ', h('input', { id: 'new-password', name: 'password',
        type: showPassword ? 'text' : 'password', minlength: 10, autocomplete: 'new-password',
        autocapitalize: 'off', spellcheck: 'false', required: true })),
      !cloudflareAccess && h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: showPassword, onChange: onShowPassword }), ' Show password'),
      h('label', null, 'Role ', h('select', { name: 'role' }, h('option', null, 'member'), h('option', null, 'admin'))),
      h('button', { class: 'primary', type: 'submit', disabled: busy }, 'Create account')),
    cloudflareAccess && h('p', { class: 'muted' }, 'The email must be allowed by your Cloudflare Access application.'),
    h('p', { class: 'error', id: 'err', role: 'alert' }, error));
}

export class AdminPage extends Component {
  state = { users: null, busy: false, usersError: '', addError: '', showPassword: false };

  componentDidMount() {
    if (this.props.profile.role !== 'admin') {
      this.props.onAdminDenied();
      return;
    }
    this.removeNavigation = showNavigation(this.props.profile.role);
    wireSignOut(() => this.props.session, this.props.onSignOutBusy);
    this.loadUsers();
  }

  componentWillUnmount() {
    this.disposed = true;
    this.removeNavigation?.();
  }

  reportError(error, field) {
    if (this.disposed) {
      console.error('Unable to manage users:', error);
    } else if (error.status === 401) {
      location.replace('/login.html');
    } else if (error.status === 403) {
      this.props.onAdminDenied();
    } else {
      this.setState({ [field]: error.offline ? 'Connect to the internet to manage users.' : error.message });
    }
  }

  async loadUsers() {
    if (this.state.busy) return;
    this.setState({ busy: true, usersError: '' });
    try {
      const users = await api('/admin/users');
      if (!this.disposed) this.setState({ users });
    } catch (error) {
      this.reportError(error, 'usersError');
    } finally {
      if (!this.disposed) this.setState({ busy: false });
    }
  }

  async removeUser(user) {
    if (this.state.busy || !confirm(`Remove ${user.name} (${user.email})? This cannot be undone.`)) return;
    this.setState({ busy: true, usersError: '' });
    try {
      await api(`/admin/users/${user.id}`, { method: 'DELETE' });
      if (!this.disposed) {
        const users = await api('/admin/users');
        if (!this.disposed) this.setState({ users });
      }
    } catch (error) {
      this.reportError(error, 'usersError');
    } finally {
      if (!this.disposed) this.setState({ busy: false });
    }
  }

  async addUser(event) {
    event.preventDefault();
    if (this.state.busy) return;
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    this.setState({ busy: true, addError: '' });
    try {
      await api('/admin/users', { method: 'POST', body });
      if (!this.disposed) {
        form.reset();
        this.setState({ showPassword: false });
        const users = await api('/admin/users');
        if (!this.disposed) this.setState({ users });
      }
    } catch (error) {
      this.reportError(error, 'addError');
    } finally {
      if (!this.disposed) this.setState({ busy: false });
    }
  }

  render() {
    if (this.props.profile.role !== 'admin') return h('main', null, h('p', { role: 'status' }, 'Returning to your dashboard...'));
    return [
      h(Header, {}),
      h('p', { id: 'logout-err', class: 'logout-error error', role: 'alert' }),
      h('main', null, h('h1', null, 'Manage users'),
        this.state.users === null
          ? [h('p', { role: this.state.usersError ? 'alert' : 'status' }, this.state.usersError || 'Loading accounts...'),
            this.state.usersError && h('button', { type: 'button', onClick: () => this.loadUsers() }, 'Try again')]
          : [h(Accounts, { users: this.state.users, profile: this.props.profile, busy: this.state.busy, error: this.state.usersError,
              onRemove: (user) => this.removeUser(user) }),
            h(AddPerson, { busy: this.state.busy, showPassword: this.state.showPassword, error: this.state.addError,
            cloudflareAccess: this.props.profile.authProvider === 'cloudflare-access',
              onShowPassword: (event) => this.setState({ showPassword: event.currentTarget.checked }),
              onSubmit: (event) => this.addUser(event) })])
    ];
  }
}
