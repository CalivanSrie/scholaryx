import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { gradeError, studentLabel, sectionTitle, queryOf, moreButton, field, openCaseDialog, openSheetDialog } from './grade-staff-common.js';
import { auditWords } from './grade-audit-words.js';
import { cardTable } from '../components/table-cards.js';

const PAGE = 30;
const KINDS = ['', 'change', 'import', 'appeal'];
const STATES = ['', 'pending', 'applied', 'rejected', 'withdrawn', 'stale'];
const countOf = (x) => (Array.isArray(x.items) ? x.items.length : Number(x.count) || 0);

async function showChange(id, reload) {
  let change;
  try {
    change = (await api(`/grades/changes/${encodeURIComponent(id)}`)).change;
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return;
  }
  const rows = Array.isArray(change.items) ? change.items : [];
  const open = change.caseId ? h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('gradestaff.changes.progress')) : null;
  const dialog = openSheetDialog(t('gradestaff.changes.detailTitle'),
    change.reason ? h('p', { class: 'sheet__intro' }, change.reason) : null,
    h('div', { class: 'table-scroll gs-scroll' }, cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('gradestaff.grid.student')),
        h('th', { scope: 'col' }, t('gradestaff.changes.from')),
        h('th', { scope: 'col' }, t('gradestaff.changes.to')),
        h('th', { scope: 'col' }, t('gradestaff.grid.reason')))),
      h('tbody', {}, rows.slice(0, 200).map((r) => h('tr', {},
        h('th', { scope: 'row' }, r.name || r.studentId || r.userId || ''),
        h('td', {}, r.from == null ? '' : String(r.from)),
        h('td', {}, r.to == null ? (r.letter || '') : String(r.to)),
        h('td', {}, r.reason || ''))))))),
    open ? h('div', { class: 'sheet__actions' }, open) : null);
  if (open) open.addEventListener('click', () => openCaseDialog(change.caseId, { done: () => { dialog.close(); reload(); } }));
}

export function setUpChangesList(root) {
  const state = { kind: '', status: '', items: [], total: 0, short: false };
  const chips = (values, key, label) => h('div', { class: 'chips', role: 'group', 'aria-label': label },
    values.map((v) => {
      const el = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state[key] === v) }, v ? t(`gradestaff.changes.${key === 'kind' ? 'kind' : 'status'}.${v}`) : t('common.all'));
      el.addEventListener('click', () => {
        state[key] = v;
        paintChips();
        load();
      });
      return el;
    }));
  const bar = h('div', { class: 'go-bar' });
  const list = h('ul', { class: 'staff-list' });
  root.replaceChildren(bar, list);

  function paintChips() {
    bar.replaceChildren(chips(KINDS, 'kind', t('gradestaff.changes.filterKind')), chips(STATES, 'status', t('gradestaff.changes.filterStatus')));
  }

  function card(x) {
    const open = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('gradestaff.changes.details'));
    open.addEventListener('click', () => showChange(x.id, () => load()));
    const decide = x.status === 'pending' && x.caseId && x.kind !== 'appeal' ? h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('gradestaff.office.decide')) : null;
    if (decide) decide.addEventListener('click', () => openCaseDialog(x.caseId, { done: () => load() }));
    return h('li', { class: 'job' },
      h('div', { class: 'job__head' },
        h('div', { class: 'job__main' },
          h('p', { class: 'job__title' }, x.courseCode ? sectionTitle(x) : t(`gradestaff.changes.kind.${x.kind}`)),
          h('p', { class: 'job__who' }, [t(`gradestaff.changes.kind.${x.kind}`), t('gradestaff.changes.count', { count: countOf(x) }), x.createdAt ? formatDate(x.createdAt) : ''].filter(Boolean).join(' · ')),
          h('div', { class: 'job__badges' }, h('span', { class: `gs-chip gs-chip--${x.status}` }, t(`gradestaff.changes.status.${x.status}`)))),
        h('div', { class: 'job__actions' }, open, decide)));
  }

  function draw() {
    list.replaceChildren(...(state.items.length ? state.items.map(card) : [emptyState(t('gradestaff.changes.empty.all'))]));
    if (!state.short && state.items.length < state.total) list.append(h('li', {}, moreButton(() => load(true))));
  }

  async function load(more = false) {
    if (!more) {
      state.items = [];
      list.replaceChildren(...skeletons(3));
    }
    try {
      const out = await api(`/grades/changes${queryOf({ kind: state.kind, status: state.status, limit: PAGE, offset: state.items.length })}`);
      state.items = [...state.items, ...out.items];
      state.total = out.total;
      state.short = out.items.length < PAGE;
    } catch (err) {
      list.replaceChildren(errorState(() => load(), err));
      return;
    }
    draw();
  }

  paintChips();
  return { load };
}

export function setUpAudit(root, { allUnits = true } = {}) {
  const section = h('input', { class: 'field__input', id: 'go-aud-section', maxlength: 80, autocomplete: 'off' });
  const student = h('input', { class: 'field__input', id: 'go-aud-student', maxlength: 80, autocomplete: 'off' });
  const apply = h('button', { type: 'button', class: 'btn btn--outline' }, t('gradestaff.audit.apply'));
  const out = h('div', { class: 'table-scroll gs-scroll' });
  const state = { items: [], total: 0 };
  root.replaceChildren(
    h('div', { class: 'go-bar' }, h('div', { class: 'go-filters' }, field('go-aud-section', t('gradestaff.audit.section'), section), field('go-aud-student', t('gradestaff.audit.student'), student)), apply),
    out);

  function draw() {
    if (!state.items.length) {
      out.replaceChildren(h('ul', { class: 'staff-list' }, emptyState(t('gradestaff.audit.empty'))));
      return;
    }
    out.replaceChildren(cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
      h('thead', {}, h('tr', {}, ['when', 'by', 'course', 'student', 'what', 'from', 'to', 'reason'].map((k) => h('th', { scope: 'col' }, t(`gradestaff.audit.col.${k}`))))),
      h('tbody', {}, state.items.map((x) => {
        const w = auditWords(x);
        return h('tr', {},
          h('td', {}, h('time', { datetime: x.at }, formatDateTime(x.at))),
          h('td', {}, w.by),
          h('td', {}, x.courseCode || ''),
          h('td', {}, studentLabel(x.student)),
          h('td', {}, w.what),
          h('td', {}, w.from),
          h('td', {}, w.to),
          h('td', {}, w.reason));
      })))));
    if (state.items.length < state.total) out.append(moreButton(() => load(true)));
  }

  const pickFirst = () => out.replaceChildren(h('ul', { class: 'staff-list' }, emptyState(t('gradestaff.audit.pickFirst'))));

  async function load(more = false) {
    if (!allUnits && !section.value.trim() && !student.value.trim()) {
      pickFirst();
      return;
    }
    if (!more) {
      state.items = [];
      out.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(3)));
    }
    try {
      const data = await api(`/grades/audit${queryOf({ sectionId: section.value.trim(), userId: student.value.trim(), limit: PAGE, offset: state.items.length })}`);
      state.items = [...state.items, ...data.items];
      state.total = data.total;
    } catch (err) {
      if (err && err.code === 'invalid_fields' && err.data && err.data.fields && err.data.fields.sectionId === 'required') pickFirst();
      else out.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => load(), err)));
      return;
    }
    draw();
  }

  apply.addEventListener('click', () => load());
  return { load };
}
