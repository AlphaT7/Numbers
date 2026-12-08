import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDateString, makeReport, reportRange } from '../public/js/report-data.js';

const target = { low: 70, high: 130 };
const reading = (value, date) => ({ value, measuredAt: date.toISOString() });

test('summarizes selected local dates inclusively across daylight saving time', () => {
  const rows = [
    reading(70, new Date(2026, 1, 14, 0, 0)),
    reading(90, new Date(2026, 1, 14, 11, 59)),
    reading(130, new Date(2026, 2, 15, 12, 0)),
    reading(150, new Date(2026, 2, 15, 23, 59, 59)),
    reading(10, new Date(2026, 1, 13, 23, 59)),
    reading(500, new Date(2026, 2, 16, 0, 0)),
    { value: NaN, measuredAt: new Date().toISOString() },
    { value: 100, measuredAt: 'invalid' }
  ];
  const report = makeReport(rows, { start: '2026-02-14', end: '2026-03-15' }, target);
  assert.equal(report.days.length, 30);
  assert.equal(report.count, 4);
  assert.equal(report.average, 110);
  assert.equal(report.lowest, 70);
  assert.equal(report.highest, 150);
  assert.equal(report.inRange, 75);
  assert.equal(report.days[0].morning, 80);
  assert.equal(report.days[0].evening, null);
  assert.equal(report.days[29].evening, 140);
});

test('reports empty periods without inventing statistics', () => {
  const report = makeReport([], { start: '2026-01-01', end: '2026-01-01' }, target);
  assert.equal(report.days.length, 1);
  assert.equal(report.count, 0);
  assert.equal(report.average, null);
  assert.equal(report.lowest, null);
  assert.equal(report.highest, null);
  assert.equal(report.inRange, null);
  assert.ok(report.days.every((day) => day.morning === null && day.evening === null));
});

test('accepts a calendar year including leap days and rejects anything longer', () => {
  const fullYear = makeReport([], { start: '2024-01-01', end: '2024-12-31' }, target);
  assert.equal(fullYear.days.length, 366);
  assert.equal(localDateString(fullYear.days[59].date), '2024-02-29');
  assert.throws(() => reportRange('2024-01-01', '2025-01-01'), /no more than one year/);
  assert.doesNotThrow(() => reportRange('2024-02-29', '2025-02-27'));
  assert.throws(() => reportRange('2024-02-29', '2025-02-28'), /no more than one year/);
});

test('rejects missing, invalid and reversed dates', () => {
  assert.throws(() => reportRange('', '2026-01-01'), /valid start and end/);
  assert.throws(() => reportRange('2026-02-29', '2026-03-01'), /valid start and end/);
  assert.throws(() => reportRange('2026-01-02', '2026-01-01'), /on or after/);
});
