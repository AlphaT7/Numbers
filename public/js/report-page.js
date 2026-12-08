import { Component, h } from './vendor/preact.mjs';
import { listReadings, DEFAULT_TARGET } from './data.js';
import { localDateString, makeReport, reportRange } from './report-data.js';
import { showNavigation } from './navigation.js?spa=reports';
import { wireSignOut } from './signout.js?spa=reports';

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export function Header({ report = false, dashboard = false }) {
  return h('header', { class: `dashboard-header${report ? ' report-header' : ''}` },
    h('a', { class: 'brand', href: '/', 'aria-label': dashboard ? 'Numbers dashboard' : undefined },
      h('span', { class: 'brand-mark', 'aria-hidden': 'true' },
        h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
          h('path', { d: 'M3 12h4l3-7 4 14 3-7h4' }))),
      h('span', { class: 'brand-copy' }, h('span', { class: 'brand-name' }, 'Numbers'),
        h('span', { class: 'brand-byline' }, 'Developed by Winters Webs'))),
    h('button', { class: 'signout-button', id: 'logout', type: 'button' },
      h('svg', { 'aria-hidden': 'true', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
        h('path', { d: 'M10 17l5-5-5-5M15 12H3' }), h('path', { d: 'M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6' })),
      h('span', null, 'Sign out')));
}

function RangeForm({ range, error, onSubmit, onPrint }) {
  return h('form', { id: 'range-form', class: 'report-range', noValidate: true, onSubmit },
    h('label', { class: 'form-field', for: 'start-date' }, h('span', null, 'Start date'),
      h('input', { id: 'start-date', name: 'start', type: 'date', defaultValue: range.start, required: true })),
    h('label', { class: 'form-field', for: 'end-date' }, h('span', null, 'End date'),
      h('input', { id: 'end-date', name: 'end', type: 'date', defaultValue: range.end, required: true })),
    h('div', { class: 'report-range-actions' },
      h('button', { id: 'generate', class: 'action-button primary', type: 'submit' }, 'Generate report'),
      h('button', { id: 'print', class: 'action-button primary', type: 'button', onClick: onPrint },
        h('svg', { 'aria-hidden': 'true', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
          h('path', { d: 'M6 9V3h12v6M6 18H4V9h16v9h-2M6 14h12v7H6z' })),
        ' Save as PDF')),
    h('p', { class: 'report-range-help muted' }, 'Both dates are included. Select dates and generate to update the report.'),
    h('p', { id: 'range-error', class: 'error', role: 'alert' }, error));
}

function ReportSheet({ report, target, profile, canvasRef }) {
  const stats = [
    ['Average', report.average], ['Lowest', report.lowest], ['Highest', report.highest],
    ['In range', report.inRange === null ? null : `${report.inRange}%`], ['Readings', report.count]
  ];
  return h('article', { id: 'report', class: 'report-sheet' },
    h('div', { class: 'report-title' },
      h('div', null, h('p', { class: 'section-kicker' }, 'Numbers · Blood sugar report'),
        h('h2', { id: 'report-name' }, profile.sharedReadings ? 'Shared report' : `${profile.name}'s report`),
        h('p', { id: 'period', class: 'report-period' }, `${dateFormat.format(report.start)} – ${dateFormat.format(report.end)} · Local time`)),
      h('span', { id: 'day-count', class: 'period-pill' }, `${report.days.length} ${report.days.length === 1 ? 'day' : 'days'}`)),
    h('section', { 'aria-labelledby': 'summary-heading' },
      h('div', { class: 'report-section-heading' },
        h('div', null, h('p', { class: 'section-kicker' }, 'The big picture'), h('h3', { id: 'summary-heading' }, 'Your summary')),
        h('span', { class: 'muted' }, 'mg/dL unless noted')),
      h('dl', { id: 'report-stats', class: 'report-stats' },
        stats.map(([label, value]) => h('div', { key: label }, h('dt', null, label), h('dd', null, value === null ? '—' : value)))),
      h('p', { id: 'empty', class: 'report-empty muted', hidden: report.count > 0 },
        'No readings in this period. Add readings on your dashboard to see your trends.'),
      h('p', { id: 'target', class: 'report-note' }, `Target range: ${target.low}–${target.high} mg/dL. In range includes both limits.`)),
    h('section', { class: 'report-chart-section', 'aria-labelledby': 'chart-heading' },
      h('div', { class: 'report-section-heading' },
        h('div', null, h('p', { class: 'section-kicker' }, 'Day by day'), h('h3', { id: 'chart-heading' }, 'Blood sugar trends'))),
      h('div', { class: 'key', 'aria-label': 'Chart legend' },
        h('span', { class: 'am' }, 'Morning'), h('span', { class: 'pm' }, 'Evening'), h('span', { class: 'muted' }, 'Target range')),
      h('div', { class: 'report-chart' },
        h('canvas', { id: 'chart', ref: canvasRef, role: 'img',
          'aria-label': `${report.days.length}-day chart of morning and evening average blood sugar readings` })),
      h('p', { class: 'report-note' }, 'Points show the average of readings before noon and from noon onward for each day. Gaps mean no readings in that period.')),
    h('footer', { class: 'report-footer' }, h('span', null, 'Numbers · A private blood sugar log'),
      h('span', { id: 'generated' }, `Generated ${new Date().toLocaleString()}`)));
}

export class ReportPage extends Component {
  constructor(props) {
    super(props);
    const today = new Date(), firstDay = new Date(today);
    firstDay.setDate(firstDay.getDate() - 29);
    this.state = {
      range: { start: localDateString(firstDay), end: localDateString(today) },
      revision: 0, error: '', status: props.session.status()
    };
  }

  componentDidMount() {
    const { session, profile, subscribeStatus } = this.props;
    this.removeNavigation = showNavigation(profile.role);
    wireSignOut(() => session, this.props.onSignOutBusy);
    const update = () => this.setState(({ revision }) => ({ revision: revision + 1 }));
    this.listeners = [
      session.store.addTableListener('readings', update),
      session.store.addValueListener('targetLow', update),
      session.store.addValueListener('targetHigh', update)
    ];
    this.removeStatus = subscribeStatus((status) => this.setState({ status }));
    this.beforePrint = () => this.chart?.resize(this.canvas.parentElement.clientWidth - 16, 254);
    this.afterPrint = () => this.chart?.resize();
    addEventListener('beforeprint', this.beforePrint);
    addEventListener('afterprint', this.afterPrint);
    this.drawChart();
  }

  componentDidUpdate(previousProps, previousState) {
    if (previousState.range !== this.state.range || previousState.revision !== this.state.revision) this.drawChart();
  }

  componentWillUnmount() {
    this.removeNavigation?.();
    this.removeStatus?.();
    for (const listener of this.listeners || []) this.props.session.store.delListener(listener);
    removeEventListener('beforeprint', this.beforePrint);
    removeEventListener('afterprint', this.afterPrint);
    this.chart?.destroy();
  }

  submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const range = { start: form.elements.namedItem('start').value, end: form.elements.namedItem('end').value };
    try { reportRange(range.start, range.end); }
    catch (error) { this.setState({ error: error.message }); return; }
    this.setState({ range, error: '' });
  }

  drawChart() {
    this.chart?.destroy();
    const { report, target } = this;
    const line = { spanGaps: false, tension: .2, pointRadius: 3, borderWidth: 2 };
    this.chart = new Chart(this.canvas, {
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
          ctx.save(); ctx.fillStyle = 'rgba(0, 133, 91, 0.12)';
          ctx.fillRect(chartArea.left, y.getPixelForValue(target.high), chartArea.right - chartArea.left, y.getPixelForValue(target.low) - y.getPixelForValue(target.high));
          ctx.restore();
        }
      }]
    });
  }

  render() {
    const { session, profile } = this.props;
    this.target = {
      low: session.store.getValue('targetLow') ?? DEFAULT_TARGET.low,
      high: session.store.getValue('targetHigh') ?? DEFAULT_TARGET.high
    };
    this.report = makeReport(listReadings(session.store), this.state.range, this.target);
    return [
      h(Header, { report: true }),
      h('p', { id: 'logout-err', class: 'logout-error error', role: 'alert' }),
      h('main', { class: 'dashboard-main report-main' },
        h('div', { class: 'report-toolbar' },
          h('div', null, h('p', { class: 'section-kicker' }, 'Your health, at a glance'),
            h('h1', null, 'Blood sugar report'),
            h('p', { class: 'muted report-intro' }, 'Explore your blood sugar readings for a period of up to one year.'))),
        h(RangeForm, { range: this.state.range, error: this.state.error, onSubmit: (event) => this.submit(event),
          onPrint: () => { this.drawChart(); window.print(); } }),
        h('p', { id: 'status', class: 'report-status muted', role: 'status' },
          this.state.status === 'online' ? 'Synced. This report updates as readings change.' : 'Offline or syncing. This report uses readings saved on this device.'),
        h(ReportSheet, { report: this.report, target: this.target, profile, canvasRef: (canvas) => { this.canvas = canvas; } }))
    ];
  }
}
