import './register-sw.js';
import './install-state.js';
import { Component, h, render } from './vendor/preact.mjs';
import { LocationProvider, Router, useLocation } from './vendor/preact-router.mjs';
import { LoginPage } from './login-page.js';
import { ProtectedApp } from './protected-app.js?dashboard=1';
import { spaScope, spaPaths, installHistoryFallback } from './admin-routes.js';

function LoginRoute() {
  const { route } = useLocation();
  return h(LoginPage, { onSuccess: () => route('/', true) });
}

function loadAsset(tag, attributes) {
  return new Promise((resolve, reject) => {
    const element = document.createElement(tag);
    Object.assign(element, attributes);
    element.onload = resolve;
    element.onerror = () => reject(new Error(`Unable to load ${attributes.href || attributes.src}.`));
    document.head.append(element);
  });
}

class DashboardRoute extends Component {
  state = { ready: false, error: '' };

  async componentDidMount() {
    try {
      const response = await fetch('/index.html?gate=1', { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Unable to load the dashboard (HTTP ${response.status}).`);
      const html = await response.text();
      if (this.cancelled) return;
      const page = new DOMParser().parseFromString(html, 'text/html');
      const lock = page.getElementById('lock');
      const root = page.getElementById('dashboard-root');
      const template = page.getElementById('dashboard-template');
      if (!lock || !root || !template?.content) throw new Error('The dashboard shell is incomplete.');

      await Promise.all([
        loadAsset('link', { rel: 'stylesheet', href: '/css/dashboard.css?gate=1' }),
        loadAsset('link', { id: 'report-style', rel: 'stylesheet', href: '/css/reports.css', media: 'not all' }),
        loadAsset('script', { src: '/js/vendor/chart.umd.js' })
      ]);
      if (this.cancelled) return;

      document.body.append(
        document.importNode(lock, true),
        document.importNode(root, true),
        document.importNode(template, true)
      );
      document.body.className = 'dashboard-page';
      document.title = page.title;
      document.getElementById('login-style').remove();
      this.setState({ ready: true });
    } catch (error) {
      if (!this.cancelled) this.setState({ error: `Unable to open the dashboard: ${error.message}` });
    }
  }

  componentWillUnmount() {
    this.cancelled = true;
  }

  render() {
    if (this.state.ready) return h(ProtectedApp, { path: this.props.path, preactDashboard: true, onAdminDenied: this.props.onAdminDenied });
    return h('main', { class: 'login' },
      h('p', { role: this.state.error ? 'alert' : 'status' },
        this.state.error || 'Opening your dashboard...'),
      this.state.error && h('button', { type: 'button', onClick: () => location.reload() }, 'Try again'));
  }
}

function DashboardRouteWithRouting(props) {
  const { route } = useLocation();
  return h(DashboardRoute, { ...props, onAdminDenied: () => route('/', true) });
}

installHistoryFallback();

render(h(LocationProvider, { scope: spaScope },
  h(Router, null,
    h(LoginRoute, { path: '/login.html' }),
    ...spaPaths.map((path) => h(DashboardRouteWithRouting, { path })))),
document.getElementById('login-app'));
