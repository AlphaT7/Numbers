import { test } from 'node:test';
import assert from 'node:assert/strict';
import { averageChartPoints, averageReadingTimes, makeChartPoints } from '../public/js/chart-data.js';

test('aligns every reading with the center of its local day', () => {
  const days = [new Date(2026, 4, 3), new Date(2026, 4, 4)];
  const readings = [
    { value: 105, measuredAt: new Date(2026, 4, 3, 8, 15).toISOString() },
    { value: 141, measuredAt: new Date(2026, 4, 3, 9, 30).toISOString() },
    { value: 119, measuredAt: new Date(2026, 4, 3, 19, 45).toISOString() },
    { value: 110, measuredAt: new Date(2026, 4, 4, 0).toISOString() },
    { value: 120, measuredAt: new Date(2026, 4, 4, 23, 59).toISOString() },
    { value: 90, measuredAt: new Date(2026, 4, 5, 10, 0).toISOString() },
    { value: 90, measuredAt: 'invalid' }
  ];

  const points = makeChartPoints(readings, days);
  assert.equal(points.am.length, 3);
  assert.equal(points.pm.length, 2);
  assert.deepEqual(points.am.map(({ y }) => y), [105, 141, 110]);
  assert.deepEqual(points.am.map(({ x }) => x), [0.5, 0.5, 1.5]);
  assert.deepEqual(points.pm.map(({ x }) => x), [0.5, 1.5]);
});

test('retains identical readings on the same day line', () => {
  const day = new Date(2026, 4, 3);
  const measuredAt = new Date(2026, 4, 3, 8, 15).toISOString();
  const points = makeChartPoints([
    { value: 105, measuredAt },
    { value: 105, measuredAt }
  ], [day]);

  assert.equal(points.am.length, 2);
  assert.deepEqual(points.am.map(({ x }) => x), [0.5, 0.5]);
});

test('orders each series by time even when readings were added out of order', () => {
  const days = [new Date(2026, 4, 3), new Date(2026, 4, 4)];
  const points = makeChartPoints([
    { value: 130, measuredAt: new Date(2026, 4, 4, 9).toISOString() },
    { value: 150, measuredAt: new Date(2026, 4, 4, 18).toISOString() },
    { value: 100, measuredAt: new Date(2026, 4, 3, 8).toISOString() },
    { value: 120, measuredAt: new Date(2026, 4, 3, 19).toISOString() },
    { value: 110, measuredAt: new Date(2026, 4, 3, 9).toISOString() }
  ], days);

  assert.deepEqual(points.am.map(({ y }) => y), [100, 110, 130]);
  assert.deepEqual(points.pm.map(({ y }) => y), [120, 150]);
});

test('averages all readings in each local AM and PM series', () => {
  const day = new Date(2026, 4, 3);
  const points = makeChartPoints([
    { value: 100, measuredAt: new Date(2026, 4, 3, 0).toISOString() },
    { value: 101, measuredAt: new Date(2026, 4, 3, 11, 59).toISOString() },
    { value: 140, measuredAt: new Date(2026, 4, 3, 12).toISOString() },
    { value: 160, measuredAt: new Date(2026, 4, 3, 23, 59).toISOString() }
  ], [day]);
  assert.deepEqual(averageChartPoints(points), { am: 101, pm: 150 });
  assert.deepEqual(averageChartPoints({ am: points.am, pm: [] }), { am: 101, pm: null });
  assert.deepEqual(averageChartPoints({ am: [], pm: points.pm }), { am: null, pm: 150 });
});

test('averages recorded local times independently of day-aligned chart coordinates', () => {
  const day = new Date(2026, 4, 3);
  const points = makeChartPoints([
    { value: 100, measuredAt: new Date(2026, 4, 3, 8, 0).toISOString() },
    { value: 100, measuredAt: new Date(2026, 4, 3, 8, 0).toISOString() },
    { value: 110, measuredAt: new Date(2026, 4, 3, 9, 0).toISOString() },
    { value: 120, measuredAt: new Date(2026, 4, 3, 12, 0).toISOString() },
    { value: 140, measuredAt: new Date(2026, 4, 3, 18, 30).toISOString() }
  ], [day]);
  assert.deepEqual(averageReadingTimes(points), { am: 500, pm: 915 });
  assert.deepEqual(averageReadingTimes({ am: [], pm: points.pm }), { am: null, pm: 915 });
  assert.deepEqual(averageReadingTimes({ am: [], pm: [] }), { am: null, pm: null });
});

test('rounding near noon and midnight stays in the corresponding period', () => {
  const day = new Date(2026, 4, 3);
  const points = makeChartPoints([
    { value: 100, measuredAt: new Date(2026, 4, 3, 11, 59, 59).toISOString() },
    { value: 110, measuredAt: new Date(2026, 4, 3, 23, 59, 59).toISOString() }
  ], [day]);
  assert.deepEqual(averageReadingTimes(points), { am: 719, pm: 1439 });
});
