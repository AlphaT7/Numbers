import './register-sw.js';
import './install-state.js';
import { h, render } from './vendor/preact.mjs';
import { LocationProvider, Router, useLocation } from './vendor/preact-router.mjs';
import { ProtectedApp } from './protected-app.js?dashboard=1';
import { spaScope, spaPaths, installHistoryFallback } from './admin-routes.js';

function ProtectedRoute(props) {
  const { route } = useLocation();
  return h(ProtectedApp, { ...props, preactDashboard: true, onAdminDenied: () => route('/', true) });
}

installHistoryFallback();

render(h(LocationProvider, { scope: spaScope },
  h(Router, null, ...spaPaths.map((path) => h(ProtectedRoute, { path })))),
document.getElementById('app'));
