// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT

import { h, icon } from './dom.js';
import { t } from './i18n.js';

const ROW = '.topbar .staff-tabs:not([data-sections])';
const PHONE = '(max-width: 959.98px)';
export const PHONE_TABS = 4;
export const PHONE_SHOWN = 3;

const isTab = (el) => el.matches('[role="tab"], a');
const isCurrent = (el) => el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') === 'page';

export function pickShown(count, current, phone) {
  if (!phone || count <= PHONE_TABS) return null;
  const keep = Array.from({ length: PHONE_SHOWN }, (_, i) => i);
  if (current >= PHONE_SHOWN) keep[PHONE_SHOWN - 1] = current;
  return keep;
}

let made = 0;
const bars = new WeakMap();

function barOf(row) {
  if (bars.has(row)) return bars.get(row);
  made += 1;
  const id = `tab-more-${made}`;
  const button = h('button', { type: 'button', class: 'tab-more__button', 'aria-expanded': 'false', 'aria-controls': id },
    h('span', {}, t('tabs.more')), icon('chevron-down', 'icon--sm'));
  const list = h('ul', { class: 'tab-more__list', id, hidden: true });
  const more = h('div', { class: 'tab-more', hidden: true }, button, list);
  const bar = h('div', { class: 'tab-bar' });
  row.before(bar);
  bar.append(row, more);
  const state = { row, bar, more, button, list };
  bars.set(row, state);
  const close = (back) => {
    if (list.hidden) return;
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (back) button.focus();
  };
  state.close = close;
  button.addEventListener('click', () => {
    if (!list.hidden) {
      close(false);
      return;
    }
    list.replaceChildren(...state.hiddenTabs().map((tab) => {
      const item = h('button', { type: 'button', class: 'tab-more__item' }, tab.textContent.trim());
      item.addEventListener('click', () => {
        close(false);
        tab.click();
        layout(state);
        tab.focus();
      });
      return h('li', {}, item);
    }));
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const first = list.querySelector('button');
    if (first) first.focus();
  });
  more.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || list.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  more.addEventListener('focusout', (event) => {
    if (!more.contains(event.relatedTarget)) close(false);
  });
  state.hiddenTabs = () => [...row.children].filter((el) => el.hasAttribute('data-overflow'));
  return state;
}

export function dropOne(keep, current) {
  const at = keep.findLastIndex((i) => i !== current);
  return keep.length > 1 && at >= 0 ? keep.filter((_, i) => i !== at) : null;
}

function apply(state, tabs, keep) {
  [...state.row.children].forEach((el) => {
    const out = Boolean(keep) && tabs.includes(el) && !keep.includes(tabs.indexOf(el));
    if (el.hasAttribute('data-overflow') !== out) el.toggleAttribute('data-overflow', out);
  });
  if (state.more.hidden !== !keep) state.more.hidden = !keep;
}

function layout(state) {
  const { row } = state;
  const phone = row.ownerDocument.defaultView.matchMedia(PHONE).matches;
  const tabs = [...row.children].filter((el) => isTab(el) && !el.hidden);
  const current = tabs.findIndex(isCurrent);
  let keep = row.hidden || tabs.length < 2 ? null : pickShown(tabs.length, current, phone);
  apply(state, tabs, keep);
  if (phone && !row.hidden && tabs.length > 1 && row.clientWidth > 0) {
    const tight = () => row.scrollWidth > row.clientWidth + 1;
    if (!keep && tight()) {
      keep = tabs.map((_, i) => i);
      apply(state, tabs, keep);
    }
    while (keep && tight()) {
      const next = dropOne(keep, current);
      if (!next) break;
      keep = next;
      apply(state, tabs, keep);
    }
  }
  if (!keep) state.close(false);
}

export function setUpTabMore(doc = document) {
  const root = doc.documentElement;
  if (root.dataset.tabMore) return;
  root.dataset.tabMore = '1';
  const win = doc.defaultView;
  const all = () => doc.querySelectorAll(ROW).forEach((row) => layout(barOf(row)));
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      all();
    });
  };
  doc.addEventListener('scx:tablayout', (event) => {
    const row = event.target;
    if (row && row.nodeType === 1 && row.matches(ROW)) layout(barOf(row));
  });
  doc.addEventListener('click', (event) => {
    doc.querySelectorAll(ROW).forEach((row) => {
      const state = bars.get(row);
      if (state && !state.more.contains(event.target)) state.close(false);
    });
  });
  win.matchMedia(PHONE).addEventListener('change', all);
  win.addEventListener('resize', soon, { passive: true });
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(all, () => {});
  new win.MutationObserver((changes) => {
    if (changes.some((c) => c.target.nodeType === 1 && (c.target.matches(ROW) || (c.target.parentElement && c.target.parentElement.matches(ROW))))) soon();
  }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected', 'aria-current', 'hidden'] });
  all();
}
