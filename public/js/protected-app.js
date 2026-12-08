import { Component, h } from './vendor/preact.mjs';
import { api, setCsrf } from './api.js';
import { unlockIfNeeded } from './offline-lock.js';
import { openStore } from './data.js?spa=reports';
import { startDashboard } from './dashboard.js?spa=reports';
import { ReportPage } from './report-page.js';
import { showNavigation } from './navigation.js?spa=reports';
import { wireSignOut } from './signout.js?spa=reports';

const isReport = (path) => path === '/reports.html' || path === '/reports';
const isSettings = (path) => path === '/security.html' || path === '/security';
const isAdmin = (path) => path === '/admin.html' || path === '/admin';

class DashboardPage extends Component {
  state = { error: '' };

  componentDidMount() {
    this.root = document.getElementById('dashboard-root');
    this.root.append(document.getElementById('dashboard-template').content.cloneNode(true));
    startDashboard(this.props.profile, this.props.offline, this.props.session, this.props.subscribeStatus, showNavigation, this.props.onSignOutBusy, wireSignOut)
      .then((cleanup) => {
        if (this.disposed) cleanup();
        else this.cleanup = cleanup;
      })
      .catch((error) => {
        if (!this.disposed) {
          this.root.replaceChildren();
          this.setState({ error: `Unable to open the dashboard: ${error.message}` });
        }
      });
    if (location.hash) {
      let target = location.hash.slice(1);
      try { target = decodeURIComponent(target); } catch {}
      document.getElementById(target)?.scrollIntoView();
    }
  }

  componentWillUnmount() {
    this.disposed = true;
    this.cleanup?.();
    this.root.replaceChildren();
  }

  render() {
    return this.state.error && h('main', null, h('p', { role: 'alert' }, this.state.error),
      h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
  }
}

export class ProtectedApp extends Component {
  state = { message: 'Checking your account...', error: false, profile: null, session: null,
    templateReady: !!document.getElementById('dashboard-template'), templateError: '',
    settingsPage: null, settingsError: '', adminPage: null, adminError: '', dashboardPage: null, dashboardError: '' };

  async componentDidMount() {
    this.updatePage();
    let profile, offline = false;
    try {
      profile = await api('/me');
      setCsrf(profile.csrf);
      const { csrf, ...cachedProfile } = profile;
      try { localStorage.setItem('mt-me', JSON.stringify(cachedProfile)); } catch {}
    } catch (error) {
      if (this.disposed) return;
      if (error.status === 401) { location.replace('/login.html'); return; }
      if (!error.offline) {
        this.setState({ message: `Unable to load your account: ${error.message}`, error: true });
        return;
      }
      offline = true;
      try { profile = JSON.parse(localStorage.getItem('mt-me')); } catch { profile = null; }
      if (!profile?.id || profile.sharedReadings === undefined) {
        this.setState({ message: 'Connect to the internet once to sign in on this device.', error: true });
        return;
      }
    }

    try {
      if (offline && !(await unlockIfNeeded(profile.id))) return;
      if (this.disposed) return;
      const session = await openStore(profile.id, (status) => this.statusListener?.(status), profile.sharedReadings);
      if (this.disposed) { await session.close(); return; }
      this.session = session;
      this.setState({ profile, session, offline, message: '' });
      this.ensureDashboardTemplate();
      this.ensureDashboardPage();
      this.ensureSettingsPage();
      this.ensureAdminPage();
    } catch (error) {
      if (!this.disposed) this.setState({ message: `Unable to open your readings: ${error.message}`, error: true });
      else console.error('Unable to close the readings session:', error);
    }
  }

  componentDidUpdate(previousProps) {
    if (previousProps.path !== this.props.path) {
      this.updatePage();
      if (this.signingOut) this.onSignOutBusy(true);
      this.ensureDashboardTemplate();
      this.ensureDashboardPage();
      this.ensureSettingsPage();
      this.ensureAdminPage();
    }
  }

  componentWillUnmount() {
    this.disposed = true;
    this.session?.close().catch((error) => console.error('Unable to close the readings session:', error));
  }

  updatePage() {
    const report = isReport(this.props.path);
    const settings = isSettings(this.props.path);
    const admin = isAdmin(this.props.path);
    document.body.className = `dashboard-page${report ? ' report-page' : settings ? ' settings-page' : admin ? ' admin-page' : ''}`;
    document.title = `${report ? 'Reports' : settings ? 'Settings' : admin ? 'Users' : 'Dashboard'} · Numbers`;
    document.getElementById('report-style').media = report ? 'all' : 'not all';
  }

  async ensureDashboardTemplate() {
    if (this.props.preactDashboard || isReport(this.props.path) || isSettings(this.props.path) || isAdmin(this.props.path) || this.state.templateReady || this.loadingTemplate) return;
    this.loadingTemplate = true;
    try {
      const response = await fetch('/index.html?gate=1', { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const template = page.getElementById('dashboard-template');
      if (!template?.content) throw new Error('The dashboard shell is incomplete.');
      if (this.disposed) return;
      document.body.append(document.importNode(template, true));
      this.setState({ templateReady: true });
    } catch (error) {
      if (!this.disposed) this.setState({ templateError: `Unable to load the dashboard: ${error.message}` });
    } finally {
      this.loadingTemplate = false;
    }
  }

  async ensureDashboardPage() {
    if (!this.props.preactDashboard || isReport(this.props.path) || isSettings(this.props.path) ||
      isAdmin(this.props.path) || this.state.dashboardPage || this.loadingDashboard) return;
    this.loadingDashboard = true;
    try {
      const { DashboardPage: Page } = await import('./dashboard-page.js');
      if (!this.disposed) this.setState({ dashboardPage: Page, dashboardError: '' });
    } catch (error) {
      if (!this.disposed) this.setState({ dashboardError: `Unable to load the dashboard: ${error.message}` });
    } finally {
      this.loadingDashboard = false;
    }
  }

  async ensureSettingsPage() {
    if (!isSettings(this.props.path) || this.state.settingsPage || this.loadingSettings) return;
    this.loadingSettings = true;
    try {
      const { SettingsPage } = await import('./settings-page.js');
      if (!this.disposed) this.setState({ settingsPage: SettingsPage, settingsError: '' });
    } catch (error) {
      if (!this.disposed) this.setState({ settingsError: `Unable to load settings: ${error.message}` });
    } finally {
      this.loadingSettings = false;
    }
  }

  async ensureAdminPage() {
    if (!isAdmin(this.props.path) || this.state.adminPage || this.loadingAdmin) return;
    this.loadingAdmin = true;
    try {
      const { AdminPage } = await import('./admin-page.js');
      if (!this.disposed) this.setState({ adminPage: AdminPage, adminError: '' });
    } catch (error) {
      if (!this.disposed) this.setState({ adminError: `Unable to load users: ${error.message}` });
    } finally {
      this.loadingAdmin = false;
    }
  }

  subscribeStatus = (listener) => {
    this.statusListener = listener;
    listener(this.session.status());
    return () => { if (this.statusListener === listener) this.statusListener = undefined; };
  };

  onSignOutBusy = (busy, errorElement) => {
    this.signingOut = busy;
    for (const element of [
      document.getElementById('app') || document.getElementById('login-app'),
      document.getElementById('dashboard-root'),
      document.querySelector('.bottom-nav')
    ]) if (element) element.inert = busy;
    let progress = document.getElementById('signout-progress');
    if (busy || (errorElement && !errorElement.isConnected)) {
      if (!progress) {
        progress = document.createElement('p');
        progress.id = 'signout-progress';
        progress.className = 'logout-error';
        document.body.append(progress);
      }
      progress.setAttribute('role', busy ? 'status' : 'alert');
      progress.textContent = busy ? 'Signing out...' : errorElement.textContent;
    } else progress?.remove();
  };

  render() {
    if (this.state.message) return h('main', null,
      h('p', { role: this.state.error ? 'alert' : 'status' }, this.state.message),
      this.state.error && h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
    if (isSettings(this.props.path) && !this.state.settingsPage) {
      return h('main', null,
        h('p', { role: this.state.settingsError ? 'alert' : 'status' },
          this.state.settingsError || 'Opening settings...'),
        this.state.settingsError && h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
    }
    if (isAdmin(this.props.path) && !this.state.adminPage) {
      return h('main', null,
        h('p', { role: this.state.adminError ? 'alert' : 'status' },
          this.state.adminError || 'Opening users...'),
        this.state.adminError && h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
    }
    if (!isReport(this.props.path) && !isSettings(this.props.path) && !isAdmin(this.props.path) &&
      (this.props.preactDashboard ? !this.state.dashboardPage : !this.state.templateReady)) {
      const error = this.props.preactDashboard ? this.state.dashboardError : this.state.templateError;
      return h('main', null,
        h('p', { role: error ? 'alert' : 'status' }, error || 'Opening your dashboard...'),
        error && h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
    }
    const props = { profile: this.state.profile, session: this.state.session,
      offline: this.state.offline, subscribeStatus: this.subscribeStatus, onSignOutBusy: this.onSignOutBusy,
      onAdminDenied: this.props.onAdminDenied };
    return isReport(this.props.path) ? h(ReportPage, props)
      : isSettings(this.props.path) ? h(this.state.settingsPage, props)
      : isAdmin(this.props.path) ? h(this.state.adminPage, props)
      : h(this.props.preactDashboard ? this.state.dashboardPage : DashboardPage, props);
  }
}
