import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, langLabel } from '../core/i18n.js';
import { showRefusal } from '../core/field-errors.js';
import { confirmBox } from '../components/confirm.js';
import { enc, PAGE, inError, say, companyInputs, field, btn, pager, day, span, when, badge, resultBadge, facts, nameOf, placeText, safeLink, evaluationBlock } from './internships-common.js';
import { renderLogs } from './internships-logs.js';

const SYSTEM_NOTES = ['seats_full', 'registration_taken', 'company_inactive'];

const KINDS = ['internship', 'coop'];
const state = { terms: [], held: new Set(), logs: true, mineOffset: 0, findOffset: 0 };
const fail = (err) => say('in-message', typeof err === 'string' ? err : inError(err), { bad: true });

async function loadMine(offset = state.mineOffset) {
  state.mineOffset = offset;
  const data = await api(`/internships/me?limit=${PAGE}&offset=${offset}`);
  state.terms = data.terms || [];
  state.held = new Set(data.heldTerms || []);
  state.logs = data.logs !== false;
  const list = $('#in-mine-list');
  list.replaceChildren(...data.items.map((i) => {
    const b = h('button', { type: 'button', class: 'in-result' },
      h('span', { class: 'in-result__name' }, nameOf(i.company)),
      h('span', { class: 'in-hint' }, [t(`internships.kind.${i.kind}`), i.termId, span(i.fromDate, i.toDate)].join(' · ')),
      h('span', { class: 'in-badges' }, badge(i.status), i.result ? resultBadge(i.result) : null));
    b.addEventListener('click', () => openOne(i.id).catch(fail));
    return h('li', {}, b);
  }));
  if (!data.items.length) list.append(h('li', { class: 'in-hint' }, t('internships.noneYet')));
  $('#in-mine-pager').replaceChildren(pager(offset, data.total, (o) => loadMine(o).catch(fail)));
}

async function openOne(id) {
  const data = await api(`/internships/me/${enc(id)}`);
  const i = data.internship;
  const box = $('#in-detail');
  box.hidden = false;
  const title = h('h2', { class: 'in-title', tabindex: '-1' }, `${nameOf(data.company)} · ${i.termId}`);
  const actions = [];
  const reload = async () => {
    await loadMine();
    await findPlacements(state.findOffset);
    await openOne(id);
  };
  if (['draft', 'returned'].includes(i.status)) {
    actions.push(btn(t('internships.edit'), async () => showForm({ editing: i, company: data.company }), 'btn--outline', fail));
    actions.push(btn(t('internships.submit'), async () => {
      const question = [t('internships.submitConfirm', { company: nameOf(data.company), term: i.termId }), i.mentor.name ? '' : t('internships.submitNoMentor')];
      if (!(await confirmBox(question.filter(Boolean).join(' '), { title: t('internships.submit'), confirmLabel: t('internships.submit') }))) return;
      await api(`/internships/${enc(i.id)}/submit`, { method: 'POST', body: { version: i.version } });
      say('in-message', t('internships.submitted'));
      await reload();
    }, 'btn--primary', fail));
  }
  if (['draft', 'pending', 'returned'].includes(i.status)) {
    actions.push(btn(t('internships.withdraw'), async () => {
      await api(`/internships/${enc(i.id)}/withdraw`, { method: 'POST', body: { version: i.version } });
      await reload();
    }, 'btn--outline', fail));
  }
  const site = data.company && data.company.website ? safeLink(data.company.website) : null;
  const timeline = h('ol', { class: 'in-timeline' },
    h('li', {}, `${t('internships.created')}: ${when(i.createdAt)}`),
    i.submittedAt ? h('li', {}, `${t('internships.sent')}: ${when(i.submittedAt)}`) : null,
    i.decidedAt ? h('li', {}, `${t('internships.decided')}: ${when(i.decidedAt)}`) : null,
    i.resultAt ? h('li', {}, `${t('internships.resultAt')}: ${when(i.resultAt)}`) : null);
  const parts = [
    title,
    h('div', { class: 'in-badges' }, badge(i.status), i.result ? resultBadge(i.result) : null),
    facts([
      [t('internships.company'), nameOf(data.company)],
      [t('internships.place'), placeText(data.company)],
      site ? [t('internships.website'), site] : null,
      [t('internships.kindLabel'), t(`internships.kind.${i.kind}`)],
      [t('internships.dates'), span(i.fromDate, i.toDate)],
      [t('internships.role'), i.role],
      [t('internships.supervisor'), data.supervisor ? data.supervisor.name : t('internships.notYet')],
      [t('internships.mentor'), [i.mentor.name, i.mentor.title].filter(Boolean).join(', ')],
      i.note ? [t('internships.note'), SYSTEM_NOTES.includes(i.note) ? t(`internships.systemNote.${i.note}`) : i.note] : null,
    ]),
    timeline,
    actions.length ? h('div', { class: 'in-actions' }, ...actions) : null,
  ];
  if (data.evaluations) {
    parts.push(h('h3', { class: 'in-subtitle' }, t('internships.evaluations')),
      data.evaluations.mentor ? evaluationBlock(data.evaluations.mentor, t('internships.mentorEvaluation')) : h('p', { class: 'in-hint' }, t(data.evaluations.mentorWaived ? 'internships.mentorWaived' : 'internships.noMentorEvaluation')),
      evaluationBlock(data.evaluations.supervisor, t('internships.supervisorEvaluation')));
  }
  const logsBox = h('section', { class: 'in-logs', id: 'logs' });
  parts.push(logsBox);
  box.replaceChildren(...parts.filter(Boolean));
  if (state.logs && ['approved', 'done'].includes(i.status)) await renderLogs(logsBox, i, { own: true, onError: fail });
  title.focus();
}

async function findPlacements(offset = 0) {
  state.findOffset = offset;
  const q = $('#in-q').value.trim();
  const data = await api(`/internships/placements?limit=${PAGE}&offset=${offset}${q ? `&q=${enc(q)}` : ''}`);
  const list = $('#in-find-list');
  list.replaceChildren(...data.items.map((p) => {
    const full = p.taken >= p.seats;
    const apply = btn(t('internships.applyHere'), async () => showForm({ placement: p }), 'btn--primary', fail);
    const held = state.held.has(p.termId);
    if (full || held) apply.disabled = true;
    const site = p.company && p.company.website ? safeLink(p.company.website) : null;
    return h('li', { class: 'in-card' },
      h('h3', { class: 'in-subtitle' }, pick(p.title)),
      h('p', { class: 'in-hint' }, [nameOf(p.company), placeText(p.company), t(`internships.kind.${p.kind}`)].join(' · ')),
      pick(p.description) ? h('p', { class: 'in-text' }, pick(p.description)) : null,
      h('p', { class: 'in-hint' }, `${span(p.fromDate, p.toDate)} · ${t('internships.seatsLeft', { left: Math.max(0, p.seats - p.taken), seats: p.seats })} · ${t('internships.applyBy', { date: day(p.applyTo) })}`),
      held ? h('p', { class: 'in-hint' }, t('internships.heldTerm')) : null,
      site, h('div', { class: 'in-actions' }, apply));
  }));
  if (!data.items.length) list.append(h('li', { class: 'in-hint' }, t('internships.noPlacements')));
  $('#in-find-pager').replaceChildren(pager(offset, data.total, (o) => findPlacements(o).catch(fail)));
}

function input(type, value = '', extra = {}) {
  return h('input', { type, value: value || '', ...extra });
}

function companyFields(c = {}) {
  const a = c.address || {};
  const k = c.contact || {};
  const f = {
    nameEn: input('text', (c.name || {}).en, { maxlength: '160', required: true }), nameTh: input('text', (c.name || {}).th, { maxlength: '160' }),
    registrationNo: input('text', c.registrationNo, { maxlength: '40' }), country: input('text', c.country || '', { maxlength: '2', required: true, autocomplete: 'country', pattern: '[A-Za-z]{2}' }),
    region: input('text', a.region, { maxlength: '120' }), city: input('text', a.city, { maxlength: '120', required: true }), postalCode: input('text', a.postalCode, { maxlength: '20' }),
    line1: input('text', a.line1, { maxlength: '120' }), line2: input('text', a.line2, { maxlength: '120' }), website: input('url', c.website || '', { maxlength: '300', placeholder: 'https://' }),
    contactName: input('text', k.name, { maxlength: '120' }), contactEmail: input('email', k.email, { maxlength: '120' }), contactPhone: input('tel', k.phone, { maxlength: '20', placeholder: '+66…' }),
  };
  const node = h('div', { class: 'in-grid-fields' },
    field(langLabel(t('internships.f.name'), 'en', { need: 'required' }), f.nameEn), field(langLabel(t('internships.f.name'), 'th'), f.nameTh), field(t('internships.f.registrationNo'), f.registrationNo),
    field(t('internships.f.country'), f.country, t('internships.f.countryHint')), field(t('internships.f.region'), f.region), field(t('internships.f.city'), f.city),
    field(t('internships.f.postalCode'), f.postalCode), field(t('internships.f.line1'), f.line1), field(t('internships.f.line2'), f.line2), field(t('internships.f.website'), f.website),
    field(t('internships.f.contactName'), f.contactName), field(t('internships.f.contactEmail'), f.contactEmail), field(t('internships.f.contactPhone'), f.contactPhone, t('internships.f.phoneHint')));
  const read = () => ({
    name: { en: f.nameEn.value, th: f.nameTh.value }, registrationNo: f.registrationNo.value, country: f.country.value.trim().toUpperCase(),
    address: { country: f.country.value.trim().toUpperCase(), region: f.region.value, city: f.city.value, postalCode: f.postalCode.value, line1: f.line1.value, line2: f.line2.value },
    website: f.website.value.trim() || null, contact: { name: f.contactName.value, email: f.contactEmail.value, phone: f.contactPhone.value },
  });
  return { node, read, inputs: companyInputs(f) };
}

function mentorFields(m = {}, required = false) {
  const f = {
    name: input('text', m.name, { maxlength: '120', required }), title: input('text', m.title, { maxlength: '120' }), email: input('email', m.email, { maxlength: '120' }),
    phone: input('tel', m.phone, { maxlength: '20', placeholder: '+66…' }),
  };
  const legend = t('internships.mentorLegend');
  const node = h('fieldset', { class: 'in-fieldset' }, h('legend', {}, required ? legend : t('langpolish.optional', { label: legend })), h('div', { class: 'in-grid-fields' },
    field(t('internships.f.mentorName'), f.name), field(t('internships.f.mentorTitle'), f.title), field(t('internships.f.mentorEmail'), f.email),
    field(t('internships.f.mentorPhone'), f.phone, t('internships.f.phoneHint'))));
  return { node, read: () => ({ name: f.name.value, title: f.title.value, email: f.email.value, phone: f.phone.value }), inputs: Object.fromEntries(Object.entries(f).map(([key, el]) => [`mentor.${key}`, el])) };
}

function showForm({ placement = null, editing = null, company = null }) {
  const form = $('#in-form');
  form.hidden = false;
  const idemKey = crypto.randomUUID();
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const placed = placement || (editing && editing.placementId ? { id: editing.placementId } : null);
  const role = input('text', editing ? editing.role : placement ? pick(placement.title) : '', { maxlength: '160', required: !placed });
  const mentor = mentorFields(editing ? editing.mentor : {}, !placed);
  const parts = [h('h2', { class: 'in-title', tabindex: '-1' }, t(editing ? 'internships.editTitle' : 'internships.applyTitle'))];
  let read;
  const inputs = { role, ...mentor.inputs };
  if (placed) {
    parts.push(placement ? facts([[t('internships.placement'), pick(placement.title)], [t('internships.company'), nameOf(placement.company)], [t('internships.dates'), span(placement.fromDate, placement.toDate)]])
      : h('p', { class: 'in-hint' }, t('internships.placedNote')), field(t('internships.role'), role), mentor.node);
    read = () => ({ placementId: placed.id, role: role.value, mentor: mentor.read() });
  } else {
    const heldHere = (x) => state.held.has(x.id) && !(editing && editing.termId === x.id && editing.status === 'returned');
    const chosenTerm = editing ? editing.termId : (state.terms.find((x) => !heldHere(x)) || {}).id;
    const term = h('select', { required: true }, ...state.terms.map((x) => h('option', { value: x.id, selected: chosenTerm === x.id, disabled: heldHere(x) },
      heldHere(x) ? t('internships.heldTermOption', { term: pick(x.name) || x.id }) : pick(x.name) || x.id)));
    const kind = h('select', {}, ...KINDS.map((k) => h('option', { value: k, selected: editing && editing.kind === k }, t(`internships.kind.${k}`))));
    const from = input('date', editing ? editing.fromDate : '', { required: true });
    const to = input('date', editing ? editing.toDate : '', { required: true });
    const proposed = company && company.status === 'proposed';
    const choose = h('select', {}, h('option', { value: '' }, t('internships.proposeNew')));
    if (company && !proposed && company.id) choose.append(h('option', { value: company.id, selected: true }, nameOf(company)));
    const search = input('search', '', { maxlength: '60' });
    const fresh = companyFields(proposed ? company : {});
    const freshBox = h('div', { hidden: Boolean(company && !proposed) }, h('p', { class: 'in-hint' }, t('internships.proposeHint')), fresh.node);
    choose.addEventListener('change', () => { freshBox.hidden = Boolean(choose.value); });
    search.addEventListener('change', async () => {
      try {
        const data = await api(`/internships/companies?limit=50&q=${enc(search.value.trim())}`);
        choose.replaceChildren(h('option', { value: '' }, t('internships.proposeNew')), ...data.items.map((c) => h('option', { value: c.id }, `${nameOf(c)} · ${placeText(c)}`)));
        freshBox.hidden = false;
      } catch (err) {
        fail(err);
      }
    });
    parts.push(h('div', { class: 'in-grid-fields' }, field(t('internships.term'), term), field(t('internships.kindLabel'), kind), field(t('internships.fromDate'), from), field(t('internships.toDate'), to)),
      h('fieldset', { class: 'in-fieldset' }, h('legend', {}, t('internships.companyLegend')),
        h('div', { class: 'in-grid-fields' }, field(t('internships.findCompany'), search), field(t('internships.company'), choose)), freshBox),
      field(t('internships.role'), role), mentor.node);
    Object.assign(inputs, { termId: term, kind, fromDate: from, toDate: to, 'company.id': choose, ...fresh.inputs });
    read = () => ({
      termId: term.value, kind: kind.value, fromDate: from.value, toDate: to.value, role: role.value, mentor: mentor.read(), company: choose.value ? { id: choose.value } : fresh.read(),
    });
  }
  const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, t(editing ? 'internships.save' : 'internships.saveDraft'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('internships.close'));
  cancel.addEventListener('click', () => { form.hidden = true; });
  parts.push(error, h('p', { class: 'in-hint' }, t(editing ? 'internships.draftHint' : 'internships.draftHintNew')), h('div', { class: 'in-actions' }, submit, cancel));
  form.replaceChildren(...parts);
  form.onsubmit = async (event) => {
    event.preventDefault();
    error.hidden = true;
    submit.setAttribute('aria-busy', 'true');
    try {
      const body = read();
      const out = editing ? await api(`/internships/${enc(editing.id)}`, { method: 'PUT', body: { ...body, version: editing.version } })
        : await api('/internships', { method: 'POST', body: { ...body, idemKey } });
      form.hidden = true;
      say('in-message', t('internships.savedDraft'));
      await loadMine();
      await openOne(out.internship.id);
    } catch (err) {
      showRefusal({ inputs, err, box: error, text: inError });
    } finally {
      submit.removeAttribute('aria-busy');
    }
  };
  form.querySelector('h2').focus();
}

start(async () => {
  const { me } = await boot({ page: 'internships', titleKey: 'internships.pageTitle' });
  const s = (me && me.internships) || {};
  if (!s.student) {
    if (s.office || s.supervising) {
      location.replace(`/internships-office${location.search}${location.hash}`);
      return;
    }
    location.replace('/home');
    return;
  }
  await loadMine(0);
  await findPlacements(0);
  $('#in-search').addEventListener('submit', (event) => {
    event.preventDefault();
    findPlacements(0).catch(fail);
  });
  $('#in-own').addEventListener('click', () => {
    if (state.terms.length && state.terms.every((x) => state.held.has(x.id))) fail(t('internships.heldTerm'));
    else showForm({});
  });
  const id = new URLSearchParams(location.search).get('id');
  if (id && /^int_[0-9a-f-]{36}$/.test(id)) await openOne(id).catch(fail);
});
