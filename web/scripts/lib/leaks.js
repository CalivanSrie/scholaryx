// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const ALNUM = /[0-9A-Za-z_]/;
const JOIN = new Set(['.', '-']);

function standalone(s, start, end) {
  const before = s[start - 1];
  if (before !== undefined) {
    if (ALNUM.test(before)) return false;
    if (JOIN.has(before) && s[start - 2] !== undefined && ALNUM.test(s[start - 2])) return false;
  }
  const after = s[end];
  if (after !== undefined) {
    if (ALNUM.test(after)) return false;
    if (JOIN.has(after) && s[end + 1] !== undefined && ALNUM.test(s[end + 1])) return false;
  }
  return true;
}

function numbersIn(s) {
  const out = [];
  for (const m of String(s).matchAll(/\d+(?:\.\d+)?/g)) {
    if (/^0\d/.test(m[0])) continue;
    if (standalone(m.input, m.index, m.index + m[0].length)) out.push(Number(m[0]));
  }
  return out;
}

function findLeaks(value, { numbers = [], texts = [], keys = null } = {}) {
  const found = [];
  const wanted = new Set(numbers.map(Number));
  const seen = new Set();
  const text = (s, at) => {
    for (const t of texts) if (t && s.includes(t)) found.push({ at, why: `text ${t}` });
    for (const n of numbersIn(s)) if (wanted.has(n)) found.push({ at, why: `number ${n} in text` });
  };
  const walk = (v, at) => {
    if (typeof v === 'number') {
      if (wanted.has(v)) found.push({ at, why: `number ${v}` });
      return;
    }
    if (typeof v === 'string') {
      text(v, at);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (const [k, inner] of Object.entries(v)) {
      const here = Array.isArray(v) ? `${at}[${k}]` : `${at}.${k}`;
      if (!Array.isArray(v)) {
        if (keys && keys.test(k)) found.push({ at: here, why: `key ${k}` });
        text(k, here);
      }
      walk(inner, here);
    }
  };
  walk(value, '$');
  return found;
}

module.exports = { findLeaks, numbersIn };
