import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, getLang, hasText } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { confirmBox } from '../components/confirm.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';
import { statusText, outcomeText } from './admissions-office-review.js';

export const tab = 'enrol';
const PAGE = 100;
const CSS = '/css/pages/admissions-enrol.css';
const ROUND_ID = /^ar_[0-9a-f-]{36}$/;
const state = { roundId: '', status: 'confirmed', offset: 0, chosen: new Set() };

export function ready(me) {
  const s = me && me.admissionsEnrol;
  return Boolean(s && (s.enrol || s.view || s.manage));
}

function styles() {
  if (document.querySelector(`link[href="${CSS}"]`)) return;
  document.head.append(h('link', { rel: 'stylesheet', href: CSS }));
}

function newKey() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function field(label, input) {
  const id = `ae-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  if (input.type !== 'checkbox') input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input);
}

function table(columns, rows, caption) {
  return h('div', { class: 'table-scroll ae-scroll', tabindex: '0' },
    cardTable(h('table', { class: 'data-table ae-table' },
      caption ? h('caption', { class: 'ae-caption' }, caption) : '',
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell) => h('td', {}, cell === null || cell === undefined || cell === '' ? '-' : cell))))))));
}

function warn(box, err) {
  const own = err && err.code ? `admissions.enrol.error.${err.code}` : '';
  box.textContent = err && err.code === 'invalid_fields' ? t('admissions.enrol.invalid') : own && hasText(own) ? t(own) : errorText(err);
  box.hidden = false;
}

const roundLabel = (r) => `${r.code} · ${pick(r.name) || r.code} (${t(`admissions.enrol.roundStatus.${r.status}`)})`;
const programmeName = (list, id) => {
  const p = list.find((x) => x.id === id);
  return p && p.name ? pick(p.name) : '-';
};

function exportLinks(round) {
  const lang = getLang() === 'en' ? 'en' : 'th';
  const base = `/api/admissions/rounds/${encodeURIComponent(round.id)}/export.xlsx`;
  const links = [];
  if (round.manage) links.push(h('a', { class: 'btn btn--outline btn--sm', href: `${base}?kind=summary&lang=${lang}`, download: '' }, t('admissions.enrol.exportSummary')));
  if (round.view) links.push(h('a', { class: 'btn btn--outline btn--sm', href: `${base}?kind=applicants&lang=${lang}`, download: '' }, t('admissions.enrol.exportApplicants')));
  if (!links.length) return '';
  return h('div', { class: 'ae-panel' },
    h('h2', { class: 'ae-title' }, t('admissions.enrol.exportsTitle')),
    h('p', { class: 'ae-hint' }, t('admissions.enrol.exportsNote')),
    h('div', { class: 'ae-actions' }, ...links));
}

async function summaryPanel(round) {
  if (!round.manage) return '';
  const data = await api(`/admissions/rounds/${encodeURIComponent(round.id)}/summary`);
  const c = data.counts || {};
  const rows = [
    [t('admissions.enrol.summaryAll'), '', String(c.applications || 0)],
    ...Object.entries(c.byStatus || {}).sort().map(([s, n]) => [t('admissions.enrol.summaryStatus'), statusText(s), String(n)]),
    ...(c.byOutcome || []).map((r) => [programmeName(data.programmes, r.programmeId), outcomeText(r.outcome), String(r.n)]),
    [t('admissions.enrol.summaryFiles'), '', String(c.files || 0)],
  ];
  return h('div', { class: 'ae-panel' },
    h('h2', { class: 'ae-title' }, t('admissions.enrol.summaryTitle')),
    data.kept ? h('p', { class: 'ae-hint' }, t('admissions.enrol.summaryKept')) : '',
    table([t('admissions.enrol.col.what'), t('admissions.enrol.col.value'), t('admissions.enrol.col.count')], rows));
}

function pager(total, go) {
  return pagerBar({ offset: state.offset, size: PAGE, total, go, keys: { prev: 'admissions.enrol.prev', next: 'admissions.enrol.next', of: 'admissions.enrol.pageOf' } });
}

async function enrolPanel(round, redraw) {
  if (!round.enrol) return '';
  const qs = new URLSearchParams({ status: state.status, limit: String(PAGE), offset: String(state.offset) });
  const data = await api(`/admissions/rounds/${encodeURIComponent(round.id)}/enrol?${qs}`);
  const status = h('select', {}, ...['confirmed', 'enrolled'].map((s) => h('option', { value: s, selected: state.status === s }, t(`admissions.enrol.status.${s}`))));
  status.addEventListener('change', () => {
    Object.assign(state, { status: status.value, offset: 0 });
    state.chosen.clear();
    redraw();
  });
  const error = h('p', { class: 'ae-warn', role: 'alert', hidden: true });
  const count = h('span', { class: 'ae-hint', role: 'status' });
  const send = h('button', { type: 'button', class: 'btn btn--primary' }, t('admissions.enrol.send'));
  const open = data.items.filter((a) => a.status === 'confirmed' && !a.waiting);
  const update = () => {
    count.textContent = t('admissions.enrol.chosen', { n: state.chosen.size, max: data.batchMax });
    send.disabled = !state.chosen.size || state.chosen.size > data.batchMax;
  };
  const boxes = new Map();
  const all = h('input', { type: 'checkbox', 'aria-label': t('admissions.enrol.chooseAll') });
  all.addEventListener('change', () => {
    for (const a of open) {
      if (all.checked) state.chosen.add(a.id);
      else state.chosen.delete(a.id);
      boxes.get(a.id).checked = all.checked;
    }
    update();
  });
  const rows = data.items.map((a) => {
    let pickBox = '';
    if (a.status === 'confirmed' && !a.waiting) {
      pickBox = h('input', { type: 'checkbox', checked: state.chosen.has(a.id), 'aria-label': t('admissions.enrol.choose', { number: a.number || '-' }) });
      pickBox.addEventListener('change', () => {
        if (pickBox.checked) state.chosen.add(a.id);
        else state.chosen.delete(a.id);
        update();
      });
      boxes.set(a.id, pickBox);
    }
    const note = a.waiting ? t('admissions.enrol.waiting', { ref: a.waiting }) : a.studentId ? a.studentId : '';
    return [pickBox, h('span', { class: 'ae-ref' }, a.number || '-'), data.names && a.name ? a.name.th || a.name.en || '-' : t('admissions.enrol.nameHidden'),
      programmeName(data.programmes, a.programmeId), t(`admissions.enrol.status.${a.status}`), note];
  });
  send.addEventListener('click', async () => {
    error.hidden = true;
    const ids = [...state.chosen];
    if (!ids.length) return;
    if (!(await confirmBox(t('admissions.enrol.confirm', { n: ids.length, code: round.code }), { confirmLabel: t('admissions.enrol.send') }))) return;
    const idemKey = newKey();
    send.setAttribute('aria-busy', 'true');
    try {
      const made = await withProof((proof) => api(`/admissions/rounds/${encodeURIComponent(round.id)}/enrol`, { method: 'POST', body: { applicationIds: ids, idemKey, ...proof } }));
      state.chosen.clear();
      await redraw(t('admissions.enrol.sent', { n: made.count, ref: made.reference || '' }));
    } catch (err) {
      warn(error, err);
      update();
    } finally {
      send.removeAttribute('aria-busy');
    }
  });
  update();
  return h('div', { class: 'ae-panel' },
    h('h2', { class: 'ae-title' }, t('admissions.enrol.listTitle')),
    h('p', { class: 'ae-hint' }, t('admissions.enrol.listNote')),
    h('div', { class: 'ae-bar' }, field(t('admissions.enrol.statusFilter'), status)),
    data.items.length ? table([open.length && state.status === 'confirmed' ? all : '', t('admissions.enrol.col.number'), t('admissions.enrol.col.name'), t('admissions.enrol.col.programme'),
      t('admissions.enrol.col.status'), t('admissions.enrol.col.note')], rows, t('admissions.enrol.total', { n: data.total }))
      : h('p', { class: 'empty' }, t('admissions.enrol.none')),
    pager(data.total, (to) => {
      state.offset = to;
      redraw();
    }),
    state.status === 'confirmed' ? h('div', { class: 'ae-actions' }, send, count) : '',
    error);
}

export async function render(box, me) {
  styles();
  const data = await api('/admissions/enrol/rounds?limit=200');
  if (!data.items.length) {
    box.replaceChildren(h('p', { class: 'empty' }, t('admissions.enrol.noRounds')));
    return;
  }
  if (!data.items.some((r) => r.id === state.roundId)) state.roundId = data.items[0].id;
  const message = h('p', { class: 'ae-done', role: 'status', hidden: true });
  const body = h('div', { class: 'ae-views' });
  const choose = h('select', {}, ...data.items.map((r) => h('option', { value: r.id, selected: r.id === state.roundId }, roundLabel(r))));
  const redraw = async (note = '') => {
    const round = data.items.find((r) => r.id === state.roundId);
    message.textContent = note;
    message.hidden = !note;
    try {
      body.replaceChildren(...[await enrolPanel(round, redraw), await summaryPanel(round), exportLinks(round)].filter(Boolean));
    } catch (err) {
      body.replaceChildren(h('p', { class: 'ae-warn', role: 'alert' }, errorText(err)));
    }
  };
  choose.addEventListener('change', () => {
    if (!ROUND_ID.test(choose.value)) return;
    Object.assign(state, { roundId: choose.value, offset: 0 });
    state.chosen.clear();
    redraw();
  });
  box.replaceChildren(
    h('p', { class: 'ae-hint' }, me && me.admissionsEnrol && me.admissionsEnrol.enrol ? t('admissions.enrol.intro') : t('admissions.enrol.introExports')),
    h('div', { class: 'ae-bar' }, field(t('admissions.enrol.round'), choose)),
    message, body);
  await redraw();
}
