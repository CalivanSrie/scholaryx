// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT

const ROW = '.topbar .staff-tabs';
const CURRENT = ':scope > [aria-selected="true"], :scope > [aria-current="page"]';

export function markEdges(row) {
  const room = row.scrollWidth - row.clientWidth;
  const at = Math.abs(row.scrollLeft);
  row.toggleAttribute('data-more-start', room > 1 && at > 1);
  row.toggleAttribute('data-more-end', room > 1 && at < room - 1);
}

export function showCurrentTab(row) {
  const tab = row.querySelector(CURRENT);
  if (tab && row.scrollWidth > row.clientWidth) {
    const box = row.getBoundingClientRect();
    const at = tab.getBoundingClientRect();
    if (at.left < box.left || at.right > box.right) row.scrollLeft += at.left - box.left - (box.width - at.width) / 2;
  }
  markEdges(row);
}

export function setUpTabRows(doc = document) {
  const root = doc.documentElement;
  if (root.dataset.tabRows) return;
  root.dataset.tabRows = '1';
  const win = doc.defaultView;
  let queued = false;
  const all = () => {
    if (queued) return;
    queued = true;
    win.requestAnimationFrame(() => {
      queued = false;
      doc.querySelectorAll(ROW).forEach(showCurrentTab);
    });
  };
  doc.addEventListener('scroll', (event) => {
    const row = event.target;
    if (row && row.nodeType === 1 && row.matches(ROW)) markEdges(row);
  }, { capture: true, passive: true });
  win.addEventListener('resize', all, { passive: true });
  new win.MutationObserver((changes) => {
    if (changes.some((c) => c.target.nodeType === 1 && c.target.closest(ROW))) all();
  }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected', 'aria-current', 'hidden'] });
  all();
}
