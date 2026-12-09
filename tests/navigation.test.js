import { test } from 'node:test';
import assert from 'node:assert/strict';
import { showNavigation } from '../public/js/navigation.js';

function setup(pathname, hash = '') {
  const listeners = {};
  const location = { pathname, hash };
  const brand = {
    addEventListener(name, callback) { this[name] = callback; },
    removeEventListener(name, callback) { if (this[name] === callback) delete this[name]; }
  };
  const document = {
    body: { children: [], append(element) { this.children.push(element); } },
    querySelector(selector) { return selector === '.dashboard-header .brand' ? brand : null; },
    createElement(tag) {
      const element = {
        tag, children: [], attributes: {}, className: '',
        classList: { toggle(name, enabled) { element.active = enabled; } },
        setAttribute(name, value) { this.attributes[name] = value; },
        removeAttribute(name) { delete this.attributes[name]; },
        append(child) { this.children.push(child); },
        addEventListener(name, callback) { this[name] = callback; },
        remove() { document.body.children = document.body.children.filter((child) => child !== this); },
        querySelectorAll() { return this.children; },
        set href(value) {
          const url = new URL(value, 'https://example.test');
          this.pathname = url.pathname;
          this.hash = url.hash;
        }
      };
      return element;
    }
  };
  globalThis.document = document;
  globalThis.location = location;
  globalThis.addEventListener = (name, callback) => { listeners[name] = callback; };
  globalThis.removeEventListener = (name, callback) => {
    if (listeners[name] === callback) delete listeners[name];
  };
  return { document, location, listeners, brand };
}

test('navigation cleanup removes its DOM and global listeners', () => {
  const { document, listeners, brand } = setup('/');
  const cleanup = showNavigation('member');
  cleanup();
  assert.equal(document.body.children.length, 0);
  assert.equal(listeners.hashchange, undefined);
  assert.equal(brand.click, undefined);
});

test('dashboard brand leaves section-hash navigation to the browser', () => {
  const { location, brand } = setup('/', '#quick-log');
  showNavigation('member');
  let stopped = 0;
  brand.click({ stopPropagation() { stopped++; } });
  assert.equal(stopped, 1);
  location.hash = '';
  brand.click({ stopPropagation() { stopped++; } });
  assert.equal(stopped, 1);
});

test('section links remain native on the dashboard but are routable from reports', () => {
  for (const [path, expectedStops] of [['/', 1], ['/index.html', 1], ['/reports.html', 0]]) {
    const { document } = setup(path);
    showNavigation('member');
    let stops = 0;
    document.body.children[0].children.find((link) => link.hash === '#quick-log')
      .click({ stopPropagation() { stops++; } });
    assert.equal(stops, expectedStops, path);
  }
});

test('add reading refreshes the form on repeated dashboard activation only', () => {
  for (const path of ['/', '/index.html', '/reports.html']) {
    const { document } = setup(path, '#quick-log');
    let calls = 0;
    showNavigation('member', () => calls++);
    const link = document.body.children[0].children.find((item) => item.hash === '#quick-log');
    link.click({ stopPropagation() {} });
    link.click({ stopPropagation() {} });
    link.click({ ctrlKey: true, stopPropagation() {} });
    assert.equal(calls, path === '/reports.html' ? 0 : 2, path);
  }
});

test('navigation highlights dashboard sections and limits user management to admins', () => {
  const { document, location, listeners } = setup('/');
  showNavigation('admin');
  const nav = document.body.children[0];
  assert.equal(nav.children.length, 5);
  assert.equal(nav.children[1].pathname, '/admin.html');
  assert.equal(nav.children[2].hash, '#quick-log');
  assert.equal(nav.children[0].attributes['aria-current'], 'location');
  location.hash = '#quick-log';
  listeners.hashchange();
  assert.equal(nav.children[2].attributes['aria-current'], 'location');
  assert.equal(nav.children[0].attributes['aria-current'], undefined);
});

test('index.html is treated as the dashboard for active navigation', () => {
  const { document } = setup('/index.html', '#quick-log');
  showNavigation('member');
  const nav = document.body.children[0];
  assert.equal(nav.children[1].attributes['aria-current'], 'location');
});

test('settings is available and active for members and admins', () => {
  for (const role of ['member', 'admin']) {
    const { document } = setup('/security.html');
    showNavigation(role);
    const link = document.body.children[0].children.find((item) => item.pathname === '/security.html');
    assert.match(link.innerHTML, /<span>Settings<\/span>/);
    assert.match(link.innerHTML, /viewBox="0 0 48 48"/);
    assert.match(link.innerHTML, /stroke="currentColor"/);
    assert.equal(link.attributes['aria-current'], 'page');
  }
});
test('member navigation omits users and highlights reports', () => {
  const { document } = setup('/reports.html');
  showNavigation('member');
  const nav = document.body.children[0];
  assert.equal(nav.children.length, 4);
  assert.equal(nav.children.some((link) => link.pathname === '/admin.html'), false);
  assert.equal(nav.children[3].attributes['aria-current'], 'page');
});

test('admin navigation highlights users', () => {
  const { document } = setup('/admin.html');
  showNavigation('admin');
  const nav = document.body.children[0];
  assert.equal(nav.children[1].attributes['aria-current'], 'page');
});

test('clean Cloudflare page URLs highlight the matching navigation item', () => {
  for (const [path, role] of [['/admin', 'admin'], ['/security', 'member'], ['/reports', 'member']]) {
    const { document } = setup(path);
    showNavigation(role);
    const nav = document.body.children[0];
    const link = nav.children.find((item) => item.pathname === `${path}.html`);
    assert.equal(link.attributes['aria-current'], 'page', path);
  }
});
