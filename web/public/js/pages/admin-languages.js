import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const ERRORS = { languages_none: 'languages.error.none', default_not_enabled: 'languages.error.defaultOff', sign_in_again: 'proof.signInAgain' };
const state = { data: null, enabled: [], default: '', missing: {}, onChange: () => {} };

const nameOf = (code) => {
  const l = state.data.languages.find((x) => x.code === code);
  return l ? pick(l.name) : code;
};
const changed = () => state.default !== state.data.default || state.enabled.join() !== state.data.enabled.join();
const ordered = (list) => state.data.languages.map((l) => l.code).filter((c) => list.includes(c));

export async function setUpLanguages({ onChange } = {}) {
  const section = $('#languages');
  if (!section) return;
  state.onChange = onChange || (() => {});
  state.data = await api('/admin/languages');
  reset();
  render();
  section.hidden = false;
  $('#languages-save').addEventListener('click', save);
}

function reset() {
  state.enabled = [...state.data.enabled];
  state.default = state.data.default;
}

async function missingFor(code) {
  if (code in state.missing) return state.missing[code];
  state.missing[code] = null;
  try {
    const r = await api(`/admin/translate/missing?lang=${encodeURIComponent(code)}`, { background: true });
    state.missing[code] = r && Number.isInteger(r.count) ? r.count : null;
  } catch {
    state.missing[code] = null;
  }
  return state.missing[code];
}

async function showMissing() {
  const note = $('#languages-note');
  const off = state.data.enabled.filter((c) => !state.enabled.includes(c));
  const lines = [];
  for (const code of off) {
    if (code !== 'th' && code !== 'en') continue;
    const left = state.enabled.includes(code === 'th' ? 'en' : 'th') ? (code === 'th' ? 'en' : 'th') : state.default;
    const count = await missingFor(left);
    if (count) lines.push(t('languages.missing', { n: count, lang: nameOf(left) }));
  }
  note.textContent = lines.join(' ');
  note.hidden = !lines.length;
}

function row(l) {
  const id = `lang-${l.code}`;
  const on = state.enabled.includes(l.code);
  const isDefault = state.default === l.code;
  const lastOne = on && state.enabled.length === 1;
  const hint = isDefault ? t('languages.isDefault') : lastOne ? t('languages.lastOne') : '';
  const sw = h('label', { class: 'switch systems__switch' },
    h('input', {
      type: 'checkbox', id, checked: on, disabled: isDefault || lastOne, 'aria-describedby': `${id}-text`,
      onchange: (e) => {
        state.enabled = e.target.checked ? ordered([...state.enabled, l.code]) : state.enabled.filter((c) => c !== l.code);
        render();
        showMissing();
        document.getElementById(id).focus();
      },
    }),
    h('span', { class: 'switch__track', 'aria-hidden': 'true' }),
    h('span', { class: 'visually-hidden' }, pick(l.name)));
  const radio = h('label', { class: 'languages__default' },
    h('input', {
      type: 'radio', name: 'languages-default', value: l.code, checked: isDefault, disabled: !on,
      onchange: () => {
        state.default = l.code;
        render();
        document.querySelector(`input[name="languages-default"][value="${l.code}"]`).focus();
      },
    }),
    h('span', {}, t('languages.default')));
  const native = l.native && l.native !== pick(l.name) ? l.native : '';
  return h('li', { class: `systems__row languages__row${on ? '' : ' systems__row--off'}` },
    h('div', { class: 'systems__text', id: `${id}-text` },
      h('p', { class: 'systems__name', lang: l.code }, pick(l.name), native ? h('span', { class: 'languages__native', lang: l.code }, native) : null),
      hint ? h('p', { class: 'systems__desc' }, hint) : null),
    h('div', { class: 'languages__controls' }, radio, sw));
}

function render() {
  $('#languages-list').replaceChildren(...state.data.languages.map(row));
  $('#languages-save').disabled = !changed();
}

async function save() {
  if (!changed()) {
    toast(t('languages.noChanges'));
    return;
  }
  const off = state.data.enabled.filter((c) => !state.enabled.includes(c));
  if (off.length && !(await confirmBox(t('languages.offText'), {
    title: t('languages.offTitle', { list: off.map(nameOf).join(', ') }), confirmLabel: t('languages.offConfirm'), danger: true,
  }))) return;
  const button = $('#languages-save');
  const error = $('#languages-error');
  error.hidden = true;
  button.setAttribute('aria-busy', 'true');
  try {
    state.data = await withProof((proof) => api('/admin/languages', { method: 'POST', body: { enabled: state.enabled, default: state.default, ...proof } }));
    reset();
    render();
    await state.onChange();
    toast(t('languages.saved'));
    setTimeout(() => location.reload(), 1200);
  } catch (err) {
    if (err.code === 'cancelled') return;
    error.textContent = ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
    error.hidden = false;
  } finally {
    button.removeAttribute('aria-busy');
  }
}
