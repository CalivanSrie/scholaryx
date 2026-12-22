'use strict';

const { HttpError } = require('../http');
const AR = require('../academics/rules');

const KEYS = new Set(['categories', 'minGpax', 'normalYears', 'maxYears', 'tests', 'activityHours', 'equivalents', 'outsideMajor']);
const CATEGORY_KEYS = new Set(['parentKey', 'order', 'free', 'minGpa']);
const MAX_DEPTH = 4;
const MAX_EQUIVALENTS = 400;
const MAX_EQUALS = 10;
const TYPE_KEY = /^[a-z][a-z0-9_]{1,29}$/;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const twoDecimals = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-7;

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

function defaultsFor(curriculum) {
  const categories = {};
  (curriculum && Array.isArray(curriculum.categories) ? curriculum.categories : []).forEach((c, i) => {
    categories[c.key] = { parentKey: null, order: Math.min(99, i + 1), free: false, minGpa: null };
  });
  return {
    curriculumId: curriculum ? curriculum.id : null, categories, minGpax: 2, normalYears: 4, maxYears: 8, tests: [], activityHours: 0, equivalents: [], outsideMajor: [], version: 0,
    updatedAt: null, updatedBy: '',
  };
}

function rulesFor(curriculum, saved) {
  const base = defaultsFor(curriculum);
  if (!saved) return base;
  const keys = new Set(Object.keys(base.categories));
  const categories = {};
  for (const k of keys) categories[k] = isPlain(saved.categories) && isPlain(saved.categories[k]) ? { ...base.categories[k], ...saved.categories[k] } : base.categories[k];
  for (const [k, v] of Object.entries(categories)) if (v.parentKey && !keys.has(v.parentKey)) categories[k] = { ...v, parentKey: null };
  return {
    ...base,
    categories,
    minGpax: Number.isFinite(Number(saved.minGpax)) ? Number(saved.minGpax) : base.minGpax,
    normalYears: Number(saved.normalYears) || base.normalYears,
    maxYears: Number(saved.maxYears) || base.maxYears,
    tests: Array.isArray(saved.tests) ? saved.tests.filter((t) => typeof t === 'string') : [],
    activityHours: Number(saved.activityHours) || 0,
    equivalents: Array.isArray(saved.equivalents) ? saved.equivalents.filter((e) => isPlain(e) && typeof e.courseCode === 'string' && Array.isArray(e.equals)) : [],
    outsideMajor: Array.isArray(saved.outsideMajor) ? saved.outsideMajor.filter((k) => keys.has(k)) : [],
    version: Number(saved.version) || 0,
    updatedAt: saved.updatedAt || null,
    updatedBy: saved.updatedBy || '',
  };
}

function depthOf(categories, key) {
  const seen = new Set();
  let depth = 0;
  for (let k = key; k; k = categories[k] ? categories[k].parentKey : null) {
    if (seen.has(k)) return Infinity;
    seen.add(k);
    depth += 1;
  }
  return depth;
}

function readRules(body, { curriculum, maxPoints, testKeys }) {
  if (!isPlain(body)) throw invalid({ body: 'invalid' });
  const fields = {};
  for (const k of Object.keys(body)) if (!KEYS.has(k)) fields[k] = 'unknown_setting';
  const base = defaultsFor(curriculum);
  const known = new Set(Object.keys(base.categories));
  const categories = {};
  const given = body.categories === undefined ? base.categories : body.categories;
  if (!isPlain(given)) fields.categories = 'invalid';
  else {
    for (const [key, raw] of Object.entries(given)) {
      const at = `categories.${key}`;
      if (!known.has(key)) {
        fields[at] = 'unknown_category';
        continue;
      }
      if (!isPlain(raw)) {
        fields[at] = 'invalid';
        continue;
      }
      for (const k of Object.keys(raw)) if (!CATEGORY_KEYS.has(k)) fields[`${at}.${k}`] = 'unknown_setting';
      const parentKey = raw.parentKey === undefined || raw.parentKey === null || raw.parentKey === '' ? null : raw.parentKey;
      if (parentKey !== null && (typeof parentKey !== 'string' || !known.has(parentKey) || parentKey === key)) fields[`${at}.parentKey`] = 'invalid';
      const order = raw.order === undefined ? base.categories[key].order : raw.order;
      if (!Number.isInteger(order) || order < 1 || order > 99) fields[`${at}.order`] = 'invalid';
      const free = raw.free === true;
      if (raw.free !== undefined && typeof raw.free !== 'boolean') fields[`${at}.free`] = 'invalid';
      const minGpa = raw.minGpa === undefined || raw.minGpa === null || raw.minGpa === '' ? null : raw.minGpa;
      if (minGpa !== null && (typeof minGpa !== 'number' || !Number.isFinite(minGpa) || minGpa < 0 || minGpa > maxPoints || !twoDecimals(minGpa))) fields[`${at}.minGpa`] = 'invalid';
      categories[key] = { parentKey, order, free, minGpa };
    }
    for (const k of known) if (!categories[k]) categories[k] = base.categories[k];
    for (const k of known) if (depthOf(categories, k) > MAX_DEPTH) fields[`categories.${k}.parentKey`] = depthOf(categories, k) === Infinity ? 'cycle' : 'too_deep';
    if (Object.values(categories).filter((c) => c.free).length > 1) fields.categories = 'one_free_only';
  }
  const minGpax = body.minGpax === undefined ? base.minGpax : body.minGpax;
  if (typeof minGpax !== 'number' || !Number.isFinite(minGpax) || minGpax < 0 || minGpax > maxPoints || !twoDecimals(minGpax)) fields.minGpax = 'invalid';
  const normalYears = body.normalYears === undefined ? base.normalYears : body.normalYears;
  const maxYears = body.maxYears === undefined ? base.maxYears : body.maxYears;
  if (!Number.isInteger(normalYears) || normalYears < 1 || normalYears > 10) fields.normalYears = 'invalid';
  if (!Number.isInteger(maxYears) || maxYears > 15 || maxYears < normalYears) fields.maxYears = 'invalid';
  const tests = body.tests === undefined ? [] : body.tests;
  if (!Array.isArray(tests) || tests.length > 10 || tests.some((t) => typeof t !== 'string' || !TYPE_KEY.test(t) || !testKeys.has(t)) || new Set(tests).size !== tests.length) fields.tests = 'invalid';
  const activityHours = body.activityHours === undefined ? 0 : body.activityHours;
  if (!Number.isInteger(activityHours) || activityHours < 0 || activityHours > 2000) fields.activityHours = 'invalid';
  const equivalents = [];
  const rawEq = body.equivalents === undefined ? [] : body.equivalents;
  if (!Array.isArray(rawEq) || rawEq.length > MAX_EQUIVALENTS) fields.equivalents = 'invalid';
  else {
    rawEq.forEach((e, i) => {
      const at = `equivalents.${i}`;
      if (!isPlain(e) || Object.keys(e).some((k) => !['courseCode', 'equals'].includes(k))) {
        fields[at] = 'invalid';
        return;
      }
      const code = typeof e.courseCode === 'string' ? e.courseCode.trim().toUpperCase() : '';
      if (!AR.COURSE_CODE.test(code)) fields[`${at}.courseCode`] = 'invalid';
      const equals = Array.isArray(e.equals) ? e.equals.map((x) => (typeof x === 'string' ? x.trim().toUpperCase() : '')) : null;
      if (!equals || !equals.length || equals.length > MAX_EQUALS || equals.some((x) => !AR.COURSE_CODE.test(x)) || new Set(equals).size !== equals.length) fields[`${at}.equals`] = 'invalid';
      else if (equals.includes(code)) fields[`${at}.equals`] = 'self';
      equivalents.push({ courseCode: code, equals: equals || [] });
    });
  }
  const outsideMajor = body.outsideMajor === undefined ? [] : body.outsideMajor;
  if (!Array.isArray(outsideMajor) || outsideMajor.some((k) => typeof k !== 'string' || !known.has(k)) || new Set(outsideMajor).size !== outsideMajor.length) fields.outsideMajor = 'invalid';
  if (Object.keys(fields).length) throw invalid(fields);
  return { categories, minGpax, normalYears, maxYears, tests: [...tests], activityHours, equivalents, outsideMajor: [...outsideMajor] };
}

module.exports = { defaultsFor, rulesFor, readRules, KEYS };
