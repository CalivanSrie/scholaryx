import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { P, enc, fail, btn, when, statusBadge, priorityBadge, dueCell, nameOf } from './issues-common.js';
import { detailView } from './issues-detail.js';
import { settingsView } from './issues-office-settings.js';

const PAGE = 50;
const STATUSES = ['new', 'assigned', 'in_progress', 'waiting', 'resolved', 'closed', 'rejected'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const FILTERS = ['unitId', 'status', 'category', 'priority', 'assignee', 'overdue', 'q', 'from', 'to'];

const inScope = (scope) => (u) => !Array.isArray(scope) || scope.includes(u.id);

const select = (values, current, label, extra = []) => h('select', {}, h('option', { value: '' }, t('issues.any')), ...extra.map(([v, text]) => h('option', { value: v, selected: v === current }, text)),
  ...values.map((v) => h('option', { value: v, selected: v === current }, label(v))));

async function queue(box, state, ctx) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(state.offset) });
  for (const k of FILTERS) if (state.filter[k]) qs.set(k, state.filter[k]);
  const data = await api(`/issues/office?${qs}`);
  const f = state.filter;
  const unit = h('select', {}, h('option', { value: '' }, t('issues.anyUnit')), ...ctx.queueUnits.map((u) => h('option', { value: u.id, selected: u.id === f.unitId }, nameOf(u.name))));
  const status = select(['open', 'done', ...STATUSES], f.status, (v) => (v === 'open' || v === 'done' ? t(`issues.filter.${v}`) : t(`issues.status.${v}`)));
  const category = select(ctx.categories.map((c) => c.key), f.category, (k) => nameOf((ctx.categories.find((c) => c.key === k) || {}).name) || k);
  const priority = select(PRIORITIES, f.priority, (p) => t(`issues.priority.${p}`));
  const assignee = select([], f.assignee, () => '', [['me', t('issues.assigneeMe')], ['none', t('issues.assigneeNone')]]);
  const overdue = h('input', { type: 'checkbox', checked: f.overdue === '1' });
  const q = h('input', { type: 'search', value: f.q || '', maxlength: '60' });
  const from = h('input', { type: 'date', value: f.from || '' });
  const to = h('input', { type: 'date', value: f.to || '' });
  const filters = h('form', { class: 'iss-filters' }, field(t('issues.col.unit'), unit), field(t('issues.col.status'), status), field(t('issues.col.category'), category), field(t('issues.col.priority'), priority),
    field(t('issues.col.assignee'), assignee), field(t('issues.search'), q), field(t('issues.from'), from), field(t('issues.to'), to),
    h('label', { class: 'iss-check' }, overdue, ' ', t('issues.onlyOverdue')), h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('issues.apply'))));
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    const next = { unitId: unit.value, status: status.value, category: category.value, priority: priority.value, assignee: assignee.value, overdue: overdue.checked ? '1' : '', q: q.value.trim(), from: from.value, to: to.value };
    queue(box, { filter: next, offset: 0 }, ctx).catch(fail);
  });
  const rows = data.items.map((i) => [
    h('a', { href: `/issues-office?id=${enc(i.id)}` }, i.ref), i.title, i.place || '-', priorityBadge(i.priority), statusBadge(i.status), i.assignee ? i.assignee.name : t('issues.unassigned'), dueCell(i), when(i.createdAt),
  ]);
  const c = data.counts;
  box.replaceChildren(
    h('p', { class: 'iss-counts' }, icon('clipboard'), t('issues.counts', { open: String(c.open), fresh: String(c.new), unassigned: String(c.unassigned), overdue: String(c.overdue) })),
    filters,
    rows.length ? table(P, [t('issues.col.ref'), t('issues.col.title'), t('issues.col.place'), t('issues.col.priority'), t('issues.col.status'), t('issues.col.assignee'), t('issues.col.due'), t('issues.col.created')], rows)
      : h('p', { class: 'empty' }, t('issues.noneHere')),
    h('p', { class: 'iss-hint' }, t('issues.total', { n: String(data.total) })),
    h('div', { class: 'iss-actions' },
      state.offset > 0 ? btn(t('issues.prev'), () => queue(box, { ...state, offset: Math.max(0, state.offset - PAGE) }, ctx)) : '',
      state.offset + PAGE < data.total ? btn(t('issues.next'), () => queue(box, { ...state, offset: state.offset + PAGE }, ctx)) : ''),
  );
}

async function reportView(box, ctx) {
  const unit = h('select', {}, h('option', { value: '' }, t('issues.anyUnit')), ...ctx.reportUnits.map((u) => h('option', { value: u.id }, nameOf(u.name))));
  const from = h('input', { type: 'date' });
  const to = h('input', { type: 'date' });
  const out = h('div', { class: 'iss-out' });
  const unitName = (id) => nameOf((ctx.units.find((u) => u.id === id) || {}).name) || id;
  const catName = (k) => nameOf((ctx.categories.find((c) => c.key === k) || {}).name) || k;
  async function run() {
    const qs = new URLSearchParams();
    if (unit.value) qs.set('unitId', unit.value);
    if (from.value) qs.set('from', from.value);
    if (to.value) qs.set('to', to.value);
    const data = await api(`/issues/office/report?${qs}`);
    const rows = data.rows.map((r) => [unitName(r.unitId), catName(r.category), String(r.total), String(r.total - (r.byStatus.resolved || 0) - (r.byStatus.closed || 0) - (r.byStatus.rejected || 0)),
      String(r.overdue), r.meanRating === null ? '-' : String(r.meanRating), r.meanHours === null ? '-' : String(r.meanHours)]);
    out.replaceChildren(rows.length ? table(P, [t('issues.col.unit'), t('issues.col.category'), t('issues.report.total'), t('issues.report.open'), t('issues.report.overdue'), t('issues.report.meanRating'),
      t('issues.report.meanHours')], rows) : h('p', { class: 'empty' }, t('issues.noneHere')));
  }
  const form = h('form', { class: 'iss-filters' }, field(t('issues.col.unit'), unit), field(t('issues.from'), from), field(t('issues.to'), to),
    h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('issues.apply'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run().catch(fail);
  });
  box.replaceChildren(h('p', { class: 'iss-hint' }, t('issues.report.hint')), form, out);
  await run();
}

start(async () => {
  const { me } = await boot({ page: 'issues-office', titleKey: 'issues.officeTitle' });
  const s = (me && me.issues) || {};
  const params = new URLSearchParams(location.search);
  const id = params.get('id') || '';
  const filter = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) || '']));
  if (id && !location.hash) history.replaceState(null, '', `/issues-office?id=${enc(id)}#queue`);
  const options = await api('/issues/options');
  const all = options.units || [];
  const ctx = { units: all, queueUnits: all.filter(inScope(options.scope)), reportUnits: all.filter(inScope(options.manageScope)), categories: options.categories || [], options };
  const show = setUpTabs(P, 'issues-office', [s.handling || s.office ? 'queue' : '', s.office ? 'report' : '', s.root ? 'settings' : ''], {
    queue: (box) => {
      const open = new URLSearchParams(location.search).get('id') || '';
      return open ? detailView(box, open, { back: '/issues-office#queue', options, me: me && me.user }) : queue(box, { filter, offset: 0 }, ctx);
    },
    report: (box) => reportView(box, ctx),
    settings: (box) => settingsView(box, ctx),
  });
  await show();
  if (!(s.handling || s.office)) say(P, t('issues.noOffice'));
  window.addEventListener('hashchange', show);
});
