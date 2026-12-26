import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate, requiredLanguage } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { addImportButton } from '../components/import-panel.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import {
  state, field, input, pairFields, openForm, rowCard, smallButton, busy, termLabel, termOptions, unitSelect, unitName, canManageUnit, manageable, toolbar, list, termClosed, closedNote,
} from './academics-ui.js';

const KINDS = ['regular', 'summer'];
const STATUSES = ['planning', 'registration', 'teaching', 'grading', 'closed'];
const EVENT_KINDS = ['registration', 'add_drop', 'withdraw', 'classes', 'midterm', 'final', 'grade_submission', 'grade_release', 'holiday', 'other'];
const PATTERNS = ['two_summer', 'three', 'quarters', 'custom'];
const ERAS = ['BE', 'CE'];

const view = { root: null, terms: [], termList: null, eventList: null, eventTerm: '', addEvent: null, closed: null, onTerms: () => {} };

const dateRange = (a, b) => (a && b ? `${formatDate(a)} – ${formatDate(b)}` : t('academics.terms.noDates'));
const select = (id, values, selected, label) => h('select', { class: 'field__input', id }, values.map((v) => h('option', { value: v, selected: v === selected }, label(v))));

export function setUpTerms(root, { onTerms }) {
  view.root = root;
  view.onTerms = onTerms;
  view.terms = state.overview.terms || [];
  view.eventTerm = state.overview.currentTermId || (view.terms.length ? view.terms[view.terms.length - 1].id : '');
  view.termList = list();
  view.eventList = list();
  const parts = [];
  if (state.overview.can.manageAll && document.documentElement.dataset.siteMode !== 'demo') parts.push(settingsCard());
  const termTools = toolbar();
  if (state.overview.can.manageAll) termTools.append(smallButton(t('academics.terms.add'), () => openTerm(null), { tone: 'btn--primary', iconName: 'calendar' }));
  parts.push(h('section', { class: 'card ac-block', 'aria-labelledby': 'ac-terms-title' },
    h('div', { class: 'ac-block__head' }, h('h2', { class: 'card__title', id: 'ac-terms-title' }, t('academics.terms.title')), termTools),
    view.termList));
  const termPick = h('select', { class: 'field__input', id: 'ac-event-term' }, termOptions(view.terms, view.eventTerm));
  termPick.addEventListener('change', () => { view.eventTerm = termPick.value; loadEvents(); });
  const eventTools = toolbar();
  view.addEvent = manageable() ? smallButton(t('academics.events.add'), () => openEvent(null), { tone: 'btn--primary', iconName: 'calendar' }) : null;
  view.closed = closedNote();
  if (view.addEvent) eventTools.append(view.addEvent);
  parts.push(h('section', { class: 'card ac-block', 'aria-labelledby': 'ac-events-title' },
    h('div', { class: 'ac-block__head' }, h('h2', { class: 'card__title', id: 'ac-events-title' }, t('academics.events.title')), eventTools),
    field('ac-event-term', t('academics.term'), termPick),
    view.closed,
    view.eventList));
  root.replaceChildren(...parts);
  if (state.overview.can.manageAll) addImportButton({ type: 'terms', place: (b) => termTools.prepend(b), onDone: reloadTerms });
  if (manageable()) addImportButton({ type: 'calendar-events', place: (b) => eventTools.prepend(b), onDone: loadEvents });
  drawTerms();
  loadEvents();
}

function settingsCard() {
  const s = state.overview.settings;
  const pattern = select('ac-set-pattern', PATTERNS, s.pattern, (v) => t(`academics.pattern.${v}`));
  const era = select('ac-set-era', ERAS, s.yearEra, (v) => t(`academics.era.${v}`));
  const zone = input('ac-set-zone', s.timezone, { maxlength: 64, spellcheck: 'false' });
  const credits = input('ac-set-credits', s.creditLimit, { type: 'number', min: 1, max: 60, step: 1, inputmode: 'numeric' });
  const save = h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('academics.settings.save'));
  const form = h('form', { method: 'post', class: 'card ac-block', novalidate: true, 'aria-labelledby': 'ac-set-title' },
    h('h2', { class: 'card__title', id: 'ac-set-title' }, t('academics.settings.title')),
    h('div', { class: 'ac-form-grid ac-form-grid--three' },
      field('ac-set-pattern', t('academics.settings.pattern'), pattern),
      field('ac-set-era', t('academics.settings.era'), era),
      field('ac-set-zone', t('academics.settings.timezone'), zone, t('academics.settings.timezoneHint')),
      field('ac-set-credits', t('s4.creditLimit'), credits, t('s4.creditLimitHint'))),
    h('div', { class: 'editor__actions' }, save));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(save, async () => {
      const body = { pattern: pattern.value, yearEra: era.value, timezone: zone.value.trim(), creditLimit: credits.value.trim() };
      const r = await withProof((proof) => api('/academics/settings', { method: 'POST', body: { ...body, ...proof } }));
      state.overview.settings = r.settings;
      toast(t('academics.settings.saved'));
    });
  });
  return form;
}

async function reloadTerms() {
  const r = await api('/academics/terms');
  view.terms = r.terms;
  state.overview.terms = r.terms;
  state.overview.currentTermId = r.currentTermId;
  drawTerms();
  view.onTerms();
}

function drawTerms() {
  if (!view.terms.length) {
    view.termList.replaceChildren(emptyState(t('academics.terms.empty')));
    return;
  }
  const current = state.overview.currentTermId;
  view.termList.replaceChildren(...[...view.terms].reverse().map((term) => {
    const actions = [];
    if (state.overview.can.manageAll) {
      actions.push(smallButton(t('academics.edit'), () => openTerm(term)));
      if (term.status !== 'closed') actions.push(smallButton(t('academics.delete'), (b) => removeTerm(term, b), { tone: 'btn--danger-soft' }));
    }
    return rowCard({
      title: `${termLabel(term)} (${term.id})`,
      tags: [term.id === current ? t('academics.terms.current') : '', t(`academics.status.${term.status}`)],
      sub: [`${t(`academics.kind.${term.kind}`)} · ${dateRange(term.startsOn, term.endsOn)}`],
      actions,
    });
  }));
}

function openTerm(term) {
  const isNew = !term;
  const year = input('ac-term-year', term ? term.year : '', { type: 'number', inputmode: 'numeric', min: 1900, max: 2800, step: 1, disabled: !isNew });
  const code = input('ac-term-code', term ? term.code : '', { maxlength: 8, spellcheck: 'false', disabled: !isNew });
  const name = pairFields('ac-term-name', term && term.name, t('academics.name'));
  const kind = select('ac-term-kind', KINDS, term ? term.kind : 'regular', (v) => t(`academics.kind.${v}`));
  const status = select('ac-term-status', STATUSES, term ? term.status : 'planning', (v) => t(`academics.status.${v}`));
  const starts = input('ac-term-starts', term && term.startsOn, { type: 'date' });
  const ends = input('ac-term-ends', term && term.endsOn, { type: 'date' });
  openForm({
    title: isNew ? t('academics.terms.add') : t('academics.terms.edit', { name: termLabel(term) }),
    fields: [
      field('ac-term-year', t('academics.terms.year', { era: t(`academics.era.${state.overview.settings.yearEra}`) }), year),
      field('ac-term-code', t('academics.terms.code'), code, t('academics.terms.codeHint')),
      ...name.nodes,
      field('ac-term-kind', t('academics.terms.kind'), kind),
      field('ac-term-status', t('academics.terms.status'), status, t('guardplus.terms.statusHint')),
      field('ac-term-starts', t('academics.startsOn'), starts),
      field('ac-term-ends', t('academics.endsOn'), ends),
    ],
    errorMap: { year: 'ac-term-year', code: 'ac-term-code', name: `ac-term-name-${requiredLanguage()}`, kind: 'ac-term-kind', status: 'ac-term-status', startsOn: 'ac-term-starts', endsOn: 'ac-term-ends' },
    onSubmit: async () => {
      const body = { name: name.value(), kind: kind.value, status: status.value, startsOn: starts.value, endsOn: ends.value };
      if (isNew) await api('/academics/terms', { method: 'POST', body: { ...body, year: Number(year.value), code: code.value.trim().toLowerCase() } });
      else await withProof((proof) => api(`/academics/terms/${encodeURIComponent(term.id)}`, { method: 'POST', body: { ...body, ...proof } }));
      toast(t('academics.saved'));
      await reloadTerms();
    },
  });
}

async function removeTerm(term, button) {
  if (!(await confirmBox(t('academics.terms.deleteConfirm', { name: termLabel(term) }), { danger: true, confirmLabel: t('academics.delete') }))) return;
  await busy(button, async () => {
    await withProof((proof) => api(`/academics/terms/${encodeURIComponent(term.id)}/delete`, { method: 'POST', body: { ...proof } }));
    toast(t('academics.deleted'));
    await reloadTerms();
  });
}

export function termsChanged() {
  const termPick = document.getElementById('ac-event-term');
  if (!termPick) return;
  view.terms = state.overview.terms || [];
  if (!view.terms.some((x) => x.id === view.eventTerm)) view.eventTerm = state.overview.currentTermId || '';
  termPick.replaceChildren(...termOptions(view.terms, view.eventTerm));
  loadEvents();
}

const eventName = (e) => pick(e.name) || t(`academics.eventKind.${e.kind}`);

async function loadEvents() {
  const closed = termClosed(view.eventTerm);
  view.closed.hidden = !(closed && manageable());
  if (view.addEvent) view.addEvent.hidden = closed;
  if (!view.eventTerm) {
    view.eventList.replaceChildren(emptyState(t('academics.events.noTerm')));
    return;
  }
  view.eventList.replaceChildren(...skeletons(2));
  try {
    const { events } = await api(`/academics/terms/${encodeURIComponent(view.eventTerm)}/events`);
    if (!events.length) {
      view.eventList.replaceChildren(emptyState(t('academics.events.empty')));
      return;
    }
    events.sort((a, b) => a.startsOn.localeCompare(b.startsOn));
    view.eventList.replaceChildren(...events.map((e) => {
      const actions = [];
      if (!closed && canManageUnit(e.unitId)) {
        actions.push(smallButton(t('academics.edit'), () => openEvent(e)));
        actions.push(smallButton(t('academics.delete'), (b) => removeEvent(e, b), { tone: 'btn--danger-soft' }));
      }
      return rowCard({
        title: eventName(e),
        tags: [pick(e.name) ? t(`academics.eventKind.${e.kind}`) : ''],
        sub: [dateRange(e.startsOn, e.endsOn), unitName(e.unitId)],
        actions,
      });
    }));
  } catch (err) {
    view.eventList.replaceChildren(errorState(loadEvents, err));
  }
}

const outsideTerm = (term, { startsOn, endsOn }) => Boolean(term && term.startsOn && term.endsOn && startsOn && endsOn && (startsOn < term.startsOn || endsOn > term.endsOn));

export function openEvent(e) {
  const kind = select('ac-ev-kind', EVENT_KINDS, e ? e.kind : 'registration', (v) => t(`academics.eventKind.${v}`));
  const name = pairFields('ac-ev-name', e && e.name, t('academics.name'), { need: '' });
  const starts = input('ac-ev-starts', e && e.startsOn, { type: 'date' });
  const ends = input('ac-ev-ends', e && e.endsOn, { type: 'date' });
  const unit = unitSelect('ac-ev-unit', e ? e.unitId : '');
  const term = view.terms.find((x) => x.id === view.eventTerm);
  openForm({
    title: e ? t('academics.events.edit') : t('academics.events.add'),
    intro: termLabel(term),
    fields: [
      field('ac-ev-kind', t('academics.events.kind'), kind),
      ...name.nodes,
      field('ac-ev-starts', t('academics.startsOn'), starts),
      field('ac-ev-ends', t('academics.endsOn'), ends),
      field('ac-ev-unit', t('academics.unit'), unit, t('academics.events.unitHint')),
    ],
    errorMap: { kind: 'ac-ev-kind', name: `ac-ev-name-${requiredLanguage()}`, startsOn: 'ac-ev-starts', endsOn: 'ac-ev-ends', unitId: 'ac-ev-unit' },
    onSubmit: async () => {
      const body = { termId: view.eventTerm, kind: kind.value, name: name.value(), startsOn: starts.value, endsOn: ends.value, unitId: unit.value };
      if (e) body.id = e.id;
      if (outsideTerm(term, body) && !(await confirmBox(t('academics.events.outsideTerm', { term: termLabel(term), dates: dateRange(term.startsOn, term.endsOn) }), { confirmLabel: t('academics.events.saveAnyway') }))) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      await api('/academics/events', { method: 'POST', body });
      toast(t('academics.saved'));
      await loadEvents();
    },
  });
}

async function removeEvent(e, button) {
  if (!(await confirmBox(t('academics.events.deleteConfirm', { name: eventName(e) }), { danger: true, confirmLabel: t('academics.delete') }))) return;
  await busy(button, async () => {
    await withProof((proof) => api(`/academics/events/${encodeURIComponent(e.id)}/delete`, { method: 'POST', body: { ...proof } }));
    toast(t('academics.deleted'));
    await loadEvents();
  });
}
