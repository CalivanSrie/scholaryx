import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { api } from '../core/api.js';
import { errorText } from '../core/errors.js';
import { loadTerms, termPicker, termsNote } from './academics-ui.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { addImportButton } from '../components/import-panel.js';

const NUMBERS = [
  ['minCredits.regular', 0, 60], ['minCredits.summer', 0, 60], ['maxCredits.summer', 0, 60], ['probationMaxCredits', 0, 60],
  ['waitlist.max', 0, 500], ['waitlist.offerHours', 1, 168],
];
const SWITCHES = ['waitlist.enabled', 'holdSeats', 'dropKeepsHistory'];
const idOf = (key) => `rg-s-${key.replace('.', '-')}`;
const getPath = (obj, key) => key.split('.').reduce((o, k) => (o ? o[k] : undefined), obj);
const setPath = (obj, key, value) => {
  const [a, b] = key.split('.');
  if (b) obj[a] = { ...(obj[a] || {}), [b]: value };
  else obj[a] = value;
};

export function setUpSettings() {
  return async (box) => {
    let out;
    try {
      out = await api('/registration/settings');
    } catch (err) {
      box.replaceChildren(h('p', { class: 'rg-note', role: 'alert' }, errorText(err)));
      return;
    }
    const controls = new Map();
    const rows = NUMBERS.map(([key, min, max]) => {
      const el = h('input', { class: 'field__input', id: idOf(key), type: 'number', inputmode: 'numeric', min: String(min), max: String(max), step: '1', value: String(getPath(out.settings, key)) });
      controls.set(key, el);
      return h('div', { class: 'field' }, h('label', { class: 'field__label', for: idOf(key) }, t(`registration.settings.${key}`)), el);
    });
    const switches = SWITCHES.map((key) => {
      const el = h('input', { type: 'checkbox', id: idOf(key), checked: getPath(out.settings, key) === true });
      controls.set(key, el);
      return h('label', { class: 'rg-switch', for: idOf(key) }, el, h('span', {}, t(`registration.settings.${key}`)));
    });
    const message = h('p', { class: 'rg-note', 'aria-live': 'polite' });
    const save = h('button', { type: 'submit', class: 'btn btn--primary' }, icon('check'), h('span', {}, t('registration.settings.save')));
    const form = h('form', { method: 'post', class: 'rg-card', novalidate: true },
      h('h2', { class: 'section-title' }, t('registration.settings.title')),
      h('p', { class: 'rg-note' }, t('registration.settings.creditLimit', { n: out.creditLimit })),
      h('div', { class: 'rg-grid' }, rows), h('div', { class: 'rg-switches' }, switches),
      h('div', { class: 'rg-actions' }, save), message);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = {};
      for (const [key] of NUMBERS) setPath(body, key, Number(controls.get(key).value));
      for (const key of SWITCHES) setPath(body, key, controls.get(key).checked);
      save.setAttribute('aria-busy', 'true');
      try {
        await withProof((proof) => api('/registration/settings', { method: 'POST', body: { ...body, ...proof } }));
        message.textContent = '';
        toast(t('registration.settings.saved'));
      } catch (err) {
        message.textContent = err && err.data && err.data.fields ? t('registration.settings.invalid') : errorText(err);
      } finally {
        save.removeAttribute('aria-busy');
      }
    });
    box.replaceChildren(form);
  };
}

export function setUpImports(manage) {
  return async (box) => {
    const place = (label) => (button) => box.append(h('div', { class: 'rg-card' }, h('h2', { class: 'section-title' }, label), button));
    const { terms, currentTermId, failed } = await loadTerms();
    const term = termPicker('rg-i-term', terms, currentTermId);
    const exp = h('a', { class: 'btn btn--outline btn--sm', href: '#' }, icon('download'), h('span', {}, t('registration.imports.export')));
    exp.addEventListener('click', (event) => {
      if (!term.value.trim()) {
        event.preventDefault();
        term.focus();
        toast(t('academics.terms.typeFirst'), { tone: 'error' });
        return;
      }
      exp.href = `/api/imports/registration-results/export?termId=${encodeURIComponent(term.value.trim())}`;
    });
    box.replaceChildren(...[manage ? h('p', { class: 'rg-note' }, t('registration.imports.intro')) : null,
      h('div', { class: 'rg-card' }, h('h2', { class: 'section-title' }, t('registration.imports.results')), h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'rg-i-term' }, t('registration.term.label')), term, termsNote(failed)), exp)].filter(Boolean));
    if (!manage) return;
    await addImportButton({ type: 'registration-requests', place: place(t('registration.imports.requests')) });
    await addImportButton({ type: 'section-class-codes', place: place(t('registration.imports.classCodes')) });
  };
}
