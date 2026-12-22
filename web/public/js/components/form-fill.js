// Fill in an online form (the questions staff set on a document). The server checks the answers again.
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';

let seq = 0;

/**
 * @param {object[]} fields  item.fields
 * @param {object} [answers] earlier answers (sending again after a fix)
 * @returns {{ el: HTMLElement, read: () => object|null, showErrors: (errors: object) => void }}
 *   read() returns the answers, or null after marking what is missing or wrong.
 */
export function formFill(fields, answers = {}) {
  const prefix = `ff${++seq}`;
  const parts = fields.map((f) => {
    const id = `${prefix}-${f.id}`;
    const error = h('p', { class: 'field__error', id: `${id}-err`, role: 'alert', hidden: true });
    const help = f.help ? h('p', { class: 'field__hint', id: `${id}-help` }, pick(f.help)) : null;
    const describedBy = [help ? `${id}-help` : '', `${id}-err`].filter(Boolean).join(' ');
    const label = h('label', { class: 'field__label', for: id }, pick(f.label), f.required ? h('span', { class: 'field__req', 'aria-hidden': 'true' }, ' *') : null);
    const old = answers[f.id];
    let input;
    switch (f.type) {
      case 'textarea':
        input = h('textarea', { class: 'field__input field__input--area', id, rows: 4, maxlength: 2000 });
        input.value = old || '';
        break;
      case 'number':
        input = h('input', { class: 'field__input', id, inputmode: 'decimal', maxlength: 30 });
        input.value = old || '';
        break;
      case 'date':
        input = h('input', { class: 'field__input', id, type: 'date' });
        input.value = old || '';
        break;
      case 'select':
        input = h('select', { class: 'field__input', id },
          h('option', { value: '' }, t('form.choose')),
          f.options.map((o, i) => h('option', { value: String(i), selected: old === i }, pick(o))));
        break;
      case 'checkbox':
        input = h('input', { type: 'checkbox', id, checked: old === true });
        break;
      default:
        input = h('input', { class: 'field__input', id, maxlength: 200 });
        input.value = old || '';
    }
    input.setAttribute('aria-describedby', describedBy);
    if (f.required) input.setAttribute('aria-required', 'true');
    const wrap = f.type === 'checkbox'
      ? h('div', { class: 'field field--check' }, h('label', { class: 'check', for: id }, input, h('span', {}, pick(f.label), f.required ? h('span', { class: 'field__req', 'aria-hidden': 'true' }, ' *') : null)), help, error)
      : h('div', { class: 'field' }, label, input, help, error);
    return { f, input, error, wrap };
  });

  const showErrors = (errors) => {
    let first = null;
    for (const p of parts) {
      const why = errors[p.f.id];
      p.error.hidden = !why;
      p.input.setAttribute('aria-invalid', why ? 'true' : 'false');
      if (why) {
        p.error.textContent = t(`form.error.${why}`);
        first = first || p.input;
      }
    }
    if (first) first.focus();
  };

  const read = () => {
    const out = {};
    const errors = {};
    for (const { f, input } of parts) {
      let v;
      if (f.type === 'checkbox') v = input.checked;
      else if (f.type === 'select') v = input.value === '' ? null : Number(input.value);
      else v = input.value.trim();
      if (f.required && (v === '' || v === null || v === false)) errors[f.id] = 'required';
      else if (f.type === 'number' && v && !/^-?\d+(\.\d+)?$/.test(v)) errors[f.id] = 'number';
      if (v !== '' && v !== null) out[f.id] = v;
    }
    showErrors(errors);
    return Object.keys(errors).length ? null : out;
  };

  return { el: h('div', { class: 'form-fill' }, parts.map((p) => p.wrap)), read, showErrors };
}
