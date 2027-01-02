// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h, icon } from './dom.js';
import { t, hasText } from './i18n.js';
import { errorText } from './errors.js';

const WAIT_BEFORE_NOTE_MS = 400;
const WORDS_LATE_MS = 100;
let waiting = 0;
let note = null;

const seen = (el) => el.getClientRects().length > 0;
const anySeen = (selector) => [...document.querySelectorAll(selector)].some(seen);

export const canRetry = (err) => !err || !err.status || err.status === 429 || err.status >= 500;

function showNote() {
  if (note || !waiting || anySeen('.app-main .skeleton')) return;
  if (!hasText('common.loading')) {
    setTimeout(showNote, WORDS_LATE_MS);
    return;
  }
  note = h('p', { class: 'page-loading', role: 'status' }, h('span', { class: 'page-loading__dot', 'aria-hidden': 'true' }), t('common.loading'));
  document.body.append(note);
}

export function startWaiting() {
  waiting += 1;
  const timer = setTimeout(showNote, WAIT_BEFORE_NOTE_MS);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    waiting -= 1;
    if (waiting || !note) return;
    note.remove();
    note = null;
  };
}

export function problemBox(err, onRetry) {
  const again = canRetry(err) ? h('button', { type: 'button', class: 'btn btn--outline', 'data-retry': '' }, icon('refresh'), t('common.retry')) : null;
  if (again) again.addEventListener('click', onRetry);
  return h('div', { class: 'empty' }, h('p', { role: 'alert' }, errorText(err)), again);
}

export function showPageProblem(err, { whole = false } = {}) {
  const main = document.querySelector('.app-main');
  if (!main || document.getElementById('page-problem')) return Boolean(main);
  if (!whole && anySeen('.app-main [data-retry]')) return true;
  const box = h('div', { class: 'container page-problem', id: 'page-problem' }, problemBox(err, () => location.reload()));
  const head = main.querySelector('.topbar');
  if (whole) for (const part of main.children) if (part !== head) part.hidden = true;
  for (const said of main.querySelectorAll('[id$="-message"]')) if (said.textContent === errorText(err)) said.hidden = true;
  if (head) head.after(box);
  else main.prepend(box);
  return true;
}
