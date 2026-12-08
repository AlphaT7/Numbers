import './register-sw.js';
import './install-state.js';
import { h, render } from './vendor/preact.mjs';
import { LocationProvider, Router } from './vendor/preact-router.mjs';
import { ProtectedApp } from './protected-app.js?settings=1';
import { spaScope, spaPaths, installHistoryFallback } from './settings-routes.js';

installHistoryFallback();

render(h(LocationProvider, { scope: spaScope },
  h(Router, null, ...spaPaths.map((path) => h(ProtectedApp, { path })))),
document.getElementById('app'));
