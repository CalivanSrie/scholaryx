// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
const GRIP = 80;
const FAR = 96;
const FLICK = 0.6;

export const closesSheet = (moved, ms) => moved > FAR || (moved > 24 && moved / Math.max(ms, 1) > FLICK);

export function setUpSheetDrag(doc = document) {
  let held = null;

  doc.addEventListener('touchstart', (event) => {
    held = null;
    if (event.touches.length !== 1 || !matchMedia('(max-width: 719.98px)').matches) return;
    const sheet = event.target.closest && event.target.closest('dialog.sheet[open]');
    const at = event.touches[0].clientY;
    if (!sheet || sheet.scrollTop > 0 || at - sheet.getBoundingClientRect().top > GRIP) return;
    held = { sheet, from: at, since: event.timeStamp, moved: 0 };
  }, { passive: true });

  doc.addEventListener('touchmove', (event) => {
    if (!held) return;
    held.moved = Math.max(0, event.touches[0].clientY - held.from);
    if (held.moved < 6) return;
    if (event.cancelable) event.preventDefault();
    held.sheet.style.transform = `translateY(${held.moved}px)`;
  }, { passive: false });

  const release = (event) => {
    if (!held) return;
    const { sheet, moved, since } = held;
    held = null;
    if (event.type === 'touchend' && closesSheet(moved, event.timeStamp - since) && sheet.dispatchEvent(new Event('cancel', { cancelable: true }))) sheet.close();
    sheet.style.transform = '';
  };
  doc.addEventListener('touchend', release);
  doc.addEventListener('touchcancel', release);
}

export function setUpChipRows(doc = document) {
  const show = (chip) => chip.scrollIntoView({ block: 'nearest', inline: 'center' });
  doc.addEventListener('click', (event) => {
    const chip = event.target.closest && event.target.closest('.chips > .chip');
    if (chip) requestAnimationFrame(() => { if (chip.isConnected) show(chip); });
  });
  const showPressed = () => doc.querySelectorAll('.chips > .chip[aria-pressed="true"]:not(:first-child)').forEach(show);
  if (doc.documentElement.dataset.pageReady) showPressed();
  else doc.addEventListener('scx:ready', showPressed, { once: true });
}
