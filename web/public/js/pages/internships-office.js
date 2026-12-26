import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { setUpTabs } from './office-tabs.js';
import { enc, PAGE, inError, say as sayIn, field, pager, span, badge, resultBadge } from './internships-common.js';
import { staffDetail, supervisingView } from './internships-supervise.js';
import { companiesView, placementsView, reportView, settingsView } from './internships-office-setup.js';

const P = 'ino';
const STATUSES = ['pending', 'returned', 'approved', 'done', 'rejected', 'withdrawn', 'cancelled'];
const say = (text) => sayIn(`${P}-message`, text);

let termsLoad = null;
const loadTerms = () => {
  termsLoad = termsLoad || api('/academics/terms', { background: true }).then((data) => ({ terms: [...data.terms].reverse(), failed: false })).catch(() => {
    termsLoad = null;
    return { terms: [], failed: true };
  });
  return termsLoad;
};

function termPicker(terms, current) {
  if (!terms.length) return h('input', { type: 'text', maxlength: '40', value: current, placeholder: '2569-1' });
  const known = terms.some((x) => x.id === current) || !current ? terms : [{ id: current }, ...terms];
  return h('select', {}, h('option', { value: '' }, t('common.all')), ...known.map((x) => h('option', { value: x.id, selected: x.id === current }, (x.name && pick(x.name)) || x.id)));
}

async function officeView(box, f = null) {
  const params = new URLSearchParams(location.search);
  const cur = f || { offset: 0, status: '', result: '', termId: '', q: '', noSupervisor: params.get('noSupervisor') === 'true', caseId: params.get('case') || '', id: params.get('id') || '' };
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(cur.offset) });
  for (const k of ['status', 'result', 'termId', 'q']) if (cur[k]) qs.set(k, cur[k]);
  if (cur.noSupervisor) qs.set('noSupervisor', 'true');
  if (cur.caseId) qs.set('case', cur.caseId);
  const [data, { terms, failed }] = await Promise.all([api(`/internships/office?${qs}`), loadTerms()]);
  const status = h('select', {}, h('option', { value: '' }, t('internships.allStatuses')), ...STATUSES.map((s) => h('option', { value: s, selected: s === cur.status }, t(`internships.status.${s}`))));
  const result = h('select', {}, h('option', { value: '' }, t('internships.anyResult')), ...['pass', 'fail', 'none'].map((r) => h('option', { value: r, selected: r === cur.result }, t(`internships.result.${r}`))));
  const term = termPicker(terms, cur.termId);
  const q = h('input', { type: 'search', maxlength: '60', value: cur.q });
  const none = h('input', { type: 'checkbox', checked: cur.noSupervisor });
  const bar = h('form', { class: 'in-bar', role: 'search' }, field(t('internships.statusLabel'), status), field(t('internships.resultLabel'), result), field(t('internships.term'), term),
    field(t('internships.search'), q), h('label', { class: 'in-check' }, none, h('span', {}, t('internships.noSupervisorOnly'))), h('button', { type: 'submit', class: 'btn btn--outline' }, t('internships.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    officeView(box, { offset: 0, status: status.value, result: result.value, termId: term.value.trim(), q: q.value.trim(), noSupervisor: none.checked, caseId: '', id: '' }).catch((err) => say(inError(err)));
  });
  const detail = h('section', { class: 'in-panel', hidden: true });
  const open = (id) => {
    detail.hidden = false;
    staffDetail(detail, `/internships/office/${enc(id)}`, { mode: 'office', say }).catch((err) => say(inError(err)));
  };
  const counts = (data.counts || []).reduce((m, c) => ({ ...m, [c.status]: (m[c.status] || 0) + c.count }), {});
  const summary = STATUSES.filter((s) => counts[s]).map((s) => `${t(`internships.status.${s}`)}: ${counts[s]}`).join(' · ');
  const rows = data.items.map((i) => {
    const b = h('button', { type: 'button', class: 'in-result' }, h('span', { class: 'in-result__name' }, `${i.student.name} (${i.student.studentId})`),
      h('span', { class: 'in-hint' }, `${i.company ? pick(i.company.name) : '-'} · ${i.termId} · ${span(i.fromDate, i.toDate)}`),
      h('span', { class: 'in-hint' }, i.supervisor ? `${t('internships.supervisor')}: ${i.supervisor.name}` : t('internships.noSupervisor')),
      h('span', { class: 'in-badges' }, badge(i.status), i.result ? resultBadge(i.result) : null));
    b.addEventListener('click', () => open(i.id));
    return h('li', {}, b);
  });
  box.replaceChildren(
    cur.caseId ? h('p', { class: 'in-note' }, t('internships.caseView')) : '',
    summary ? h('p', { class: 'in-hint' }, summary) : '',
    failed ? h('p', { class: 'in-warn', role: 'status' }, t('internships.termsNotLoaded')) : '',
    bar,
    rows.length ? h('ul', { class: 'in-list' }, ...rows) : h('p', { class: 'empty' }, t('internships.noneFound')),
    pager(cur.offset, data.total, (offset) => officeView(box, { ...cur, offset, caseId: '', id: '' }).catch((err) => say(inError(err)))),
    detail,
  );
  const pickId = cur.id && /^int_[0-9a-f-]{36}$/.test(cur.id) ? cur.id : cur.caseId && data.items.length === 1 ? data.items[0].id : '';
  if (pickId) open(pickId);
}

start(async () => {
  const { me } = await boot({ page: 'internships-office', titleKey: 'internships.officeTitle' });
  const s = (me && me.internships) || {};
  const office = Boolean(s.office);
  if (!location.hash && office && new URLSearchParams(location.search).has('case')) history.replaceState(null, '', `${location.pathname}${location.search}#office`);
  const show = setUpTabs(P, 'internships-office', [s.supervising ? 'supervising' : '', office ? 'office' : '', office ? 'companies' : '', office ? 'placements' : '', office ? 'report' : '', s.root ? 'settings' : ''], {
    supervising: (box) => supervisingView(box, say),
    office: (box) => officeView(box),
    companies: (box) => companiesView(box, say),
    placements: (box) => placementsView(box, say),
    report: (box) => reportView(box),
    settings: (box) => settingsView(box, say),
  });
  await show();
  window.addEventListener('hashchange', show);
});
