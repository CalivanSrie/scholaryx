import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, hasText, getLang } from '../core/i18n.js';
import { formatDate, formatDateTime, formatNumber } from '../core/format.js';
import { format as formatMoney, isCurrency } from '../core/money.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { barList, groupedBars, lineChart, sparkline, dataTable, tableToggle } from './dashboard-charts.js';
import { lockedNote } from './view-only.js';
import { unitLabeller } from './unit-label.js';

const enc = encodeURIComponent;
const AGE_ORDER = ['0-2', '3-6', '7-13', '14+'];
const MEASURE_UNIT = { overdue: 'cases', awards: 'people', satang: 'satang' };
const COUNT_MEASURES = new Set(['overdue', 'awards']);
const state = { unitId: '', termId: '', data: null, view: false, settings: false, trendKey: '' };

function say(text, retry = null) {
  const box = $('#db-message');
  box.replaceChildren(text || '');
  if (text && retry) {
    const again = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'data-retry': '' }, t('common.retry'));
    again.addEventListener('click', async () => {
      again.setAttribute('aria-busy', 'true');
      await retry();
      again.removeAttribute('aria-busy');
    });
    box.append(again);
  }
  box.hidden = !text;
}

const metricOf = (key) => (state.data ? state.data.metrics.find((m) => m.key === key) : null);
const fewer = () => t('dashboard.fewerThan', { k: state.data ? state.data.minCell : 5 });

function formatValue(value, unit, measure = '') {
  if (value === null || value === undefined) return fewer();
  const kind = measure ? MEASURE_UNIT[measure] || (COUNT_MEASURES.has(measure) ? 'cases' : unit) : unit;
  if (kind === 'percent') return t('dashboard.percent', { n: new Intl.NumberFormat(getLang(), { maximumFractionDigits: 1 }).format(value) });
  if (kind === 'satang') {
    const cur = state.data && isCurrency(state.data.currency) ? state.data.currency : 'THB';
    try {
      return formatMoney(value, cur, getLang());
    } catch {
      return formatNumber(value / 100);
    }
  }
  return formatNumber(value);
}

function valueLabel(dim, v, names = {}) {
  if (v === null || v === undefined || v === '') return t('dashboard.none');
  if (dim === 'unit') {
    const u = (names.unit || {})[v];
    return u ? unitLabeller(state.data.units)(u) : String(v);
  }
  if (dim === 'term') {
    const n = (names.term || {})[v];
    return n ? pick(n) || String(v) : String(v);
  }
  if (dim === 'curriculum') {
    const c = (names.curriculum || {})[v];
    return c ? [c.code, pick(c.name)].filter(Boolean).join(' · ') : String(v);
  }
  if (dim === 'after') return t('dashboard.afterYears', { n: v });
  if (dim === 'admitYear') return String(v);
  const key = `dashboard.value.${dim}.${v}`;
  return /^[a-zA-Z0-9_.+-]{1,60}$/.test(String(v)) && hasText(key) ? t(key) : String(v);
}

const dimName = (d) => (hasText(`dashboard.dim.${d}`) ? t(`dashboard.dim.${d}`) : d);
const dayText = (day) => formatDate(day);

function setUrl() {
  const url = new URL(location.href);
  if (state.unitId) url.searchParams.set('unitId', state.unitId);
  if (state.termId) url.searchParams.set('termId', state.termId);
  history.replaceState(null, '', url);
}

function fillPickers() {
  const d = state.data;
  const label = unitLabeller(d.units);
  $('#db-unit').replaceChildren(...d.units.map((u) => h('option', { value: u.id, selected: u.id === state.unitId }, label(u))));
  const terms = $('#db-term');
  terms.replaceChildren(...d.terms.map((x) => h('option', { value: x.id, selected: x.id === state.termId }, pick(x.name) || x.id)));
  terms.disabled = !d.terms.length;
}

function tileNote(tile, metric) {
  if (tile.suppressed) return t('dashboard.tileSuppressed', { k: state.data.minCell });
  if (metric.unit === 'percent' && tile.of !== undefined) return t('dashboard.tileOf', { n: formatNumber(tile.of), after: t('dashboard.afterYears', { n: (state.data.retentionAfter || [1])[0] }) });
  const key = `dashboard.tileNote.${metric.key}`;
  if (hasText(key)) return t(key);
  return metric.term ? t('dashboard.tileTerm') : t('dashboard.tileNow');
}

function renderTiles() {
  const d = state.data;
  const box = $('#db-tiles');
  box.replaceChildren(...d.tiles.map((tile) => {
    const metric = metricOf(tile.metric);
    const spark = sparkline(tile.trend.map((p) => p.value));
    return h('li', { class: 'db-tile' },
      h('span', { class: 'db-tile__label' }, pick(metric.name)),
      tile.suppressed
        ? h('span', { class: 'db-tile__value db-tile__value--hidden', 'aria-hidden': 'true' }, '—')
        : h('span', { class: 'db-tile__value' }, formatValue(tile.value, metric.unit)),
      h('span', { class: 'db-tile__note' }, tileNote(tile, metric)),
      spark);
  }));
  if (!d.tiles.length) box.append(h('li', { class: 'db-hint' }, t('dashboard.noMetrics')));
  $('#db-computed').textContent = d.tiles.length ? t('dashboard.computedAt', { when: formatDateTime(d.tiles.map((x) => x.computedAt).sort()[0]) }) : '';
}

function card(id, title, hint, chart, table) {
  return h('section', { class: 'db-card', 'aria-labelledby': `${id}-title` },
    h('h2', { class: 'db-card__title', id: `${id}-title` }, title),
    hint ? h('p', { class: 'db-hint' }, hint) : null,
    chart,
    table ? tableToggle(t('dashboard.showTable'), table) : null);
}

async function detail(key, by) {
  return api(`/dashboard/metrics/${enc(key)}?unitId=${enc(state.unitId)}${state.termId ? `&termId=${enc(state.termId)}` : ''}${by ? `&by=${enc(by)}` : ''}`);
}

async function gradesCard() {
  const m = metricOf('grades.distribution');
  if (!m || !m.views.some((v) => v.join(',') === 'letter')) return null;
  const out = await detail(m.key, 'letter');
  const items = out.rows.map((r) => ({ label: valueLabel('letter', r.letter), value: r.value, suppressed: r.suppressed, text: formatValue(r.value, 'cases') }));
  const chart = items.length ? barList({ items, label: pick(m.name) }) : h('p', { class: 'db-hint' }, t('dashboard.empty'));
  const table = dataTable({ caption: pick(m.name), columns: [{ label: dimName('letter') }, { label: t('dashboard.count'), numeric: true }], rows: items.map((i) => [i.label, i.text]) });
  return card('db-grades', pick(m.name), t('dashboard.gradesHint'), chart, items.length ? table : null);
}

async function retentionCard() {
  const m = metricOf('students.retention');
  if (!m || !m.views.some((v) => v.join(',') === 'admitYear')) return null;
  const out = await detail(m.key, 'admitYear');
  const afters = [...new Set(out.rows.map((r) => r.after))].sort((a, b) => a - b);
  const years = [...new Set(out.rows.map((r) => r.admitYear))].sort((a, b) => b - a);
  const series = afters.map((a) => ({ key: a, label: t('dashboard.afterYears', { n: a }) }));
  const find = (y, a) => out.rows.find((r) => r.admitYear === y && r.after === a);
  const cell = (r) => (r ? { value: r.value, suppressed: r.suppressed, text: formatValue(r.value, 'percent') } : { value: null, suppressed: false, text: t('dashboard.notYet') });
  const groups = years.map((y) => ({ label: t('dashboard.cohort', { year: y }), values: afters.map((a) => cell(find(y, a))) }));
  const chart = groups.length ? groupedBars({ groups, series, label: pick(m.name) }) : h('p', { class: 'db-hint' }, t('dashboard.empty'));
  const rows = years.flatMap((y) => afters.map((a) => {
    const r = find(y, a);
    return [t('dashboard.cohort', { year: y }), t('dashboard.afterYears', { n: a }), cell(r).text, r && r.of !== null ? formatNumber(r.of) : '—'];
  }));
  const table = dataTable({ caption: pick(m.name), columns: [{ label: dimName('admitYear') }, { label: dimName('after') }, { label: t('dashboard.share'), numeric: true }, { label: t('dashboard.cohortSize'), numeric: true }], rows });
  return card('db-retention', pick(m.name), t('dashboard.retentionHint'), chart, groups.length ? table : null);
}

async function pendingCard() {
  const m = metricOf('workflow.pending');
  if (!m || !m.views.some((v) => v.join(',') === 'age')) return null;
  const out = await detail(m.key, 'age');
  const byAge = new Map(out.rows.map((r) => [r.age, r]));
  const items = AGE_ORDER.map((a) => {
    const r = byAge.get(a) || { value: 0, suppressed: false };
    return { label: valueLabel('age', a), value: r.value, suppressed: r.suppressed, text: formatValue(r.value, 'cases') };
  });
  const chart = barList({ items, label: pick(m.name), series: 2 });
  const table = dataTable({ caption: pick(m.name), columns: [{ label: dimName('age') }, { label: t('dashboard.count'), numeric: true }], rows: items.map((i) => [i.label, i.text]) });
  return card('db-pending', pick(m.name), t('dashboard.pendingHint'), chart, table);
}

function trendCard() {
  const tiles = state.data.tiles.filter((x) => x.trend.length >= 2);
  if (!tiles.length) return h('section', { class: 'db-card', 'aria-labelledby': 'db-trend-title' }, h('h2', { class: 'db-card__title', id: 'db-trend-title' }, t('dashboard.trendTitle')), h('p', { class: 'db-hint' }, t('dashboard.trendEmpty')));
  if (!tiles.some((x) => x.metric === state.trendKey)) state.trendKey = tiles[0].metric;
  const pickBox = h('select', { class: 'field__input', id: 'db-trend-metric' }, ...tiles.map((x) => h('option', { value: x.metric, selected: x.metric === state.trendKey }, pick(metricOf(x.metric).name))));
  const body = h('div', { class: 'db-trend__body' });
  const draw = () => {
    const tile = tiles.find((x) => x.metric === state.trendKey);
    const m = metricOf(tile.metric);
    const points = tile.trend.map((p) => ({ day: p.day, value: p.value, text: formatValue(p.value, m.unit) }));
    const chart = lineChart({ points, label: t('dashboard.trendOf', { name: pick(m.name) }), format: (v) => formatValue(v, m.unit), dayText });
    const table = dataTable({ caption: t('dashboard.trendOf', { name: pick(m.name) }), columns: [{ label: t('dashboard.day') }, { label: t('dashboard.value'), numeric: true }], rows: points.map((p) => [dayText(p.day), p.text]) });
    body.replaceChildren(chart, tableToggle(t('dashboard.showTable'), table));
  };
  pickBox.addEventListener('change', () => {
    state.trendKey = pickBox.value;
    draw();
  });
  draw();
  return h('section', { class: 'db-card db-card--wide', 'aria-labelledby': 'db-trend-title' },
    h('h2', { class: 'db-card__title', id: 'db-trend-title' }, t('dashboard.trendTitle')),
    h('p', { class: 'db-hint' }, t('dashboard.trendHint')),
    h('div', { class: 'field db-trend__pick' }, h('label', { class: 'field__label', for: 'db-trend-metric' }, t('dashboard.trendMetric')), pickBox),
    body);
}

async function renderCharts() {
  const box = $('#db-charts');
  box.classList.add('db-charts--busy');
  const parts = [];
  for (const make of [gradesCard, retentionCard, pendingCard]) {
    try {
      const el = await make();
      if (el) parts.push(el);
    } catch (err) {
      say(errorText(err), tryLoad);
    }
  }
  parts.push(trendCard());
  box.replaceChildren(...parts);
  box.classList.remove('db-charts--busy');
}

function fillExplore() {
  const metrics = state.data.metrics;
  const sel = $('#db-x-metric');
  const keep = sel.value;
  sel.replaceChildren(...metrics.map((m) => h('option', { value: m.key, selected: m.key === keep }, pick(m.name))));
  $('#db-explore').hidden = !metrics.length;
  fillDims();
}

function fillDims() {
  const m = metricOf($('#db-x-metric').value);
  if (!m) return;
  const first = $('#db-x-by');
  const second = $('#db-x-by2');
  first.replaceChildren(...m.dims.map((d) => h('option', { value: d }, dimName(d))));
  second.replaceChildren(h('option', { value: '' }, t('dashboard.noSecond')), ...m.dims.map((d) => h('option', { value: d }, dimName(d))));
}

function byOfExplore() {
  const a = $('#db-x-by').value;
  const b = $('#db-x-by2').value;
  return [a, b].filter((x, i, all) => x && all.indexOf(x) === i).join(',');
}

async function explore(event) {
  event.preventDefault();
  const m = metricOf($('#db-x-metric').value);
  if (!m) return;
  const by = byOfExplore();
  const button = $('#db-x-show');
  button.setAttribute('aria-busy', 'true');
  try {
    const out = await detail(m.key, by);
    const dims = [...new Set([...out.by, ...m.fixed])];
    const percent = m.unit === 'percent';
    const columns = [...dims.map((d) => ({ label: dimName(d) })), { label: t('dashboard.value'), numeric: true }, ...(percent ? [{ label: t('dashboard.cohortSize'), numeric: true }] : [])];
    const rows = out.rows.map((r) => [...dims.map((d) => valueLabel(d, r[d], out.names)), formatValue(r.value, m.unit, r.measure || ''), ...(percent ? [r.of === null ? '—' : formatNumber(r.of)] : [])]);
    const result = $('#db-x-result');
    result.replaceChildren(...[
      out.suppressed ? h('p', { class: 'db-hint' }, t('dashboard.someHidden', { k: out.minCell })) : null,
      rows.length ? dataTable({ caption: `${pick(m.name)} · ${dims.map(dimName).join(' · ')}`, columns, rows }) : h('p', { class: 'db-hint' }, t('dashboard.empty')),
      h('a', { class: 'btn btn--outline btn--sm', href: `/api/dashboard/metrics/${enc(m.key)}.csv?unitId=${enc(state.unitId)}${state.termId ? `&termId=${enc(state.termId)}` : ''}&by=${enc(by)}`, download: '' }, t('dashboard.downloadCsv')),
    ].filter(Boolean));
  } catch (err) {
    say(errorText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function load() {
  const qs = [state.unitId ? `unitId=${enc(state.unitId)}` : '', state.termId ? `termId=${enc(state.termId)}` : ''].filter(Boolean).join('&');
  const data = await api(`/dashboard${qs ? `?${qs}` : ''}`);
  state.data = data;
  state.unitId = data.unit.id;
  state.termId = data.term || '';
  fillPickers();
  $('#db-k').textContent = t('dashboard.smallCells', { k: data.minCell, max: data.minCell - 1 });
  renderTiles();
  fillExplore();
  $('#db-x-result').replaceChildren();
  setUrl();
  $('#db-main').hidden = false;
  await renderCharts();
}

async function tryLoad() {
  say('');
  try {
    if (state.view) await load();
    if (state.settings && $('#db-settings').hidden) await loadSettings();
  } catch (err) {
    if (err.status === undefined) throw err;
    const badAddress = !state.data && (state.unitId || state.termId) && err.status >= 400 && err.status < 429;
    if (badAddress) {
      state.unitId = '';
      state.termId = '';
      await tryLoad();
      return;
    }
    $('#db-main').hidden = !state.data;
    say(errorText(err), tryLoad);
  }
}

async function loadSettings() {
  const { settings } = await api('/dashboard/settings');
  $('#db-settings').hidden = false;
  $('#db-s-min').value = String(settings.minCell);
  const afters = $('#db-s-after');
  afters.replaceChildren(...[1, 2, 3, 4, 5, 6].map((n) => h('label', { class: 'db-check' },
    h('input', { type: 'checkbox', value: String(n), checked: settings.retentionAfter.includes(n) }), t('dashboard.afterYears', { n }))));
}

async function saveSettings(event) {
  event.preventDefault();
  const button = $('#db-s-save');
  button.setAttribute('aria-busy', 'true');
  try {
    const retentionAfter = [...$('#db-s-after').querySelectorAll('input:checked')].map((i) => Number(i.value));
    await withProof((proof) => api('/dashboard/settings', { method: 'POST', body: { minCell: Number($('#db-s-min').value), retentionAfter, ...proof } }));
    toast(t('dashboard.settingsSaved'));
    if (state.view) await tryLoad();
  } catch (err) {
    say(errorText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function openTablesForPrint() {
  for (const d of document.querySelectorAll('.dv-details')) {
    if (!d.open) {
      d.open = true;
      d.dataset.printOpened = '1';
    }
  }
}

function closePrintTables() {
  for (const d of document.querySelectorAll('.dv-details[data-print-opened]')) {
    d.open = false;
    delete d.dataset.printOpened;
  }
}

start(async () => {
  const { me } = await boot({ page: 'dashboard', titleKey: 'dashboard.pageTitle' });
  const dash = (me && me.dashboard) || {};
  state.view = Boolean(dash.view);
  state.settings = Boolean(dash.settings) && document.documentElement.dataset.siteMode !== 'demo';
  const params = new URLSearchParams(location.search);
  state.unitId = params.get('unitId') || '';
  state.termId = params.get('termId') || '';
  $('#db-settings-form').addEventListener('submit', saveSettings);
  if (!state.view) {
    $('#db-settings .fold').open = true;
    $('#db-main').hidden = true;
    if (!state.settings && document.documentElement.dataset.siteMode === 'demo') lockedNote($('#db-message'));
    else await tryLoad();
    return;
  }
  $('#db-unit').addEventListener('change', (event) => {
    state.unitId = event.target.value;
    tryLoad();
  });
  $('#db-term').addEventListener('change', (event) => {
    state.termId = event.target.value;
    tryLoad();
  });
  $('#db-print').addEventListener('click', () => window.print());
  $('#db-x-metric').addEventListener('change', fillDims);
  $('#db-explore-form').addEventListener('submit', explore);
  window.addEventListener('beforeprint', openTablesForPrint);
  window.addEventListener('afterprint', closePrintTables);
  await tryLoad();
});
