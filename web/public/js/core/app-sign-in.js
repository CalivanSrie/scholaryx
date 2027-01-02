// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from './api.js';
import { inApp } from './app-shell.js';
import { h } from './dom.js';
import { t } from './i18n.js';

const STUCK_MS = 2500;

export const isCode = (value) => /^[A-Za-z0-9_-]{43}$/.test(value);

function native() {
  const cap = window.Capacitor;
  if (!inApp || !cap || typeof cap.nativePromise !== 'function' || !(cap.PluginHeaders || []).some((p) => p && p.name === 'ScxSignIn')) return null;
  return (method, options = {}) => cap.nativePromise('ScxSignIn', method, options);
}

export function starter() {
  const ask = native();
  return ask && ((next) => ask('start', { next }));
}

export async function finish(code) {
  const { proof = '', next = '' } = await native()('finish');
  const opened = await api('/auth/sso/app', { method: 'POST', body: { code, proof }, redirectOn401: false });
  return { ...opened, next };
}

export function wayBack(app, code = '') {
  const key = isCode(code) ? `?code=${code}` : '';
  const stuck = h('p', { class: 'field__hint', id: 'app-stuck', role: 'status' });
  const button = h('a', {
    class: `btn btn--block ${key ? 'btn--primary btn--lg' : 'btn--outline'}`, id: 'back-to-app',
    href: `intent://signed-in${key}#Intent;scheme=scholaryx;package=${app};end`,
    onclick: () => setTimeout(() => { if (document.visibilityState === 'visible') stuck.textContent = t('login.app.stuck'); }, STUCK_MS),
  }, t('login.app.open'));
  return [button, stuck];
}

export function showWayBack(form, app, code) {
  const [button, stuck] = wayBack(app, code);
  form.replaceWith(h('div', { class: 'auth__form', id: 'app-return' },
    h('h2', { class: 'tf-title' }, t('login.app.title')),
    h('p', { class: 'field__hint', id: 'app-return-hint' }, t('login.app.text')),
    button,
    stuck));
  button.setAttribute('aria-describedby', 'app-return-hint');
  button.focus();
}
