// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
export function tapCell(event) {
  const cell = event.target;
  if (!cell || !/^T[DH]$/.test(cell.tagName || '') || cell.children.length !== 1) return;
  const box = cell.firstElementChild;
  if (box.tagName === 'INPUT' && box.type === 'checkbox' && !box.disabled && !cell.textContent.trim()) box.click();
}

export function setUpTapCells() {
  document.addEventListener('click', tapCell);
}
