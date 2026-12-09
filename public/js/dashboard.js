import { syncPasskeys } from './account.js';
import { openStore, listReadings, addReading, updateReading, deleteReading, serializeReadings, importReadings, DEFAULT_TARGET } from './data.js';
import { averageChartPoints, averageReadingTimes, makeChartPoints } from './chart-data.js';
import { showNavigation } from './navigation.js';
import { wireSignOut } from './signout.js';

const DAYS = 30, PX_PER_DAY = 100;
const HISTORY_PAGE_SIZE = 50;
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

export async function startDashboard(profile, offline, sharedSession, subscribeStatus, mountNavigation = showNavigation, onSignOutBusy, mountSignOut = wireSignOut) {
  const root = document.getElementById('dashboard-root');
  const $ = (id) => root.querySelector(`#${id}`);
  let chart, session, firstDraw = true, editing = null;
  let chartOverview = false, chartData = null, detailedScroll = 0;
  let historyReadings = [], visibleHistoryCount = HISTORY_PAGE_SIZE, renderedHistoryCount = 0;
  let removeNavigation, removeStatus, tableListener, intersectionObserver;
  let active = true;
  const me = profile;

async function init() {
  const h = new Date().getHours();
  $('greeting').textContent = `${ h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening' }, ${ me.name }.`;
  removeNavigation = mountNavigation(me.role, setNow);
  if (!offline && me.authProvider !== 'cloudflare-access') syncPasskeys(me.id).catch((error) => {
    if (active) $('passkey-sync-err').textContent = `Unable to update offline sign-in: ${ error.message }`;
    else console.error('Unable to update offline sign-in:', error);
  });
  setNow();
  session = sharedSession ?? await openStore(me.id, showStatus, me.sharedReadings);
  if (subscribeStatus) removeStatus = subscribeStatus(showStatus);
  else if (sharedSession) showStatus(session.status());
  tableListener = session.store.addTableListener('readings', render);
  $('reading-history').hidden = false;
  $('history-load-more').addEventListener('click', loadMoreHistory);
  $('export-readings').addEventListener('click', exportReadings);
  $('choose-readings-import').addEventListener('click', () => $('readings-import-file').click());
  $('readings-import-file').addEventListener('change', importReadingsFile);
  if ('IntersectionObserver' in window) {
    intersectionObserver = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMoreHistory();
    }, { rootMargin: '300px' });
    intersectionObserver.observe($('history-load-sentinel'));
  }
  render();
}

function setNow() {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  root.querySelector('[name=when]').value = d.toISOString().slice(0, 16);
}

function showStatus(s) {
  $('status').textContent = s === 'online' ? 'Synced' : 'Offline. Readings are saved on this device and will sync when you reconnect';
  $('status').parentElement.dataset.connection = s;
}

const target = () => ({
  low: session.store.getValue('targetLow') ?? DEFAULT_TARGET.low,
  high: session.store.getValue('targetHigh') ?? DEFAULT_TARGET.high
});

function render() {
  const from = new Date(); from.setDate(from.getDate() - (DAYS - 1)); from.setHours(0, 0, 0, 0);
  const readings = listReadings(session.store);
  const rows = readings.filter((r) => new Date(r.measuredAt) >= from);

  const days = [...Array(DAYS)].map((_, i) => { const d = new Date(from); d.setDate(d.getDate() + i); return d; });
  const points = makeChartPoints(rows, days);
  const labels = days.map((d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

  renderStats(rows.map((r) => r.value), points);
  const keep = $('scroll').scrollLeft;
  drawChart(labels, points);
  $('scroll').scrollLeft = firstDraw ? $('scroll').scrollWidth : keep;   // first view starts at today
  firstDraw = false;
  renderHistory(readings);
}

function renderHistory(readings) {
  const list = $('readings-list');
  list.replaceChildren();
  historyReadings = readings.sort((a, b) => (Date.parse(b.measuredAt) || 0) - (Date.parse(a.measuredAt) || 0));
  $('history-empty').hidden = readings.length > 0;
  renderedHistoryCount = Math.min(visibleHistoryCount, historyReadings.length);
  appendHistoryRows(historyReadings.slice(0, renderedHistoryCount));
  updateHistoryStatus();
}

function appendHistoryRows(readings) {
  const list = $('readings-list');
  for (const reading of readings) {
    const item = document.createElement('li');
    const detail = document.createElement('div');
    detail.className = 'reading-detail';
    const value = document.createElement('strong');
    value.textContent = `${ reading.value } mg/dL`;
    const description = document.createElement('span');
    const date = new Date(reading.measuredAt);
    description.textContent = `${ Number.isFinite(date.getTime()) ? date.toLocaleString() : reading.measuredAt }${ reading.context ? ` · ${ reading.context }` : '' }`;
    detail.append(value, description);
    if (typeof reading.notes === 'string' && reading.notes) {
      const notes = document.createElement('span');
      notes.className = 'reading-notes';
      notes.textContent = `Notes: ${ reading.notes }`;
      detail.append(notes);
    }
    const actions = document.createElement('div');
    actions.className = 'reading-actions';
    for (const action of ['Edit', 'Delete']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `action-button secondary-button${ action === 'Delete' ? ' delete-reading' : '' }`;
      button.textContent = action;
      button.setAttribute('aria-label', `${ action } ${ reading.value } mg/dL reading from ${ description.textContent }`);
      button.addEventListener('click', () => action === 'Edit' ? startEdit(reading) : removeReading(reading));
      actions.append(button);
    }
    item.append(detail, actions);
    list.append(item);
  }
}

function updateHistoryStatus() {
  const hasMore = renderedHistoryCount < historyReadings.length;
  $('history-loading').textContent = historyReadings.length
    ? `Showing ${ renderedHistoryCount } of ${ historyReadings.length } readings.`
    : '';
  $('history-load-more').hidden = 'IntersectionObserver' in window || !hasMore;
}

function exportReadings() {
  try {
    const blob = new Blob([serializeReadings(session.store)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `numbers-readings-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    $('reading-transfer-error').textContent = '';
    $('reading-transfer-status').textContent = 'Your readings export has been downloaded.';
  } catch (error) {
    $('reading-transfer-error').textContent = `Unable to export readings: ${ error.message }`;
    $('reading-transfer-status').textContent = '';
  }
}

async function importReadingsFile(event) {
  const file = event.currentTarget.files?.[0];
  if (!file) return;
  try {
    const { imported, skipped } = importReadings(session.store, await file.text());
    $('reading-transfer-error').textContent = '';
    $('reading-transfer-status').textContent = `Imported ${ imported } readings; skipped ${ skipped } duplicates.`;
  } catch (error) {
    $('reading-transfer-error').textContent = `Unable to import readings: ${ error.message }`;
    $('reading-transfer-status').textContent = '';
  } finally {
    event.currentTarget.value = '';
  }
}

function loadMoreHistory() {
  if (renderedHistoryCount >= historyReadings.length) return;
  const nextCount = Math.min(renderedHistoryCount + HISTORY_PAGE_SIZE, historyReadings.length);
  appendHistoryRows(historyReadings.slice(renderedHistoryCount, nextCount));
  renderedHistoryCount = nextCount;
  visibleHistoryCount = Math.max(visibleHistoryCount, renderedHistoryCount);
  updateHistoryStatus();
}

function startEdit(reading) {
  const date = new Date(reading.measuredAt);
  if (!Number.isFinite(date.getTime())) {
    $('history-error').textContent = 'This reading has an invalid date and cannot be edited. You can delete it instead.';
    return;
  }
  const form = $('edit-reading');
  const when = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  editing = { ...reading, when };
  form.elements.namedItem('value').value = reading.value;
  form.elements.namedItem('when').value = when;
  form.elements.namedItem('notes').value = typeof reading.notes === 'string' ? reading.notes : '';
  const select = form.elements.namedItem('context');
  for (const option of [...select.options]) if (option.dataset.savedContext) option.remove();
  if (reading.context && ![...select.options].some((option) => option.value === reading.context)) {
    const option = document.createElement('option');
    option.value = reading.context;
    option.textContent = reading.context;
    option.dataset.savedContext = 'true';
    select.append(option);
  }
  select.value = reading.context || '';
  $('history-error').textContent = '';
  form.hidden = false;
  form.elements.namedItem('value').focus();
}

function cancelEdit() {
  editing = null;
  $('edit-reading').hidden = true;
}

function removeReading(reading) {
  if (!confirm(`Delete the ${ reading.value } mg/dL reading from ${ new Date(reading.measuredAt).toLocaleString() }? This cannot be undone.`)) return;
  if (!session.store.hasRow('readings', reading.id)) {
    $('history-error').textContent = 'This reading no longer exists.';
    return;
  }
  try {
    deleteReading(session.store, reading.id);
    if (editing?.id === reading.id) cancelEdit();
    $('history-error').textContent = '';
  } catch (error) {
    $('history-error').textContent = `Unable to delete reading: ${ error.message }`;
  }
}

$('edit-reading').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!editing) return;
  const current = session.store.getRow('readings', editing.id);
  if (current.value !== editing.value || current.measuredAt !== editing.measuredAt || current.context !== editing.context || current.notes !== editing.notes) {
    $('history-error').textContent = 'This reading changed or was deleted. Cancel and select it again to review the latest version.';
    return;
  }
  const form = event.target;
  const when = form.elements.namedItem('when').value;
  const date = new Date(when);
  if (!Number.isFinite(date.getTime())) {
    $('history-error').textContent = 'Choose a valid date and time.';
    return;
  }
  try {
    if (!updateReading(session.store, editing.id, {
      value: Number(form.elements.namedItem('value').value),
      measuredAt: when === editing.when ? editing.measuredAt : date.toISOString(),
      context: form.elements.namedItem('context').value,
      notes: form.elements.namedItem('notes').value
    })) {
      $('history-error').textContent = 'This reading no longer exists.';
      return;
    }
    cancelEdit();
    $('history-error').textContent = '';
  } catch (error) {
    $('history-error').textContent = `Unable to update reading: ${ error.message }`;
  }
});

$('cancel-edit').addEventListener('click', () => {
  cancelEdit();
  $('history-error').textContent = '';
});

function renderStats(v, points) {
  const stat = (k, val) => `<div><dt>${ k }</dt><dd>${ val }</dd></div>`;
  if (!v.length) { $('stats').innerHTML = '<p class="muted">No readings yet. Add your first one above.</p>'; return; }
  const { low, high } = target();
  const inRange = v.filter((x) => x >= low && x <= high).length;
  const averages = averageChartPoints(points);
  const times = averageReadingTimes(points);
  const formatTime = (minutes) => {
    if (minutes === null) return '—';
    const date = new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });
  };
  $('stats').innerHTML = stat('Average', Math.round(v.reduce((a, b) => a + b, 0) / v.length))
    + stat('Average AM', averages.am ?? '—') + stat('Average PM', averages.pm ?? '—')
    + stat('Average Time: AM', formatTime(times.am)) + stat('Average Time: PM', formatTime(times.pm))
    + stat('Lowest', Math.min(...v)) + stat('Highest', Math.max(...v))
    + stat('In range', Math.round((inRange / v.length) * 100) + '%') + stat('Readings', v.length);
}

const bandPlugin = {
  id: 'targetBand',
  beforeDatasetsDraw(c) {
    const { ctx, chartArea: a, scales: { y } } = c;
    const { low, high } = target();
    const top = y.getPixelForValue(high), bottom = y.getPixelForValue(low);
    ctx.save(); ctx.globalAlpha = 0.16; ctx.fillStyle = css('--range');
    ctx.fillRect(a.left, top, a.right - a.left, bottom - top); ctx.restore();
  }
};

function drawChart(labels, points) {
  const canvas = $('chart');
  chartData = { labels, points };
  chart?.destroy();
  const w = chartOverview ? Math.max($('scroll').clientWidth, 1) : labels.length * PX_PER_DAY;
  canvas.width = w; canvas.height = 320;
  canvas.style.width = w + 'px'; canvas.style.height = '320px';
  const base = { showLine: true, tension: 0.25, borderWidth: 3, pointRadius: 4, pointHoverRadius: 6 };
  chart = new Chart(canvas, {
    type: 'scatter',
    data: {
      labels, datasets: [
        { ...base, label: 'Morning', data: points.am, borderColor: css('--am'), backgroundColor: css('--am') },
        { ...base, label: 'Evening', data: points.pm, borderColor: css('--pm'), backgroundColor: css('--pm'), borderDash: [8, 5], pointStyle: 'rectRot' }
      ]
    },
    options: {
      responsive: false, maintainAspectRatio: false, animation: false,
      scales: {
        y: {
          suggestedMin: 50, suggestedMax: 220, title: { display: true, text: 'mg/dL', color: css('--muted') },
          grid: { color: css('--line') }, ticks: { color: css('--muted') }
        },
        x: {
          type: 'linear', min: 0, max: labels.length,
          afterBuildTicks: (scale) => {
            const count = chartOverview ? Math.min(labels.length, Math.max(2, Math.floor(w / 75))) : labels.length;
            scale.ticks = Array.from({ length: count }, (_, index) => ({
              value: (count === 1 ? 0 : Math.round(index * (labels.length - 1) / (count - 1))) + 0.5
            }));
          },
          grid: { display: false },
          ticks: { color: css('--muted'), autoSkip: false, maxRotation: 0, callback: (value) => labels[Math.floor(value)] ?? '' }
        }
      },
      plugins: {
        legend: { display: false }, tooltip: {
          callbacks: {
            title: (items) => items[0]?.raw.measuredAt
              ? new Date(items[0].raw.measuredAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
              : '',
            label: (c) => `${ c.dataset.label }: ${ c.parsed.y } mg/dL`
          }
        }
      }
    },
    plugins: [bandPlugin]
  });
  if (!chartOverview) {
    const plotWidth = chart.chartArea.right - chart.chartArea.left;
    chart.resize(Math.ceil(chart.width + w - plotWidth), 320);
    chart.update();
    // Axis measurements can change after resizing; reserve the exact plot width.
    const missingWidth = w - (chart.chartArea.right - chart.chartArea.left);
    if (missingWidth > 0) {
      chart.resize(Math.ceil(chart.width + missingWidth), 320);
      chart.update();
    }
    chart.config.options.layout = { padding: { right: chart.width - chart.chartArea.left - w } };
    chart.update();
  }
  const axis = $('chart-axis');
  const width = Math.ceil(chart.chartArea.left);
  const scale = canvas.width / chart.width;
  axis.width = Math.ceil(width * scale);
  axis.height = canvas.height;
  axis.style.width = width + 'px';
  axis.style.height = chart.height + 'px';
  axis.style.marginRight = -width + 'px';
  axis.getContext('2d').drawImage(canvas, 0, 0, axis.width, axis.height, 0, 0, axis.width, axis.height);
  $('chart-zoom').disabled = false;
}

$('chart-zoom').addEventListener('click', () => {
  const scroll = $('scroll');
  if (!chartOverview) detailedScroll = scroll.scrollLeft;
  chartOverview = !chartOverview;
  $('chart-zoom').setAttribute('aria-pressed', String(chartOverview));
  $('scroll').setAttribute('aria-label', chartOverview ? 'Blood sugar chart, all 30 days' : 'Blood sugar chart, scrolls sideways');
  drawChart(chartData.labels, chartData.points);
  scroll.scrollLeft = chartOverview ? 0 : detailedScroll;
});

const resizeObserver = new ResizeObserver(() => {
  if (chartOverview && chartData && chart.width !== Math.max($('scroll').clientWidth, 1)) {
    drawChart(chartData.labels, chartData.points);
  }
});
resizeObserver.observe($('scroll'));

$('add').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    addReading(session.store, {
      value: Number(f.get('value')), measuredAt: new Date(f.get('when')).toISOString(), notes: f.get('notes'), createdBy: me.id
    });
    $('add-err').textContent = '';
    e.target.reset(); setNow();
  } catch (error) {
    $('add-err').textContent = `Unable to save reading: ${ error.message }`;
  }
});

mountSignOut(() => session, onSignOutBusy);

function cleanup() {
  active = false;
  removeNavigation?.();
  removeStatus?.();
  if (tableListener !== undefined) session.store.delListener(tableListener);
  intersectionObserver?.disconnect();
  resizeObserver.disconnect();
  chart?.destroy();
}

try {
  await init();
} catch (error) {
  cleanup();
  if (!sharedSession && session?.close) {
    try { await session.close(); }
    catch (closeError) { throw new AggregateError([error, closeError], 'Unable to open or close the dashboard session.'); }
  }
  throw error;
}
return cleanup;
}
