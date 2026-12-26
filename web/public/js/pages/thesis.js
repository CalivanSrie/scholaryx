import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { withProof } from '../components/proof-dialog.js';
import { table, field, input, select, textarea, card, chip, button, errorLine, notice, tabs, caseHref } from './registry-ui.js';
import { showRefusal, refused } from '../core/field-errors.js';
import { nothingHere } from '../components/states.js';

const KINDS = ['thesis', 'independent_study', 'project'];
const GRADUATE = ['master', 'doctoral'];
const EVENT_KINDS = ['proposal', 'progress', 'defence'];
const RESULTS = ['pass', 'pass_with_revisions', 'fail'];
const ROLES = ['chair', 'member', 'external'];
const MIN_TEACHER_TEXT = 2;
const OPEN = ['proposed', 'topic_approved', 'proposal_passed', 'defended', 'submitted'];
const state = { me: {}, tab: 'own' };

start(async () => {
  const { me } = await boot({ page: 'thesis', titleKey: 'thesis.pageTitle' });
  state.me = me.thesis || {};
  state.tab = state.me.own ? 'own' : state.me.supervising ? 'supervising' : 'office';
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId) byCase(caseId);
  else if (!state.me.own && !state.me.supervising && !state.me.office) $('#th-root').replaceChildren(nothingHere());
  else draw();
});

async function byCase(caseId) {
  const box = h('div', { 'aria-live': 'polite' });
  const open = async () => {
    try {
      const { id } = await api(`/thesis/cases/${encodeURIComponent(caseId)}`);
      box.replaceChildren(thesisCard((await api(`/thesis/${encodeURIComponent(id)}`)).thesis, open));
    } catch (err) {
      box.replaceChildren(errorLine(err));
    }
  };
  const more = state.me.own || state.me.supervising || state.me.office ? button(t('thesis.showAll'), () => draw()) : '';
  $('#th-root').replaceChildren(box, more);
  await open();
}

function draw() {
  const list = [
    ...(state.me.own ? [{ id: 'own', label: t('thesis.tab.own') }] : []),
    ...(state.me.supervising ? [{ id: 'supervising', label: t('thesis.tab.supervising') }] : []),
    ...(state.me.office ? [{ id: 'office', label: t('thesis.tab.office') }] : []),
  ];
  const body = h('div', { 'aria-live': 'polite' });
  $('#th-root').replaceChildren(list.length > 1 ? tabs(list, state.tab, (id) => { state.tab = id; draw(); }) : '', body);
  if (state.tab === 'own') own(body);
  else if (state.tab === 'supervising') supervising(body);
  else office(body);
}

async function own(box) {
  let data;
  try {
    data = await api('/thesis/me');
  } catch (err) {
    box.replaceChildren(errorLine(err, () => own(box)));
    return;
  }
  const closed = data.items.some((x) => x.status === 'completed' || (OPEN.includes(x.status) && x.status !== 'proposed'));
  box.replaceChildren(...data.items.map((x) => thesisCard(x, () => own(box))), closed ? '' : proposeCard(() => own(box), data.level));
}

async function supervising(box) {
  try {
    const data = await api('/thesis/supervising');
    box.replaceChildren(...(data.items.length ? data.items.map((x) => thesisCard(x, () => supervising(box))) : [notice(t('thesis.none'))]));
  } catch (err) {
    box.replaceChildren(errorLine(err, () => supervising(box)));
  }
}

async function office(box) {
  let data;
  try {
    data = await api('/thesis/office?limit=200');
  } catch (err) {
    box.replaceChildren(errorLine(err, () => office(box)));
    return;
  }
  const detail = h('div', { 'aria-live': 'polite' });
  const open = async (id) => {
    try {
      detail.replaceChildren(thesisCard((await api(`/thesis/${encodeURIComponent(id)}`)).thesis, () => open(id)));
    } catch (err) {
      detail.replaceChildren(errorLine(err));
    }
  };
  box.replaceChildren(card(t('thesis.tab.office'), data.items.length ? table([t('thesis.col.student'), t('thesis.col.title'), t('thesis.col.status'), ''], data.items.map((x) => [
    x.student ? `${x.student.studentId} ${x.student.name}` : '', pick(x.title), chip(t(`thesis.status.${x.status}`)), button(t('thesis.open'), () => open(x.id)),
  ])) : notice(t('thesis.none'))), detail);
}

function teacherPicker(label) {
  const q = input({ maxlength: '60' });
  const pickEl = select([{ value: '', label: t('thesis.pickTeacher') }]);
  const find = button(t('thesis.find'), async () => {
    const text = q.value.trim();
    const show = (list) => pickEl.replaceChildren(h('option', { value: '' }, t('thesis.pickTeacher')), ...list.map((x) => h('option', { value: x.id }, `${x.name}${x.unit ? ` (${pick(x.unit)})` : ''}`)));
    if ([...text.replace(/\*/g, '').trim()].length < MIN_TEACHER_TEXT) {
      show([]);
      return;
    }
    try {
      const r = await api(`/teachers/search?q=${encodeURIComponent(text)}`);
      show(r.teachers);
    } catch {
      pickEl.replaceChildren(h('option', { value: '' }, t('thesis.noTeacher')));
    }
  });
  return { el: h('div', { class: 'rg-pick' }, field(label, q), find, field(t('thesis.teacher'), pickEl)), value: () => pickEl.value };
}

function proposeCard(done, level = '') {
  const kind = select(KINDS.map((k) => ({ value: k, label: t(`thesis.kind.${k}`) })));
  kind.value = GRADUATE.includes(level) ? 'thesis' : 'project';
  const en = input({ maxlength: '300' });
  const th = input({ maxlength: '300' });
  const advisor = teacherPicker(t('thesis.mainAdvisor'));
  const out = h('div', { 'aria-live': 'polite' });
  return card(t('thesis.propose'), field(t('thesis.kindLabel'), kind), field(t('thesis.titleEn'), en), field(t('thesis.titleTh'), th), advisor.el,
    h('div', { class: 'rg-actions' }, button(t('thesis.send'), async () => {
      try {
        await api('/thesis/me', { method: 'POST', body: { kind: kind.value, title: { en: en.value.trim(), th: th.value.trim() }, advisorId: advisor.value() } });
        done();
      } catch (err) {
        const line = notice('', 'bad');
        out.replaceChildren(line);
        showRefusal({ inputs: { kind, title: en, 'title.th': th, advisorId: advisor.el.querySelector('select') }, err, box: line });
      }
    }, 'primary')), out);
}

function thesisCard(x, refresh) {
  const out = h('div', { 'aria-live': 'polite' });
  const run = (fn, inputs = {}) => async () => {
    try {
      await fn();
      refresh();
    } catch (err) {
      const line = notice('', 'bad');
      out.replaceChildren(line);
      showRefusal({ inputs, err, box: line });
    }
  };
  const people = [...x.advisors.map((a) => `${a.name} (${t(`thesis.advisorRole.${a.role}`)})`), ...x.committee.map((m) => `${m.name}${m.affiliation ? `, ${m.affiliation}` : ''} (${t(`thesis.role.${m.role}`)})`)];
  const parts = [
    h('p', {}, `${t(`thesis.kind.${x.kind}`)} · `, chip(t(`thesis.status.${x.status}`))),
    x.student && x.level !== 'own' ? h('p', {}, `${x.student.studentId} ${x.student.name}`) : null,
    h('p', { class: 'rg-muted' }, people.join(' · ')),
  ];
  if (x.events.length) {
    parts.push(table([t('thesis.col.kind'), t('thesis.col.date'), t('thesis.col.time'), t('thesis.col.place'), t('thesis.col.status'), ''], x.events.map((e) => [
      t(`thesis.event.${e.kind}`), formatDate(e.date), `${e.start}–${e.end}`, e.online ? t('thesis.online') : e.place, h('span', {}, t(`thesis.eventStatus.${e.status}`), e.note ? h('span', { class: 'rg-muted' }, ` · ${t('thesis.recordedNote')}: ${e.note}`) : ''),
      e.status === 'scheduled' && x.can.record ? resultForm(e, run) : (e.caseId && x.level !== 'own' ? h('a', { class: 'link', href: caseHref(e.caseId) }, t('thesis.openCase')) : ''),
    ])));
  }
  if (x.submissions.length) parts.push(table([t('thesis.col.round'), t('thesis.col.status'), ''], x.submissions.map((s) => [String(s.round), t(`thesis.subStatus.${s.status}`), h('a', { href: `/api/thesis/${encodeURIComponent(x.id)}/submissions/${encodeURIComponent(s.id)}/file` }, t('thesis.download'))])));
  if (x.can.submit) parts.push(submitForm(x, run));
  if (x.can.manage && OPEN.includes(x.status)) parts.push(committeeForm(x, run), eventForm(x, run));
  if (x.caseIds.length && x.level !== 'own') parts.push(h('a', { class: 'btn btn--outline btn--sm', href: caseHref(x.caseIds[x.caseIds.length - 1]) }, t('thesis.openCase')));
  parts.push(out);
  return card(pick(x.title), ...parts);
}

function resultForm(e, run) {
  const result = select(RESULTS.map((r) => ({ value: r, label: t(`thesis.result.${r}`) })));
  const note = textarea({ maxlength: '2000' });
  return h('div', { class: 'rg-inline' }, field(t('thesis.resultLabel'), result), field(t('thesis.note'), note),
    button(t('thesis.record'), run(() => withProof((proof) => api(`/thesis/events/${encodeURIComponent(e.id)}/result`, { method: 'POST', body: { version: e.version, result: result.value, note: note.value.trim(), ...proof } }))), 'primary'));
}

function submitForm(x, run) {
  const picker = h('input', { type: 'file', accept: '.pdf,application/pdf' });
  return h('div', { class: 'rg-inline' }, field(t('thesis.finalFile'), picker), button(t('thesis.submitFile'), run(async () => {
    const file = picker.files && picker.files[0];
    if (!file) throw refused({ file: 'required' });
    const up = await uploadFile('/thesis/me/files', file, 'thesisFile');
    await api(`/thesis/${encodeURIComponent(x.id)}/submissions`, { method: 'POST', body: { fileId: up.id } });
  }, { file: picker }), 'primary'));
}

function committeeForm(x, run) {
  const members = x.committee.map((m) => ({ userId: m.id, role: m.role, externalName: m.id ? '' : m.name, externalAffiliation: m.affiliation || '' }));
  const who = teacherPicker(t('thesis.member'));
  const role = select(ROLES.filter((r) => r !== 'external').map((r) => ({ value: r, label: t(`thesis.role.${r}`) })));
  const extName = input({ maxlength: '160' });
  const extAff = input({ maxlength: '200' });
  const save = (list) => api(`/thesis/${encodeURIComponent(x.id)}`, { method: 'PUT', body: { version: x.version, committee: list } });
  return h('details', { class: 'rg-details' }, h('summary', {}, t('thesis.committee')),
    who.el, field(t('thesis.roleLabel'), role),
    button(t('thesis.addMember'), run(() => save([...members, { userId: who.value(), role: role.value }]))),
    field(t('thesis.externalName'), extName), field(t('thesis.externalAffiliation'), extAff),
    button(t('thesis.addExternal'), run(() => save([...members, { role: 'external', externalName: extName.value.trim(), externalAffiliation: extAff.value.trim() }]))),
    members.length ? button(t('thesis.clearCommittee'), run(() => save([]))) : null);
}

function eventForm(x, run) {
  const kind = select(EVENT_KINDS.map((k) => ({ value: k, label: t(`thesis.event.${k}`) })));
  const date = input({ type: 'date' });
  const startAt = input({ type: 'time' });
  const end = input({ type: 'time' });
  const place = input({ maxlength: '120' });
  const online = h('input', { type: 'checkbox' });
  return h('details', { class: 'rg-details' }, h('summary', {}, t('thesis.schedule')),
    field(t('thesis.col.kind'), kind), field(t('thesis.col.date'), date), field(t('thesis.start'), startAt), field(t('thesis.end'), end), field(t('thesis.col.place'), place),
    h('label', { class: 'rg-check' }, online, t('thesis.online')),
    button(t('thesis.addEvent'), run(() => api(`/thesis/${encodeURIComponent(x.id)}/events`, { method: 'POST', body: { kind: kind.value, date: date.value, start: startAt.value, end: end.value, place: place.value.trim(), online: online.checked } }), { kind, date, start: startAt, end, place }), 'primary'));
}
