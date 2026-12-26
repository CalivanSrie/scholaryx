'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const DEFAULT_LIMIT = 50;
const ROUND_KINDS = ['quota', 'portfolio', 'exam', 'direct'];
const ROUND_STATUSES = ['draft', 'open', 'closed', 'reviewing', 'announced', 'done'];
const APPLICATION_STATUSES = ['draft', 'sent', 'withdrawn', 'reviewing', 'passed', 'waitlist', 'failed', 'confirmed', 'declined', 'enrolled'];
const AUDIT_ACTION = /^[a-z][a-z0-9_.]{1,59}$/;
const DETAIL_KEY = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const FILE_ID = /^ad_[0-9a-f]{32}$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const IDS = {
  round: new RegExp(`^ar_${UUID}$`),
  programme: new RegExp(`^ap_${UUID}$`),
  applicant: new RegExp(`^ac_${UUID}$`),
  application: new RegExp(`^aa_${UUID}$`),
  file: FILE_ID,
};

const iso = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  if (!Number.isFinite(t)) throw new TypeError('admissions: bad time');
  return new Date(t).toISOString();
};
const text = (v, max = 200) => (v === undefined || v === null ? '' : String(v).slice(0, max));
const textOrNull = (v, max = 200) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, max));
const multi = (v, max = 500) => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return { en: text(o.en, max), th: text(o.th, max) };
};
const NOTICE_MAX = 20000;
const strings = (v) => (Array.isArray(v) ? v.filter((x) => x !== undefined && x !== null && x !== '').map(String) : []);
const int = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : fallback;
};
const num = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const oneOf = (list, v, fallback) => {
  if (v === undefined || v === null || v === '') return fallback;
  if (!list.includes(v)) throw new TypeError(`admissions: bad value ${String(v).slice(0, 40)}`);
  return v;
};
const scoreItems = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object').map((x) => ({
  key: text(x.key, 40), name: multi(x.name), max: num(x.max) === null ? 0 : num(x.max), weight: num(x.weight) === null ? 1 : num(x.weight),
}));
const clamp = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const pageOf = (limit, offset) => ({ limit: limit === undefined ? DEFAULT_LIMIT : clamp(limit), offset: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(offset) || 0))) });
const listOf = (v) => (v === undefined || v === null || v === '' ? null : (Array.isArray(v) ? v : [v]).map(String));

const newId = (prefix) => `${prefix}_${crypto.randomUUID()}`;
const newFileId = () => `ad_${crypto.randomBytes(16).toString('hex')}`;

function round(r, cur = null) {
  return {
    id: cur ? cur.id : text(r.id, 80) || newId('ar'),
    code: text(r.code === undefined && cur ? cur.code : r.code, 40),
    unitId: textOrNull(r.unitId === undefined && cur ? cur.unitId : r.unitId, 80),
    name: multi(r.name === undefined && cur ? cur.name : r.name),
    kind: oneOf(ROUND_KINDS, r.kind === undefined && cur ? cur.kind : r.kind, 'direct'),
    academicYear: num(r.academicYear === undefined && cur ? cur.academicYear : r.academicYear),
    opensAt: iso(r.opensAt === undefined && cur ? cur.opensAt : r.opensAt),
    closesAt: iso(r.closesAt === undefined && cur ? cur.closesAt : r.closesAt),
    announceAt: iso(r.announceAt === undefined && cur ? cur.announceAt : r.announceAt),
    confirmBy: iso(r.confirmBy === undefined && cur ? cur.confirmBy : r.confirmBy),
    status: oneOf(ROUND_STATUSES, r.status === undefined && cur ? cur.status : r.status, 'draft'),
    committeeIds: strings(r.committeeIds === undefined && cur ? cur.committeeIds : r.committeeIds),
    scoreItems: scoreItems(r.scoreItems === undefined && cur ? cur.scoreItems : r.scoreItems),
    passScore: num(r.passScore === undefined && cur ? cur.passScore : r.passScore),
    privacyNotice: multi(r.privacyNotice === undefined && cur ? cur.privacyNotice : r.privacyNotice, NOTICE_MAX),
    idemKey: cur ? cur.idemKey : textOrNull(r.idemKey, 64),
    idemHash: cur ? cur.idemHash : textOrNull(r.idemHash, 128),
    createdBy: cur ? cur.createdBy : textOrNull(r.createdBy, 80),
    createdAt: cur ? cur.createdAt : iso(r.createdAt) || new Date().toISOString(),
  };
}

function programme(p, cur = null) {
  const pick = (k) => (p[k] === undefined && cur ? cur[k] : p[k]);
  return {
    id: cur ? cur.id : text(p.id, 80) || newId('ap'),
    roundId: cur ? cur.roundId : text(p.roundId, 80),
    curriculumId: textOrNull(pick('curriculumId'), 80),
    majorId: textOrNull(pick('majorId'), 80),
    level: textOrNull(pick('level'), 40),
    programType: textOrNull(pick('programType'), 40),
    seats: int(pick('seats')),
    waitlist: int(pick('waitlist')),
    minQualification: textOrNull(pick('minQualification'), 200),
    sort: int(pick('sort')),
    createdAt: cur ? cur.createdAt : iso(p.createdAt) || new Date().toISOString(),
  };
}

function roundDocument(roundId, d, i) {
  const key = text(d && d.key, 40);
  if (!key) throw new TypeError('admissions: document key missing');
  return { roundId: String(roundId), key, name: multi(d.name), required: d.required === true, purpose: text(d.purpose || 'student', 40), sort: i };
}

function applicant(a, cur = null) {
  const pick = (k) => (a[k] === undefined && cur ? cur[k] : a[k]);
  const emailHash = text(pick('emailHash'), 128);
  if (!emailHash) throw new TypeError('admissions: emailHash missing');
  return {
    id: cur ? cur.id : text(a.id, 80) || newId('ac'),
    emailHash,
    emailSealed: text(pick('emailSealed'), 4000),
    sealed: text(pick('sealed'), 200000),
    lang: textOrNull(pick('lang'), 10),
    lastSignInAt: iso(pick('lastSignInAt')),
    createdAt: cur ? cur.createdAt : iso(a.createdAt) || new Date().toISOString(),
  };
}

function application(a, cur = null) {
  const pick = (k) => (a[k] === undefined && cur ? cur[k] : a[k]);
  const out = {
    id: cur ? cur.id : text(a.id, 80) || newId('aa'),
    number: cur ? cur.number : null,
    roundId: cur ? cur.roundId : text(a.roundId, 80),
    programmeIds: strings(pick('programmeIds')),
    applicantId: cur ? cur.applicantId : text(a.applicantId, 80),
    status: oneOf(APPLICATION_STATUSES, pick('status'), 'draft'),
    sentAt: iso(pick('sentAt')),
    caseId: textOrNull(pick('caseId'), 80),
    idemKey: cur ? cur.idemKey : textOrNull(a.idemKey, 64),
    idemHash: cur ? cur.idemHash : textOrNull(a.idemHash, 128),
    createdAt: cur ? cur.createdAt : iso(a.createdAt) || new Date().toISOString(),
  };
  if (!out.roundId || !out.applicantId) throw new TypeError('admissions: roundId and applicantId are needed');
  return out;
}

function file(f) {
  const id = f.id === undefined || f.id === null || f.id === '' ? newFileId() : String(f.id);
  if (!FILE_ID.test(id)) throw new TypeError('admissions: bad file id');
  const applicationId = text(f.applicationId, 80);
  if (!applicationId) throw new TypeError('admissions: applicationId missing');
  return { id, applicationId, docKey: text(f.docKey, 40), size: int(f.size), sha256: text(f.sha256, 64), at: iso(f.at) || new Date().toISOString() };
}

function auditEntry(e) {
  const action = String((e && e.action) || '');
  if (!AUDIT_ACTION.test(action)) throw new TypeError('admissions: bad audit action');
  const detail = {};
  const given = e.detail && typeof e.detail === 'object' && !Array.isArray(e.detail) ? e.detail : {};
  for (const [k, v] of Object.entries(given).slice(0, 20)) {
    if (!DETAIL_KEY.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) detail[k] = v;
    else if (typeof v === 'boolean') detail[k] = v;
    else if (typeof v === 'string') detail[k] = v.slice(0, 120);
  }
  return {
    id: newId('al'), at: iso(e.at) || new Date().toISOString(), action, roundId: textOrNull(e.roundId, 80), applicationId: textOrNull(e.applicationId, 80),
    by: textOrNull(e.by, 80), detail,
  };
}

const numberOf = (code, seq) => `${code}-${String(seq).padStart(5, '0')}`;

module.exports = {
  LIMIT, DEFAULT_LIMIT, NOTICE_MAX, ROUND_KINDS, ROUND_STATUSES, APPLICATION_STATUSES, FILE_ID, IDS,
  iso, multi, strings, listOf, pageOf, newId, newFileId, numberOf,
  round, programme, roundDocument, applicant, application, file, auditEntry,
};
