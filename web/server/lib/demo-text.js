// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./config');
const { checkUpload } = require('./file-checks/pool');
const { BY_KEY } = require('./records/fields');

const SAMPLES = {
  th: ['ตัวอย่าง', 'ข้อความตัวอย่าง', 'ข้อความตัวอย่าง (เดโมไม่เก็บสิ่งที่พิมพ์จริง)'],
  en: ['Sample', 'Sample text', 'Sample text (this demo does not keep what is typed)'],
};
const GRADE_SHEET = /^\/api\/grades\/sheets\/[^/]+$/;
const USUAL_PARTS = {
  th: new Set(['สอบกลางภาค', 'สอบปลายภาค', 'สอบย่อย', 'แบบทดสอบย่อย', 'งาน', 'งานที่มอบหมาย', 'การบ้าน', 'โครงงาน', 'รายงาน', 'นำเสนอ', 'ปฏิบัติการ', 'การเข้าเรียน', 'การมีส่วนร่วม']),
  en: new Set(['midterm', 'midterm exam', 'final', 'final exam', 'quiz', 'quizzes', 'assignment', 'assignments', 'homework', 'project', 'report', 'presentation', 'lab', 'attendance', 'participation']),
};
const EMAIL = 'visitor@example.edu';
const LINK = 'https://example.com/';
const FILE_DIR = path.join(ROOT, 'scripts', 'fixtures', 'demo-upload');

const RAW = new Set(['password', 'current', 'next', 'token', '_t']);
const KEEP = new Set([
  'action', 'advisorId', 'applicationId', 'applicationIds', 'applyFrom', 'applyTo', 'appointmentId', 'assigneeId', 'attachments', 'audience', 'batchId', 'by',
  'callId', 'campusId', 'category', 'categoryId', 'categoryKey', 'channel', 'channels', 'closesOn', 'companyId', 'confirm', 'country', 'courseCode',
  'creditPattern', 'curriculumId', 'curriculumIds', 'date', 'decision', 'digest', 'dueAt', 'dueOn', 'end', 'endsAt', 'endsOn', 'evidenceFileId',
  'evidenceIds', 'expiresOn', 'facultyId', 'fileId', 'fileIds', 'formKey', 'format', 'from', 'fromDate', 'gradeId', 'group', 'headerLang', 'id', 'idemKey', 'ids',
  'invoiceId', 'invoiceIds', 'itemId', 'key', 'kind', 'lang', 'letter', 'level', 'method', 'metric', 'mode', 'needs', 'on', 'opensOn', 'orgUnitId', 'outcome',
  'paidOn', 'params', 'per', 'permissions', 'placementId', 'prerequisites', 'priority', 'purposeKey', 'purposes', 'reasonCode', 'ref', 'relation', 'resourceId',
  'resubmitUntil', 'result', 'roleId', 'round', 'roundId', 'scope', 'scopes', 'section', 'sectionId', 'sectionIds', 'sessionId', 'severity', 'sort', 'source', 'start',
  'startsAt', 'startsOn', 'status', 'studentId', 'studentIds', 'subjectUserId', 'supervisorId', 'takenOn', 'targetId', 'task', 'teacherIds', 'teachers', 'templateKey',
  'term', 'termId', 'to', 'toDate', 'type', 'typeKey', 'unitId', 'unitIds', 'until', 'userId', 'userIds', 'validFrom', 'validTo', 'version',
]);
const EMAIL_KEYS = new Set(['email', 'mail']);
const PHONE_KEYS = new Set(['phone', 'mobile', 'tel', 'fax']);
const LINK_KEYS = new Set(['link', 'url', 'website']);
const CODE_KEYS = new Set(['code']);
const PLACE_KEYS = new Set(['room', 'building']);
const PLACE_LETTERS = /^[A-Z]{1,3}$/;
const PLACE_WORDS = { th: { room: 'ห้องตัวอย่าง', building: 'อาคารตัวอย่าง' }, en: { room: 'Sample room', building: 'Sample building' } };
const LANGS = new Set(['th', 'en']);
const TEXT_TYPES = new Set(['text', 'text2']);

const SKIPPED = [/^\/api\/auth(\/|$)/, /^\/api\/site-mode$/];
const ONLY_LABEL = [/^\/api\/passkeys(\/|$)/];
const ROUTE_KEEP = [
  [/^\/api\/feedback(\/|$)/, ['topic', 'code']],
  [/^\/api\/transfer(\/|$)/, ['code']],
  [/^\/api\/integrity\/cases\/[^/]+\/outcome$/, ['code']],
  [/^\/api\/docgen\/issue$/, ['purpose']],
  [/^\/api\/proof\/token$/, ['purpose']],
  [/^\/api\/stats(\/|$)/, ['value']],
];

const KEEP_ENDING = /[a-z](Id|Ids|On|At|From|To|Until|Lang|Kind|Type|Types|Status|Mode|Level|Key|Keys|Version|Years)$/;
const WORD = /^(?:[a-z][A-Za-z0-9_-]{1,40}|[A-Z]{2,4})$/;
const WORD_SOURCES = ['api', 'lib', 'db'].map((d) => path.join(ROOT, 'server', d));
const NOT_WORDS = new Set(['common-passwords.js', 'demo-text.js']);

const LISTED_CATEGORY = [/^\/api\/messages(\/|$)/, /^\/(?!api\/)/];

const TOKEN =/^[\x21-\x7e]{0,300}$/;
const PLAIN_VALUE = [
  /^-?\d{1,6}(\.\d{1,4})?$/,
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/,
  /^\d{1,2}:\d{2}$/,
  /^\d{4}-\d{1,2}$/,
  /^([a-z]{1,5}_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  /^[a-z]{1,5}_[0-9a-f]{16,40}$/,
];
const CODE = /^(?:[A-Z]{1,3}-?){0,3}\d{1,8}$/;
const ODD_CODE = /ASS|CUM|FAG|FUC|FUK|SEX|TIT|WTF/;
const THAI = /[\u0e00-\u0e7f]/;

let words = null;
function ownWords() {
  if (words) return words;
  words = new Set();
  for (const dir of WORD_SOURCES) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (!e.isFile() || !e.name.endsWith('.js') || NOT_WORDS.has(e.name)) continue;
      const source = fs.readFileSync(path.join(e.parentPath, e.name), 'utf8');
      for (const m of source.matchAll(/'([A-Za-z][A-Za-z0-9_-]{1,40})'/g)) words.add(m[1]);
    }
  }
  return words;
}

const BOTH = { short: 'ข้อความตัวอย่าง (Sample)', long: 'ข้อความตัวอย่าง เดโมไม่เก็บที่พิมพ์ · Sample text', place: 'ห้องตัวอย่าง (Sample room)' };

function sampleText(typed, lang = '') {
  const list = SAMPLES[lang || (THAI.test(typed) ? 'th' : 'en')];
  if (typed.length >= 60) return lang ? list[2] : BOTH.long;
  if (typed.length >= 20) return lang ? list[1] : BOTH.short;
  return list[0];
}

function sampleDigits(typed) {
  let seen = 0;
  return typed.replace(/\d/g, (d) => {
    seen += 1;
    return seen <= 2 ? d : '0';
  });
}

function sampleCode(typed) {
  if (CODE.test(typed) && !ODD_CODE.test(typed)) return typed;
  const digits = crypto.createHash('sha256').update(typed).digest('hex').replace(/[a-f]/g, '').slice(0, 5).padEnd(5, '0');
  return `${/^[a-z0-9_-]+$/.test(typed) ? 's' : 'S'}${digits}`;
}

function samplePlace(typed, key) {
  if ((CODE.test(typed) || PLACE_LETTERS.test(typed)) && !ODD_CODE.test(typed)) return typed;
  const n = parseInt(crypto.createHash('sha256').update(typed).digest('hex').slice(0, 6), 16) % 900 + 100;
  return `${PLACE_WORDS[THAI.test(typed) ? 'th' : 'en'][key]} ${n}`;
}

function samplePhone(typed) {
  return /^\+?[\d\s().-]{1,24}$/.test(typed) ? sampleDigits(typed) : '+6620000000';
}

function sampleString(value, key, lang, keep) {
  if (RAW.has(key) || value.trim() === '') return value;
  if ((KEEP.has(key) || keep.has(key) || KEEP_ENDING.test(key)) && TOKEN.test(value)) return value;
  if (WORD.test(value) && ownWords().has(value)) return value;
  if (key === 'place' && !lang) return CODE.test(value) && !ODD_CODE.test(value) ? value : BOTH.place;
  if (EMAIL_KEYS.has(key)) return EMAIL;
  if (PHONE_KEYS.has(key)) return samplePhone(value);
  if (LINK_KEYS.has(key)) return LINK;
  if (PLACE_KEYS.has(key)) return samplePlace(value, key);
  if (CODE_KEYS.has(key)) return sampleCode(value);
  if (PLAIN_VALUE.some((re) => re.test(value))) return value;
  if (/^[\d\s-]{7,24}$/.test(value)) return sampleDigits(value);
  return sampleText(value, lang);
}

function recordValue(value, key, change) {
  const field = BY_KEY.get(key);
  if (!field) return change(value, 'text', '');
  if (field.type === 'phone') return change(value, 'phone', '');
  if (field.type === 'email') return change(value, 'email', '');
  if (TEXT_TYPES.has(field.type)) return change(value, 'text', '');
  return change(value, 'id', '');
}

function samplePart(typed, lang, i) {
  if (typed.trim() === '' || USUAL_PARTS[lang].has(typed.trim().toLowerCase())) return typed;
  return `${SAMPLES[lang][0]} ${i + 1}`;
}

function sampleBody(pathname, body) {
  if (!body || typeof body !== 'object' || SKIPPED.some((re) => re.test(pathname))) return { body, changed: false };
  const keep = new Set(ROUTE_KEEP.filter(([re]) => re.test(pathname)).flatMap(([, keys]) => keys));
  const labelOnly = ONLY_LABEL.some((re) => re.test(pathname));
  const listed = LISTED_CATEGORY.some((re) => re.test(pathname));
  const untouched = (key) => (labelOnly && key !== 'label') || (listed && key === 'category');
  const parts = GRADE_SHEET.test(pathname);
  let changed = false;
  const partName = (name, i) => Object.fromEntries(Object.entries(name).map(([lang, typed]) => {
    if (typeof typed !== 'string' || !LANGS.has(lang)) return [lang, change(typed, 'name', '')];
    const next = samplePart(typed, lang, i);
    if (next !== typed) changed = true;
    return [lang, next];
  }));
  const part = (value, i) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return change(value, 'components', '');
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'name' && v && typeof v === 'object' && !Array.isArray(v) ? partName(v, i) : change(v, k, '')]));
  };
  const change = (value, key, lang) => {
    if (typeof value === 'string') {
      const next = untouched(key) ? value : sampleString(value, key, lang, keep);
      if (next !== value) changed = true;
      return next;
    }
    if (Array.isArray(value)) return value.map((v, i) => (parts && key === 'components' ? part(v, i) : change(v, key, lang)));
    if (value && typeof value === 'object') {
      const records = key === 'values' && Object.keys(value).some((k) => BY_KEY.has(k));
      return Object.fromEntries(Object.entries(value).map(([k, v]) => {
        if (records) return [k, recordValue(v, k, change)];
        return [k, LANGS.has(k) ? change(v, key, k) : change(v, k, '')];
      }));
    }
    return value;
  };
  const next = change(body, '', '');
  return { body: next, changed };
}

const files = new Map();
function sampleFile(ext) {
  if (!files.has(ext)) files.set(ext, fs.readFileSync(path.join(FILE_DIR, `sample.${ext}`)));
  return Buffer.from(files.get(ext));
}

async function sampleUpload(purpose, bytes) {
  const { ext } = await checkUpload(bytes, purpose);
  return { body: sampleFile(ext), name: `sample.${ext}` };
}

module.exports = { sampleBody, sampleUpload, sampleText, SAMPLES, KEEP, RAW, EMAIL, LINK, FILE_DIR };
