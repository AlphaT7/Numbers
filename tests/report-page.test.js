import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createMergeableStore } from 'tinybase';
import { listReadings, DEFAULT_TARGET } from '../public/js/data.js';
import { localDateString, makeReport, reportRange } from '../public/js/report-data.js';

function setup() {
  const source = readFileSync(new URL('../public/js/report-page.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\nglobalThis.ReportPage = ReportPage;';
  const events = [], listeners = new Map(), store = createMergeableStore();
  const context = {
    Component: class {
      constructor(props) { this.props = props; }
      setState(update) { Object.assign(this.state, typeof update === 'function' ? update(this.state) : update); }
    },
    h: (type, props, ...children) => ({ type, props, children }),
    listReadings, DEFAULT_TARGET, localDateString, makeReport, reportRange,
    showNavigation: () => { events.push('navigation'); return () => events.push('remove-navigation'); },
    wireSignOut() {},
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); },
    Chart: class {
      constructor(canvas, config) { this.config = config; events.push('draw'); }
      destroy() { events.push('destroy-chart'); }
      resize() {}
    },
    window: { print() {} }
  };
  runInNewContext(source, context);
  const session = { store, status: () => 'offline' };
  const page = new context.ReportPage({
    profile: { name: 'Synthetic', role: 'member', sharedReadings: false },
    session,
    subscribeStatus: (callback) => {
      callback('offline');
      return () => events.push('remove-status');
    }
  });
  page.canvas = { parentElement: { clientWidth: 500 } };
  return { page, store, events, listeners };
}

test('report updates for readings and removes its listeners and chart on unmount', () => {
  const { page, store, events, listeners } = setup();
  page.render();
  page.componentDidMount();
  const previous = { ...page.state };
  store.setRow('readings', 'synthetic', { value: 123, measuredAt: new Date().toISOString() });
  assert.equal(page.state.revision, 1);
  page.render();
  assert.equal(page.report.count, 1);
  page.componentDidUpdate({}, previous);
  assert.equal(events.filter((event) => event === 'draw').length, 2);
  page.componentWillUnmount();
  assert.equal(listeners.size, 0);
  assert.equal(events.filter((event) => event === 'destroy-chart').length, 2);
  assert.ok(events.includes('remove-navigation'));
  assert.ok(events.includes('remove-status'));
  store.setRow('readings', 'another', { value: 100, measuredAt: new Date().toISOString() });
  assert.equal(page.state.revision, 1);
});

test('invalid ranges do not replace the generated report', () => {
  const { page } = setup();
  const initial = page.state.range;
  const inputs = { start: { value: '2027-01-01' }, end: { value: '2026-01-01' } };
  page.submit({ preventDefault() {}, currentTarget: { elements: { namedItem: (name) => inputs[name] } } });
  assert.match(page.state.error, /end date/i);
  assert.equal(page.state.range, initial);
  inputs.start.value = '2020-01-01';
  inputs.end.value = '2020-01-02';
  page.submit({ preventDefault() {}, currentTarget: { elements: { namedItem: (name) => inputs[name] } } });
  assert.equal(page.state.error, '');
  assert.equal(page.state.range.start, '2020-01-01');
});
