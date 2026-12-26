import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';

const NUMBERS = [['maxChoices', 1, 5], ['codeMinutes', 5, 10], ['confirmDays', 1, 30], ['retentionDays', 90, 1825]];

export const ready = (me) => Boolean(me.admissions && me.admissions.root);

function field(label, input, hint = '') {
  const id = `ao-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  if (input.type !== 'checkbox') input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : '');
}

export async function render(box, me, { say }) {
  const { settings: s } = await api('/admissions/settings');
  const inputs = {};
  for (const [key, min, max] of NUMBERS) inputs[key] = h('input', { type: 'number', min: String(min), max: String(max), step: '1', inputmode: 'numeric', value: String(s[key]) });
  const listing = h('input', { type: 'checkbox', checked: s.publicListing });
  const format = h('input', { type: 'text', maxlength: '40', value: s.studentIdFormat, autocomplete: 'off', spellcheck: 'false' });
  const error = h('p', { class: 'ao-warn', role: 'alert', hidden: true });
  const form = h('form', { method: 'post', class: 'ao-panel' },
    h('h2', { class: 'ao-title' }, t('admissions.office.settingsTitle')),
    h('div', { class: 'ao-grid' },
      ...NUMBERS.map(([key, min, max]) => field(t(`admissions.office.setting.${key}`), inputs[key], t('admissions.office.range', { min, max })))),
    h('label', { class: 'ao-check' }, listing, t('admissions.office.setting.publicListing')),
    field(t('admissions.office.setting.studentIdFormat'), format, t('admissions.office.formatHint')),
    error,
    h('div', { class: 'ao-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('admissions.office.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = { publicListing: listing.checked, studentIdFormat: format.value.trim() };
    for (const [key] of NUMBERS) body[key] = Number(inputs[key].value);
    try {
      await withProof((proof) => api('/admissions/settings', { method: 'POST', body: { ...body, ...proof } }));
      say(t('admissions.office.saved'));
    } catch (err) {
      error.textContent = err && err.code === 'invalid_fields' ? t('admissions.office.invalid') : errorText(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}
