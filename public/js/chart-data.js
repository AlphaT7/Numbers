const dayKey = (date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export function averageChartPoints(points) {
  const average = (series) => series.length
    ? Math.round(series.reduce((sum, point) => sum + point.y, 0) / series.length)
    : null;
  return { am: average(points.am), pm: average(points.pm) };
}

export function averageReadingTimes(points) {
  const average = (series, lastMinute) => {
    if (!series.length) return null;
    const total = series.reduce((sum, point) => {
      const date = new Date(point.measuredAt);
      return sum + date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60 + date.getMilliseconds() / 60000;
    }, 0);
    return Math.min(Math.round(total / series.length), lastMinute);
  };
  return { am: average(points.am, 719), pm: average(points.pm, 1439) };
}

export function makeChartPoints(readings, days) {
  const dayIndexes = new Map(days.map((day, index) => [dayKey(day), index]));
  const points = { am: [], pm: [] };
  for (const reading of readings) {
    const date = new Date(reading.measuredAt);
    if (!Number.isFinite(date.getTime())) continue;
    const dayIndex = dayIndexes.get(dayKey(date));
    if (dayIndex === undefined) continue;
    const point = {
      x: dayIndex + 0.5,
      y: reading.value,
      measuredAt: reading.measuredAt
    };
    points[date.getHours() < 12 ? 'am' : 'pm'].push(point);
  }
  points.am.sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
  points.pm.sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
  return points;
}
