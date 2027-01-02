// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText, attemptsText } from '../core/errors.js';
import { showCodeStep } from './two-factor-step.js';

const ERRORS = { invalid_credentials: 'login.error.invalid', account_disabled: 'login.error.disabled', demo_password_live: 'login.error.demoPassword', missing_fields: 'login.error.missing' };
const wordsFor = (err) => (err.code === 'too_many_attempts' ? attemptsText(err) : ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

export function signInHere(actions, { onDone }) {
  const name = h('input', { class: 'field__input', id: 'session-name', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false', required: true });
  const password = h('input', { class: 'field__input', id: 'session-password', type: 'password', autocomplete: 'current-password', required: true });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const form = h('form', { method: 'dialog', class: 'tf-setup', novalidate: true, 'data-no-guard': '' },
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'session-name' }, t('login.identifier')), name),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'session-password' }, t('login.password')), password),
    error);
  const refuse = (words, input) => {
    error.textContent = words;
    error.hidden = false;
    input.focus();
  };
  actions.replaceWith(form);
  actions.append(h('button', { type: 'submit', class: 'btn btn--primary' }, t('login.submit')));
  form.append(actions);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const identifier = name.value.trim();
    if (!identifier || !password.value) {
      refuse(t('login.error.missing'), identifier ? password : name);
      return;
    }
    try {
      const res = await api('/auth/login', { method: 'POST', body: { identifier, password: password.value }, redirectOn401: false });
      password.value = '';
      if (res.twoFactor) showCodeStep(form, { onDone, demoPass: res.demoPass === true });
      else onDone();
    } catch (err) {
      refuse(wordsFor(err), password);
    }
  });
  name.focus();
}
