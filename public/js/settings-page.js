import { Component, h } from './vendor/preact.mjs';
import { Header } from './report-page.js?settings=1';
import { api } from './api.js';
import { syncPasskeys } from './account.js';
import { passkeysSupported, registerPasskey, friendlyError } from './passkey.js';
import { isInstalled, watchInstall, promptInstall } from './install-state.js';
import { showNavigation } from './navigation.js?spa=reports';
import { wireSignOut } from './signout.js?spa=reports';
import { notificationsSupported, notificationPreference, setNotificationPreference } from './notifications.js';

function InstallPanel({ installed, busy, message, onInstall }) {
  return h('section', { class: 'dashboard-card security-card', 'aria-labelledby': 'install-h' },
    h('div', { class: 'section-heading' },
      h('div', null, h('p', { class: 'section-kicker' }, 'This device'), h('h2', { id: 'install-h' }, 'Install Numbers'))),
    h('p', { class: 'muted' }, 'Add the app to your device for quick access.'),
    h('button', { class: 'action-button secondary-button', id: 'install-app', type: 'button',
      disabled: installed || busy, onClick: onInstall }, installed ? 'Installed' : 'Install'),
    h('p', { class: 'muted', id: 'install-status', role: 'status', 'aria-live': 'polite' }, message));
}

function NotificationsPanel({ enabled, busy, supported, message, onChange }) {
  return h('section', { class: 'dashboard-card security-card', 'aria-labelledby': 'notifications-h' },
    h('div', { class: 'section-heading' },
      h('div', null, h('p', { class: 'section-kicker' }, 'This device'), h('h2', { id: 'notifications-h' }, 'Notifications'))),
    h('label', { class: 'inline notification-setting' },
      h('span', null, 'Receive notifications:'),
      h('input', { type: 'checkbox', checked: enabled, disabled: busy || !supported, onChange })),
    h('p', { class: 'muted' }, 'Get notifications for new readings, including your own, while the app is open. The reading and its date and time may appear on your lock screen.'),
    h('p', { class: 'error', role: 'status', 'aria-live': 'polite' }, message));
}

function PasskeyPanel({ email, passkeys, busy, message, onSubmit, onRemove }) {
  return h('section', { class: 'dashboard-card security-card', id: 'signin-panel', 'aria-labelledby': 'signin-h' },
    h('div', { class: 'section-heading' },
      h('div', null, h('p', { class: 'section-kicker' }, 'This device'), h('h2', { id: 'signin-h' }, 'Fingerprint or face sign-in')),
      h('span', { class: 'heading-icon', 'aria-hidden': 'true' },
        h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
          h('path', { d: 'M12 3a7 7 0 0 0-7 7v2a2 2 0 0 0 2 2h1v-4a4 4 0 0 1 8 0v4h1a2 2 0 0 0 2-2v-2a7 7 0 0 0-7-7Z' }),
          h('path', { d: 'M8 14v2a4 4 0 0 0 8 0v-2' })))),
    h('p', { class: 'muted passkey-description' }, "Use your device's own lock for offline access. Your fingerprint or face stays on your device and is never sent to this app."),
    h('ul', { id: 'passkey-list', class: 'passkey-list' },
      passkeys.map((key) => h('li', { key: key.id }, `${key.label}, added ${new Date(key.createdAt).toLocaleDateString()} `,
        h('button', { type: 'button', class: 'link', disabled: busy, onClick: () => onRemove(key.id) }, 'Remove')))),
    h('form', { id: 'passkey-form', class: 'reading-form', onSubmit },
      h('input', { name: 'email', type: 'email', autocomplete: 'username', value: email, style: 'display: none' }),
      h('label', { class: 'form-field' }, h('span', null, 'Confirm your password to add a sign-in method'),
        h('input', { name: 'password', type: 'password', autocomplete: 'current-password', maxlength: 200, required: true })),
      h('button', { class: 'action-button secondary-button', id: 'passkey-add', type: 'submit', disabled: busy }, 'Turn on for this device')),
    h('p', { class: 'error', id: 'passkey-msg', role: 'status' }, message));
}

export class SettingsPage extends Component {
  state = { installed: isInstalled(), installBusy: false, installMessage: isInstalled() ? 'Numbers is installed on this device.' : '',
    supported: false, passkeys: [], passkeyBusy: true, passkeyMessage: '',
    notificationSupported: notificationsSupported(), notificationEnabled: false, notificationBusy: true, notificationMessage: '',
    status: this.props.profile.authProvider === 'cloudflare-access'
      ? 'Sign-in is managed by Cloudflare Access.'
      : this.props.offline ? 'Connect to the internet to manage sign-in methods.' : '' };

  componentDidMount() {
    this.removeNavigation = showNavigation(this.props.profile.role);
    wireSignOut(() => this.props.session, (busy, error) => {
      this.signingOut = busy;
      this.props.onSignOutBusy?.(busy, error);
    });
    this.removeInstallListener = watchInstall(() => {
      if (!this.disposed) this.setState({ installed: true, installMessage: 'Numbers is installed on this device.' });
    });
    if (this.props.profile.authProvider !== 'cloudflare-access') this.initializePasskeys();
    this.initializeNotifications();
  }

  componentWillUnmount() {
    this.disposed = true;
    this.removeNavigation?.();
    this.removeInstallListener?.();
  }

  async initializePasskeys() {
    try {
      const supported = await passkeysSupported();
      if (this.disposed) return;
      if (!supported) {
        this.setState({ status: 'Fingerprint or face sign-in is not supported on this device or browser.', passkeyBusy: false });
        return;
      }
      this.setState({ supported: true });
      const passkeys = await syncPasskeys(this.props.profile.id);
      if (!this.disposed) this.setState({ passkeys, passkeyBusy: false });
    } catch (error) {
      if (!this.disposed) this.setState({ passkeyBusy: false,
        passkeyMessage: error.offline ? 'Connect to the internet to manage sign-in methods.' : error.message });
      else console.error('Unable to load sign-in methods:', error);
    }
  }

  async initializeNotifications() {
    if (!this.state.notificationSupported) {
      this.setState({ notificationBusy: false, notificationMessage: 'Notifications are not supported on this device or browser. On iPhone or iPad with iOS or iPadOS 16.4 or later, use Share > Add to Home Screen, then open the app from your Home Screen.' });
      return;
    }
    try {
      let enabled = await notificationPreference(this.props.profile.id);
      let message = '';
      if (enabled && Notification.permission !== 'granted') {
        await setNotificationPreference(this.props.profile.id, false);
        enabled = false;
        message = 'Notifications are turned off because browser permission is not granted.';
      }
      if (!this.disposed) this.setState({ notificationEnabled: enabled, notificationBusy: false, notificationMessage: message });
    } catch (error) {
      if (!this.disposed) this.setState({ notificationBusy: false, notificationMessage: `Unable to load notification settings: ${error.message}` });
      else console.error('Unable to load notification settings:', error);
    }
  }

  async changeNotifications(event) {
    if (this.state.notificationBusy) return;
    const enabled = event.currentTarget.checked;
    this.setState({ notificationBusy: true, notificationMessage: '' });
    try {
      if (enabled) {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to turn this on.');
        if (!await navigator.serviceWorker.getRegistration()) throw new Error('The app service worker is not available. Reload and try again.');
      }
      if (this.disposed || this.signingOut) return;
      await setNotificationPreference(this.props.profile.id, enabled);
      if (!this.disposed) this.setState({ notificationEnabled: enabled });
    } catch (error) {
      if (!this.disposed) this.setState({ notificationMessage: `Unable to update notifications: ${error.message}` });
      else console.error('Unable to update notifications:', error);
    } finally {
      if (!this.disposed) this.setState({ notificationBusy: false });
    }
  }

  async install() {
    if (this.state.installBusy || this.state.installed) return;
    this.setState({ installBusy: true });
    try {
      const message = await promptInstall();
      if (!this.disposed) this.setState({ installMessage: isInstalled() ? 'Numbers is installed on this device.' : message });
    } catch (error) {
      if (!this.disposed) this.setState({ installMessage: `Unable to start installation: ${error.message}` });
      else console.error('Unable to start installation:', error);
    } finally {
      if (!this.disposed) this.setState({ installBusy: false });
    }
  }

  async addPasskey(event) {
    event.preventDefault();
    if (this.state.passkeyBusy) return;
    const password = event.currentTarget.elements.namedItem('password');
    const value = password.value;
    password.value = '';
    this.setState({ passkeyBusy: true, passkeyMessage: '' });
    try {
      await registerPasskey(value);
      const passkeys = await syncPasskeys(this.props.profile.id);
      if (!this.disposed) this.setState({ passkeys, passkeyMessage: 'Done. You can now sign in with your fingerprint or face on this device.' });
    } catch (error) {
      if (!this.disposed) this.setState({ passkeyMessage: friendlyError(error) });
      else console.error('Unable to add a sign-in method:', error);
    } finally {
      if (!this.disposed) this.setState({ passkeyBusy: false });
    }
  }

  async removePasskey(id) {
    if (this.state.passkeyBusy) return;
    this.setState({ passkeyBusy: true, passkeyMessage: '' });
    try {
      await api('/passkeys/' + encodeURIComponent(id), { method: 'DELETE' });
      const passkeys = await syncPasskeys(this.props.profile.id);
      if (!this.disposed) this.setState({ passkeys });
    } catch (error) {
      if (!this.disposed) this.setState({ passkeyMessage: error.message });
      else console.error('Unable to remove a sign-in method:', error);
    } finally {
      if (!this.disposed) this.setState({ passkeyBusy: false });
    }
  }

  render() {
    return [
      h(Header, {}),
      h('p', { id: 'logout-err', class: 'logout-error error', role: 'alert' }),
      h('main', { class: 'dashboard-main' }, h('div', { class: 'settings-content' },
        h('div', { class: 'overview' }, h('div', { class: 'overview-copy' },
          h('p', { class: 'section-kicker' }, 'Your account'), h('h1', null, 'Settings'))),
        h('p', { id: 'security-status', class: 'muted', role: 'status' }, this.state.status),
        h(NotificationsPanel, { enabled: this.state.notificationEnabled, busy: this.state.notificationBusy,
          supported: this.state.notificationSupported, message: this.state.notificationMessage,
          onChange: (event) => this.changeNotifications(event) }),
        h(InstallPanel, { installed: this.state.installed, busy: this.state.installBusy, message: this.state.installMessage,
          onInstall: () => this.install() }),
        this.props.profile.authProvider !== 'cloudflare-access' && this.state.supported &&
          h(PasskeyPanel, { email: this.props.profile.email, passkeys: this.state.passkeys, busy: this.state.passkeyBusy,
          message: this.state.passkeyMessage, onSubmit: (event) => this.addPasskey(event), onRemove: (id) => this.removePasskey(id) })))
    ];
  }
}
