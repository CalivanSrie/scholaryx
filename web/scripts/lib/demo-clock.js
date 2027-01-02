// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DAY = 864e5;
const ZONE_MS = 7 * 36e5;
const RENEW_HOUR = 3;
const ERA = 543;
const BASE_MS = Date.UTC(2026, 11, 7);
const BASE_YEAR = 2569;
const ANCHOR_MS = Date.UTC(2026, 11, 25, 5);
const FIRST_WEEK = '2026-12-21';
const SEED_TERM = '2569/2';
const NOT_WORDS = new Set(['picture', 'clip', 'cover', 'link', 'url', 'icon', 'type', 'code', 'file']);
const YEAR = /(?<!\d|\d[.,])(202[3-9]|203[01]|256[6-9]|257[0-4])(?!\d|[.,]\d)/g;

const live = () => process.env.SCX_SITE_MODE_LOCK === 'demo';
const nowMs = () => (live() ? Date.now() : BASE_MS);
const dayOf = (ms) => new Date(ms + ZONE_MS).toISOString().slice(0, 10);
const plus = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const between = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

function nth(year, month, weekday, n) {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return new Date(Date.UTC(year, month - 1, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7)).toISOString().slice(0, 10);
}

function term(index) {
  const year = Math.floor(index / 2);
  const code = String((index % 2) + 1);
  const ce = year - ERA;
  const dates = code === '1' ? { startsOn: nth(ce, 6, 1, 3), endsOn: nth(ce, 10, 5, 3) } : { startsOn: nth(ce, 11, 1, 2), endsOn: nth(ce + 1, 3, 5, 3) };
  return { index, id: `${year}-${code}`, legacy: `${year}/${code}`, year, code, kind: 'regular', ...dates, name: { en: `Semester ${code}/${year}`, th: `ภาคเรียนที่ ${code}/${year}` } };
}

function terms(ms = nowMs()) {
  const today = dayOf(ms);
  let index = (Number(today.slice(0, 4)) + ERA) * 2 + 1;
  while (term(index).startsOn > today) index -= 1;
  return { now: term(index), next: term(index + 1), past: [term(index - 3), term(index - 2), term(index - 1)] };
}

function holidays({ startsOn, endsOn }) {
  const list = [
    ['07-28', '07-28', 'H.M. the King\'s Birthday', 'วันเฉลิมพระชนมพรรษา'],
    ['08-12', '08-12', 'National Mother\'s Day', 'วันแม่แห่งชาติ'],
    ['10-13', '10-13', 'Navamindra Maharaj Day', 'วันนวมินทรมหาราช'],
    ['12-05', '12-05', 'National Father\'s Day', 'วันพ่อแห่งชาติ'],
    ['12-31', '01-01', 'New Year holidays', 'วันหยุดปีใหม่'],
  ];
  const year = Number(startsOn.slice(0, 4));
  return list.map(([from, to, en, th]) => ['holiday', `${year}-${from}`, `${to < from ? year + 1 : year}-${to}`, en, th]).filter(([, from, to]) => from >= startsOn && to <= endsOn);
}

function events(t) {
  const from = (n) => plus(t.startsOn, n);
  const end = (n) => plus(t.endsOn, n);
  return [
    ['registration', from(-14), from(-3), 'Registration', 'ลงทะเบียนเรียน'],
    ['add_drop', from(0), from(11), 'Add and drop', 'เพิ่ม-ถอนรายวิชา'],
    ['classes', from(0), end(-14), 'Classes', 'เปิดภาคเรียน'],
    ...holidays(t),
    ['midterm', from(56), from(62), 'Midterm exams', 'สอบกลางภาค'],
    ['withdraw', from(63), from(95), 'Withdrawal (W)', 'ถอนรายวิชา (W)'],
    ['final', end(-11), end(0), 'Final exams', 'สอบปลายภาค'],
    ['grade_submission', end(1), end(10), 'Grade submission', 'ส่งผลการเรียน'],
    ['grade_release', end(14), end(14), 'Grades released', 'ประกาศผลการเรียน'],
  ];
}

function weekOf(ms) {
  const day = dayOf(ms - RENEW_HOUR * 36e5);
  return plus(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

const weeksOn = (ms = nowMs()) => (live() ? Math.max(0, between(FIRST_WEEK, weekOf(ms)) / 7) : 0);
const firstDayOf = (ms) => (live() ? Math.min(ms, ANCHOR_MS) : ms);
const yearsOn = (ms) => (live() ? terms(ms).now.year - BASE_YEAR : 0);

function shiftYears(value, ms, years = yearsOn(ms)) {
  if (!years) return value;
  if (typeof value === 'string') return value.replace(YEAR, (y) => String(Number(y) + years));
  if (Array.isArray(value)) return value.map((v) => shiftYears(v, ms, years));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, NOT_WORDS.has(k) ? v : shiftYears(v, ms, years)]));
}

const rates = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'timeline', 'growth.json'), 'utf8'));

function grown(text, rate, weeks) {
  const found = /^(\d[\d,]*)(\+?)$/.exec(text);
  if (!found || !rate || !weeks) return text;
  const was = Number(found[1].replace(/,/g, ''));
  const step = 10 ** Math.min(3, /0*$/.exec(String(was))[0].length);
  return `${(Math.floor((was * (1 + (rate * weeks) / 52)) / step) * step).toLocaleString('en-US')}${found[2]}`;
}

function growStats(value, ms, by = null, weeks = weeksOn(ms)) {
  if (!weeks) return value;
  const known = by || rates();
  if (Array.isArray(value)) return value.map((v) => growStats(v, ms, known, weeks));
  if (!value || typeof value !== 'object') return value;
  if (typeof value.value === 'string' && value.label && typeof value.label.en === 'string') return { ...value, value: grown(value.value, known[value.label.en], weeks) };
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, growStats(v, ms, known, weeks)]));
}

const viewsAfter = (views, ms, since) => Math.round(views * (1 + 0.35 * Math.log1p(Math.max(0, ms - since) / (7 * DAY))));

function datedSeed(text, ms) {
  const { now } = terms(ms);
  return now.legacy === SEED_TERM ? '' : text.replaceAll(SEED_TERM, now.legacy);
}

module.exports = { DAY, live, nowMs, dayOf, plus, between, nth, term, terms, events, weekOf, weeksOn, firstDayOf, yearsOn, shiftYears, grown, growStats, viewsAfter, datedSeed };
