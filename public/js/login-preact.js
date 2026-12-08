import './register-sw.js';
import { h, render } from './vendor/preact.mjs';
import { LoginPage } from './login-page.js';

render(h(LoginPage), document.getElementById('login-app'));
