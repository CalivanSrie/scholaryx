'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('../http');

const MATH_FILE = path.join(__dirname, '..', '..', '..', 'public', 'js', 'core', 'gpa-math.js');
const LETTER = /^[A-Z][A-Z+-]{0,3}$/;
const MAX_LETTERS = 20;
const SPECIALS = {
  S: { gpa: false, earn: true, register: true, name: { en: 'Satisfactory', th: 'พอใจ' } },
  U: { gpa: false, earn: false, register: true, name: { en: 'Unsatisfactory', th: 'ไม่พอใจ' } },
  I: { gpa: false, earn: false, register: true, name: { en: 'Incomplete', th: 'ไม่สมบูรณ์' } },
  W: { gpa: false, earn: false, register: true, name: { en: 'Withdrawn', th: 'ถอนรายวิชา' } },
  AU: { gpa: false, earn: false, register: false, name: { en: 'Audit', th: 'ร่วมฟัง' } },
};
const GRADED = [
  ['A', 4, 80, 'Excellent', 'ดีเยี่ยม'], ['B+', 3.5, 75, 'Very good', 'ดีมาก'], ['B', 3, 70, 'Good', 'ดี'], ['C+', 2.5, 65, 'Fairly good', 'ดีพอใช้'],
  ['C', 2, 60, 'Fair', 'พอใช้'], ['D+', 1.5, 55, 'Poor', 'อ่อน'], ['D', 1, 50, 'Very poor', 'อ่อนมาก'], ['F', 0, 0, 'Fail', 'ตก'],
];
const DEFAULT_SCALE = [
  ...GRADED.map(([letter, points, min, en, th]) => ({ letter, name: { en, th }, points, min, gpa: true, earn: letter !== 'F', register: true })),
  ...Object.entries(SPECIALS).map(([letter, s]) => ({ letter, name: { ...s.name }, points: null, min: null, gpa: s.gpa, earn: s.earn, register: s.register })),
];
const DEFAULTS = {
  scale: DEFAULT_SCALE,
  decimals: 2,
  repeat: 'latest',
  appealDays: 14,
  remindDaysBefore: 3,
  incomplete: { toF: true, deadline: 'next_term_end', days: 120 },
  scaleVersion: 1,
};
const REPEATS = ['latest', 'best', 'all'];
const DEADLINES = ['next_term_end', 'days'];
const TOP_KEYS = new Set(['scale', 'decimals', 'repeat', 'appealDays', 'remindDaysBefore', 'incomplete', 'scaleVersion']);
const ENTRY_KEYS = new Set(['letter', 'name', 'points', 'min', 'gpa', 'earn', 'register']);
const INCOMPLETE_KEYS = new Set(['toF', 'deadline', 'days']);

let mathModule = null;
function loadMath() {
  if (!mathModule) mathModule = import(`data:text/javascript;base64,${fs.readFileSync(MATH_FILE).toString('base64')}`);
  return mathModule;
}

const copy = (v) => JSON.parse(JSON.stringify(v));
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const twoDecimals = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-7;
const text = (v, max) => (typeof v === 'string' ? v.normalize('NFC').trim().slice(0, max) : '');

function settingsOf(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).grades : null;
  if (!isPlain(saved)) return copy(DEFAULTS);
  try {
    return { ...readSettings(saved, { keepVersion: true }) };
  } catch {
    return copy(DEFAULTS);
  }
}

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

function readEntry(e, i, fields) {
  const at = `scale.${i}`;
  if (!isPlain(e)) {
    fields[at] = 'invalid';
    return null;
  }
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) fields[`${at}.${k}`] = 'unknown_setting';
  const letter = typeof e.letter === 'string' ? e.letter.trim() : '';
  if (!LETTER.test(letter)) fields[`${at}.letter`] = 'invalid';
  const name = { en: text(e.name && e.name.en, 80), th: text(e.name && e.name.th, 80) };
  if (!name.en) fields[`${at}.name`] = 'required';
  const special = SPECIALS[letter];
  if (special) {
    if (e.points !== null && e.points !== undefined) fields[`${at}.points`] = 'fixed';
    if (e.min !== null && e.min !== undefined) fields[`${at}.min`] = 'fixed';
    for (const k of ['gpa', 'earn', 'register']) if (e[k] !== undefined && e[k] !== special[k]) fields[`${at}.${k}`] = 'fixed';
    return { letter, name, points: null, min: null, gpa: special.gpa, earn: special.earn, register: special.register };
  }
  for (const k of ['gpa', 'earn', 'register']) if (typeof e[k] !== 'boolean') fields[`${at}.${k}`] = 'invalid';
  const gpa = e.gpa === true;
  let points = null;
  let min = null;
  if (gpa) {
    points = Number(e.points);
    if (typeof e.points !== 'number' || !Number.isFinite(points) || points < 0 || points > 10 || !twoDecimals(points)) fields[`${at}.points`] = 'invalid';
    min = Number(e.min);
    if (typeof e.min !== 'number' || !Number.isFinite(min) || min < 0 || min > 100 || !twoDecimals(min)) fields[`${at}.min`] = 'invalid';
  } else {
    if (e.points !== null && e.points !== undefined) fields[`${at}.points`] = 'invalid';
    if (e.min !== null && e.min !== undefined) fields[`${at}.min`] = 'invalid';
  }
  return { letter, name, points, min, gpa, earn: e.earn === true, register: e.register === true };
}

function readScale(list, fields) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_LETTERS) {
    fields.scale = 'invalid';
    return [];
  }
  const out = list.map((e, i) => readEntry(e, i, fields)).filter(Boolean);
  const seen = new Set();
  for (const e of out) {
    if (seen.has(e.letter)) fields.scale = 'duplicate_letter';
    seen.add(e.letter);
  }
  for (const letter of Object.keys(SPECIALS)) if (!seen.has(letter)) fields.scale = 'specials_required';
  const graded = out.filter((e) => e.gpa && Number.isFinite(e.points) && Number.isFinite(e.min)).sort((a, b) => b.points - a.points);
  if (!graded.length) fields.scale = 'graded_required';
  for (let i = 1; i < graded.length; i += 1) {
    if (graded[i].points === graded[i - 1].points || graded[i].min >= graded[i - 1].min) fields.scale = 'cutoffs_order';
  }
  if (graded.length && graded[graded.length - 1].min !== 0) fields.scale = 'lowest_min';
  if (!graded.some((e) => e.earn === false && e.points === 0)) fields.scale = 'fail_required';
  return out;
}

function readSettings(body, { current = null, keepVersion = false } = {}) {
  if (!isPlain(body)) throw invalid({ settings: 'invalid' });
  const fields = {};
  for (const k of Object.keys(body)) if (!TOP_KEYS.has(k)) fields[k] = 'unknown_setting';
  const scale = readScale(body.scale, fields);
  const decimals = body.decimals === undefined ? 2 : body.decimals;
  if (decimals !== 2 && decimals !== 3) fields.decimals = 'invalid';
  const repeat = body.repeat === undefined ? 'latest' : body.repeat;
  if (!REPEATS.includes(repeat)) fields.repeat = 'invalid';
  const appealDays = body.appealDays === undefined ? 14 : body.appealDays;
  if (!Number.isInteger(appealDays) || appealDays < 0 || appealDays > 60) fields.appealDays = 'invalid';
  const remindDaysBefore = body.remindDaysBefore === undefined ? 3 : body.remindDaysBefore;
  if (!Number.isInteger(remindDaysBefore) || remindDaysBefore < 0 || remindDaysBefore > 14) fields.remindDaysBefore = 'invalid';
  const inc = body.incomplete === undefined ? DEFAULTS.incomplete : body.incomplete;
  let incomplete = DEFAULTS.incomplete;
  if (!isPlain(inc)) fields.incomplete = 'invalid';
  else {
    for (const k of Object.keys(inc)) if (!INCOMPLETE_KEYS.has(k)) fields[`incomplete.${k}`] = 'unknown_setting';
    const toF = inc.toF === undefined ? true : inc.toF;
    const deadline = inc.deadline === undefined ? 'next_term_end' : inc.deadline;
    const days = inc.days === undefined ? 120 : inc.days;
    if (typeof toF !== 'boolean') fields['incomplete.toF'] = 'invalid';
    if (!DEADLINES.includes(deadline)) fields['incomplete.deadline'] = 'invalid';
    if (!Number.isInteger(days) || days < 7 || days > 365) fields['incomplete.days'] = 'invalid';
    incomplete = { toF, deadline, days };
  }
  if (Object.keys(fields).length) throw invalid(fields);
  const savedVersion = Number.isInteger(body.scaleVersion) && body.scaleVersion > 0 ? body.scaleVersion : 1;
  const scaleVersion = keepVersion ? savedVersion : (current && Number.isInteger(current.scaleVersion) ? current.scaleVersion : 0) + 1;
  return { scale, decimals, repeat, appealDays, remindDaysBefore, incomplete, scaleVersion };
}

const entryOf = (scale, letter) => (Array.isArray(scale) ? scale.find((e) => e.letter === letter) || null : null);
const gradedOf = (scale) => scale.filter((e) => e.gpa && e.points !== null).sort((a, b) => b.points - a.points);

function typable(scale, mode) {
  if (mode === 'su') return new Set(['S', 'U', 'I']);
  return new Set([...scale.filter((e) => e.letter !== 'W' && e.letter !== 'AU' && e.letter !== 'S' && e.letter !== 'U').map((e) => e.letter)]);
}

function failLetter(scale) {
  const list = scale.filter((e) => e.gpa && e.earn === false && e.points === 0);
  return list.find((e) => e.letter === 'F') || list[0] || null;
}

function flagsOf(scale, letter) {
  const e = entryOf(scale, letter);
  if (!e) return null;
  return { points: e.points === null ? null : e.points, gpa: e.gpa === true, earn: e.earn === true, register: e.register === true };
}

function publicScale(scale) {
  return scale.map((e) => ({ letter: e.letter, name: { ...e.name }, points: e.points, min: e.min, gpa: e.gpa, earn: e.earn, register: e.register }));
}

function saveSettings(settings, value) {
  settings.saveOverrides({ ...settings.getOverrides(), grades: value });
}

module.exports = {
  DEFAULTS, DEFAULT_SCALE, SPECIALS, LETTER, loadMath, settingsOf, readSettings, saveSettings, entryOf, gradedOf, typable, failLetter, flagsOf, publicScale,
};
