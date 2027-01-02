// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';

let seq = 0;
const nextId = (prefix) => `${prefix}-${(seq += 1)}`;
const moreButtons = new WeakMap();
const clamps = new Map();
let watching = false;

function measureAll() {
  for (const [box, measure] of clamps) {
    if (box.isConnected) measure();
    else clamps.delete(box);
  }
}

function watchStyles() {
  if (watching || typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.head) return;
  watching = true;
  let queued = false;
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      measureAll();
    });
  };
  new MutationObserver(soon).observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['media', 'disabled', 'href'] });
  if (document.fonts && typeof document.fonts.addEventListener === 'function') document.fonts.addEventListener('loadingdone', soon);
}

export function clampText(content, { lines = 4, className = '' } = {}) {
  const text = h('div', { class: `rv-clamp__text ${className}`.trim(), id: nextId('rv-text') }, content);
  const button = h('button', { type: 'button', class: 'rv-toggle', 'aria-expanded': 'false', 'aria-controls': text.id, hidden: true }, t('reveal.more'));
  const box = h('div', { class: `rv-clamp is-clamped${lines === 2 ? ' rv-clamp--2' : ''}` }, text, button);
  button.addEventListener('click', () => {
    const open = !box.classList.contains('is-open');
    box.classList.toggle('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = t(open ? 'reveal.less' : 'reveal.more');
  });
  const measure = () => {
    if (box.classList.contains('is-open') || !text.clientHeight) return;
    button.hidden = text.scrollHeight <= text.clientHeight + 1;
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(text);
  else requestAnimationFrame(measure);
  clamps.set(box, measure);
  watchStyles();
  return box;
}

export function showMore(list, { step = 10, keep = () => false, after = list } = {}) {
  const old = moreButtons.get(list);
  if (old) old.remove();
  moreButtons.delete(list);
  const items = [...list.children];
  if (items.length <= step + 2) return null;
  let shown = 0;
  const rest = [];
  for (const item of items) {
    if (shown < step || keep(item)) {
      shown += 1;
      continue;
    }
    item.hidden = true;
    item.dataset.rvFolded = '';
    rest.push(item);
  }
  if (!rest.length) return null;
  const button = h('button', { type: 'button', class: 'btn btn--soft btn--sm rv-list-more' });
  const label = () => { button.textContent = t('reveal.showMore', { n: rest.length }); };
  label();
  button.addEventListener('click', () => {
    const next = rest.splice(0, step);
    next.forEach((item) => {
      item.hidden = false;
      delete item.dataset.rvFolded;
    });
    if (next[0]) {
      next[0].setAttribute('tabindex', '-1');
      next[0].focus({ preventScroll: false });
    }
    if (rest.length) label();
    else {
      button.remove();
      moreButtons.delete(list);
    }
  });
  after.after(button);
  moreButtons.set(list, button);
  return button;
}

export function sectionsOf(nodes, { heading = /^H[2-4]$/, open = 0, idPrefix = '' } = {}) {
  const out = [];
  let current = null;
  let count = 0;
  for (const node of nodes) {
    if (node.nodeType === 1 && heading.test(node.tagName)) {
      const body = h('div', { class: 'rv-sec__body' });
      current = h('details', { class: 'rv-sec', id: idPrefix ? `${idPrefix}-${count + 1}` : null, open: count < open }, h('summary', {}, node), body);
      out.push(current);
      count += 1;
    } else if (current) current.lastChild.append(node);
    else out.push(node);
  }
  return count >= 4 ? out : nodes;
}

export function whenNear(el, build, { margin = '200px' } = {}) {
  if (typeof IntersectionObserver !== 'function') {
    build();
    return;
  }
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    build();
  }, { rootMargin: margin });
  seen.observe(el);
}

function openFor(doc, hash) {
  if (!hash || hash.length < 2) return;
  const target = doc.getElementById(decodeURIComponent(hash.slice(1)));
  const sec = target && target.closest('.rv-sec');
  if (!sec) return;
  sec.open = true;
  doc.querySelectorAll('.rv-sec.is-target').forEach((s) => s.classList.remove('is-target'));
  sec.classList.add('is-target');
}

export function enhanceDoc(root = document, { wide = '(min-width: 64rem)' } = {}) {
  const sections = [...root.querySelectorAll('.rv-sec')];
  if (!sections.length) return;
  const all = root.querySelector('.rv-all');
  const sync = () => {
    if (!all) return;
    const every = sections.every((s) => s.open);
    all.setAttribute('aria-expanded', String(every));
    all.textContent = t(every ? 'reveal.closeAll' : 'reveal.openAll');
  };
  if (all) {
    all.hidden = false;
    all.addEventListener('click', () => {
      const open = !sections.every((s) => s.open);
      sections.forEach((s) => { s.open = open; });
      sync();
    });
  }
  sections.forEach((s) => s.addEventListener('toggle', sync));
  const toc = root.querySelector('details.rv-toc');
  if (toc && window.matchMedia && window.matchMedia(wide).matches) toc.open = true;
  root.querySelectorAll('.rv-toc a[href^="#"]').forEach((a) => a.addEventListener('click', () => openFor(document, a.getAttribute('href'))));
  addEventListener('hashchange', () => openFor(document, location.hash));
  openFor(document, location.hash);
  const opened = new Set();
  addEventListener('beforeprint', () => {
    sections.forEach((s) => {
      if (!s.open) {
        opened.add(s);
        s.open = true;
      }
    });
  });
  addEventListener('afterprint', () => {
    opened.forEach((s) => { s.open = false; });
    opened.clear();
    sync();
  });
  sync();
}
