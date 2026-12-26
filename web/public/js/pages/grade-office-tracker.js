import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { confirmBox } from '../components/confirm.js';
import { selectAllBox } from '../components/select-all.js';
import { cardTable } from '../components/table-cards.js';
import { gradeError, statusChip, releaseBadge, sectionTitle, dateOrDash, filterBar, queryOf, moreButton, busy } from './grade-staff-common.js';

const PAGE = 50;
const STATUSES = ['open', 'submitted', 'approved', 'published'];

export function setUpTracker(root, { scope, canRemind }) {
  const state = { items: [], total: 0, status: '', counts: {}, selected: new Set() };
  const filters = filterBar(scope, { onChange: () => load() });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': t('gradestaff.tracker.statusFilter') });
  const list = h('div', { class: 'table-scroll gs-scroll' });
  const remind = canRemind ? h('button', { type: 'button', class: 'btn btn--primary' }, icon('bell'), h('span', {}, t('gradestaff.tracker.remind'))) : null;
  const head = h('div', { class: 'go-bar' }, filters.el, remind);
  root.replaceChildren(head, chips, list);

  function drawChips() {
    const total = Object.values(state.counts).reduce((n, v) => n + (Number(v) || 0), 0);
    const make = (status, label) => {
      const el = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.status === status) }, label);
      el.addEventListener('click', () => {
        state.status = status;
        load();
      });
      return el;
    };
    chips.replaceChildren(make('', t('gradestaff.tracker.all', { count: total })), ...STATUSES.map((s) => make(s, `${t(`gradestaff.status.${s}`)} (${Number(state.counts[s]) || 0})`)));
  }

  function row(x, boxes) {
    const pickBox = canRemind ? h('input', { type: 'checkbox', checked: state.selected.has(x.sectionId), 'aria-label': t('gradestaff.tracker.pick', { title: sectionTitle(x) }) }) : null;
    if (pickBox) {
      boxes.push(pickBox);
      pickBox.addEventListener('change', () => {
        if (pickBox.checked) state.selected.add(x.sectionId);
        else state.selected.delete(x.sectionId);
        paintRemind();
      });
    }
    return h('tr', { class: x.overdue ? 'go-late' : null },
      canRemind ? h('td', {}, pickBox) : null,
      h('th', { scope: 'row' }, sectionTitle(x), h('small', {}, ` ${t('gradestaff.sections.section', { no: x.section })}`)),
      h('td', {}, (x.teachers || []).map((p) => (typeof p === 'string' ? p : p.name)).join(', ')),
      h('td', {}, statusChip(x.status), releaseBadge(x), x.overdue ? h('span', { class: 'case-badge case-badge--warn' }, t('workflow.overdue')) : null),
      h('td', { class: 'gs-cell-num' }, String(x.students == null ? '' : x.students)),
      h('td', {}, dateOrDash(x.due)),
      h('td', {}, x.remindedAt ? formatDateTime(x.remindedAt) : '—'));
  }

  function paintRemind() {
    if (remind) {
      remind.disabled = !state.selected.size;
      remind.lastChild.textContent = t('gradestaff.tracker.remindCount', { count: state.selected.size });
    }
  }

  function draw() {
    if (!state.items.length) {
      list.replaceChildren(h('ul', { class: 'staff-list' }, emptyState(t('gradestaff.tracker.empty'))));
      return;
    }
    const boxes = [];
    const body = h('tbody', {}, state.items.map((x) => row(x, boxes)));
    list.replaceChildren(cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
      h('thead', {}, h('tr', {},
        canRemind ? h('th', { scope: 'col' }, selectAllBox(() => boxes)) : null,
        h('th', { scope: 'col' }, t('gradestaff.tracker.course')),
        h('th', { scope: 'col' }, t('gradestaff.tracker.teachers')),
        h('th', { scope: 'col' }, t('gradestaff.tracker.status')),
        h('th', { scope: 'col' }, t('gradestaff.tracker.students')),
        h('th', { scope: 'col' }, t('gradestaff.tracker.due')),
        h('th', { scope: 'col' }, t('gradestaff.tracker.reminded')))),
      body)));
    if (state.items.length < state.total) list.append(moreButton(() => load(true)));
    paintRemind();
  }

  async function load(more = false) {
    if (!more) {
      state.items = [];
      list.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(3)));
    }
    const f = filters.values();
    try {
      const out = await api(`/grades/tracker${queryOf({ termId: f.termId, unitId: f.unitId, status: state.status, limit: PAGE, offset: state.items.length })}`);
      state.items = [...state.items, ...out.items];
      state.total = out.total;
      state.counts = out.counts || {};
      state.selected = new Set([...state.selected].filter((id) => state.items.some((x) => x.sectionId === id)));
    } catch (err) {
      list.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => load(), err)));
      return;
    }
    drawChips();
    draw();
  }

  if (remind) {
    remind.addEventListener('click', async () => {
      const sectionIds = [...state.selected].slice(0, 100);
      if (!sectionIds.length || !(await confirmBox(t('gradestaff.tracker.remindConfirm', { count: sectionIds.length }), { confirmLabel: t('gradestaff.tracker.remind') }))) return;
      busy(remind, true);
      try {
        const out = await api('/grades/tracker/remind', { method: 'POST', body: { sectionIds } });
        toast(t('gradestaff.tracker.reminded2', { sent: out.sent, skipped: out.skipped }));
        state.selected.clear();
        await load();
      } catch (err) {
        toast(gradeError(err), { tone: 'error' });
      } finally {
        busy(remind, false);
      }
    });
  }

  return { load };
}
