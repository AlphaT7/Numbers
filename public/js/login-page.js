import { Component, h } from './vendor/preact.mjs';
import { api } from './api.js';
import { passkeysSupported, loginWithPasskey, friendlyError } from './passkey.js';

const icon = (children, props = {}) => h('svg', {
  'aria-hidden': 'true', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...props
}, children);

function PulseIcon({ strokeWidth = '1.8' }) {
  return icon(h('path', { d: 'M3 12h4l3-7 4 14 3-7h4' }), { 'stroke-width': strokeWidth });
}

function LoginHeader() {
  return h('header', { class: 'login-header' },
    h('a', { class: 'login-brand', href: '/login.html', 'aria-label': 'Numbers home' },
      h('span', { class: 'login-brand-mark', 'aria-hidden': 'true' }, h(PulseIcon, { strokeWidth: '2' })),
      h('span', null, 'Numbers')));
}

function LoginForm({ showPassword, onShowPassword, onSubmit, error, busy }) {
  return h('section', { class: 'login-card', 'aria-label': 'Sign in' },
    h('form', { id: 'login', onSubmit },
      h('div', { class: 'login-field' },
        h('label', { for: 'email' }, 'Email address'),
        h('div', { class: 'login-input-wrap' },
          icon([
            h('rect', { x: '3', y: '5', width: '18', height: '14', rx: '2' }),
            h('path', { d: 'm3 7 9 6 9-6' })
          ], { class: 'login-input-icon' }),
          h('input', { id: 'email', name: 'email', type: 'email', autocomplete: 'username',
            placeholder: 'name@example.com', required: true }))),
      h('div', { class: 'login-field' },
        h('label', { for: 'password' }, 'Password'),
        h('div', { class: 'login-input-wrap' },
          icon([
            h('rect', { x: '4', y: '10', width: '16', height: '11', rx: '2' }),
            h('path', { d: 'M8 10V7a4 4 0 0 1 8 0v3' })
          ], { class: 'login-input-icon' }),
          h('input', { id: 'password', name: 'password', type: showPassword ? 'text' : 'password',
            autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false',
            placeholder: 'Enter your password', required: true })),
        h('label', { class: 'inline' },
          h('input', { type: 'checkbox', checked: showPassword, onChange: onShowPassword }), ' Show password')),
      h('button', { class: 'login-submit', type: 'submit', disabled: busy },
        h('span', null, 'Sign in to dashboard'),
        icon(h('path', { d: 'M5 12h14m-6-6 6 6-6 6' }),
          { width: '18', height: '18', 'stroke-width': '2' })),
      h('p', { class: 'error', id: 'err', role: 'alert' }, error)));
}

export class LoginPage extends Component {
  state = { error: '', showPassword: false, passkeysAvailable: false, busy: false };

  async componentDidMount() {
    const passkeysAvailable = await passkeysSupported();
    if (!this.disposed) this.setState({ passkeysAvailable });
  }

  componentWillUnmount() { this.disposed = true; }

  async submit(event) {
    event.preventDefault();
    if (this.state.busy) return;
    this.setState({ error: '', busy: true });
    const form = new FormData(event.currentTarget);
    try {
      await api('/login', { method: 'POST', body: { email: form.get('email'), password: form.get('password') } });
      if (!this.disposed) {
        if (this.props.onSuccess) this.props.onSuccess();
        else location.href = '/';
      }
    } catch (error) {
      if (!this.disposed) this.setState({ error: error.message });
      else console.error('Unable to sign in:', error);
    } finally {
      if (!this.disposed) this.setState({ busy: false });
    }
  }

  async signInWithPasskey() {
    if (this.state.busy) return;
    this.setState({ error: '', busy: true });
    try {
      await loginWithPasskey();
      if (!this.disposed) {
        if (this.props.onSuccess) this.props.onSuccess();
        else location.href = '/';
      }
    } catch (error) {
      if (!this.disposed) this.setState({ error: friendlyError(error) });
      else console.error('Unable to sign in with a passkey:', error);
    } finally {
      if (!this.disposed) this.setState({ busy: false });
    }
  }

  render() {
    return [
      h(LoginHeader),
      h('main', { class: 'login' },
        h('section', { class: 'welcome', 'aria-labelledby': 'welcome-title' },
          h('h1', { id: 'welcome-title' }, 'Welcome back'),
          h('p', null, 'Sign in to continue to your dashboard.')),
        h(LoginForm, {
          showPassword: this.state.showPassword,
          onShowPassword: (event) => this.setState({ showPassword: event.currentTarget.checked }),
          onSubmit: (event) => this.submit(event),
          error: this.state.error,
          busy: this.state.busy
        }),
        h('button', { id: 'passkey-login', type: 'button', hidden: !this.state.passkeysAvailable, disabled: this.state.busy,
          onClick: () => this.signInWithPasskey() },
        icon([
          h('path', { d: 'M12 3a7 7 0 0 0-7 7v2a2 2 0 0 0 2 2h1v-4a4 4 0 0 1 8 0v4h1a2 2 0 0 0 2-2v-2a7 7 0 0 0-7-7Z' }),
          h('path', { d: 'M8 14v2a4 4 0 0 0 8 0v-2' })
        ], { width: '20', height: '20' }),
        h('span', null, 'Sign in with fingerprint or face')),
        h('footer', { class: 'login-footer' }, 'Secure access to Numbers'))
    ];
  }
}

