'use strict';

const util = require('node:util');

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const NAMED = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const escapeChar = (c) => NAMED[c] || `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;

function logText(value, max = 8000) {
  let text;
  if (value instanceof Error) {
    const code = typeof value.code === 'string' || typeof value.code === 'number' ? ` [code ${value.code}]` : '';
    text = `${value.stack || `${value.name}: ${value.message}`}${code}`;
  } else if (typeof value === 'string') {
    text = value;
  } else {
    text = util.inspect(value, { depth: 2, breakLength: Infinity });
  }
  return text.slice(0, max).replace(UNSAFE, escapeChar);
}

function logSafe(value) {
  if (typeof value === 'string') return value.replace(UNSAFE, escapeChar);
  if (Array.isArray(value)) return value.map(logSafe);
  if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([key, v]) => [logSafe(key), logSafe(v)]));
  return value;
}

module.exports = { logText, logSafe };
