'use strict';

const crypto = require('node:crypto');
const D = require('../metrics/defs');
const languages = require('../languages');
const { STATUSES: STANDING } = require('../standing/rules');
const { CALL_STATUSES } = require('../scholarships/rules');
const { CATEGORY_KEY } = require('../issues/rules');

const CODE = /^[A-Z0-9][A-Z0-9._-]{1,29}$/;
const COLUMN_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const TEMPLATE_ID = /^st_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LETTER = /^[A-Z][A-Z+-]{0,3}$/;
const CASE_TYPE = /^[a-z][a-zA-Z0-9]{0,30}(\.[a-zA-Z0-9]{1,30}){0,3}$/;
const ROW_BY = ['unit', 'curriculum', 'admitYear', 'none'];
const UNIT_KINDS = ['campus', 'faculty', 'department', 'program'];
const VALUES = ['value', 'of', 'percent'];
const PARAMS = ['term', 'year'];
const FORMATS = ['csv', 'xlsx'];
const STATUSES = ['active', 'retired'];
const MAX_COLUMNS = 60;
const MAX_FILTERS = 6;
const MAX_FILE = 64 * 1024;
const FILE_FORMAT = 'scholaryx.statsTemplate';
const FILE_VERSION = 1;
const OWN_LANG = 'user';
const AFTER_MAX = 6;
const LIMITS = { name: 160, agency: 160, description: 2000, header: 80 };
const TEMPLATE_KEYS = ['code', 'name', 'agency', 'description', 'rows', 'columns', 'params', 'headerLang', 'format', 'status'];
const COLUMN_KEYS = ['key', 'header', 'metric', 'filter', 'value'];
const LIST_KEY = /^[a-z][a-zA-Z0-9_]{0,39}$/;
const REQUEST_STATUSES = ['submitted', 'processing', 'approved', 'attention', 'cancelled', 'rejected'];
const REG_STATUSES = ['pending', 'applied', 'partly_applied', 'rejected', 'returned', 'withdrawn', 'stale'];

const oneOf = (list) => ({ test: (v) => typeof v === 'string' && list.includes(v), values: [...list] });
const pattern = (re) => ({ test: (v) => typeof v === 'string' && re.test(v), values: null });
const AFTER = { test: (v) => Number.isInteger(v) && v >= 1 && v <= AFTER_MAX, values: Array.from({ length: AFTER_MAX }, (_, i) => i + 1) };

const FILTERS = {
  'students.active': { status: pattern(LIST_KEY) },
  'students.retention': { after: AFTER },
  'grades.distribution': { letter: pattern(LETTER) },
  'standing.status': { status: oneOf(STANDING) },
  'workflow.pending': { type: pattern(CASE_TYPE), age: oneOf(['0-2', '3-6', '7-13', '14+']) },
  'requests.byStatus': { status: oneOf(REQUEST_STATUSES) },
  'registration.requests': { status: oneOf(REG_STATUSES) },
  'attendance.atRisk': { level: oneOf(['warn', 'limit']) },
  'scholarships.awards': { callStatus: oneOf(CALL_STATUSES) },
  'issues.open': { category: pattern(CATEGORY_KEY), overdue: oneOf(['yes', 'no']) },
};

const alwaysHidden = (key) => {
  const def = typeof key === 'string' ? D.get(key) : null;
  return Boolean(def) && def.suppress === 'always';
};

const termBound = (c, params) => {
  const def = D.get(c && c.metric);
  return !def || def.suppress !== 'always' || !def.dims.includes('term') || (Array.isArray(params) && params.includes('term'));
};
const alwaysLevelOf = (t) => (t && Array.isArray(t.columns) && t.columns.some((c) => alwaysHidden(c && c.metric)) ? (t.rows && t.rows.by === 'unit' ? t.rows.unitKind : 'none') : null);

function filtersOf(def) {
  const out = { ...(FILTERS[def.key] || {}) };
  if (def.fixed.includes('measure') && def.measures.length) out.measure = oneOf(def.measures);
  for (const d of Object.keys(out)) if (!def.dims.includes(d) && !def.fixed.includes(d)) delete out[d];
  return out;
}

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '');
const longText = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim()).slice(0, max).join('') : '');
const tooLong = (v, max) => typeof v === 'string' && Array.from(v.normalize('NFC').trim()).length > max;

function readPair(given, max, { required = false, long = false } = {}, at, fields) {
  if (given === undefined && !required) return { en: '', th: '' };
  if (!isPlain(given) || Object.keys(given).some((k) => k !== 'en' && k !== 'th')) {
    fields[at] = 'invalid';
    return { en: '', th: '' };
  }
  const clean = long ? longText : text;
  const out = { en: clean(given.en, max), th: clean(given.th, max) };
  if ((given.en !== undefined && typeof given.en !== 'string') || (given.th !== undefined && typeof given.th !== 'string')) fields[at] = 'invalid';
  else if (tooLong(given.en, max) || tooLong(given.th, max)) fields[at] = 'too_long';
  else if (required && !out.en) fields[at] = 'required';
  return out;
}

function readRows(given, fields) {
  if (!isPlain(given) || Object.keys(given).some((k) => k !== 'by' && k !== 'unitKind')) {
    fields.rows = 'invalid';
    return { by: 'none', unitKind: null };
  }
  if (!ROW_BY.includes(given.by)) {
    fields['rows.by'] = 'invalid';
    return { by: 'none', unitKind: null };
  }
  if (given.by !== 'unit') {
    if (given.unitKind !== undefined && given.unitKind !== null) fields['rows.unitKind'] = 'invalid';
    return { by: given.by, unitKind: null };
  }
  if (!UNIT_KINDS.includes(given.unitKind)) fields['rows.unitKind'] = 'invalid';
  return { by: 'unit', unitKind: UNIT_KINDS.includes(given.unitKind) ? given.unitKind : null };
}

function readColumn(given, i, rows, fields) {
  const at = `columns.${i}`;
  if (!isPlain(given)) {
    fields[at] = 'invalid';
    return null;
  }
  for (const k of Object.keys(given)) if (!COLUMN_KEYS.includes(k)) fields[`${at}.${k}`] = 'unknown_field';
  const key = typeof given.key === 'string' && COLUMN_KEY.test(given.key) ? given.key : '';
  if (!key) fields[`${at}.key`] = 'invalid';
  const header = readPair(given.header, LIMITS.header, { required: true }, `${at}.header`, fields);
  const def = typeof given.metric === 'string' ? D.get(given.metric) : null;
  if (!def) {
    fields[`${at}.metric`] = 'unknown_metric';
    return null;
  }
  if (rows.by !== 'none' && !def.dims.includes(rows.by)) fields[`${at}.metric`] = 'row_dimension_missing';
  const allowed = filtersOf(def);
  const filter = {};
  const raw = given.filter === undefined ? {} : given.filter;
  if (!isPlain(raw)) fields[`${at}.filter`] = 'invalid';
  else {
    const keys = Object.keys(raw);
    if (keys.length > MAX_FILTERS) fields[`${at}.filter`] = 'too_many';
    for (const d of keys) {
      if (!allowed[d] || d === rows.by) fields[`${at}.filter.${d}`] = 'unknown_dimension';
      else if (!allowed[d].test(raw[d])) fields[`${at}.filter.${d}`] = 'invalid_value';
      else filter[d] = raw[d];
    }
    for (const d of def.fixed) if (allowed[d] && filter[d] === undefined && !fields[`${at}.filter.${d}`]) fields[`${at}.filter.${d}`] = 'required';
  }
  const value = given.value === undefined ? 'value' : given.value;
  if (!VALUES.includes(value)) fields[`${at}.value`] = 'invalid';
  else if (value === 'of' && def.unit !== 'percent') fields[`${at}.value`] = 'not_offered';
  else if (value === 'percent' && D.unitOf(def, filter.measure) === 'satang') fields[`${at}.value`] = 'not_offered';
  return { key, header, metric: def.key, filter, value: VALUES.includes(value) ? value : 'value' };
}

function readTemplate(given, { settings } = {}) {
  const fields = {};
  if (!isPlain(given)) return { fields: { template: 'invalid' }, template: null };
  for (const k of Object.keys(given)) if (!TEMPLATE_KEYS.includes(k)) fields[k] = 'unknown_field';
  const code = typeof given.code === 'string' ? given.code.trim() : '';
  if (!CODE.test(code)) fields.code = 'invalid';
  const name = readPair(given.name, LIMITS.name, { required: true }, 'name', fields);
  if (given.agency !== undefined && typeof given.agency !== 'string') fields.agency = 'invalid';
  else if (tooLong(given.agency, LIMITS.agency)) fields.agency = 'too_long';
  const agency = text(given.agency, LIMITS.agency);
  const description = readPair(given.description, LIMITS.description, { long: true }, 'description', fields);
  const rows = readRows(given.rows, fields);
  let columns = [];
  if (!Array.isArray(given.columns) || !given.columns.length || given.columns.length > MAX_COLUMNS) fields.columns = given.columns && given.columns.length > MAX_COLUMNS ? 'too_many' : 'required';
  else {
    columns = given.columns.map((c, i) => readColumn(c, i, rows, fields)).filter(Boolean);
    const keys = columns.map((c) => c.key).filter(Boolean);
    if (new Set(keys).size !== keys.length) fields.columns = 'duplicate_key';
    if (rows.by !== 'unit' && columns.some((c) => alwaysHidden(c.metric)) && !fields['rows.by'] && !fields.rows) fields['rows.by'] = 'always_needs_unit_rows';
  }
  let params = [];
  if (given.params !== undefined) {
    if (!Array.isArray(given.params) || given.params.some((p) => !PARAMS.includes(p)) || new Set(given.params).size !== given.params.length) fields.params = 'invalid';
    else params = PARAMS.filter((p) => given.params.includes(p));
  }
  if (!fields.params && columns.some((c) => !termBound(c, params))) fields.params = 'always_needs_term';
  const headerLang = given.headerLang === undefined ? OWN_LANG : given.headerLang;
  if (headerLang !== OWN_LANG && !languages.isEnabled(headerLang, settings)) fields.headerLang = 'invalid';
  const format = given.format === undefined ? 'csv' : given.format;
  if (!FORMATS.includes(format)) fields.format = 'invalid';
  const status = given.status === undefined ? 'active' : given.status;
  if (!STATUSES.includes(status)) fields.status = 'invalid';
  return { fields, template: { code, name, agency, description, rows, columns, params, headerLang, format, status } };
}

function fileOf(t) {
  return {
    format: FILE_FORMAT, version: FILE_VERSION,
    template: {
      code: t.code, name: t.name, agency: t.agency, description: t.description, rows: t.rows, columns: t.columns, params: t.params, headerLang: t.headerLang, format: t.format,
    },
  };
}

function readFile(given) {
  const value = typeof given === 'string' ? (() => {
    try {
      return JSON.parse(given);
    } catch {
      return undefined;
    }
  })() : given;
  const size = Buffer.byteLength(typeof given === 'string' ? given : JSON.stringify(given === undefined ? null : given) || '', 'utf8');
  if (size > MAX_FILE) return { error: 'template_too_large' };
  if (!isPlain(value)) return { error: 'invalid_file' };
  const fields = {};
  for (const k of Object.keys(value)) if (!['format', 'version', 'template'].includes(k)) fields[k] = 'unknown_field';
  if (value.format !== FILE_FORMAT) fields.format = 'invalid';
  if (value.version !== FILE_VERSION) fields.version = 'invalid';
  if (!isPlain(value.template)) fields.template = 'invalid';
  else if ('status' in value.template) fields['template.status'] = 'unknown_field';
  if (Object.keys(fields).length) return { fields };
  return { template: value.template };
}

const L = (en, th) => ({ en, th });
const SEEDS = [
  {
    code: 'STUDENTS_BY_PROGRAM', name: L('Students by programme and admission year', 'นักศึกษาตามหลักสูตรและปีที่เข้าศึกษา'),
    description: L('Active students of each programme; choose an admission year to count only that intake.', 'นักศึกษาปัจจุบันของแต่ละหลักสูตร เลือกปีที่เข้าศึกษาเพื่อนับเฉพาะรุ่นนั้น'),
    rows: { by: 'unit', unitKind: 'program' }, params: ['year'], format: 'xlsx',
    columns: [
      { key: 'active', header: L('Active students', 'นักศึกษาปัจจุบัน'), metric: 'students.active', filter: {}, value: 'value' },
      { key: 'studying', header: L('Studying', 'กำลังศึกษา'), metric: 'students.active', filter: { status: 'studying' }, value: 'value' },
      { key: 'on_leave', header: L('On leave', 'ลาพักการศึกษา'), metric: 'students.active', filter: { status: 'leave' }, value: 'value' },
    ],
  },
  {
    code: 'NEW_ENTRANTS', name: L('New students by programme', 'นักศึกษาใหม่ตามหลักสูตร'),
    description: L('Students admitted in the chosen year (this year when none is chosen), by programme.', 'นักศึกษาที่เข้าศึกษาในปีที่เลือก (ปีนี้เมื่อไม่ได้เลือก) แยกตามหลักสูตร'),
    rows: { by: 'unit', unitKind: 'program' }, params: ['year'], format: 'xlsx',
    columns: [{ key: 'new_students', header: L('New students', 'นักศึกษาใหม่'), metric: 'students.new', filter: {}, value: 'value' }],
  },
  {
    code: 'GRADUATES', name: L('Graduates by programme', 'ผู้สำเร็จการศึกษาตามหลักสูตร'),
    description: L('Approved graduations of the chosen term, by programme.', 'ผู้สำเร็จการศึกษาที่ได้รับอนุมัติในภาคเรียนที่เลือก แยกตามหลักสูตร'),
    rows: { by: 'unit', unitKind: 'program' }, params: ['term'], format: 'xlsx',
    columns: [{ key: 'graduates', header: L('Graduates', 'ผู้สำเร็จการศึกษา'), metric: 'students.graduated', filter: {}, value: 'value' }],
  },
];

const newId = () => `st_${crypto.randomUUID()}`;

module.exports = {
  CODE, COLUMN_KEY, TEMPLATE_ID, ROW_BY, UNIT_KINDS, VALUES, PARAMS, FORMATS, STATUSES, MAX_COLUMNS, MAX_FILE, FILE_FORMAT, FILE_VERSION, LIMITS, SEEDS,
  filtersOf, readTemplate, fileOf, readFile, newId, isPlain, alwaysHidden, alwaysLevelOf, termBound, OWN_LANG,
};
