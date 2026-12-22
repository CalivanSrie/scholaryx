'use strict';

const ROUND_ID = /^evr_[0-9a-f-]{36}$/;
const FORM_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const QUESTION_KEY = /^[a-z][a-z0-9_]{0,19}$/;
const SECTION_ID = /^[A-Za-z0-9_|.:-]{1,80}$/;
const STATUSES = ['draft', 'pending', 'returned', 'rejected', 'withdrawn', 'published', 'closed', 'cancelled'];
const EDITABLE = ['draft', 'returned', 'withdrawn'];
const LIVE = ['pending', 'published', 'closed'];
const OPEN = ['published', 'closed'];
const MAX_DAYS = 60;
const MAX_EXEMPT = 2000;
const MAX_QUESTIONS = 40;
const COMMENT_MAX = 1000;
const DAY = 864e5;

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
const truncate2 = (x) => Math.trunc(x * 100) / 100;
const scaleOf = (form) => ((form && form.questions) || []).filter((q) => q.kind === 'scale');
const commentOf = (form) => ((form && form.questions) || []).find((q) => q.kind === 'comment') || null;

function meanOf(counts) {
  const list = Array.isArray(counts) ? counts.map((c) => Number(c) || 0) : [];
  const n = list.reduce((a, b) => a + b, 0);
  if (!n) return null;
  const hundredths = list.reduce((sum, c, i) => sum + c * (i + 1), 0) * 100;
  return (hundredths - (hundredths % n)) / n / 100;
}

module.exports = {
  ROUND_ID, FORM_KEY, QUESTION_KEY, SECTION_ID, STATUSES, EDITABLE, LIVE, OPEN, MAX_DAYS, MAX_EXEMPT, MAX_QUESTIONS, COMMENT_MAX, DAY,
  dayOf, midnightIn, addDays, daysBetween, truncate2, scaleOf, commentOf, meanOf,
};
