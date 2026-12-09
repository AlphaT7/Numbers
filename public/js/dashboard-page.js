import { Component, h } from './vendor/preact.mjs';
import { Header } from './report-page.js?dashboard=1';
import { listReadings, addReading, updateReading, deleteReading, serializeReadings, importReadings, DEFAULT_TARGET } from './data.js';
import { averageChartPoints, averageReadingTimes, makeChartPoints } from './chart-data.js';
import { mountDashboardChart } from './dashboard-chart.js';
import { syncPasskeys } from './account.js';
import { showNavigation } from './navigation.js?spa=reports';
import { wireSignOut } from './signout.js?spa=reports';

const DAYS = 30, HISTORY_PAGE_SIZE = 50;
const localInputTime = (date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function Metrics({ readings, points, target }) {
  if (!readings.length) return h('dl', { class: 'stats', id: 'stats' }, h('p', { class: 'muted' }, 'No readings yet. Add your first one above.'));
  const values = readings.map((reading) => reading.value);
  const averages = averageChartPoints(points), times = averageReadingTimes(points);
  const formatTime = (minutes) => minutes === null ? '—'
    : new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true });
  const stats = [
    ['Average', Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)],
    ['Average AM', averages.am ?? '—'], ['Average PM', averages.pm ?? '—'],
    ['Average Time: AM', formatTime(times.am)], ['Average Time: PM', formatTime(times.pm)],
    ['Lowest', Math.min(...values)], ['Highest', Math.max(...values)],
    ['In range', `${Math.round(values.filter((value) => value >= target.low && value <= target.high).length / values.length * 100)}%`],
    ['Readings', values.length]
  ];
  return h('dl', { class: 'stats', id: 'stats' }, stats.map(([label, value]) =>
    h('div', { key: label }, h('dt', null, label), h('dd', null, value))));
}

function AddReading({ onSubmit, error, whenRef }) {
  return h('section', { class: 'dashboard-card quick-card', id: 'quick-log', 'aria-labelledby': 'add-h' },
    h('div', { class: 'section-heading' },
      h('div', null, h('p', { class: 'section-kicker' }, 'Quick log'), h('h2', { id: 'add-h' }, 'Add a reading')),
      h('span', { class: 'heading-icon', 'aria-hidden': 'true' },
        h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
          h('path', { d: 'M3 12h4l3-7 4 14 3-7h4' })))),
    h('form', { id: 'add', class: 'reading-form', onSubmit },
      h('label', { class: 'form-field' }, h('span', null, 'Blood sugar ', h('span', { class: 'field-unit' }, '(mg/dL)')),
        h('input', { name: 'value', type: 'number', inputmode: 'numeric', min: 20, max: 600, placeholder: 'e.g. 110', required: true })),
      h('label', { class: 'form-field' }, h('span', null, 'When'),
        h('input', { name: 'when', type: 'datetime-local', defaultValue: localInputTime(new Date()), required: true, ref: whenRef })),
      h('label', { class: 'form-field' }, h('span', null, 'Notes ', h('span', { class: 'field-unit' }, '(optional)')),
        h('textarea', { name: 'notes', rows: 3, placeholder: 'Add a note about this reading' })),
      h('button', { class: 'action-button primary save-button', type: 'submit' },
        h('svg', { 'aria-hidden': 'true', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
          h('path', { d: 'M12 5v14m-7-7h14' })), h('span', null, 'Save reading'))),
    h('p', { class: 'error form-error', id: 'add-err', role: 'alert' }, error));
}

class TrendChart extends Component {
  state = { error: '' };

  componentDidMount() {
    try {
      this.controller = mountDashboardChart({ canvas: this.canvas, axis: this.axis, scroll: this.scroll, zoom: this.zoom,
        getTarget: () => this.props.target });
      this.controller.update(this.props.labels, this.props.points);
    } catch (error) {
      this.controller?.destroy();
      this.setState({ error: `Unable to display the chart: ${error.message}` });
    }
  }

  componentDidUpdate(previousProps) {
    if (previousProps.revision !== this.props.revision && this.controller && !this.state.error) {
      try { this.controller.update(this.props.labels, this.props.points); }
      catch (error) { this.controller.destroy(); this.controller = null; this.setState({ error: `Unable to display the chart: ${error.message}` }); }
    }
  }

  componentWillUnmount() { this.controller?.destroy(); }

  render() {
    return h('section', { class: 'dashboard-card chart-card', id: 'trends', 'aria-labelledby': 'chart-h' },
      h('div', { class: 'section-heading chart-heading' },
        h('div', null, h('p', { class: 'section-kicker' }, 'Your recent trends'), h('h2', { id: 'chart-h' }, 'Sugar levels')),
        h('span', { class: 'period-pill' }, 'Last 30 days')),
      h('div', { class: 'key', 'aria-label': 'Chart legend' },
        h('span', { class: 'am' }, 'Morning'), h('span', { class: 'pm' }, 'Evening'), h('span', { class: 'muted' }, 'Shaded band is your target range')),
      this.state.error ? h('p', { class: 'error', role: 'alert' }, this.state.error) : [
        h('div', { class: 'chart-controls' },
          h('button', { class: 'action-button secondary-button chart-zoom', id: 'chart-zoom', type: 'button',
            'aria-pressed': 'false', 'aria-controls': 'scroll', disabled: true, ref: (node) => { this.zoom = node; } }, 'Show all 30 days')),
        h('div', { class: 'scroll chart-scroll', id: 'scroll', tabindex: 0, 'aria-label': 'Blood sugar chart, scrolls sideways',
          ref: (node) => { this.scroll = node; } },
          h('canvas', { id: 'chart-axis', class: 'chart-axis', 'aria-hidden': 'true', ref: (node) => { this.axis = node; } }),
          h('canvas', { id: 'chart', height: 320, ref: (node) => { this.canvas = node; } }))
      ]);
  }
}

function EditReading({ reading, onSubmit, onCancel, formRef }) {
  const contexts = ['', 'Fasting', 'Before meal', 'After meal', 'Bedtime'];
  if (reading.context && !contexts.includes(reading.context)) contexts.push(reading.context);
  return h('form', { class: 'reading-form edit-reading-form', id: 'edit-reading', onSubmit, ref: formRef },
    h('h3', null, 'Edit reading'),
    h('label', { class: 'form-field' }, h('span', null, 'Blood sugar ', h('span', { class: 'field-unit' }, '(mg/dL)')),
      h('input', { name: 'value', type: 'number', inputmode: 'numeric', min: 20, max: 600, defaultValue: reading.value, required: true })),
    h('label', { class: 'form-field' }, h('span', null, 'When'),
      h('input', { name: 'when', type: 'datetime-local', defaultValue: reading.when, required: true })),
    h('label', { class: 'form-field' }, h('span', null, 'Context'),
      h('select', { name: 'context' }, contexts.map((context) =>
        h('option', { key: context, value: context, selected: context === (reading.context || '') }, context || 'None')))),
    h('label', { class: 'form-field' }, h('span', null, 'Notes ', h('span', { class: 'field-unit' }, '(optional)')),
      h('textarea', { name: 'notes', rows: 3, placeholder: 'Add a note about this reading', defaultValue: reading.notes || '' })),
    h('div', { class: 'reading-actions' }, h('button', { class: 'action-button primary', type: 'submit' }, 'Save changes'),
      h('button', { class: 'action-button secondary-button', id: 'cancel-edit', type: 'button', onClick: onCancel }, 'Cancel')));
}

function ReadingHistory({ readings, count, editing, error, transferError, transferStatus, onExport, onChooseImport, onImport,
  onEdit, onRemove, onSubmit, onCancel, onMore, sentinelRef, formRef, importRef }) {
  const shown = readings.slice(0, count);
  return h('section', { class: 'dashboard-card readings-card', id: 'reading-history', 'aria-labelledby': 'history-h' },
    h('div', { class: 'section-heading' }, h('div', null, h('p', { class: 'section-kicker' }, 'Your records'),
      h('h2', { id: 'history-h' }, 'Reading history'))),
    h('p', { class: 'muted readings-help' }, 'Edit or delete any saved reading. Changes made offline sync when you reconnect.'),
    h('div', { class: 'reading-transfer' },
      h('div', { class: 'reading-actions' },
        h('button', { class: 'action-button secondary-button', type: 'button', onClick: onExport }, 'Export JSON'),
        h('button', { class: 'action-button secondary-button', type: 'button', onClick: onChooseImport }, 'Import JSON'),
        h('input', { type: 'file', accept: '.json,application/json', hidden: true, ref: importRef, onChange: onImport })),
      h('p', { class: 'muted' }, 'Import adds readings without replacing or deleting existing records.'),
      h('p', { class: 'error', role: 'alert' }, transferError),
      h('p', { class: 'muted', role: 'status', 'aria-live': 'polite' }, transferStatus)),
    editing && h(EditReading, { key: editing.instance, reading: editing, onSubmit, onCancel, formRef }),
    h('p', { class: 'error', id: 'history-error', role: 'alert' }, error),
    h('p', { class: 'muted', id: 'history-empty', hidden: readings.length > 0 }, 'No readings saved yet.'),
    h('ul', { class: 'readings-list', id: 'readings-list', 'aria-label': 'Saved readings' }, shown.map((reading) => {
      const date = new Date(reading.measuredAt);
      const description = `${Number.isFinite(date.getTime()) ? date.toLocaleString() : reading.measuredAt}${reading.context ? ` · ${reading.context}` : ''}`;
      return h('li', { key: reading.id },
        h('div', { class: 'reading-detail' }, h('strong', null, `${reading.value} mg/dL`), h('span', null, description),
          typeof reading.notes === 'string' && reading.notes && h('span', { class: 'reading-notes' }, `Notes: ${reading.notes}`)),
        h('div', { class: 'reading-actions' }, ['Edit', 'Delete'].map((action) =>
          h('button', { key: action, type: 'button', class: `action-button secondary-button${action === 'Delete' ? ' delete-reading' : ''}`,
            'aria-label': `${action} ${reading.value} mg/dL reading from ${description}`,
            onClick: () => action === 'Edit' ? onEdit(reading) : onRemove(reading) }, action))));
    })),
    h('div', { id: 'history-load-sentinel', class: 'history-load-sentinel', 'aria-hidden': 'true', ref: sentinelRef }),
    h('p', { class: 'muted history-loading', id: 'history-loading', role: 'status', 'aria-live': 'polite' },
      readings.length ? `Showing ${shown.length} of ${readings.length} readings.` : ''),
    !('IntersectionObserver' in window) && shown.length < readings.length &&
      h('button', { class: 'action-button secondary-button history-load-more', id: 'history-load-more', type: 'button',
        onClick: onMore }, 'Load more readings'));
}

export class DashboardPage extends Component {
  state = { revision: 0, status: this.props.session.status(), addError: '', historyError: '',
    transferError: '', transferStatus: '', passkeyError: '', editing: null, visibleCount: HISTORY_PAGE_SIZE };

  componentDidMount() {
    const { profile, session, subscribeStatus } = this.props;
    this.removeNavigation = showNavigation(profile.role, () => { this.addWhen.value = localInputTime(new Date()); });
    wireSignOut(() => session, this.props.onSignOutBusy);
    if (!this.props.offline && profile.authProvider !== 'cloudflare-access') syncPasskeys(profile.id).catch((error) => {
      if (!this.disposed) this.setState({ passkeyError: `Unable to update offline sign-in: ${error.message}` });
      else console.error('Unable to update offline sign-in:', error);
    });
    const update = () => this.setState(({ revision }) => ({ revision: revision + 1 }));
    this.listeners = [session.store.addTableListener('readings', update),
      session.store.addValueListener('targetLow', update), session.store.addValueListener('targetHigh', update)];
    this.removeStatus = subscribeStatus((status) => this.setState({ status }));
    if ('IntersectionObserver' in window) {
      this.observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) this.loadMore();
      }, { rootMargin: '300px' });
      this.observer.observe(this.sentinel);
    }
    if (location.hash) {
      let target = location.hash.slice(1);
      try { target = decodeURIComponent(target); } catch {}
      document.getElementById(target)?.scrollIntoView();
    }
  }

  componentWillUnmount() {
    this.disposed = true;
    this.removeNavigation?.();
    this.removeStatus?.();
    for (const listener of this.listeners || []) this.props.session.store.delListener(listener);
    this.observer?.disconnect();
  }

  loadMore() {
    if (this.state.visibleCount >= this.readings.length) return;
    this.setState(({ visibleCount }) => ({ visibleCount: Math.min(visibleCount + HISTORY_PAGE_SIZE, this.readings.length) }));
  }

  exportReadings() {
    try {
      const blob = new Blob([serializeReadings(this.props.session.store)], { type: 'application/json' });
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url;
      link.download = `numbers-readings-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      this.setState({ transferError: '', transferStatus: 'Your readings export has been downloaded.' });
    } catch (error) {
      this.setState({ transferError: `Unable to export readings: ${error.message}`, transferStatus: '' });
    }
  }

  async importReadings(event) {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    try {
      const { imported, skipped } = importReadings(this.props.session.store, await file.text());
      this.setState({ transferError: '', transferStatus: `Imported ${imported} readings; skipped ${skipped} duplicates.` });
    } catch (error) {
      this.setState({ transferError: `Unable to import readings: ${error.message}`, transferStatus: '' });
    } finally {
      event.currentTarget.value = '';
    }
  }

  add(event) {
    event.preventDefault();
    const form = event.currentTarget, values = new FormData(form);
    try {
      addReading(this.props.session.store, { value: Number(values.get('value')), measuredAt: new Date(values.get('when')).toISOString(),
        notes: values.get('notes'), createdBy: this.props.profile.id });
      form.reset();
      form.elements.namedItem('when').value = localInputTime(new Date());
      this.setState({ addError: '' });
    } catch (error) {
      this.setState({ addError: `Unable to save reading: ${error.message}` });
    }
  }

  edit(reading) {
    const date = new Date(reading.measuredAt);
    if (!Number.isFinite(date.getTime())) {
      this.setState({ historyError: 'This reading has an invalid date and cannot be edited. You can delete it instead.' });
      return;
    }
    this.setState({ editing: { ...reading, when: localInputTime(date), instance: this.editSequence = (this.editSequence || 0) + 1 }, historyError: '' },
      () => this.editForm?.elements.namedItem('value').focus());
  }

  saveEdit(event) {
    event.preventDefault();
    const editing = this.state.editing;
    if (!editing) return;
    const store = this.props.session.store, current = store.getRow('readings', editing.id);
    if (current.value !== editing.value || current.measuredAt !== editing.measuredAt || current.context !== editing.context || current.notes !== editing.notes) {
      this.setState({ historyError: 'This reading changed or was deleted. Cancel and select it again to review the latest version.' });
      return;
    }
    const form = event.currentTarget, when = form.elements.namedItem('when').value, date = new Date(when);
    if (!Number.isFinite(date.getTime())) { this.setState({ historyError: 'Choose a valid date and time.' }); return; }
    try {
      if (!updateReading(store, editing.id, { value: Number(form.elements.namedItem('value').value),
        measuredAt: when === editing.when ? editing.measuredAt : date.toISOString(),
        context: form.elements.namedItem('context').value, notes: form.elements.namedItem('notes').value })) {
        this.setState({ historyError: 'This reading no longer exists.' });
        return;
      }
      this.setState({ editing: null, historyError: '' });
    } catch (error) {
      this.setState({ historyError: `Unable to update reading: ${error.message}` });
    }
  }

  remove(reading) {
    if (!confirm(`Delete the ${reading.value} mg/dL reading from ${new Date(reading.measuredAt).toLocaleString()}? This cannot be undone.`)) return;
    const store = this.props.session.store;
    if (!store.hasRow('readings', reading.id)) { this.setState({ historyError: 'This reading no longer exists.' }); return; }
    try {
      deleteReading(store, reading.id);
      this.setState({ editing: this.state.editing?.id === reading.id ? null : this.state.editing, historyError: '' });
    } catch (error) {
      this.setState({ historyError: `Unable to delete reading: ${error.message}` });
    }
  }

  render() {
    const { profile, session } = this.props;
    const from = new Date(); from.setDate(from.getDate() - (DAYS - 1)); from.setHours(0, 0, 0, 0);
    this.readings = listReadings(session.store).sort((a, b) => (Date.parse(b.measuredAt) || 0) - (Date.parse(a.measuredAt) || 0));
    const recent = this.readings.filter((reading) => new Date(reading.measuredAt) >= from);
    const days = Array.from({ length: DAYS }, (_, index) => { const day = new Date(from); day.setDate(day.getDate() + index); return day; });
    const points = makeChartPoints(recent, days);
    const labels = days.map((day) => day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    const target = { low: session.store.getValue('targetLow') ?? DEFAULT_TARGET.low, high: session.store.getValue('targetHigh') ?? DEFAULT_TARGET.high };
    const hour = new Date().getHours(), greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    return [
      h(Header, { dashboard: true }),
      h('p', { id: 'logout-err', class: 'logout-error error', role: 'alert' }),
      h('p', { id: 'passkey-sync-err', class: 'logout-error error', role: 'alert' }, this.state.passkeyError),
      h('main', { class: 'dashboard-main' },
        h('section', { class: 'overview', id: 'overview', 'aria-labelledby': 'page-title' },
          h('div', { class: 'overview-copy' }, h('div', { class: 'eyebrow' },
            h('span', { class: 'eyebrow-dot' }), h('span', { id: 'greeting' }, `${greeting}, ${profile.name}.`)),
            h('h1', { id: 'page-title' }, 'Metabolic Flow')),
          h('div', { class: 'connection-pill', 'data-connection': this.state.status, 'aria-live': 'polite' },
            h('span', { class: 'connection-dot', 'aria-hidden': 'true' }),
            h('span', { id: 'status', role: 'status' }, this.state.status === 'online' ? 'Synced' : 'Offline. Readings are saved on this device and will sync when you reconnect'))),
        h('section', { class: 'metrics-section', 'aria-label': 'Reading summary for the last 30 days' }, h(Metrics, { readings: recent, points, target })),
        h('div', { class: 'dashboard-grid' },
          h(AddReading, { onSubmit: (event) => this.add(event), error: this.state.addError, whenRef: (node) => { this.addWhen = node; } }),
          h(TrendChart, { labels, points, target, revision: this.state.revision })),
        h(ReadingHistory, { readings: this.readings, count: this.state.visibleCount, editing: this.state.editing, error: this.state.historyError,
          transferError: this.state.transferError, transferStatus: this.state.transferStatus,
          onExport: () => this.exportReadings(), onChooseImport: () => this.importFile?.click(),
          onImport: (event) => this.importReadings(event), importRef: (node) => { this.importFile = node; },
          onEdit: (reading) => this.edit(reading), onRemove: (reading) => this.remove(reading),
          onSubmit: (event) => this.saveEdit(event), onCancel: () => this.setState({ editing: null, historyError: '' }),
          onMore: () => this.loadMore(), sentinelRef: (node) => { this.sentinel = node; }, formRef: (node) => { this.editForm = node; } }),
        h('footer', { class: 'dashboard-footer' }, 'Numbers · A private blood sugar log'))
    ];
  }
}
