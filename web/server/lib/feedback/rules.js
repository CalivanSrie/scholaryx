'use strict';

const crypto = require('node:crypto');

const ITEM_ID = /^fb_[0-9a-f-]{36}$/;
const TOPIC_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const STATUSES = ['new', 'in_review', 'answered', 'closed'];
const CLOSE_REASONS = ['done', 'spam', 'duplicate'];
const SUBJECT_MAX = 120;
const TEXT_MAX = 3000;
const REPLIES_MAX = 50;
const REOPEN_DAYS = 30;
const DAY = 864e5;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 16;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function dayOf(ms, timezone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function offsetAt(ms, timezone) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
  } catch {
    return 0;
  }
}

function midnightIn(date, timezone) {
  const guess = Date.parse(`${date}T00:00:00Z`);
  let at = guess - offsetAt(guess, timezone);
  at = guess - offsetAt(at, timezone);
  return new Date(at).toISOString();
}

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

function clean(v, { multiline = false } = {}) {
  if (typeof v !== 'string') return '';
  const base = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL, '');
  return (multiline ? base.replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n') : base.replace(/\s+/g, ' ')).trim();
}

const length = (s) => Array.from(s).length;

function newCode() {
  const bytes = crypto.randomBytes(10);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out.slice(0, CODE_LENGTH);
}

const showCode = (code) => code.match(/.{4}/g).join('-');

function normalizeCode(given) {
  if (typeof given !== 'string' || given.length > 40) return null;
  const s = given.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return s.length === CODE_LENGTH && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

const hashOf = (code) => crypto.createHash('sha256').update(`scx-feedback|${code}`).digest('hex');

module.exports = {
  ITEM_ID, TOPIC_KEY, STATUSES, CLOSE_REASONS, SUBJECT_MAX, TEXT_MAX, REPLIES_MAX, REOPEN_DAYS, DAY, CODE_LENGTH,
  dayOf, midnightIn, addDays, daysBetween, isDate, clean, length, newCode, showCode, normalizeCode, hashOf,
};
