import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { setUpTabs, table, say as sayIn } from './office-tabs.js';
import { enc, acError, dayText, sessionText, sessionCounts, categoryName, statusBadge, pager, field, btn, selectOf, unitName } from './activities-common.js';
import { editorView } from './activities-editor.js';
import { scanView } from './activities-scan.js';
import { claimsView, reportView, settingsView, hoursPanel } from './activities-office-setup.js';

const P = 'aco';
const PAGE = 25;
const STATUSES = ['draft', 'open', 'closed', 'confirmed', 'cancelled'];
const say = (text) => sayIn(P, text);
const state = { rights: {}, filters: { status: '', q: '', offset: 0 } };

function signUpRow(a, p, sheet) {
  const cells = [p.studentId || '-', p.name || '-', statusBadge(p.status, p.status === 'waitlisted' ? t('activities.waitRank', { n: p.rank || 1 }) : p.status === 'attended' ? t('activities.status.attended') : t(`activities.status.${p.status}`)), String(p.checkins)];
  if (state.rights.office) {
    const actions = [];
    if (a.status === 'confirmed') actions.push(btn(t('activities.hours.change'), async () => sheet(p), say));
    actions.push(btn(t('activities.hours.open'), async () => hoursPanel($('#aco-hours-box'), { userId: p.userId, say, offset: 0 }), say));
    cells.push(h('div', { class: 'ac-actions' }, ...actions));
  }
  return cells;
}

function correction(a, p, box, reload) {
  const session = selectOf(a.sessions.map((s) => ({ value: s.id, label: sessionText(s) })), a.sessions[0].id);
  const action = selectOf([{ value: 'add', label: t('activities.hours.add') }, { value: 'remove', label: t('activities.hours.remove') }], 'add');
  const reason = h('input', { type: 'text', maxlength: '200', required: true });
  const error = h('p', { class: 'ac-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'ac-inline-form' },
    h('p', { class: 'ac-hint' }, `${p.studentId} ${p.name}`), field(t('activities.hours.session'), session), field(t('activities.hours.action'), action), field(t('activities.hours.reason'), reason), error,
    h('div', { class: 'ac-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('activities.hours.apply'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      const adding = action.value === 'add';
      await api(`/activities/office/${enc(a.id)}/${adding ? `hours/${enc(p.userId)}` : 'checkin/remove'}`, {
        method: 'POST', body: adding ? { sessionId: session.value, add: true, reason: reason.value } : { sessionId: session.value, userId: p.userId, reason: reason.value },
      });
      toast(t('activities.hours.changed'));
      box.replaceChildren();
      await reload();
    } catch (err) {
      error.textContent = acError(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
  reason.focus();
}

async function signUps(box, a, f, correctBox, reload) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (f.status) qs.set('status', f.status);
  if (f.q) qs.set('q', f.q);
  const data = await api(`/activities/office/${enc(a.id)}/sign-ups?${qs}`);
  const status = selectOf(['', 'signed_up', 'waitlisted', 'cancelled', 'attended'].map((v) => ({ value: v, label: v ? t(`activities.signUps.${v}`) : t('activities.signUps.active') })), f.status);
  const q = h('input', { type: 'search', maxlength: '60', value: f.q });
  const bar = h('form', { class: 'ac-bar' }, field(t('activities.signUps.status'), status), field(t('activities.search'), q), h('button', { type: 'submit', class: 'btn btn--outline' }, t('activities.searchButton')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    signUps(box, a, { status: status.value, q: q.value.trim(), offset: 0 }, correctBox, reload).catch((err) => say(acError(err)));
  });
  const counts = h('p', { class: 'ac-hint' }, t('activities.signUps.counts', { signed: data.counts.signed_up, wait: data.counts.waitlisted, cancelled: data.counts.cancelled }),
    ' ', sessionCounts(a.sessions, data.sessions));
  const heads = [t('activities.col.studentId'), t('activities.col.name'), t('activities.statusLabel'),t('activities.col.checkins')];
  if (state.rights.office) heads.push('');
  box.replaceChildren(h('h3', { class: 'ac-subtitle' }, t('activities.signUps.title')), bar, counts,
    data.items.length ? table('aco', heads, data.items.map((p) => signUpRow(a, p, (person) => correction(a, person, correctBox, reload)))) : h('p', { class: 'ac-hint' }, t('activities.signUps.none')),
    pager('ac', f.offset, PAGE, data.total, (o) => signUps(box, a, { ...f, offset: o }, correctBox, reload).catch((err) => say(acError(err)))));
}

function factsOf(a, data) {
  const rows = [
    [t('activities.ref'), a.ref], [t('activities.category'), categoryName(data.categories, a.category)], [t('activities.sessions'), a.sessions.map(sessionText).join('\n')], [t('activities.place'), a.place || '-'],
    [t('activities.audience'), t(`activities.audience.${a.audience}`)], [t('activities.places'), a.capacity ? t('activities.seats', { taken: a.taken || 0, capacity: a.capacity }) : t('activities.noLimit')],
    [t('activities.signUpWindow'), a.signUpFrom && a.signUpTo ? `${dayText(a.signUpFrom)} – ${dayText(a.signUpTo)}` : '-'], [t('activities.mode'), t(`activities.signUp.${a.signUp}`)],
  ];
  return h('dl', { class: 'ac-facts' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

async function openActivity(id, lists, reloadList) {
  const detail = lists.detail;
  const data = await api(`/activities/${enc(id)}`);
  const a = data.activity;
  const reload = async () => {
    await reloadList();
    await openActivity(id, lists, reloadList);
  };
  const act = (label, path, ask) => btn(label, async () => {
    if (ask && !(await confirmBox(ask, { confirmLabel: label }))) return;
    await api(`/activities/office/${enc(a.id)}/${path}`, { method: 'POST', body: { version: a.version } });
    toast(t('activities.actionDone'));
    await reload();
  }, say, path === 'cancel' ? 'btn--danger' : 'btn--outline');
  const actions = [];
  if (state.rights.office) {
    const ended = Date.now() >= Date.parse(a.lastEndsAt);
    const started = Date.now() >= Date.parse(a.firstStartsAt);
    if (['draft', 'open'].includes(a.status)) {
      const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.editor.edit'));
      edit.addEventListener('click', async () => {
        let full;
        try {
          full = await api('/activities/office?limit=1&q=' + enc(a.ref));
        } catch (err) {
          say(acError(err));
          return;
        }
        editorView(lists.editor, { activity: a, categories: data.categories, units: full.units, campuses: full.campuses, say, close: async (saved) => { lists.editor.replaceChildren(); if (saved) await reload(); } });
        lists.editor.scrollIntoView({ block: 'nearest' });
      });
      actions.push(edit);
    }
    if (a.status === 'draft') actions.push(act(t('activities.publish'), 'publish', t('activities.publishAsk')));
    if (a.status === 'open') actions.push(act(t('activities.closeSignUps'), 'close', t('activities.closeAsk')));
    if ((a.status === 'draft' || (a.status === 'open' && !started))) actions.push(act(t('activities.cancelActivity'), 'cancel', t('activities.cancelActivityAsk')));
    if (['open', 'closed'].includes(a.status) && ended) actions.push(act(t('activities.confirmAttendance'), 'confirm', t('activities.confirmAsk')));
  }
  const correctBox = h('div', { class: 'ac-inline' });
  const listBox = h('div', { class: 'ac-view' });
  detail.replaceChildren(h('h2', { class: 'ac-title', id: 'aco-detail-title', tabindex: '-1' }, pick(a.name) || a.ref), h('p', {}, statusBadge(a.status)), factsOf(a, data), h('div', { class: 'ac-actions' }, ...actions), correctBox, listBox);
  detail.hidden = false;
  if (a.status !== 'draft') await signUps(listBox, a, { status: '', q: '', offset: 0 }, correctBox, reload);
  $('#aco-detail-title').focus({ preventScroll: false });
}

async function activitiesView(box) {
  const f = state.filters;
  const staffOnly = !state.rights.office;
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(f.offset) });
  if (staffOnly) qs.set('staff', '1');
  else if (f.status) qs.set('status', f.status);
  if (f.q) qs.set('q', f.q);
  const data = await api(`/activities/office?${qs}`);
  const lists = { detail: h('section', { class: 'ac-panel', hidden: true, 'aria-labelledby': 'aco-detail-title' }), editor: h('div', { class: 'ac-view' }) };
  const hoursBox = h('section', { class: 'ac-panel', id: 'aco-hours-box' });
  const reload = () => activitiesView(box);
  const status = selectOf(STATUSES.map((v) => ({ value: v, label: t(`activities.status.${v}`) })), f.status, { empty: t('activities.allStatuses') });
  const q = h('input', { type: 'search', maxlength: '60', value: f.q });
  const bar = h('form', { class: 'ac-bar' }, staffOnly ? '' : field(t('activities.statusLabel'), status), field(t('activities.search'), q), h('button', { type: 'submit', class: 'btn btn--outline' }, t('activities.searchButton')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    state.filters = { status: status.value, q: q.value.trim(), offset: 0 };
    activitiesView(box).catch((err) => say(acError(err)));
  });
  const makeNew = h('button', { type: 'button', class: 'btn btn--primary' }, t('activities.editor.new'));
  makeNew.addEventListener('click', () => {
    editorView(lists.editor, { activity: null, categories: data.categories, units: data.units, campuses: data.campuses, say, close: async (saved) => { lists.editor.replaceChildren(); if (saved) await reload(); } });
  });
  const open = (a) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('activities.details'));
    b.addEventListener('click', () => openActivity(a.id, lists, reload).catch((err) => say(acError(err))));
    return b;
  };
  const rows = data.items.map((a) => [
    h('span', {}, `${pick(a.name) || a.ref} (${a.ref})`), unitName(data.units, a.unitId), a.sessions.length ? sessionText(a.sessions[0]) : '-', a.capacity ? `${a.taken}/${a.capacity}` : String(a.taken), statusBadge(a.status), open(a),
  ]);
  box.replaceChildren(
    h('div', { class: 'ac-actions' }, state.rights.office ? makeNew : ''), lists.editor, bar,
    data.items.length ? table('aco', [t('activities.col.activity'), t('activities.editor.unit'), t('activities.col.next'), t('activities.places'), t('activities.statusLabel'), ''], rows) : h('p', { class: 'empty' }, t('activities.none')),
    pager('ac', f.offset, PAGE, data.total, (o) => { state.filters = { ...f, offset: o }; return activitiesView(box).catch((err) => say(acError(err))); }),
    lists.detail, hoursBox);
  const wanted = new URLSearchParams(location.search).get('id');
  if (wanted && !box.dataset.opened) {
    box.dataset.opened = '1';
    await openActivity(wanted, lists, reload).catch((err) => say(acError(err)));
  }
}

start(async () => {
  const { me } = await boot({ page: 'activities-office', titleKey: 'activities.officeTitle' });
  const a = (me && me.activities) || {};
  state.rights = { office: Boolean(a.office), checkin: Boolean(a.checkin || a.office), root: Boolean(a.root) };
  const params = new URLSearchParams(location.search);
  if (STATUSES.includes(params.get('status'))) state.filters.status = params.get('status');
  if (params.get('case') && state.rights.office && !location.hash) history.replaceState(null, '', `/activities-office?${params}#claims`);
  const show = setUpTabs(P, 'activities-office', [
    state.rights.office || state.rights.checkin ? 'activities' : '', state.rights.checkin ? 'scan' : '', state.rights.office ? 'claims' : '', state.rights.office ? 'report' : '', state.rights.root ? 'settings' : '',
  ], {
    activities: (box) => activitiesView(box),
    scan: (box) => scanView(box, { say, office: state.rights.office }),
    claims: (box) => claimsView(box, { say, caseId: params.get('case') || '' }),
    report: (box) => reportView(box, { say }),
    settings: (box) => settingsView(box, { say }),
  });
  await show();
  window.addEventListener('hashchange', show);
});
