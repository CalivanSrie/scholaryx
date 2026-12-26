import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { P, PAGE, advError, flagsOn, whenText, unitText, today, flagCell, pager, modeFields, singleTimeForm, appointmentRows, adviseePanel } from './advisees-student.js';
import { officeView } from './advisees-office.js';

const STATUSES = ['open', 'booked', 'held', 'missed', 'cancelled'];
const DAYS = [1, 2, 3, 4, 5, 6, 0];

async function listView(box, session, state = {}) {
  const query = { q: '', flagged: false, offset: 0, ...state };
  const params = new URLSearchParams({ limit: String(PAGE), offset: String(query.offset) });
  if (query.q) params.set('q', query.q);
  if (query.flagged) params.set('flagged', '1');
  const data = await api(`/advisors/advisees?${params}`);
  const again = (next) => listView(box, session, { ...query, ...next }).catch((err) => say(P, advError(err)));
  const q = h('input', { type: 'search', value: query.q, maxlength: '80', autocomplete: 'off' });
  const flagged = h('input', { type: 'checkbox' });
  flagged.checked = query.flagged;
  const bar = h('form', { class: 'adv-bar', role: 'search' }, field(t('advisors.search'), q),
    h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('advisors.find')),
    flagsOn() ? h('label', { class: 'adv-check' }, flagged, t('advisors.onlyFlagged')) : '');
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    again({ q: q.value.trim(), flagged: flagged.checked, offset: 0 });
  });
  flagged.addEventListener('change', () => again({ q: q.value.trim(), flagged: flagged.checked, offset: 0 }));
  const open = (userId) => adviseePanel(box, userId, () => again({})).catch((err) => say(P, advError(err)));
  const columns = [t('advisors.col.student'), t('advisors.col.unit'), ...(flagsOn() ? [t('advisors.col.flags')] : []), ...(session.notes ? [t('advisors.col.lastNote')] : []), t('advisors.col.next')];
  const rows = data.items.map((s) => {
    const name = h('button', { type: 'button', class: 'adv-link' }, `${s.studentId} ${s.name}`.trim());
    name.addEventListener('click', () => open(s.userId));
    return [name, unitText(s.unit) || '-', ...(flagsOn() ? [flagCell(s.flags)] : []), ...(session.notes ? [s.lastNoteOn ? formatDate(s.lastNoteOn) : '-'] : []), s.next ? whenText(s.next) : '-'];
  });
  box.replaceChildren(bar,
    rows.length ? table(P, columns, rows) : h('p', { class: 'adv-hint' }, t(query.q || query.flagged ? 'advisors.noMatch' : 'advisors.noAdvisees')),
    pager(query.offset, data.total, (to) => again({ offset: to })));
}

function seriesForm(done) {
  const from = h('input', { type: 'date', required: true, min: today(), value: today() });
  const to = h('input', { type: 'date', required: true, min: today(), value: today() });
  const start = h('input', { type: 'time', required: true, step: '300' });
  const minutes = h('input', { type: 'number', min: '10', max: '120', step: '5', inputmode: 'numeric' });
  const count = h('input', { type: 'number', min: '1', max: '100', step: '1', value: '1', inputmode: 'numeric' });
  const days = DAYS.map((d) => {
    const box = h('input', { type: 'checkbox', value: String(d) });
    return { d, box, label: h('label', { class: 'adv-check' }, box, t(`advisors.day.${d}`)) };
  });
  const where = modeFields();
  const out = h('p', { class: 'adv-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'adv-form adv-inline' }, field(t('advisors.seriesFrom'), from), field(t('advisors.seriesTo'), to),
    h('fieldset', { class: 'adv-days' }, h('legend', {}, t('advisors.seriesDays')), ...days.map((x) => x.label)),
    field(t('advisors.start'), start), field(t('advisors.seriesMinutes'), minutes), field(t('advisors.seriesCount'), count), ...where.nodes,
    h('p', { class: 'adv-hint' }, t('advisors.seriesHint')), out,
    h('div', { class: 'adv-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('advisors.addSeries'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    out.hidden = true;
    const series = { from: from.value, to: to.value, days: days.filter((x) => x.box.checked).map((x) => x.d), start: start.value, count: Number(count.value), ...where.value() };
    if (minutes.value) series.minutes = Number(minutes.value);
    try {
      const r = await api('/advisors/appointments', { method: 'POST', body: { series } });
      say(P, t('advisors.seriesAdded', { n: String(r.created) }));
      await done();
    } catch (err) {
      out.textContent = advError(err);
      out.hidden = false;
    }
  });
  return form;
}

async function appointmentsView(box, state = {}) {
  const query = { status: '', from: today(), offset: 0, ...state };
  const params = new URLSearchParams({ limit: String(PAGE), offset: String(query.offset) });
  if (query.status) params.set('status', query.status);
  if (query.from) params.set('from', query.from);
  const data = await api(`/advisors/appointments?${params}`);
  const again = (next = {}) => appointmentsView(box, { ...query, ...next }).catch((err) => say(P, advError(err)));
  const status = h('select', {}, h('option', { value: '' }, t('advisors.allStatuses')), ...STATUSES.map((s) => h('option', { value: s, selected: s === query.status }, t(`advisors.status.${s}`))));
  const from = h('input', { type: 'date', value: query.from });
  status.addEventListener('change', () => again({ status: status.value, offset: 0 }));
  from.addEventListener('change', () => again({ from: from.value, offset: 0 }));
  box.replaceChildren(
    h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.yourTimes')),
      h('div', { class: 'adv-bar' }, field(t('advisors.statusLabel'), status), field(t('advisors.fromDate'), from)),
      data.items.length ? appointmentRows(data.items, () => again()) : h('p', { class: 'adv-hint' }, t('advisors.noTimes')),
      pager(query.offset, data.total, (to) => again({ offset: to }))),
    h('details', { class: 'adv-details' }, h('summary', {}, t('advisors.addOneTime')), singleTimeForm({}, () => again({ offset: 0 }))),
    h('details', { class: 'adv-details' }, h('summary', {}, t('advisors.addSeriesTitle')), seriesForm(() => again({ offset: 0 }))));
}

start(async () => {
  const { me } = await boot({ page: 'advisees', titleKey: 'advisors.pageTitle' });
  const session = (me && me.advisors) || {};
  const flagged = new URLSearchParams(location.search).get('flagged') === '1';
  const show = setUpTabs(P, 'advisees', [session.advising ? 'list' : '', session.times ? 'appointments' : '', session.office ? 'office' : ''], {
    list: (box) => listView(box, session, { flagged: flagged && flagsOn() }),
    appointments: (box) => appointmentsView(box),
    office: (box) => officeView(box, session),
  });
  await show();
  window.addEventListener('hashchange', show);
});
