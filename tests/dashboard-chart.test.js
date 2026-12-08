import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeChartPoints } from '../public/js/chart-data.js';

test('dashboard gives each day a full plot interval and centers its date', () => {
  const source = readFileSync(new URL('../public/js/dashboard.js', import.meta.url), 'utf8');
  const constants = source.match(/const DAYS = \d+, PX_PER_DAY = \d+;/)?.[0];
  assert.ok(constants, 'dashboard chart constants are present');
  const chartCode = source.slice(source.indexOf('const bandPlugin = {'), source.indexOf("$('add').addEventListener"));
  const elements = {
    chart: { style: {} },
    'chart-axis': { style: {}, getContext: () => ({ drawImage() {} }) },
    scroll: { clientWidth: 480 },
    'chart-zoom': { addEventListener() {} }
  };
  class ResizeObserver { observe() {} }
  class Chart {
    constructor(canvas, config) {
      this.canvas = canvas;
      this.config = config;
      this.config.options.layout = { padding: {} };
      this.width = canvas.width;
      this.height = canvas.height;
      this.chartArea = { left: 51.25, right: this.width - 10 };
    }
    resize(width, height) {
      this.width = width;
      this.height = height;
      this.chartArea = { left: this.chartArea.left, right: width - 10 };
    }
    update() {
      this.chartArea.left = 60.25;
      this.chartArea.right = this.width - Math.max(10, this.options.layout.padding.right || 0);
    }
    destroy() {}
    get options() {
      return this.config.options;
    }
  }
  const draw = new Function('Chart', 'ResizeObserver', '$', 'css', 'target',
    `let chart, chartOverview = false, chartData = null, detailedScroll = 0; ${constants} ${chartCode}; return (labels, points) => { drawChart(labels, points); return chart; };`
  )(Chart, ResizeObserver, (id) => elements[id], () => '#555', () => ({ low: 70, high: 180 }));

  for (const count of [1, 30]) {
    const labels = Array.from({ length: count }, (_, index) => `Day ${index + 1}`);
    const days = Array.from({ length: count }, (_, index) => new Date(2026, 4, index + 1));
    const points = makeChartPoints(days.flatMap((day) => [
      { measuredAt: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 8).toISOString(), value: 100 },
      { measuredAt: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 19).toISOString(), value: 120 }
    ]), days);
    const chart = draw(labels, points);
    const x = chart.config.options.scales.x;
    const scale = {};
    x.afterBuildTicks(scale);
    assert.equal(x.min, 0);
    assert.equal(x.max, count);
    assert.equal(chart.chartArea.right - chart.chartArea.left, count * 100);
    assert.equal(x.ticks.autoSkip, false);
    assert.deepEqual(scale.ticks.map((tick) => tick.value), labels.map((_, index) => index + 0.5));
    assert.deepEqual(scale.ticks.map((tick) => x.ticks.callback(tick.value)), labels);
    assert.deepEqual(chart.config.data.datasets.map((dataset) => dataset.data), [points.am, points.pm]);
    for (let index = 0; index < count; index++) {
      assert.equal(points.am[index].x, scale.ticks[index].value);
      assert.equal(points.pm[index].x, points.am[index].x);
      if (index) assert.equal((points.am[index].x - points.am[index - 1].x) * (chart.chartArea.right - chart.chartArea.left) / count, 100);
    }
  }
});
