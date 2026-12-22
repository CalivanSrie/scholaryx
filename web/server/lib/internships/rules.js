'use strict';

const crypto = require('node:crypto');

const COMPANY_ID = /^ico_[0-9a-f-]{36}$/;
const PLACEMENT_ID = /^ipl_[0-9a-f-]{36}$/;
const INTERN_ID = /^int_[0-9a-f-]{36}$/;
const IDEM = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COUNTRY = /^[A-Z]{2}$/;
const PHONE = /^\+[1-9]\d{7,14}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,185}\.[^\s@]{2,63}$/;
const KINDS = ['internship', 'coop'];
const STATUSES = ['draft', 'pending', 'returned', 'approved', 'rejected', 'withdrawn', 'cancelled', 'done'];
const HOLDING = ['pending', 'returned', 'approved'];
const COMPANY_STATUSES = ['active', 'proposed', 'inactive'];
const PLACEMENT_STATUSES = ['draft', 'open', 'closed'];
const WAIVE_REASONS = ['no_response', 'company_closed', 'other'];
const RESULTS = ['pass', 'fail'];
const DAY = 864e5;
const MAX_WEEKS = 52;
const MAX_SPAN_DAYS = 365;
const CANCEL_DAYS = 30;
const CORRECT_DAYS = 30;

const validDate = (v) => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const mondayOf = (date) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((d + 6) % 7));
};

function weeksOf(fromDate, toDate) {
  if (!validDate(fromDate) || !validDate(toDate) || toDate < fromDate) return [];
  const first = mondayOf(fromDate);
  const count = Math.min(MAX_WEEKS, Math.floor(daysBetween(first, toDate) / 7) + 1);
  return Array.from({ length: count }, (_, k) => ({ week: k + 1, from: addDays(first, k * 7), to: addDays(first, k * 7 + 6) }));
}

const tooLong = (fromDate, toDate) => daysBetween(fromDate, toDate) > MAX_SPAN_DAYS || Math.floor(daysBetween(mondayOf(fromDate), toDate) / 7) + 1 > MAX_WEEKS;

const evaluateFrom = (i, settings) => addDays(i.toDate, -settings.evaluateFromDays);

function suggestion(i, passPercent) {
  const s = i.supervisorEval;
  if (!s || !(s.max > 0)) return null;
  const m = i.mentorEval;
  if (m && m.max > 0) return (m.total * s.max + s.total * m.max) * 100 >= passPercent * 2 * m.max * s.max ? 'pass' : 'fail';
  if (i.mentorWaived) return s.total * 100 >= passPercent * s.max ? 'pass' : 'fail';
  return null;
}

function readScores(criteria, given) {
  const scores = {};
  if (!given || typeof given !== 'object' || Array.isArray(given)) return { error: 'invalid' };
  const keys = new Set(criteria.map((c) => c.key));
  if (Object.keys(given).some((k) => !keys.has(k))) return { error: 'unknown_criterion' };
  let total = 0;
  let max = 0;
  for (const c of criteria) {
    const v = given[c.key];
    if (!Number.isInteger(v) || v < 0 || v > c.max) return { error: 'invalid', key: c.key };
    scores[c.key] = v;
    total += v;
    max += c.max;
  }
  return { scores, total, max };
}

const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashOf = (token) => crypto.createHash('sha256').update(`scx-intern|${token}`).digest('hex');

module.exports = {
  COMPANY_ID, PLACEMENT_ID, INTERN_ID, IDEM, TOKEN, DATE, COUNTRY, PHONE, EMAIL, KINDS, STATUSES, HOLDING, COMPANY_STATUSES, PLACEMENT_STATUSES, WAIVE_REASONS, RESULTS, DAY, MAX_WEEKS,
  MAX_SPAN_DAYS, CANCEL_DAYS, CORRECT_DAYS, validDate, addDays, daysBetween, mondayOf, weeksOf, tooLong, evaluateFrom, suggestion, readScores, newToken, hashOf,
};
