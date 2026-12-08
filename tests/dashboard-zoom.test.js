import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('overview fits and resizes while preserving the detailed chart and scroll position', () => {
  const source = readFileSync(new URL('../public/js/dashboard.js', import.meta.url), 'utf8');
  const chartCode = source.slice(source.indexOf('const bandPlugin = {'), source.indexOf("$('add').addEventListener"));
  const listeners = {};
  const elements = {
    chart: { style: {} },
    'chart-axis': { style: {}, getContext: () => ({ drawImage() {} }) },
    scroll: { clientWidth: 480, scrollLeft: 245, setAttribute(name, value) { this[name] = value; } },
    'chart-zoom': { disabled: true, addEventListener(name, callback) { listeners[name] = callback; },
      setAttribute(name, value) { this[name] = value; } }
  };
  let resize;
  class ResizeObserver {
    constructor(callback) { resize = callback; }
    observe() {}
  }
  class Chart {
    constructor(canvas, config) {
      this.width = canvas.width;
      this.height = canvas.height;
      this.config = config;
      this.config.options.layout = { padding: {} };
      this.chartArea = { left: 60, right: this.width - 10 };
    }
    resize(width, height) { this.width = width; this.height = height; this.update(); }
    update() { this.chartArea.right = this.width - Math.max(10, this.config.options.layout.padding.right || 0); }
    destroy() {}
  }
  const setup = new Function('Chart', 'ResizeObserver', '$', 'css', 'target',
    `const DAYS = 30, PX_PER_DAY = 100; let chart, chartOverview = false, chartData = null, detailedScroll = 0;
     ${chartCode}
     return { drawChart, getChart: () => chart };`
  )(Chart, ResizeObserver, (id) => elements[id], () => '#555', () => ({ low: 70, high: 180 }));
  const labels = Array.from({ length: 30 }, (_, index) => `Day ${index + 1}`);
  const points = { am: [{ x: 0.5, y: 100 }], pm: [{ x: 29.5, y: 120 }] };
  setup.drawChart(labels, points);
  assert.equal(setup.getChart().chartArea.right - setup.getChart().chartArea.left, 3000);
  assert.equal(elements['chart-zoom'].disabled, false);

  listeners.click();
  assert.equal(setup.getChart().width, 480);
  assert.equal(elements.scroll.scrollLeft, 0);
  assert.equal(elements['chart-zoom']['aria-pressed'], 'true');
  let scale = {};
  setup.getChart().config.options.scales.x.afterBuildTicks(scale);
  assert.deepEqual(scale.ticks.map((tick) => tick.value), [0.5, 6.5, 12.5, 17.5, 23.5, 29.5]);
  assert.equal(setup.getChart().config.options.scales.x.ticks.autoSkip, false);
  assert.deepEqual(setup.getChart().config.data.datasets.map((dataset) => dataset.data), [points.am, points.pm]);
  assert.equal(setup.getChart().config.options.scales.x.max, 30);

  elements.scroll.clientWidth = 300;
  resize();
  assert.equal(setup.getChart().width, 300);
  scale = {};
  setup.getChart().config.options.scales.x.afterBuildTicks(scale);
  assert.deepEqual(scale.ticks.map((tick) => tick.value), [0.5, 10.5, 19.5, 29.5]);
  listeners.click();
  assert.equal(setup.getChart().chartArea.right - setup.getChart().chartArea.left, 3000);
  assert.equal(elements.scroll.scrollLeft, 245);
  assert.equal(elements['chart-zoom']['aria-pressed'], 'false');
  scale = {};
  setup.getChart().config.options.scales.x.afterBuildTicks(scale);
  assert.equal(scale.ticks.length, 30);
});
