// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
const CONTROLS = 'input, button, a, select';

const isCheckColumn = (cell) => Boolean(cell.querySelector('input[type="checkbox"]'));

function headerName(cell) {
  const text = (cell.textContent || '').trim();
  const hidden = cell.querySelector('.visually-hidden');
  if (isCheckColumn(cell) || (hidden && (hidden.textContent || '').trim() === text)) return '';
  return text;
}

function labelSection(section, names, titleColumn) {
  const taken = [];
  for (const row of section.rows) {
    row.setAttribute('role', 'row');
    const cells = [...row.cells];
    const rowHead = cells.find((c) => c.tagName === 'TH');
    let column = 0;
    for (const cell of cells) {
      while (taken[column] > 0) column += 1;
      const span = cell.colSpan || 1;
      cell.setAttribute('role', cell.tagName === 'TH' ? 'rowheader' : 'cell');
      cell.setAttribute('data-label', span > 1 ? '' : names[column] || '');
      if (rowHead ? cell === rowHead : column === titleColumn) cell.setAttribute('data-card', 'title');
      else if (span > 1) cell.setAttribute('data-card', 'wide');
      for (let i = 0; i < span; i += 1) taken[column + i] = cell.rowSpan || 1;
      column += span;
    }
    for (let i = 0; i < taken.length; i += 1) if (taken[i] > 0) taken[i] -= 1;
  }
}

export function cardTable(table) {
  const head = table && table.tHead && table.tHead.rows[table.tHead.rows.length - 1];
  if (!head || head.cells.length < 3) return table;
  const columns = [...head.cells];
  const names = columns.map(headerName);
  const titleColumn = isCheckColumn(columns[0]) ? 1 : 0;

  table.classList.add('data-table--cards');
  table.setAttribute('role', 'table');
  table.tHead.setAttribute('role', 'rowgroup');
  head.setAttribute('role', 'row');
  for (const cell of columns) {
    cell.setAttribute('role', 'columnheader');
    const control = cell.querySelector(CONTROLS);
    if (!control) continue;
    table.classList.add('data-table--tools');
    cell.setAttribute('data-card', 'tool');
    if (isCheckColumn(cell)) cell.setAttribute('data-label', control.getAttribute('aria-label') || '');
  }

  const sections = [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])];
  const label = () => sections.forEach((s) => {
    s.setAttribute('role', 'rowgroup');
    labelSection(s, names, titleColumn);
  });
  label();
  if (typeof MutationObserver === 'function') {
    const watch = new MutationObserver(label);
    for (const s of sections) watch.observe(s, { childList: true });
  }
  return table;
}
