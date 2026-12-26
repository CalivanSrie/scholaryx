import { boot, start } from '../core/boot.js';
import { api, ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { $, h } from '../core/dom.js';
import { t, pick, hasText, getLang } from '../core/i18n.js';
import { formatDateTime, formatNumber } from '../core/format.js';
import { format as formatMoney, isCurrency } from '../core/money.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { withProof } from '../components/proof-dialog.js';
import { openEditor, closeEditor } from './stats-export-editor.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';
import { unitLabeller } from './unit-label.js';

const enc = encodeURIComponent;
const RUNS = 20;
const MAX_IMPORT = 64 * 1024;
const state = { me: null, data: null, status: '', runsOffset: 0 };

const say = (text) => tell($('#sx-message'), text);

const FIELD_LABELS = {
  code: 'stats.editor.code', name: 'stats.editor.name', agency: 'stats.editor.agency', description: 'stats.editor.desc', rows: 'stats.editor.rows', 'rows.by': 'stats.editor.rows',
  'rows.unitKind': 'stats.editor.unitKind', columns: 'stats.editor.columns', params: 'stats.editor.params', headerLang: 'stats.editor.headerLang', format: 'stats.editor.format', status: 'stats.editor.status', 'template.status': 'stats.editor.status',
};
const COLUMN_LABELS = { key: 'stats.editor.key', header: 'stats.editor.header', metric: 'stats.editor.metric', value: 'stats.editor.value' };
const bare = (key) => t(key).replace(/\s*\([^)]*\)$/, '');

export function fieldLabel(field) {
  if (FIELD_LABELS[field]) return bare(FIELD_LABELS[field]);
  const m = /^columns\.(\d+)(?:\.([a-zA-Z]+))?/.exec(field);
  if (!m) return field;
  const column = `${t('stats.editor.columns')} ${Number(m[1]) + 1}`;
  if (!m[2]) return column;
  return COLUMN_LABELS[m[2]] ? `${column} · ${bare(COLUMN_LABELS[m[2]])}` : column;
}

export function problemText(err) {
  if (err && err.code === 'invalid_fields' && err.data && err.data.fields) {
    const parts = Object.entries(err.data.fields).map(([field, reason]) => `${fieldLabel(field)}: ${hasText(`stats.reason.${reason}`) ? t(`stats.reason.${reason}`) : reason}`);
    return `${t('stats.fixFields')} ${parts.join(' · ')}`;
  }
  if (err && (err.code === 'metric_forbidden' || err.code === 'metric_unavailable') && err.data && err.data.detail) {
    try {
      const cols = JSON.parse(err.data.detail).columns || [];
      return `${errorText(err)} (${cols.join(', ')})`;
    } catch {
      return errorText(err);
    }
  }
  return errorText(err);
}

const unitText = (u) => (u ? unitLabeller((state.data && state.data.units) || [])(u) : '');
const templateOf = (id) => (state.data ? state.data.templates.find((x) => x.id === id) : null);

function valueText(cell, column, minCell, currency) {
  if (cell.suppressed) return t('stats.fewerThan', { k: minCell });
  if (cell.value === null || cell.value === undefined) return t('stats.none');
  if (column.unit === 'percent') return t('stats.percent', { n: new Intl.NumberFormat(getLang(), { maximumFractionDigits: 1 }).format(cell.value) });
  if (column.unit === 'satang') {
    try {
      return formatMoney(cell.value, isCurrency(currency) ? currency : 'THB', getLang());
    } catch {
      return formatNumber(cell.value / 100);
    }
  }
  return formatNumber(cell.value);
}

function fillRunForm() {
  const d = state.data;
  const active = d.templates.filter((x) => x.status === 'active');
  const pickBox = $('#sx-template');
  const keep = pickBox.value;
  pickBox.replaceChildren(...active.map((x) => h('option', { value: x.id, selected: x.id === keep }, `${x.code} · ${pick(x.name)}`)));
  $('#sx-unit').replaceChildren(...d.units.map((u) => h('option', { value: u.id }, unitText(u))));
  $('#sx-term').replaceChildren(...d.terms.list.map((x) => h('option', { value: x.id, selected: x.id === d.terms.current }, pick(x.name) || x.id)));
  $('#sx-k').textContent = t('stats.smallCells', { k: d.minCell });
  $('#sx-run').hidden = !d.export || !active.length || !d.units.length;
  showParams();
}

function showParams() {
  const tpl = templateOf($('#sx-template').value);
  const params = tpl ? tpl.params : [];
  $('#sx-term-field').hidden = !params.includes('term');
  $('#sx-year-field').hidden = !params.includes('year');
  const desc = tpl ? [pick(tpl.description), tpl.agency ? t('stats.forAgency', { agency: tpl.agency }) : ''].filter(Boolean).join(' ') : '';
  $('#sx-desc').textContent = desc;
  $('#sx-desc').hidden = !desc;
  $('#sx-preview').replaceChildren();
}

function runBody() {
  const tpl = templateOf($('#sx-template').value);
  const params = {};
  if (tpl && tpl.params.includes('term') && $('#sx-term').value) params.termId = $('#sx-term').value;
  if (tpl && tpl.params.includes('year') && $('#sx-year').value) params.year = Number($('#sx-year').value);
  return { tpl, body: { unitId: $('#sx-unit').value, params } };
}

function previewTable(p) {
  const labels = p.labelKind === 'admitYear' ? [t('stats.col.admitYear')] : [t('stats.col.code'), t(p.labelKind === 'curriculum' ? 'stats.col.curriculum' : 'stats.col.unit')];
  const head = h('tr', {}, ...labels.map((l) => h('th', { scope: 'col' }, l)), ...p.columns.map((c) => h('th', { scope: 'col' }, pick(c.header) || c.key)));
  const rows = p.rows.map((r) => {
    const name = r.rest ? t('stats.rest') : r.name ? pick(r.name) : '';
    const label = p.labelKind === 'admitYear' ? [h('th', { scope: 'row' }, r.code || t('stats.notRecorded'))] : [h('th', { scope: 'row' }, r.code), h('td', {}, name)];
    return h('tr', {}, ...label, ...r.cells.map((cell, i) => h('td', { class: cell.suppressed ? 'sx-num sx-num--hidden' : 'sx-num' }, valueText(cell, p.columns[i], p.minCell, p.currency))));
  });
  const notes = [t('stats.rowsShown', { shown: p.rows.length, total: p.total })];
  if (p.overLimit) notes.push(t('stats.overLimit', { cells: formatNumber(p.cells), max: formatNumber(p.maxCells) }));
  return [
    h('p', { class: p.overLimit ? 'sx-hint sx-hint--warn' : 'sx-hint' }, notes.join(' ')),
    h('div', { class: 'sx-table-wrap', tabindex: '0', role: 'region', 'aria-label': t('stats.previewCaption') }, cardTable(h('table', { class: 'data-table sx-table' }, h('caption', { class: 'visually-hidden' }, t('stats.previewCaption')), h('thead', {}, head), h('tbody', {}, ...rows)))),
  ];
}

async function preview(event) {
  event.preventDefault();
  const { tpl, body } = runBody();
  if (!tpl) return;
  const button = $('#sx-preview-button');
  button.setAttribute('aria-busy', 'true');
  say('');
  try {
    const p = await api(`/stats/templates/${enc(tpl.id)}/preview`, { method: 'POST', body });
    $('#sx-preview').replaceChildren(...previewTable(p));
  } catch (err) {
    say(problemText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function fileNameOf(res, fallback) {
  const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
  return m ? m[1] : fallback;
}

async function download() {
  const { tpl, body } = runBody();
  if (!tpl) return;
  const button = $('#sx-download');
  button.setAttribute('aria-busy', 'true');
  say('');
  try {
    const res = await fetch(`/api/stats/templates/${enc(tpl.id)}/export`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...appHeaders() }, body: JSON.stringify(body),
    });
    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }
      throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: fileNameOf(res, `${tpl.code}.${tpl.format}`), hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(t('stats.downloaded'));
    loadRuns().catch(() => {});
  } catch (err) {
    say(problemText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function useTemplate(id) {
  $('#sx-template').value = id;
  showParams();
  $('#sx-run').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderList() {
  const d = state.data;
  if (!d.templates.length) {
    $('#sx-list').replaceChildren(h('p', { class: 'sx-hint' }, t('stats.noTemplates')));
    return;
  }
  const head = h('tr', {}, ...['stats.col.name', 'stats.col.rows', 'stats.col.columns', 'stats.col.format', 'stats.col.status', 'stats.col.actions'].map((k) => h('th', { scope: 'col' }, t(k))));
  const rowsLabel = (x) => (x.rows.by === 'unit' ? t(`stats.unitKind.${x.rows.unitKind}`) : t(`stats.rowBy.${x.rows.by}`));
  const rows = d.templates.map((x) => {
    const actions = [];
    if (d.export && x.status === 'active') actions.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => useTemplate(x.id) }, t('stats.use')));
    if (d.manage) actions.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => edit(x.id) }, t('stats.edit')));
    actions.push(h('a', { class: 'btn btn--outline btn--sm', href: `/api/stats/templates/${enc(x.id)}/file`, download: `${x.code}.json` }, t('stats.json')));
    const missing = x.unavailable && x.unavailable.length ? h('span', { class: 'sx-badge' }, t('stats.unavailable')) : null;
    return h('tr', {},
      h('th', { scope: 'row' }, pick(x.name), h('span', { class: 'sx-sub' }, [x.code, x.agency].filter(Boolean).join(' · '))),
      h('td', {}, rowsLabel(x)),
      h('td', { class: 'sx-num' }, formatNumber(x.columns.length)),
      h('td', {}, x.format.toUpperCase()),
      h('td', {}, t(`stats.status.${x.status}`), missing),
      h('td', {}, h('div', { class: 'sx-row-actions' }, ...actions)));
  });
  $('#sx-list').replaceChildren(cardTable(h('table', { class: 'data-table sx-table sx-table--templates' }, h('caption', { class: 'visually-hidden' }, t('stats.templatesTitle')), h('thead', {}, head), h('tbody', {}, ...rows))));
}

async function load() {
  const query = state.data && state.data.manage && state.status ? `?status=${enc(state.status)}&limit=200` : '?limit=200';
  state.data = await api(`/stats/templates${query}`);
  const d = state.data;
  $('#sx-templates').hidden = false;
  $('#sx-manage-tools').hidden = !d.manage;
  $('#sx-import').hidden = !d.manage;
  fillRunForm();
  renderList();
}

async function edit(id) {
  say('');
  try {
    const out = id ? await api(`/stats/templates/${enc(id)}`) : { template: null };
    openEditor($('#sx-editor'), {
      data: state.data, template: out.template, say: (err) => say(err ? problemText(err) : ''),
      onDone: async (saved) => {
        closeEditor($('#sx-editor'));
        if (saved) {
          toast(t('stats.saved'));
          await load();
        }
      },
    });
  } catch (err) {
    say(problemText(err));
  }
}

async function importFile(event) {
  event.preventDefault();
  const file = $('#sx-import-file').files[0];
  if (!file) return;
  say('');
  if (file.size > MAX_IMPORT) {
    say(t('error.code.template_too_large'));
    return;
  }
  const button = $('#sx-import-button');
  button.setAttribute('aria-busy', 'true');
  try {
    const text = await file.text();
    await withProof((proof) => api('/stats/templates/import', { method: 'POST', body: { file: text, ...proof } }));
    $('#sx-import-form').reset();
    toast(t('stats.imported'));
    await load();
  } catch (err) {
    say(problemText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function paramsText(p) {
  const parts = [];
  if (p && p.termId) parts.push(t('stats.runTerm', { term: p.termId }));
  if (p && p.year) parts.push(t('stats.runYear', { year: p.year }));
  return parts.join(' · ') || t('stats.none');
}

async function loadRuns() {
  if (!state.data || !state.data.export) return;
  const out = await api(`/stats/runs?limit=${RUNS}&offset=${state.runsOffset}`);
  $('#sx-runs').hidden = false;
  if (!out.runs.length) {
    $('#sx-runs-list').replaceChildren(h('p', { class: 'sx-hint' }, t('stats.noRuns')));
    $('#sx-runs-pager').replaceChildren();
    return;
  }
  const head = h('tr', {}, ...['stats.col.when', 'stats.col.code', 'stats.col.unit', 'stats.col.params', 'stats.col.rowCount', 'stats.col.cells', 'stats.col.by'].map((k) => h('th', { scope: 'col' }, t(k))));
  const rows = out.runs.map((r) => h('tr', {},
    h('td', {}, formatDateTime(r.at)),
    h('th', { scope: 'row' }, r.code || '—'),
    h('td', {}, unitText(r.unit)),
    h('td', {}, paramsText(r.params)),
    h('td', { class: 'sx-num' }, formatNumber(r.rows)),
    h('td', { class: 'sx-num' }, formatNumber(r.cells)),
    h('td', {}, r.mine ? t('stats.byYou') : t('stats.byOther'))));
  $('#sx-runs-list').replaceChildren(cardTable(h('table', { class: 'data-table sx-table' }, h('caption', { class: 'visually-hidden' }, t('stats.runsTitle')), h('thead', {}, head), h('tbody', {}, ...rows))));
  $('#sx-runs-pager').replaceChildren(pagerBar({ offset: state.runsOffset, size: RUNS, total: out.total, shown: out.runs.length, keys: { prev: 'stats.previous', next: 'stats.next', of: 'stats.pageOf' },
    go: (to) => { state.runsOffset = to; return loadRuns().catch((err) => say(problemText(err))); } }));
}

start(async () => {
  const { me } = await boot({ page: 'stats-export', titleKey: 'stats.pageTitle' });
  state.me = me || {};
  $('#sx-template').addEventListener('change', showParams);
  $('#sx-run-form').addEventListener('submit', preview);
  $('#sx-download').addEventListener('click', download);
  $('#sx-new').addEventListener('click', () => edit(''));
  $('#sx-status').addEventListener('change', (event) => {
    state.status = event.target.value;
    load().catch((err) => say(problemText(err)));
  });
  $('#sx-import-form').addEventListener('submit', importFile);
  await load();
  await loadRuns();
});
