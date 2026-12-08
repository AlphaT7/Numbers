import './register-sw.js';
import { h, render } from './vendor/preact.mjs';
import { LocationProvider, Router } from './vendor/preact-router.mjs';
import { App } from './dashboard-gate.js';

render(h(LocationProvider, { scope: /^\/(?:index\.html)?(?:\?[^#]*)?$/ },
  h(Router, null, h(App, { path: '/' }), h(App, { path: '/index.html' }))),
document.getElementById('app'));
