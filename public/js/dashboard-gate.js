import { Component, h } from './vendor/preact.mjs';
import { api, setCsrf } from './api.js';
import { unlockIfNeeded } from './offline-lock.js';

export class App extends Component {
  state = { message: 'Checking your account...', error: false };

  async componentDidMount() {
    let profile, offline = false;
    try {
      profile = await api('/me');
      setCsrf(profile.csrf);
      const { csrf, ...cachedProfile } = profile;
      try { localStorage.setItem('mt-me', JSON.stringify(cachedProfile)); } catch {}
    } catch (error) {
      if (error.status === 401) {
        location.replace('/login.html');
        return;
      }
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
      const root = document.getElementById('dashboard-root');
      root.append(document.getElementById('dashboard-template').content.cloneNode(true));
      const { startDashboard } = await import('./dashboard.js?gate=1');
      await startDashboard(profile, offline);
      this.setState({ message: '' });
      if (location.hash) {
        let target = location.hash.slice(1);
        try { target = decodeURIComponent(target); } catch {}
        document.getElementById(target)?.scrollIntoView();
      }
    } catch (error) {
      document.getElementById('dashboard-root').replaceChildren();
      document.querySelector('.bottom-nav')?.remove();
      this.setState({ message: `Unable to open the dashboard: ${error.message}`, error: true });
    }
  }

  render() {
    if (!this.state.message) return null;
    return h('main', null,
      h('p', { role: this.state.error ? 'alert' : 'status' }, this.state.message),
      this.state.error && h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
  }
}

