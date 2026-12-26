// Sign-in, second step: after the password, ask for the 6-digit code from the authenticator app
// (or a backup code). Shown in place of the sign-in form.
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText, attemptsText } from '../core/errors.js';

const ERRORS = {
  wrong_code: 'twofactor.error.wrong',
  two_factor_expired: 'twofactor.error.expired',
};

/** Replaces `form` with the code step. onDone() runs once signed in. */
export function showCodeStep(form, { onDone, demoPass = false }) {
  const input = h('input', {
    class: 'field__input code-input', id: 'tf-code', inputmode: 'numeric', autocomplete: 'one-time-code',
    maxlength: 12, spellcheck: 'false', autocapitalize: 'off', 'aria-describedby': 'tf-hint',
  });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn--primary btn--lg btn--block', type: 'submit' }, t('twofactor.verify'));
  const back = h('button', { class: 'btn btn--outline btn--block', type: 'button', onclick: () => location.replace('/login') }, t('twofactor.back'));
  const demo = demoPass ? demoPassBox(error, onDone) : null;
  const step = h('form', { class: 'auth__form', id: 'tf-form', novalidate: true },
    h('h2', { class: 'tf-title' }, t('twofactor.stepTitle')),
    h('div', { class: 'field' },
      h('label', { class: 'field__label', for: 'tf-code' }, t('twofactor.code')),
      input,
      h('p', { class: 'field__hint', id: 'tf-hint' }, t('twofactor.codeHint'))),
    error,
    submit,
    ...(demo ? [demo] : []),
    back,
  );
  step.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const code = input.value.trim();
    if (!code) {
      input.focus();
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    try {
      await api('/auth/2fa', { method: 'POST', body: { code }, redirectOn401: false });
      onDone();
    } catch (err) {
      error.textContent = err.code === 'too_many_attempts' ? attemptsText(err) : demoPass && err.code === 'wrong_code' ? t('twofactor.error.wrongDemo') : ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
      error.hidden = false;
      input.select();
      if (err.code === 'two_factor_expired') submit.disabled = true;
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  form.replaceWith(step);
  input.focus();
}

function demoPassBox(error, onDone) {
  const pass = h('button', {
    class: 'btn btn--outline btn--block',
    type: 'button',
    id: 'tf-demo-pass',
    'aria-describedby': 'tf-demo-hint',
    onclick: async () => {
      error.hidden = true;
      pass.setAttribute('aria-busy', 'true');
      try {
        const res = await api('/auth/2fa/demo-pass', { method: 'POST', body: {}, redirectOn401: false });
        onDone(res.home);
      } catch (err) {
        error.textContent = err.code === 'too_many_attempts' ? attemptsText(err) : ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
        error.hidden = false;
        if (err.code === 'two_factor_expired') pass.disabled = true;
      } finally {
        pass.removeAttribute('aria-busy');
      }
    },
  }, t('twofactor.demoPass'));
  return h('div', { class: 'field' },
    pass,
    h('p', { class: 'field__hint', id: 'tf-demo-hint' }, t('twofactor.demoPassHint')));
}
