'use strict';

const { withoutLongMarks } = require('./long-marks');

/**
 * CSV files for Excel and Google Sheets: UTF-8 with a byte-order mark (so Excel reads Thai correctly),
 * CRLF line ends, every cell quoted. A cell that starts like a formula (= + - @, also after spaces, or tab,
 * CR) gets a leading apostrophe, so a name typed as "=HYPERLINK(...)" stays text when staff open the file (CSV injection).
 */

const NUMBER_TEXT = /^-?\d{1,17}(\.\d{1,10})?$/;

function numberText(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const text = typeof value.number === 'number' && Number.isFinite(value.number) ? String(value.number) : typeof value.number === 'string' ? value.number : '';
    return NUMBER_TEXT.test(text) ? text : null;
  }
  return null;
}

function cell(value) {
  let s = value == null ? '' : String(value);
  if (/^(?:[\s\p{Cc}\p{Cf}]*[=+\-@]|[\t\r\0])/u.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function typedCell(value) {
  const num = numberText(value);
  if (num !== null) return `"${num}"`;
  return cell(value && typeof value === 'object' && !Array.isArray(value) ? (value.number == null ? '' : value.number) : value);
}

function toCsv(header, rows, { typed = false } = {}) {
  const body = typed === true ? rows.map((r) => r.map(typedCell).join(',')) : rows.map((r) => r.map(cell).join(','));
  return `﻿${[header.map(cell).join(','), ...body].join('\r\n')}\r\n`;
}

/** Sends a CSV download. `name` is ASCII only (e.g. requests-2026-11-15.csv). */
function sendCsv(res, name, header, rows) {
  const body = Buffer.from(toCsv(header, rows), 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

/**
 * Splits CSV text into rows of cells (RFC 4180 quotes, CRLF or LF). Each row keeps the file line it starts on,
 * so the errors name the line the admin sees in their editor (blank lines and line breaks inside quotes count).
 * Returns { rows: [{ line, cells }] }, or { error, line } for a quote that is never closed or too many rows.
 */
function parseCsv(textIn, { maxRows = 200000 } = {}) {
  const text = textIn.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let line = 1; // the line being read
  let rowLine = 1; // the line the current row started on
  let quoteLine = 0; // where the open quote started
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else {
        if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) line += 1;
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
      quoteLine = line;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push({ line: rowLine, cells: row });
      row = [];
      cell = '';
      line += 1;
      rowLine = line;
      if (rows.length > maxRows) return { error: 'too_many_rows', line };
    } else cell += ch;
  }
  // Otherwise the rest of the file would become one cell, and the error would point at another line.
  if (quoted) return { error: 'unclosed_quote', line: quoteLine };
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push({ line: rowLine, cells: row });
  }
  // A line break inside a quoted name becomes one space, like any other run of spaces.
  return {
    rows: rows.map((r) => ({ line: r.line, cells: r.cells.map((c) => withoutLongMarks(c).normalize('NFC').replace(/\s+/g, ' ').trim()) }))
      .filter((r) => r.cells.some((c) => c !== '')),
  };
}

module.exports = { toCsv, sendCsv, cell, parseCsv };
