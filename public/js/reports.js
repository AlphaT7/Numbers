import './register-sw.js';
import { api, setCsrf } from './api.js';
import { unlockIfNeeded } from './offline-lock.js';
import { openStore, listReadings, DEFAULT_TARGET } from './data.js';
import { localDateString, makeReport, reportRange } from './report-data.js';
import { showNavigation } from './navigation.js';
import { wireSignOut } from './signout.js';

const $ = (id) => document.getElementById(id);
let session, chart, profile, selectedRange;
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

async function init() {
  const today = new Date(), firstDay = new Date(today);
  firstDay.setDate(firstDay.getDate() - 29);
  selectedRange = { start: localDateString(firstDay), end: localDateString(today) };
  $('start-date').value = selectedRange.start;
  $('end-date').value = selectedRange.end;
  let offline = false;
  try {
    profile = await api('/me');
    setCsrf(profile.csrf);
    const { csrf, ...cachedProfile } = profile;
    try { localStorage.setItem('mt-me', JSON.stringify(cachedProfile)); } catch {}
  } catch (error) {
    if (!error.offline) {
      if (error.status === 401) { location.href = '/login.html'; return; }
      $('status').textContent = `Unable to load your account: ${error.message}`;
      return;
    }
    offline = true;
    try { profile = JSON.parse(localStorage.getItem('mt-me')); } catch { profile = null; }
    if (!profile?.id || profile.sharedReadings === undefined) {
      $('status').textContent = 'Connect to the internet and sign in to view your report.';
      return;
    }
  }
  if (offline && !(await unlockIfNeeded(profile.id))) return;
  showNavigation(profile.role);
  $('report-name').textContent = profile.sharedReadings ? 'Shared report' : `${profile.name}'s report`;
  session = await openStore(profile.id, (status) => {
    $('status').textContent = status === 'online'
      ? 'Synced. This report updates as readings change.'
      : 'Offline or syncing. This report uses readings saved on this device.';
  }, profile.sharedReadings);
  session.store.addTableListener('readings', render);
  session.store.addValueListener('targetLow', render);
  session.store.addValueListener('targetHigh', render);
  $('report').hidden = false;
  render();
  $('generate').disabled = false;
  $('print').disabled = false;
}

function render() {
  const target = {
    low: session.store.getValue('targetLow') ?? DEFAULT_TARGET.low,
    high: session.store.getValue('targetHigh') ?? DEFAULT_TARGET.high
  };
  const report = makeReport(listReadings(session.store), selectedRange, target);
  $('period').textContent = `${dateFormat.format(report.start)} – ${dateFormat.format(report.end)} · Local time`;
  $('day-count').textContent = `${report.days.length} ${report.days.length === 1 ? 'day' : 'days'}`;
  $('chart').setAttribute('aria-label', `${report.days.length}-day chart of morning and evening average blood sugar readings`);
  $('generated').textContent = `Generated ${new Date().toLocaleString()}`;
  $('target').textContent = `Target range: ${target.low}–${target.high} mg/dL. In range includes both limits.`;
  $('empty').hidden = report.count > 0;
  const stats = [
    ['Average', report.average], ['Lowest', report.lowest], ['Highest', report.highest],
    ['In range', report.inRange === null ? null : `${report.inRange}%`], ['Readings', report.count]
  ];
  $('report-stats').replaceChildren(...stats.map(([label, value]) => {
    const item = document.createElement('div'), term = document.createElement('dt'), detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value === null ? '—' : value;
    item.append(term, detail);
    return item;
  }));
  drawChart(report, target);
}

function drawChart(report, target) {
  chart?.destroy();
  const line = { spanGaps: false, tension: .2, pointRadius: 3, borderWidth: 2 };
  chart = new Chart($('chart'), {
    type: 'line',
    data: {
      labels: report.days.map(({ date }) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })),
      datasets: [
        { ...line, label: 'Morning', data: report.days.map((day) => day.morning), borderColor: '#4f8063', backgroundColor: '#4f8063' },
        { ...line, label: 'Evening', data: report.days.map((day) => day.evening), borderColor: '#708e79', backgroundColor: '#708e79', borderDash: [6, 4], pointStyle: 'rectRot' }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      scales: {
        y: { suggestedMin: Math.min(50, target.low), suggestedMax: Math.max(220, target.high), title: { display: true, text: 'mg/dL' }, grid: { color: '#e3e9e7' }, ticks: { color: '#52615f' } },
        x: { grid: { display: false }, ticks: { color: '#52615f', maxTicksLimit: 10, maxRotation: 0 } }
      },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (context) => `${context.dataset.label}: ${context.parsed.y} mg/dL` } } }
    },
    plugins: [{
      id: 'targetBand',
      beforeDatasetsDraw({ ctx, chartArea, scales: { y } }) {
        ctx.save();
        ctx.fillStyle = 'rgba(0, 133, 91, 0.12)';
        ctx.fillRect(chartArea.left, y.getPixelForValue(target.high), chartArea.right - chartArea.left, y.getPixelForValue(target.low) - y.getPixelForValue(target.high));
        ctx.restore();
      }
    }]
  });
}

$('range-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const range = { start: $('start-date').value, end: $('end-date').value };
  try { reportRange(range.start, range.end); }
  catch (error) { $('range-error').textContent = error.message; return; }
  $('range-error').textContent = '';
  selectedRange = range;
  render();
});
$('print').addEventListener('click', () => { render(); window.print(); });
wireSignOut(() => session);
addEventListener('beforeprint', () => chart?.resize($('chart').parentElement.clientWidth - 16, 254));
addEventListener('afterprint', () => chart?.resize());
init().catch((error) => { $('status').textContent = `Unable to load your report: ${error.message}`; });
