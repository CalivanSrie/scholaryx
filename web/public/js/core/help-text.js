// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h } from './dom.js';
import { t } from './i18n.js';

const HELP = /(?:__|-)(?:intro|hint|help|lead)$/;
const FULL = '[role="alert"], [role="status"], [data-full], dialog, details, table';
const MIN_LINES = 3;
const watched = new WeakSet();

export function isHelp(el) {
  return el.tagName === 'P' && [...el.classList].some((c) => HELP.test(c)) && !el.querySelector('a, button, input, select, textarea, code, br') && !el.matches('[role], [aria-live], [data-full]') && !el.parentElement.closest(FULL);
}

export function linesOf(el) {
  const style = getComputedStyle(el);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
  return Math.round((el.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / line);
}

let seq = 0;

function fold(el) {
  if (!el.id) el.id = `help-${(seq += 1)}`;
  const button = h('button', { type: 'button', class: 'help-fold__more', 'aria-expanded': 'false', 'aria-controls': el.id }, t('reveal.more'));
  const box = h('div', { class: 'help-fold' });
  el.before(box);
  box.append(el, button);
  button.addEventListener('click', () => {
    const open = box.classList.toggle('is-open');
    button.setAttribute('aria-expanded', String(open));
    button.textContent = t(open ? 'reveal.less' : 'reveal.more');
  });
  new MutationObserver(() => {
    box.classList.add('is-open');
    button.hidden = true;
  }).observe(el, { childList: true, characterData: true, subtree: true });
}

export function foldHelp(root) {
  const fresh = [...root.querySelectorAll('p[class]')].filter((el) => !watched.has(el) && el.textContent.trim() && isHelp(el) && el.getClientRects().length);
  const long = fresh.filter((el) => linesOf(el) >= MIN_LINES);
  fresh.forEach((el) => watched.add(el));
  long.forEach(fold);
  return long.length;
}

export function setUpHelpText(main = document.querySelector('.app-main')) {
  if (!main) return;
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      foldHelp(main);
    });
  };
  new MutationObserver(soon).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  soon();
}
