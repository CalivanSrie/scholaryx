// The system's own "are you sure?" box, in place of the browser's window.confirm: same look as the rest of
// the app, in the app's language, keyboard friendly (Esc = cancel), and never blocked by the browser.
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';

let seq = 0;

/**
 * @param {string} message
 * @param {{ title?: string, confirmLabel?: string, cancelLabel?: string, danger?: boolean }} [options]
 * @returns {Promise<boolean>} true when confirmed
 */
export function confirmBox(message, { title = '', confirmLabel = '', cancelLabel = '', danger = false } = {}) {
  return new Promise((resolve) => {
    const id = `confirm-${++seq}`;
    const ok = h('button', { type: 'submit', class: `btn ${danger ? 'btn--danger' : 'btn--primary'}`, value: 'ok' },
      confirmLabel || t(danger ? 'common.confirmRemove' : 'common.confirm'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, cancelLabel || t('common.cancel'));
    const dialog = h('dialog', { class: 'sheet sheet--confirm', 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-text`, role: 'alertdialog' },
      h('form', { method: 'dialog', class: 'sheet__body' },
        h('div', { class: 'confirm__head' },
          h('span', { class: `confirm__icon${danger ? ' confirm__icon--danger' : ''}`, 'aria-hidden': 'true' }, icon(danger ? 'alert' : 'info')),
          h('h2', { class: 'sheet__title', id: `${id}-title` }, title || t(danger ? 'common.confirmRemoveTitle' : 'common.confirmTitle'))),
        h('p', { class: 'sheet__intro confirm__text', id: `${id}-text` }, message),
        h('div', { class: 'sheet__actions' }, cancel, ok)));
    let answer = false;
    ok.addEventListener('click', () => { answer = true; });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    // Safer default for removing things: the focus starts on "cancel".
    (danger ? cancel : ok).focus();
  });
}

export function choiceBox(message, { label = '', choices = [], title = '', confirmLabel = '', cancelLabel = '' } = {}) {
  return new Promise((resolve) => {
    const id = `choice-${++seq}`;
    const inputs = choices.map(({ value }) => h('input', { type: 'radio', name: id, value, required: true }));
    const error = h('p', { class: 'form-error', id: `${id}-error`, role: 'alert', hidden: true }, t('form.error.required'));
    const ok = h('button', { type: 'submit', class: 'btn btn--primary' }, confirmLabel || t('common.confirm'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, cancelLabel || t('common.cancel'));
    const form = h('form', { method: 'dialog', class: 'sheet__body', novalidate: true },
      h('div', { class: 'confirm__head' },
        h('span', { class: 'confirm__icon', 'aria-hidden': 'true' }, icon('info')),
        h('h2', { class: 'sheet__title', id: `${id}-title` }, title || t('common.confirmTitle'))),
      h('p', { class: 'sheet__intro confirm__text', id: `${id}-text` }, message),
      h('fieldset', { class: 'field confirm__choices', 'aria-describedby': `${id}-error` },
        h('legend', { class: 'field__label' }, label),
        ...choices.map(({ text }, i) => h('label', { class: 'confirm__choice' }, inputs[i], h('span', {}, text)))),
      error,
      h('div', { class: 'sheet__actions' }, cancel, ok));
    const dialog = h('dialog', { class: 'sheet sheet--confirm', 'aria-labelledby': `${id}-title`, 'aria-describedby': `${id}-text` }, form);
    let answer = null;
    form.addEventListener('submit', (event) => {
      const picked = inputs.find((input) => input.checked);
      if (!picked) {
        event.preventDefault();
        error.hidden = false;
        inputs[0].focus();
        return;
      }
      answer = picked.value;
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    inputs[0].focus();
  });
}

export function reasonBox(label, { title = '', confirmLabel = '', cancelLabel = '', danger = false, maxlength = 300 } = {}) {
  return new Promise((resolve) => {
    const id = `reason-${++seq}`;
    const input = h('textarea', { class: 'field__input field__input--area', id: `${id}-input`, maxlength, rows: 3, required: true, 'aria-describedby': `${id}-error` });
    const error = h('p', { class: 'form-error', id: `${id}-error`, role: 'alert', hidden: true }, t('form.error.required'));
    const ok = h('button', { type: 'submit', class: `btn ${danger ? 'btn--danger' : 'btn--primary'}` }, confirmLabel || t(danger ? 'common.confirmRemove' : 'common.confirm'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, cancelLabel || t('common.cancel'));
    const form = h('form', { method: 'dialog', class: 'sheet__body', novalidate: true },
      h('div', { class: 'confirm__head' },
        h('span', { class: `confirm__icon${danger ? ' confirm__icon--danger' : ''}`, 'aria-hidden': 'true' }, icon(danger ? 'alert' : 'info')),
        h('h2', { class: 'sheet__title', id: `${id}-title` }, title || t(danger ? 'common.confirmRemoveTitle' : 'common.confirmTitle'))),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: `${id}-input` }, label), input),
      error,
      h('div', { class: 'sheet__actions' }, cancel, ok));
    const dialog = h('dialog', { class: 'sheet sheet--confirm', 'aria-labelledby': `${id}-title` }, form);
    let answer = null;
    form.addEventListener('submit', (event) => {
      const text = input.value.trim();
      if (!text) {
        event.preventDefault();
        input.setAttribute('aria-invalid', 'true');
        error.hidden = false;
        input.focus();
        return;
      }
      answer = text;
    });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}
