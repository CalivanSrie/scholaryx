import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { courseTotal, proposeLetter } from '../core/gpa-math.js';
import { scaleList } from './grade-staff-common.js';

const FIXED = { withdrawn: 'W', audit: 'AU' };

export function allowedLetters(mode, scale) {
  const list = scaleList(scale);
  const has = (letter) => list.some((s) => s.letter === letter);
  if (mode === 'su') return ['S', 'U', 'I'].filter(has);
  return [...list.filter((s) => s.gpa).map((s) => s.letter), ...(has('I') ? ['I'] : [])];
}

export function parseScore(raw, max) {
  const text = String(raw == null ? '' : raw).trim().replace(',', '.');
  if (text === '') return { value: null, ok: true };
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text)) return { value: null, ok: false };
  const n = Number(text);
  return { value: n, ok: n >= 0 && n <= max };
}

function alreadyKept(current, item) {
  if (!current || !item || !Number.isInteger(current.version)) return false;
  const same = (a, b) => (a == null ? null : a) === (b == null ? null : b);
  return same(current.letter, item.letter) && (current.reason || '') === (item.reason || '')
    && Object.entries(item.scores || {}).every(([id, score]) => same((current.scores || {})[id], score));
}

export function createGrid({ sheet, entries, scale, onChange }) {
  const ctx = { sheet, scale: scaleList(scale), readOnly: sheet.status !== 'open' };
  const components = () => ctx.sheet.components || [];
  const rows = [...entries].sort((a, b) => String(a.studentId || '').localeCompare(String(b.studentId || ''), undefined, { numeric: true }) || String(a.name || '').localeCompare(String(b.name || ''), 'th')).map((e) => ({
    userId: e.userId,
    studentId: e.studentId,
    name: e.name,
    enrollment: e.enrollment,
    fixed: FIXED[e.enrollment] || '',
    scores: { ...(e.scores || {}) },
    raw: Object.fromEntries(components().map((c) => [c.id, e.scores && e.scores[c.id] != null ? String(e.scores[c.id]) : ''])),
    bad: {},
    total: e.total == null ? null : e.total,
    proposed: e.proposed || null,
    letter: e.letter || null,
    reason: e.reason || '',
    version: e.version,
    dirty: false,
    rev: 0,
    state: '',
    cells: {},
  }));
  const letters = () => allowedLetters(ctx.sheet.mode, ctx.scale);
  const datalistId = `gs-letters-${Math.random().toString(36).slice(2, 8)}`;
  const datalist = h('datalist', { id: datalistId });
  const refreshLetters = () => datalist.replaceChildren(...letters().map((l) => h('option', { value: l })));

  const sendable = (row) => row.dirty && !problem(row) && row.state !== 'failed';

  const override = (row) => Boolean(!row.fixed && components().length && row.letter && row.letter !== row.proposed);

  function recompute(row) {
    if (!components().length) {
      row.total = null;
      row.proposed = null;
      return;
    }
    const scores = {};
    for (const c of components()) scores[c.id] = row.bad[c.id] ? null : row.scores[c.id] == null ? null : row.scores[c.id];
    row.total = courseTotal(components(), scores);
    row.proposed = row.total == null ? null : proposeLetter(row.total, ctx.sheet.cutoffs || {}, ctx.scale, ctx.sheet.mode);
  }

  function problem(row) {
    if (row.fixed) return '';
    if (Object.values(row.bad).some(Boolean)) return 'score';
    if (row.letter && !letters().includes(row.letter)) return 'letter';
    if (override(row) && !row.reason.trim()) return 'reason';
    return '';
  }

  function paint(row) {
    const { cells } = row;
    if (cells.total) cells.total.textContent = row.total == null ? '' : String(row.total);
    if (cells.proposed) cells.proposed.textContent = row.proposed || '';
    if (cells.letter && cells.letter !== document.activeElement) cells.letter.value = row.fixed || row.letter || '';
    const over = override(row);
    if (cells.reason) {
      cells.reason.disabled = !over || ctx.readOnly;
      if (!over && !ctx.readOnly) cells.reason.value = '';
      cells.reason.setAttribute('aria-required', String(over));
    }
    const flag = (input, bad) => {
      if (!input) return;
      input.setAttribute('aria-invalid', String(bad));
      if (bad) input.setAttribute('aria-describedby', cells.state.id);
      else input.removeAttribute('aria-describedby');
    };
    for (const c of components()) flag(cells[`score:${c.id}`], Boolean(row.bad[c.id]));
    flag(cells.letter, problem(row) === 'letter');
    flag(cells.reason, problem(row) === 'reason');
    const why = problem(row);
    const key = row.state || (why ? `problem.${why}` : row.dirty ? 'unsaved' : row.version || row.fixed ? 'saved' : '');
    if (!key) {
      cells.state.className = 'gs-state';
      cells.state.replaceChildren();
      return;
    }
    cells.state.className = `gs-state gs-state--${key.split('.')[0]}`;
    cells.state.replaceChildren(icon(key === 'saved' ? 'check' : key === 'unsaved' ? 'clock' : 'alert', 'icon--sm'), h('span', {}, t(`gradestaff.state.${key}`, { letters: letters().join(', ') })));
  }

  function edit(row, fn) {
    if (ctx.readOnly || row.fixed) return;
    fn();
    row.dirty = true;
    row.rev += 1;
    row.state = '';
    paint(row);
    if (onChange) onChange();
  }

  function onScore(row, c, input) {
    edit(row, () => {
      const wasAuto = row.letter == null || row.letter === row.proposed;
      const parsed = parseScore(input.value, c.max);
      row.raw[c.id] = input.value;
      row.bad[c.id] = !parsed.ok;
      row.scores[c.id] = parsed.ok ? parsed.value : null;
      recompute(row);
      if (wasAuto) row.letter = row.proposed;
    });
  }

  function onLetter(row, input) {
    edit(row, () => {
      const value = input.value.trim().toUpperCase();
      row.letter = value || null;
    });
  }

  function onReason(row, input) {
    edit(row, () => { row.reason = input.value; });
  }

  function cellFor(row, key, attrs, col) {
    const input = h('input', {
      class: 'gs-input',
      type: 'text',
      autocomplete: 'off',
      spellcheck: 'false',
      'data-row': rows.indexOf(row),
      'data-col': col,
      'aria-label': `${row.name} — ${attrs.label}`,
      readonly: ctx.readOnly || row.fixed ? true : null,
      ...attrs.props,
    });
    row.cells[key] = input;
    return input;
  }

  function buildRow(row, index) {
    const comps = components();
    const scoreCells = comps.map((c, i) => {
      const input = cellFor(row, `score:${c.id}`, { label: pick(c.name), props: { inputmode: 'decimal', maxlength: 7, value: row.raw[c.id], class: 'gs-input gs-input--num' } }, i);
      input.addEventListener('input', () => onScore(row, c, input));
      return h('td', { role: 'gridcell' }, input);
    });
    const letter = cellFor(row, 'letter', { label: t('gradestaff.grid.letter'), props: { list: datalistId, maxlength: 4, value: row.fixed || row.letter || '', class: 'gs-input gs-input--letter' } }, comps.length);
    letter.addEventListener('input', () => onLetter(row, letter));
    letter.addEventListener('blur', () => { letter.value = row.fixed || row.letter || ''; });
    const reason = cellFor(row, 'reason', { label: t('gradestaff.grid.reason'), props: { maxlength: 300, value: row.reason, class: 'gs-input gs-input--reason' } }, comps.length + 1);
    reason.addEventListener('input', () => onReason(row, reason));
    row.cells.total = h('span', { class: 'gs-num' });
    row.cells.proposed = h('span', { class: 'gs-letter' });
    row.cells.state = h('span', { class: 'gs-state', id: `${datalistId}-state-${index}` });
    const tr = h('tr', { role: 'row', 'aria-rowindex': index + 2 },
      h('td', { role: 'gridcell', class: 'gs-sticky gs-id' }, row.studentId || ''),
      h('th', { scope: 'row', role: 'rowheader', class: 'gs-sticky gs-name' }, row.name, row.enrollment && row.enrollment !== 'enrolled' ? h('small', {}, ` ${t(`academics.enrollment.${row.enrollment}`)}`) : null),
      scoreCells,
      comps.length ? h('td', { role: 'gridcell', class: 'gs-cell-num' }, row.cells.total) : null,
      comps.length ? h('td', { role: 'gridcell' }, row.cells.proposed) : null,
      h('td', { role: 'gridcell' }, letter),
      h('td', { role: 'gridcell' }, reason),
      h('td', { role: 'gridcell', class: 'gs-cell-state' }, row.cells.state));
    paint(row);
    return tr;
  }

  const body = h('tbody', {});
  const head = h('thead', {});
  const table = h('table', { class: 'data-table data-table--compact gs-table gs-grid', role: 'grid', 'aria-rowcount': rows.length + 1, 'aria-label': t('gradestaff.grid.label') }, head, body);
  const scroller = h('div', { class: 'table-scroll gs-scroll', tabindex: '-1' }, table);

  function build() {
    refreshLetters();
    const comps = components();
    head.replaceChildren(h('tr', { role: 'row', 'aria-rowindex': 1 },
      h('th', { scope: 'col', class: 'gs-sticky gs-id' }, t('gradestaff.grid.studentId')),
      h('th', { scope: 'col', class: 'gs-sticky gs-name' }, t('gradestaff.grid.student')),
      comps.map((c) => h('th', { scope: 'col', class: 'gs-colhead' }, pick(c.name), h('small', {}, t('gradestaff.grid.weightMax', { weight: c.weight, max: c.max })))),
      comps.length ? h('th', { scope: 'col' }, t('gradestaff.grid.total')) : null,
      comps.length ? h('th', { scope: 'col' }, t('gradestaff.grid.proposed')) : null,
      h('th', { scope: 'col' }, t('gradestaff.grid.letter')),
      h('th', { scope: 'col' }, t('gradestaff.grid.reason')),
      h('th', { scope: 'col', class: 'gs-cell-state' }, t('gradestaff.grid.state'))));
    body.replaceChildren(...rows.map(buildRow));
  }

  function focusCell(r, col) {
    const next = rows[r];
    if (!next) return false;
    const input = [...Object.values(next.cells)].find((el) => el instanceof HTMLInputElement && Number(el.dataset.col) === col && !el.disabled);
    if (!input) return false;
    input.focus();
    input.select();
    return true;
  }

  const lastCol = () => components().length + 1;

  table.addEventListener('keydown', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.dataset.row === undefined) return;
    const r = Number(input.dataset.row);
    const col = Number(input.dataset.col);
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    let moved = false;
    if (event.key === 'ArrowDown') moved = focusCell(r + 1, col);
    else if (event.key === 'ArrowUp') moved = focusCell(r - 1, col);
    else if (event.key === 'Enter') moved = event.shiftKey ? focusCell(r - 1, col) : focusCell(r + 1, col);
    else if (event.key === 'ArrowRight' && (atEnd || all)) {
      for (let c = col + 1; c <= lastCol() && !moved; c += 1) moved = focusCell(r, c);
    } else if (event.key === 'ArrowLeft' && (atStart || all)) {
      for (let c = col - 1; c >= 0 && !moved; c -= 1) moved = focusCell(r, c);
    } else return;
    if (moved) event.preventDefault();
  });

  build();

  return {
    el: h('div', { class: 'gs-gridbox' }, datalist, scroller),
    rows,
    hasRows: () => rows.length > 0,
    readOnly: () => ctx.readOnly,
    dirtyCount: () => rows.filter((r) => r.dirty).length,
    sendableCount: () => rows.filter(sendable).length,
    blockedCount: () => rows.filter((r) => r.dirty && problem(r)).length,
    problems: () => rows.filter((r) => problem(r)).length,
    missing: () => rows.filter((r) => !r.fixed && !r.letter).length,
    collect() {
      const items = [];
      const sent = new Map();
      for (const row of rows) {
        if (!sendable(row)) continue;
        const item = { userId: row.userId, version: row.version };
        if (components().length) item.scores = Object.fromEntries(components().map((c) => [c.id, row.scores[c.id] == null ? null : row.scores[c.id]]));
        item.letter = row.letter;
        if (override(row)) item.reason = row.reason.trim();
        items.push(item);
        sent.set(row.userId, row.rev);
      }
      return { items, sent };
    },
    applyResults(results, sent, items = []) {
      let conflicts = 0;
      for (const res of results || []) {
        const row = rows.find((r) => r.userId === res.userId);
        if (!row) continue;
        const kept = res.error === 'entry_changed' && alreadyKept(res.current, items.find((x) => x.userId === res.userId));
        if (res.ok || kept) {
          row.version = kept ? res.current.version : res.version;
          if (sent.get(row.userId) === row.rev) row.dirty = false;
          row.state = '';
        } else if (res.error === 'entry_changed') {
          conflicts += 1;
          const cur = res.current || {};
          row.scores = { ...(cur.scores || {}) };
          for (const c of components()) {
            row.raw[c.id] = row.scores[c.id] != null ? String(row.scores[c.id]) : '';
            row.bad[c.id] = false;
            if (row.cells[`score:${c.id}`]) row.cells[`score:${c.id}`].value = row.raw[c.id];
          }
          row.total = cur.total == null ? null : cur.total;
          row.proposed = cur.proposed || null;
          row.letter = cur.letter || null;
          row.reason = cur.reason || '';
          if (row.cells.reason) row.cells.reason.value = row.reason;
          row.version = cur.version == null ? row.version : cur.version;
          row.dirty = false;
          row.state = 'conflict';
        } else {
          row.state = 'failed';
        }
        paint(row);
      }
      rows.forEach(paint);
      return conflicts;
    },
    refresh(next) {
      if (next.sheet) ctx.sheet = next.sheet;
      if (next.scale) ctx.scale = scaleList(next.scale);
      refreshLetters();
      for (const row of rows) {
        recompute(row);
        paint(row);
      }
    },
    counts() {
      const counts = {};
      for (const row of rows) {
        const letter = row.fixed || row.letter;
        if (letter) counts[letter] = (counts[letter] || 0) + 1;
      }
      return counts;
    },
    previewCounts(cutoffs, mode = ctx.sheet.mode) {
      const counts = {};
      for (const row of rows) {
        if (row.fixed) {
          counts[row.fixed] = (counts[row.fixed] || 0) + 1;
          continue;
        }
        const letter = row.total == null ? null : proposeLetter(row.total, cutoffs, ctx.scale, mode);
        if (letter) counts[letter] = (counts[letter] || 0) + 1;
      }
      return counts;
    },
    fillProposed() {
      let n = 0;
      for (const row of rows) {
        if (ctx.readOnly || row.fixed || !row.proposed || row.letter === row.proposed) continue;
        row.letter = row.proposed;
        row.dirty = true;
        row.rev += 1;
        n += 1;
        paint(row);
      }
      if (n && onChange) onChange();
      return n;
    },
    focusFirst() {
      focusCell(0, 0);
    },
    focusProblem() {
      const row = rows.find((r) => r.dirty && problem(r));
      if (!row) return false;
      const why = problem(row);
      const wrong = why === 'score' ? components().map((c) => `score:${c.id}`).find((key) => row.bad[key.slice(6)]) : why;
      const cell = row.cells[wrong];
      if (!cell) return false;
      cell.focus();
      cell.select();
      return true;
    },
  };
}
