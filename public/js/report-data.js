export function localDateString(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseLocalDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1) return null;
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

export function reportRange(startValue, endValue) {
  const start = parseLocalDate(startValue), end = parseLocalDate(endValue);
  if (!start || !end) throw new Error('Choose a valid start and end date.');
  if (end < start) throw new Error('The end date must be on or after the start date.');
  const endExclusive = new Date(end);
  endExclusive.setDate(endExclusive.getDate() + 1);
  const anniversary = new Date(start);
  anniversary.setFullYear(start.getFullYear() + 1);
  if (anniversary.getMonth() !== start.getMonth()) anniversary.setDate(0);
  if (endExclusive > anniversary) throw new Error('Choose a date range of no more than one year, including both dates.');
  return { start, end, endExclusive };
}

export function makeReport(readings, range, target) {
  const { start, end, endExclusive } = reportRange(range.start, range.end);
  const days = [];
  for (const date = new Date(start); date < endExclusive; date.setDate(date.getDate() + 1)) {
    days.push({ date: new Date(date), morning: [], evening: [] });
  }
  const key = (date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  const buckets = new Map(days.map((day) => [key(day.date), day]));
  const values = [];
  for (const reading of readings) {
    const date = new Date(reading.measuredAt);
    if (!Number.isFinite(reading.value) || !Number.isFinite(date.getTime()) || date < start || date >= endExclusive) continue;
    const day = buckets.get(key(date));
    if (!day) continue;
    values.push(reading.value);
    day[date.getHours() < 12 ? 'morning' : 'evening'].push(reading.value);
  }
  const average = (items) => items.length ? Math.round(items.reduce((sum, value) => sum + value, 0) / items.length) : null;
  return {
    start,
    end,
    days: days.map(({ date, morning, evening }) => ({ date, morning: average(morning), evening: average(evening) })),
    count: values.length,
    average: average(values),
    lowest: values.length ? values.reduce((lowest, value) => Math.min(lowest, value), Infinity) : null,
    highest: values.length ? values.reduce((highest, value) => Math.max(highest, value), -Infinity) : null,
    inRange: values.length ? Math.round(values.filter((value) => value >= target.low && value <= target.high).length / values.length * 100) : null
  };
}
