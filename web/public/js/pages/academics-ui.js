import { h, icon } from '../core/dom.js';
import { t, pick, hasText, langLabel, requiredLanguage } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { toast } from '../core/toast.js';
import { api } from '../core/api.js';
import { pager as pagerBar } from '../components/pager.js';
import { confirmBox } from '../components/confirm.js';
import { detailOf, usesText } from './section-uses.js';

export const PAGE = 25;

const ERRORS = {
  out_of_scope: 'academics.error.outOfScope',
  term_exists: 'academics.error.termExists',
  term_in_use: 'academics.error.termInUse',
  course_exists: 'academics.error.courseExists',
  curriculum_exists: 'academics.error.curriculumExists',
  section_exists: 'academics.error.sectionExists',
  section_full: 'academics.error.sectionFull',
  sign_in_again: 'proof.signInAgain',
};

const IN_USE = { section_in_use: 'academics.error.sectionInUse', term_in_use: 'academics.error.termHasData' };

export function errorFor(err) {
  const uses = err && IN_USE[err.code] ? usesText((detailOf(err) || {}).uses) : '';
  if (uses) return t(IN_USE[err.code], { list: uses });
  return err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
}

export function fieldText(code) {
  const [base, detail = ''] = String(code || '').split(':');
  const key = `academics.field.${base}`;
  return hasText(key) ? t(key, { code: detail }) : t('academics.field.invalid');
}

export const state = { overview: null, units: [], unitById: new Map() };

export function setOverview(data) {
  state.overview = data;
  state.units = data.units || [];
  state.unitById = new Map(state.units.map((u) => [u.id, u]));
}

export const termClosed = (termId) => Boolean(state.overview) && (state.overview.terms || []).some((x) => x.id === termId && x.status === 'closed');

export const closedNote = () => h('p', { class: 'ac-term-note', role: 'note' }, t('academics.termClosedNote'));

export async function saveAfterAsking(send, code, ask) {
  let extra = {};
  for (;;) {
    try {
      return await send(extra);
    } catch (err) {
      const found = err && err.code === code ? detailOf(err) : null;
      if (!found) throw err;
      const { message, confirmLabel, answer } = ask(found);
      if (!(await confirmBox(message, { confirmLabel }))) throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
      extra = answer;
    }
  }
}

export const unitName = (id) => {
  if (!id) return t('academics.wholeUniversity');
  const u = state.unitById.get(id);
  return u ? pick(u.name) || u.code : id;
};

export function canManageUnit(unitId) {
  const o = state.overview;
  if (!o || !o.can.manage) return false;
  if (o.manageable === null) return true;
  return Boolean(unitId) && o.manageable.includes(unitId);
}

export const manageable = () => Boolean(state.overview && state.overview.can.manage);

export function unitSelect(id, value, { allowWhole = true, onlyManaged = true, emptyLabel = '' } = {}) {
  const o = state.overview;
  const managed = (u) => !onlyManaged || !o || o.manageable === null || o.manageable.includes(u.id);
  const options = [];
  if (allowWhole && (!onlyManaged || (o && o.manageable === null))) options.push(h('option', { value: '', selected: !value }, emptyLabel || t('academics.wholeUniversity')));
  for (const u of state.units) {
    if (u.id === (o && o.rootId) || !managed(u)) continue;
    options.push(h('option', { value: u.id, selected: u.id === value }, `${pick(u.name) || u.code} (${u.code})`));
  }
  return h('select', { class: 'field__input', id }, options);
}

export function input(id, value, attrs = {}) {
  return h('input', { class: 'field__input', id, value: value == null ? '' : String(value), autocomplete: 'off', ...attrs });
}

export function field(id, label, control, hint = '') {
  const lang = (/-(en|th)$/.exec(id) || [])[1];
  return h('div', { class: 'field', ...(lang ? { 'data-lang': lang } : {}) },
    h('label', { class: 'field__label', for: id }, label),
    control,
    hint ? h('p', { class: 'field__hint' }, hint) : null,
    h('p', { class: 'field__error', id: `${id}-error`, hidden: true }));
}

export function pairFields(prefix, value, label, { max = 160, area = false, need = 'required' } = {}) {
  const v = value || {};
  const make = (lang) => (area
    ? h('textarea', { class: 'field__input field__input--area', id: `${prefix}-${lang}`, rows: 3, maxlength: max }, v[lang] || '')
    : input(`${prefix}-${lang}`, v[lang] || '', { maxlength: max }));
  const en = make('en');
  const th = make('th');
  return {
    nodes: [field(`${prefix}-en`, langLabel(label, 'en', { need }), en), field(`${prefix}-th`, langLabel(label, 'th', { need }), th)],
    value: () => ({ en: en.value.trim(), th: th.value.trim() }),
    first: requiredLanguage() === 'th' ? th : en,
  };
}

export function openForm({ title, intro = '', fields, submitLabel, onSubmit, errorMap = {}, wide = false, extra = null }) {
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, submitLabel || t('academics.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const dialog = h('dialog', { class: `sheet ac-sheet${wide ? ' ac-sheet--wide' : ''}`, 'aria-labelledby': 'ac-form-title' },
    h('form', { class: 'sheet__body', novalidate: true },
      h('h2', { class: 'sheet__title', id: 'ac-form-title' }, title),
      intro ? h('p', { class: 'sheet__intro' }, intro) : null,
      h('div', { class: 'ac-form-grid' }, fields),
      extra,
      formError,
      h('div', { class: 'sheet__actions' }, cancel, save)));
  const clear = () => {
    formError.hidden = true;
    dialog.querySelectorAll('.field__error').forEach((el) => { el.hidden = true; el.textContent = ''; });
    dialog.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  };
  const showFields = (map) => {
    let shown = 0;
    for (const [key, code] of Object.entries(map || {})) {
      const id = errorMap[key];
      const el = id && dialog.querySelector(`#${id}-error`);
      if (!el) continue;
      el.textContent = fieldText(code);
      el.hidden = false;
      const control = dialog.querySelector(`#${id}`);
      if (control) control.setAttribute('aria-invalid', 'true');
      shown += 1;
    }
    if (!shown) {
      formError.textContent = Object.values(map || {}).map(fieldText).join(' ') || t('academics.field.invalid');
      formError.hidden = false;
    }
  };
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    clear();
    save.setAttribute('aria-busy', 'true');
    try {
      await onSubmit();
      dialog.close();
    } catch (err) {
      if (err && err.code === 'cancelled') return;
      if (err && err.code === 'invalid_fields') showFields(err.data && err.data.fields);
      else {
        formError.textContent = errorFor(err);
        formError.hidden = false;
      }
    } finally {
      save.removeAttribute('aria-busy');
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  const first = dialog.querySelector('input:not([type="hidden"]):not([disabled]), select, textarea');
  if (first) first.focus();
  return dialog;
}

export function rowCard({ title, sub = [], tags = [], actions = [], onOpen = null }) {
  const head = onOpen
    ? h('button', { type: 'button', class: 'ac-row__open' }, title)
    : h('span', {}, title);
  if (onOpen) head.addEventListener('click', onOpen);
  return h('li', { class: 'row-card ac-row' },
    h('div', {},
      h('p', { class: 'row-card__title' }, head, tags.filter(Boolean).map((x) => h('span', { class: 'ac-tag' }, x))),
      sub.filter(Boolean).map((line) => h('p', { class: 'row-card__sub' }, line))),
    actions.length ? h('div', { class: 'row-card__actions' }, actions) : null);
}

export function smallButton(label, onClick, { tone = 'btn--outline', iconName = '' } = {}) {
  const b = h('button', { type: 'button', class: `btn ${tone} btn--sm` }, iconName ? icon(iconName) : null, h('span', {}, label));
  b.addEventListener('click', () => onClick(b));
  return b;
}

export async function busy(button, fn) {
  button.setAttribute('aria-busy', 'true');
  try {
    return await fn();
  } catch (err) {
    if (!err || err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
    return null;
  } finally {
    button.removeAttribute('aria-busy');
  }
}

export function pager({ offset, more, count, onPage }) {
  if (!offset && !more) return null;
  return pagerBar({ offset, size: PAGE, more, shown: count, go: onPage, label: 'academics.pages', keys: { prev: 'academics.prev', next: 'academics.next', of: 'academics.showing' } });
}

export const termLabel = (term) => (term ? pick(term.name) || term.id : '');

export function termOptions(terms, selected, { any = false, plain = false } = {}) {
  return [
    any ? h('option', { value: '', selected: !selected }, t('academics.allTerms')) : null,
    ...[...terms].reverse().map((term) => h('option', { value: term.id, selected: term.id === selected }, plain ? termLabel(term) : `${termLabel(term)} (${term.id})`)),
  ];
}

let termsLoad = null;

export function loadTerms() {
  if (!termsLoad) {
    termsLoad = api('/academics/terms')
      .then((data) => ({ terms: data.terms || [], currentTermId: data.currentTermId || '' }))
      .catch(() => {
        termsLoad = null;
        return { terms: [], currentTermId: '', failed: true };
      });
  }
  return termsLoad;
}

export const termsNote = (failed) => (failed ? h('p', { class: 'field__hint', role: 'status' }, t('academics.terms.notLoaded')) : null);

export function termPicker(id, terms, selected = '', { any = false } = {}) {
  const list = terms || [];
  if (!list.length) return h('input', { class: 'field__input', id, type: 'text', maxlength: '13', autocomplete: 'off', placeholder: '2569-1', value: selected || '' });
  const known = !selected || list.some((term) => term.id === selected);
  return h('select', { class: 'field__input', id },
    known ? null : h('option', { value: selected, selected: true }, selected),
    termOptions(list, selected, { any }));
}

export const dayName = (day) => t(`academics.day.${day}`);

export function meetingText(m) {
  return `${dayName(m.day)} ${m.start}–${m.end}${m.room ? ` · ${m.room}` : ''}`;
}

export const scheduleLines = (schedule) => (schedule || []).map(meetingText);

export const peopleText = (list) => (list || []).map((p) => p.name).filter(Boolean).join(', ');

export function toolbar(...children) {
  return h('div', { class: 'ac-toolbar' }, children);
}

export function list() {
  return h('ul', { class: 'staff-list ac-list', 'aria-live': 'polite' });
}
