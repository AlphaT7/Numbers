import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createMergeableStore } from 'tinybase';
import { listReadings, addReading, updateReading, deleteReading, DEFAULT_TARGET } from '../public/js/data.js';
import { averageChartPoints, averageReadingTimes, makeChartPoints } from '../public/js/chart-data.js';
import { mountDashboardChart } from '../public/js/dashboard-chart.js';

function setup({ profile = {}, offline = true, syncPasskeys = async () => {}, DateClass = Date } = {}) {
  const source = readFileSync(new URL('../public/js/dashboard-page.js', import.meta.url), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '') + '\nglobalThis.DashboardPage = DashboardPage; globalThis.EditReading = EditReading;';
  const store = createMergeableStore(), events = [];
  let quickLog;
  const context = {
    Component: class {
      constructor(props) { this.props = props; }
      setState(update, callback) {
        Object.assign(this.state, typeof update === 'function' ? update(this.state) : update);
        callback?.();
      }
    },
    h: (type, props, ...children) => ({ type, props, children }),
    Header() {}, listReadings, addReading, updateReading, deleteReading, DEFAULT_TARGET,
    averageChartPoints, averageReadingTimes, makeChartPoints, mountDashboardChart,
    syncPasskeys,
    showNavigation: (role, onQuickLog) => { quickLog = onQuickLog; return () => events.push('navigation-removed'); },
    wireSignOut() {},
    window: {}, location: { hash: '' }, document: { getElementById: () => null },
    confirm: () => true,
    FormData: class { constructor(form) { this.values = form.values; } get(name) { return this.values[name]; } },
    Date: DateClass, console
  };
  runInNewContext(source, context);
  const page = new context.DashboardPage({
    profile: { id: 1, name: 'Synthetic', role: 'member', ...profile }, session: { store, status: () => 'offline' }, offline,
    subscribeStatus: (listener) => { listener('offline'); return () => events.push('status-removed'); }
  });
  page.render();
  page.componentDidMount();
  return { page, store, events, context, quickLog: () => quickLog() };
}

test('quick log refreshes the local time without replacing other inputs or manual edits on save', () => {
  let now = '2026-01-02T03:04:00.000Z';
  class LocalDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    getTimezoneOffset() { return 300; }
  }
  const { page, store, quickLog } = setup({ DateClass: LocalDate });
  const grid = page.render()[3].children.find((child) => child?.props?.class === 'dashboard-grid');
  const add = grid.children[0];
  const section = add.type(add.props);
  const when = { value: '2020-01-01T00:00' };
  const form = section.children[1];
  form.children[1].children[1].props.ref(when);
  const values = { value: '125', notes: 'Breakfast', when: '' };
  quickLog();
  assert.equal(when.value, '2026-01-01T22:04');
  now = '2026-01-02T03:15:00.000Z';
  quickLog();
  assert.equal(when.value, '2026-01-01T22:15');
  when.value = '2026-01-01T21:30';
  values.when = when.value;
  page.add({ preventDefault() {}, currentTarget: { values, reset() {}, elements: { namedItem: () => when } } });
  const reading = listReadings(store)[0];
  assert.equal(reading.value, 125);
  assert.equal(reading.notes, 'Breakfast');
  assert.equal(reading.measuredAt, new LocalDate('2026-01-01T21:30').toISOString());
  page.componentWillUnmount();
});

test('Access dashboards do not call the retired passkey API', () => {
  let calls = 0;
  const { page } = setup({
    profile: { authProvider: 'cloudflare-access' }, offline: false,
    syncPasskeys: async () => { calls++; }
  });
  assert.equal(calls, 0);
  page.componentWillUnmount();
});

test('dashboard preserves edits, stale conflicts, and listener cleanup', () => {
  const { page, store, events } = setup();
  addReading(store, { value: 100, measuredAt: '2026-01-01T10:00:30.000Z', context: 'Other', notes: 'old' });
  const reading = listReadings(store)[0];
  page.edit(reading);
  const fields = { value: { value: '120' }, when: { value: page.state.editing.when },
    context: { value: 'Other' }, notes: { value: 'new' } };
  const event = { preventDefault() {}, currentTarget: { elements: { namedItem: (name) => fields[name] } } };
  page.saveEdit(event);
  assert.equal(store.getCell('readings', reading.id, 'value'), 120);
  assert.equal(store.getCell('readings', reading.id, 'measuredAt'), reading.measuredAt);
  assert.equal(store.getCell('readings', reading.id, 'notes'), 'new');
  page.edit(listReadings(store)[0]);
  store.setCell('readings', reading.id, 'notes', 'changed elsewhere');
  page.saveEdit(event);
  assert.match(page.state.historyError, /changed or was deleted/);
  assert.equal(store.getCell('readings', reading.id, 'notes'), 'changed elsewhere');
  page.componentWillUnmount();
  const revision = page.state.revision;
  store.setCell('readings', reading.id, 'value', 150);
  assert.equal(page.state.revision, revision);
  assert.deepEqual(events, ['navigation-removed', 'status-removed']);
});

test('empty-history intersection does not hide later readings', () => {
  const { page, store } = setup();
  page.loadMore();
  assert.equal(page.state.visibleCount, 50);
  addReading(store, { value: 100, measuredAt: new Date().toISOString() });
  page.render();
  assert.equal(page.readings.length, 1);
  assert.equal(page.state.visibleCount, 50);
  for (let index = 0; index < 54; index++) {
    addReading(store, { value: 100 + index, measuredAt: new Date().toISOString() });
  }
  page.render();
  page.loadMore();
  assert.equal(page.state.visibleCount, 55);
  page.componentWillUnmount();
});

test('edit form selects an existing context, including legacy values', () => {
  const { page, context } = setup();
  for (const value of ['Before meal', 'Custom context']) {
    const form = context.EditReading({ reading: { value: 100, when: '2026-01-01T10:00', context: value } });
    const options = form.children[3].children[1].children[0];
    assert.equal(options.find((option) => option.props.value === value).props.selected, true);
    assert.equal(options.filter((option) => option.props.selected).length, 1);
  }
  page.componentWillUnmount();
});

test('chart overview, resize and cleanup retain detailed scroll position', () => {
  const events = {}, scroll = { clientWidth: 480, scrollLeft: 245, scrollWidth: 3000,
    setAttribute(name, value) { this[name] = value; } };
  const zoom = { addEventListener(name, callback) { events[name] = callback; },
    removeEventListener(name, callback) { if (events[name] === callback) delete events[name]; },
    setAttribute(name, value) { this[name] = value; } };
  let resize, chart, disconnected = false;
  globalThis.document = { documentElement: {} };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#555' });
  globalThis.ResizeObserver = class { constructor(callback) { resize = callback; } observe() {} disconnect() { disconnected = true; } };
  globalThis.Chart = class {
    constructor(canvas, config) { chart = this; this.width = canvas.width; this.height = canvas.height;
      this.config = config; this.config.options.layout = { padding: {} }; this.chartArea = { left: 60, right: this.width - 10 }; }
    resize(width, height) { this.width = width; this.height = height; this.update(); }
    update() { this.chartArea.right = this.width - Math.max(10, this.config.options.layout.padding.right || 0); }
    destroy() { this.destroyed = true; }
  };
  const canvas = { style: {} }, axis = { style: {}, getContext: () => ({ drawImage() {} }) };
  const controller = mountDashboardChart({ canvas, axis, scroll, zoom, getTarget: () => ({ low: 70, high: 130 }) });
  const labels = Array.from({ length: 30 }, (_, index) => `Day ${index + 1}`);
  controller.update(labels, { am: [], pm: [] });
  assert.equal(chart.chartArea.right - chart.chartArea.left, 3000);
  const scale = {};
  chart.config.options.scales.x.afterBuildTicks(scale);
  assert.equal(scale.ticks.length, 30);
  assert.equal(scale.ticks[0].value, 0.5);
  assert.equal(scale.ticks[29].value, 29.5);
  scroll.scrollLeft = 245;
  events.click();
  assert.equal(chart.width, 480);
  assert.equal(zoom['aria-pressed'], 'true');
  scroll.clientWidth = 300;
  resize();
  assert.equal(chart.width, 300);
  events.click();
  assert.equal(scroll.scrollLeft, 245);
  assert.equal(chart.chartArea.right - chart.chartArea.left, 3000);
  controller.destroy();
  assert.equal(disconnected, true);
  assert.equal(events.click, undefined);
  assert.equal(chart.destroyed, true);
});
