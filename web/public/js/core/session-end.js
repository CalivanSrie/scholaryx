// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from './api.js';
import { APP_PAGES, inApp, dropPhoneFiles } from './app-shell.js';
import { h, icon } from './dom.js';
import { t } from './i18n.js';
import { toast } from './toast.js';
import { letGo } from './guards.js';

const GUEST = ['/login', '/forgot', '/reset', '/invite', '/verify'];
const NOT_WORK = '[type="search"], [type="password"], [type="hidden"]';
const NOT_FORM = '[role="search"], [method="get"], [data-no-guard]';
const NO_ANSWER_MS = 4000;
const ASK_AGAIN_MS = 30 * 1000;
const LONGEST_WAIT_MS = 2 ** 31 - 1;
const typed = new Set();
let person = '';
let dialog = null;
let covered = null;
let leaving = false;
let line = null;
let ending = null;
let over = false;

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

const isKept = (el) => Boolean(covered) && [...covered.out.values()].some((part) => part.el.contains(el));

export const hasTyped = () => [...typed].some((el) => (el.isConnected || isKept(el)) && filled(el));

const idOf = (me) => String((me.user && me.user.id) || '');

function watchEnd(me) {
  clearTimeout(ending);
  const left = Number(me.sessionEndsIn) * 1000;
  if (left > 0) ending = setTimeout(endReached, Math.min(left + 1000, LONGEST_WAIT_MS));
}

function endReached() {
  if (dialog || leaving) return;
  over = true;
  cover();
  takeOut();
  whoIsHere();
}

export function rememberPerson(me) {
  if (person) return;
  person = idOf(me);
  watchEnd(me);
  document.addEventListener('input', (event) => {
    const el = event.target;
    if (!el.matches || el.matches(NOT_WORK) || el.closest(NOT_FORM)) return;
    typed.add(el);
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (!dialog && document.visibilityState !== 'hidden') whoIsHere();
  });
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || dialog || leaving) return;
    cover();
    whoIsHere();
    setTimeout(() => { if (!dialog && !leaving) uncover(); }, NO_ANSWER_MS);
  });
  if (typeof BroadcastChannel !== 'function') return;
  line = new BroadcastChannel('scx-session');
  line.addEventListener('message', (event) => {
    if (dialog || !event.data || event.data.person !== person) whoIsHere();
  });
  tellTabs(person);
}

function tellTabs(who = '') {
  if (line) line.postMessage({ person: who });
}

function hide(el) {
  if (el === dialog || el.hasAttribute('hidden')) return false;
  el.setAttribute('hidden', '');
  if (covered.parts.has(el)) return false;
  covered.parts.add(el);
  covered.watch.observe(el, { attributes: true, attributeFilter: ['hidden'] });
  return true;
}

function cover() {
  if (covered) return;
  const watch = new MutationObserver(() => {
    const added = [...document.body.children].filter(hide);
    if (dialog && added.some((el) => el.matches('dialog[open]'))) {
      dialog.close();
      dialog.showModal();
    }
    if (covered && covered.out.size) takeOut();
  });
  covered = { parts: new Set(), out: new Map(), watch, focus: document.activeElement, top: window.scrollY };
  watch.observe(document.body, { childList: true });
  for (const el of document.body.children) hide(el);
}

function takeOut() {
  for (const el of [...document.body.children]) {
    if (el === dialog || covered.out.has(el)) continue;
    const all = [el, ...el.querySelectorAll('*')];
    const mark = h('span', { hidden: true });
    covered.out.set(mark, {
      el,
      modals: all.filter((x) => x.localName === 'dialog' && x.open),
      places: all.filter((x) => x.scrollTop || x.scrollLeft).map((x) => [x, x.scrollTop, x.scrollLeft]),
    });
    el.replaceWith(mark);
  }
}

function putBack(out, parts) {
  for (const [mark, { el }] of out) {
    if (mark.isConnected) mark.replaceWith(el);
    else document.body.append(el);
  }
  for (const el of parts) el.removeAttribute('hidden');
  for (const { modals, places } of out.values()) {
    for (const box of modals) {
      box.removeAttribute('open');
      box.showModal();
    }
    for (const [el, y, x] of places) Object.assign(el, { scrollTop: y, scrollLeft: x });
  }
}

function uncover() {
  if (!covered || over) return;
  const { parts, out, watch, focus, top } = covered;
  covered = null;
  watch.disconnect();
  putBack(out, parts);
  window.scrollTo({ top, behavior: 'instant' });
  if (focus && focus !== document.body && focus.isConnected) focus.focus({ preventScroll: true });
}

function leave(path) {
  if (leaving) return;
  leaving = true;
  cover();
  letGo();
  location.replace(path);
}

async function whoIsHere() {
  if (leaving) return;
  let me;
  try {
    me = await api('/me', { redirectOn401: false, background: !dialog });
  } catch (err) {
    if (err.status === 401) signInAgain(err, { told: true });
    else if (over && !dialog) {
      clearTimeout(ending);
      ending = setTimeout(endReached, ASK_AGAIN_MS);
    } else if (!dialog) uncover();
    return;
  }
  if (leaving) return;
  if (!person || idOf(me) !== person) {
    leave(me.home || '/home');
    return;
  }
  over = false;
  watchEnd(me);
  const box = dialog;
  dialog = null;
  if (box) {
    window.removeEventListener('focus', backAgain);
    document.removeEventListener('visibilitychange', backAgain);
    box.close();
    box.remove();
  }
  uncover();
  if (box) toast(t('session.back'));
}

function backAgain() {
  if (dialog && document.visibilityState !== 'hidden') whoIsHere();
}

export function signInAgain(err, { told = false } = {}) {
  if (dialog || leaving) return;
  if (!told) tellTabs();
  const path = signInPath(err && err.code === 'idle_timeout' ? 'idle' : 'ended');
  if (hasTyped()) askToSignIn(path);
  else leave(path);
}

export function signedOut() {
  dropPhoneFiles();
  tellTabs();
  if (hasTyped()) {
    if (!dialog) askToSignIn('/login');
    location.replace('/login');
  } else leave('/login');
}

function askToSignIn(path) {
  const box = h('dialog', { class: 'sheet sheet--confirm', role: 'alertdialog', closedby: 'none', 'aria-labelledby': 'session-title', 'aria-describedby': 'session-text' });
  const body = h('div', { class: 'sheet__body' },
    h('div', { class: 'confirm__head' },
      h('span', { class: 'confirm__icon', 'aria-hidden': 'true' }, icon('clock')),
      h('h2', { class: 'sheet__title', id: 'session-title' }, t('session.title'))),
    h('p', { class: 'sheet__intro', id: 'session-text' }, t('session.text')));
  const go = inApp ? h('a', { class: 'btn btn--outline', href: path }, t('session.otherWay'))
    : h('a', { class: 'btn btn--primary', href: '/login', target: '_blank', rel: 'noopener' }, t('session.newTab'));
  const actions = h('div', { class: 'sheet__actions' }, go);
  body.append(actions);
  box.append(body);
  dialog = box;
  box.addEventListener('cancel', (event) => event.preventDefault());
  box.addEventListener('close', () => { if (dialog === box && !box.open) box.showModal(); });
  window.addEventListener('focus', backAgain);
  document.addEventListener('visibilitychange', backAgain);
  cover();
  document.body.append(box);
  box.showModal();
  takeOut();
  go.focus();
  if (inApp) import('../components/sign-in-here.js').then((m) => m.signInHere(actions, { onDone: whoIsHere })).catch((err) => console.error(err));
}
