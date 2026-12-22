'use strict';

const UNSAFE = '[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]';
const ONE = new RegExp(UNSAFE, 'u');
const ALL = new RegExp(UNSAFE, 'gu');

const unsafe = (value) => typeof value === 'string' && ONE.test(value);

const shown = (value) => String(value === undefined || value === null ? '' : value)
  .replace(ALL, (ch) => `[U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);

const HIDDEN = /[\u0000-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\ud800-\udfff\u{e0000}-\u{e007f}"\\]/gu;

const QUOTED_MAX = 160;
const TAIL = 30;

const escaped = (text) => text.replace(HIDDEN, (ch) => {
  if (ch === '"') return '\\"';
  if (ch === '\\') return '\\\\';
  return `\\u{${ch.codePointAt(0).toString(16)}}`;
});

function quoted(value, max = QUOTED_MAX) {
  const chars = Array.from(String(value === undefined || value === null ? '' : value));
  if (chars.length <= max) return `"${escaped(chars.join(''))}"`;
  const head = max - TAIL - 1;
  const marker = `\u2026[${chars.length - head - TAIL} more characters]\u2026`;
  return `"${escaped(chars.slice(0, head).join(''))}${marker}${escaped(chars.slice(-TAIL).join(''))}"`;
}

module.exports = { unsafe, shown, quoted };
