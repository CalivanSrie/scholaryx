// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from './api.js';
import { APP_PAGES, inApp } from './app-shell.js';
import { h, icon } from './dom.js';
import { t } from './i18n.js';
import { toast } from './toast.js';
import { letGo } from './guards.js';

const GUEST = ['/login', '/forgot', '/reset', '/invite', '/verify'];
const NOT_WORK = '[type="search"], [type="password"], [type="hidden"]';
const NOT_FORM = '[role="search"], [method="get"], [data-no-guard]';
const typed = new Set();
let person = '';
let dialog = null;
let leaving = false;

export function backTo(value) {
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value) || value.length > 500) return '';
  let url;
  try {
    url = new URL(value, location.origin);
  } catch {
    return '';
  }
  if (url.origin !== location.origin || !APP_PAGES.includes(url.pathname) || GUEST.includes(url.pathname)) return '';
  return `${url.pathname}${url.search}${url.hash}`;
}

export function signInPath(reason) {
  const next = backTo(`${location.pathname}${location.search}${location.hash}`);
  return `/login?reason=${reason}${next ? `&next=${encodeURIComponent(next)}` : ''}`;
}

const filled = (el) => (el.type === 'checkbox' || el.type === 'radio' ? el.checked : 'value' in el ? el.value !== '' && el.value !== el.defaultValue : Boolean(el.textContent));

export const hasTyped = () => [...typed].some((el) => el.isConnected && filled(el));

export function rememberPerson(me) {
  if (person) return;
  person = String((me.user && me.user.id) || '');
  document.addEventListener('input', (event) => {
    const el = event.target;
    if (!el.matches || el.matches(NOT_WORK) || el.closest(NOT_FORM)) return;
    typed.add(el);
  }, true);
}

function leave(path) {
  if (leaving) return;
  leaving = true;
  location.replace(path);
}

async function backAgain() {
  if (!dialog || document.visibilityState === 'hidden') return;
  const me = await api('/me', { redirectOn401: false }).catch(() => null);
  if (!me || !dialog) return;
  if (!person || String((me.user && me.user.id) || '') !== person) {
    letGo();
    leave(me.home || '/home');
    return;
  }
  dialog.close();
  toast(t('session.back'));
}

export function signInAgain(err, { unattended = false } = {}) {
  const path = signInPath(err && err.code === 'idle_timeout' ? 'idle' : 'ended');
  if (unattended || !hasTyped()) {
    leave(path);
    return;
  }
  if (dialog) return;
  const stay = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.close'));
  const go = inApp ? h('a', { class: 'btn btn--primary', href: path }, t('error.signIn'))
    : h('a', { class: 'btn btn--primary', href: '/login', target: '_blank', rel: 'noopener' }, t('session.newTab'));
  dialog = h('dialog', { class: 'sheet sheet--confirm', role: 'alertdialog', 'aria-labelledby': 'session-title', 'aria-describedby': 'session-text' },
    h('div', { class: 'sheet__body' },
      h('div', { class: 'confirm__head' },
        h('span', { class: 'confirm__icon', 'aria-hidden': 'true' }, icon('clock')),
        h('h2', { class: 'sheet__title', id: 'session-title' }, t('session.title'))),
      h('p', { class: 'sheet__intro', id: 'session-text' }, t(inApp ? 'session.textApp' : 'session.text')),
      h('div', { class: 'sheet__actions' }, stay, go)));
  const box = dialog;
  stay.addEventListener('click', () => box.close());
  box.addEventListener('close', () => {
    box.remove();
    dialog = null;
    window.removeEventListener('focus', backAgain);
    document.removeEventListener('visibilitychange', backAgain);
  });
  window.addEventListener('focus', backAgain);
  document.addEventListener('visibilitychange', backAgain);
  document.body.append(box);
  box.showModal();
  go.focus();
}
