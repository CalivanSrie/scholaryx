// Asks for the password (or a two-step code) again before a sensitive change, when the server answers proof_needed.
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText, lockedText, attemptsText } from '../core/errors.js';

/** The message for a failed proof (wrong password or code, too many tries, a sign-in too old). */
export const proofErrorText = (err) => ({
  wrong_password: () => t('password.error.wrong'),
  wrong_code: () => t('twofactor.error.wrong'),
  two_factor_locked: () => lockedText(err),
  too_many_attempts: () => attemptsText(err),
  sign_in_again: () => t('proof.signInAgain'),
}[err && err.code] || (() => errorText(err)))();

/**
 * @param {{ how: 'password'|'code', run: (proof: object) => Promise<void>, onCancel: () => void }} opts
 * @returns {HTMLFormElement}
 */
export function proofForm({ how, run, onCancel, label = '', onCode = () => {} }) {
  let isCode = how === 'code';
  let given = {};
  const inputOf = () => h('input', isCode
    ? { class: 'field__input code-input', id: 'proof-input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 40, spellcheck: 'false', autocapitalize: 'off' }
    : { class: 'field__input', id: 'proof-input', type: 'password', autocomplete: 'current-password', maxlength: 256 });
  let input = inputOf();
  const askCode = () => {
    isCode = true;
    const next = inputOf();
    input.replaceWith(next);
    input = next;
    title.textContent = t('passkey.confirmCode');
    onCode();
    input.focus();
  };
  const title = h('label', { class: 'field__label', for: 'proof-input' }, label || t(isCode ? 'passkey.confirmCode' : 'passkey.confirmPassword'));
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const go = h('button', { type: 'submit', class: 'btn btn--primary' }, t('passkey.continue'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline', onclick: onCancel }, t('common.cancel'));
  const form = h('form', { class: 'tf-setup', novalidate: true },
    h('div', { class: 'field' },
      title,
      input),
    error,
    h('div', { class: 'tf-actions' }, cancel, go));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const value = isCode ? input.value.trim() : input.value;
    if (!value.trim()) {
      input.focus();
      return;
    }
    go.setAttribute('aria-busy', 'true');
    try {
      await run({ ...given, ...(isCode ? { code: value } : { password: value }) });
    } catch (err) {
      if (!isCode && err && err.code === 'proof_needed' && err.data && err.data.detail === 'code') {
        given = { password: value };
        askCode();
        return;
      }
      error.textContent = proofErrorText(err);
      error.hidden = false;
      input.select();
    } finally {
      go.removeAttribute('aria-busy');
    }
  });
  queueMicrotask(() => input.focus());
  return form;
}
