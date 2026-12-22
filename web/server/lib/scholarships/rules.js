'use strict';

const AR = require('../academics/rules');
const money = require('../money');

const CALL_ID = /^sc_[0-9a-f-]{36}$/;
const APPLICATION_ID = /^sa_[0-9a-f-]{36}$/;
const AWARD_ID = /^saw_[0-9a-f-]{36}$/;
const FILE_ID = /^sf_[a-f0-9]{32}$/;
const USER_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const CODE = /^[A-Z0-9][A-Z0-9._-]{1,19}$/;
const DOC_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const IDEM = /^[A-Za-z0-9_-]{16,64}$/;
const KINDS = ['tuition', 'grant', 'other'];
const CALL_STATUSES = ['draft', 'open', 'closed', 'announced', 'cancelled'];
const APP_STATUSES = ['draft', 'submitted', 'returned', 'awarded', 'not_awarded', 'withdrawn'];
const AWARD_STATUSES = ['active', 'withdrawn', 'declined'];
const END_REASONS = ['ineligible', 'left', 'error'];
const MAX_AWARDS = 10000;
const MAX_COMMITTEE = 20;
const MAX_DOCUMENTS = 10;
const STATEMENT_MAX = 4000;
const NOTE_MAX = 1000;
const LOCKED = ['kind', 'amountSatang', 'awards', 'termId', 'eligibility', 'documents'];
const CALL_KEYS = ['code', 'name', 'description', 'sponsor', 'kind', 'amountSatang', 'awards', 'opensOn', 'closesOn', 'termId', 'eligibility', 'documents', 'committeeIds', 'minReviews', 'advisorStep', 'unitId'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const CONTROL_LONG = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '');
const longText = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL_LONG, ' ').trim()).slice(0, max).join('') : '');
const tooLong = (v, max) => typeof v === 'string' && Array.from(v).length > max;

function bilingual(v, max, long = false) {
  const src = isPlain(v) ? v : {};
  const pick = long ? longText : text;
  return { en: pick(src.en, max), th: pick(src.th, max) };
}

function readGpax(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d(\.\d{1,2})?$/.test(v.trim()) ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 4) return undefined;
  const hundredths = Math.round(n * 100);
  if (Math.abs(hundredths - n * 100) > 1e-7) return undefined;
  return hundredths / 100;
}

const live = (tree, id, keep = []) => tree.byId.has(id) && (tree.byId.get(id).active !== false || keep.includes(id));

function readEligibility(v, tree, fields, keep = []) {
  const src = isPlain(v) ? v : {};
  if (v !== undefined && !isPlain(v)) fields.eligibility = 'invalid';
  for (const k of Object.keys(src)) if (!['unitIds', 'admitYears', 'minGpax', 'showGpax'].includes(k)) fields[`eligibility.${k}`] = 'unknown_setting';
  const unitIds = src.unitIds === undefined ? [] : Array.isArray(src.unitIds) ? [...new Set(src.unitIds)] : null;
  if (!unitIds || unitIds.length > 50 || unitIds.some((id) => typeof id !== 'string' || !live(tree, id, keep))) fields['eligibility.unitIds'] = 'invalid';
  const admitYears = src.admitYears === undefined ? [] : Array.isArray(src.admitYears) ? [...new Set(src.admitYears)] : null;
  if (!admitYears || admitYears.length > 20 || admitYears.some((y) => !Number.isInteger(y) || y < 1950 || y > 2100)) fields['eligibility.admitYears'] = 'invalid';
  const minGpax = readGpax(src.minGpax);
  if (minGpax === undefined) fields['eligibility.minGpax'] = 'invalid';
  if (src.showGpax !== undefined && typeof src.showGpax !== 'boolean') fields['eligibility.showGpax'] = 'invalid';
  return {
    unitIds: unitIds || [], admitYears: (admitYears || []).slice().sort((a, b) => a - b), minGpax: minGpax === undefined ? null : minGpax, showGpax: src.showGpax === true,
  };
}

function readDocuments(v, fields) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_DOCUMENTS) {
    fields.documents = 'invalid';
    return [];
  }
  const seen = new Set();
  return v.map((d, i) => {
    const src = isPlain(d) ? d : {};
    const key = typeof src.key === 'string' ? src.key : '';
    if (!DOC_KEY.test(key) || seen.has(key)) fields[`documents.${i}.key`] = 'invalid';
    seen.add(key);
    const name = bilingual(src.name, 120);
    if (!name.en && !name.th) fields[`documents.${i}.name`] = 'required';
    if (src.required !== undefined && typeof src.required !== 'boolean') fields[`documents.${i}.required`] = 'invalid';
    return { key, name, required: src.required === true };
  });
}

function readCall(body, { current = null, tree, currency }) {
  const src = isPlain(body) ? body : {};
  const fields = {};
  const base = current || {};
  const has = (k) => src[k] !== undefined;
  const code = has('code') ? (typeof src.code === 'string' ? src.code.trim().toUpperCase() : '') : base.code || '';
  if (!CODE.test(code)) fields.code = 'invalid';
  const name = has('name') ? bilingual(src.name, 160) : base.name || { en: '', th: '' };
  if (has('name') && isPlain(src.name) && (tooLong(src.name.en, 160) || tooLong(src.name.th, 160))) fields.name = 'too_long';
  if (!name.en && !name.th) fields.name = 'required';
  const description = has('description') ? bilingual(src.description, 4000, true) : base.description || { en: '', th: '' };
  const sponsor = has('sponsor') ? text(src.sponsor, 160) : base.sponsor || '';
  if (has('sponsor') && typeof src.sponsor !== 'string') fields.sponsor = 'invalid';
  const kind = has('kind') ? src.kind : base.kind;
  if (!KINDS.includes(kind)) fields.kind = 'invalid';
  const amountSatang = has('amountSatang') ? src.amountSatang : base.amountSatang;
  if (!money.isAmount(amountSatang) || amountSatang <= 0) fields.amountSatang = 'invalid';
  const awards = has('awards') ? src.awards : base.awards;
  if (!Number.isInteger(awards) || awards < 1 || awards > MAX_AWARDS) fields.awards = 'invalid';
  const opensOn = has('opensOn') ? src.opensOn : base.opensOn;
  const closesOn = has('closesOn') ? src.closesOn : base.closesOn;
  if (!AR.validDate(opensOn)) fields.opensOn = 'invalid';
  if (!AR.validDate(closesOn)) fields.closesOn = 'invalid';
  else if (AR.validDate(opensOn) && closesOn < opensOn) fields.closesOn = 'before_start';
  let termId = has('termId') ? (src.termId === '' ? null : src.termId) : base.termId === undefined ? null : base.termId;
  if (termId !== null && (typeof termId !== 'string' || !AR.TERM_ID.test(termId))) fields.termId = 'invalid';
  if (kind === 'tuition' && !termId) fields.termId = 'required';
  if (termId === undefined) termId = null;
  const eligibility = has('eligibility') ? readEligibility(src.eligibility, tree, fields, (base.eligibility && base.eligibility.unitIds) || []) : base.eligibility || readEligibility(undefined, tree, fields);
  const documents = has('documents') ? readDocuments(src.documents, fields) : base.documents || [];
  const committeeIds = has('committeeIds') ? (Array.isArray(src.committeeIds) ? [...new Set(src.committeeIds)] : null) : base.committeeIds || [];
  if (!committeeIds || committeeIds.length > MAX_COMMITTEE || committeeIds.some((id) => typeof id !== 'string' || !USER_ID.test(id))) fields.committeeIds = 'invalid';
  const minReviews = has('minReviews') ? src.minReviews : base.minReviews;
  if (!Number.isInteger(minReviews) || minReviews < 1 || minReviews > MAX_COMMITTEE) fields.minReviews = 'invalid';
  const advisorStep = has('advisorStep') ? src.advisorStep : base.advisorStep === true;
  if (typeof advisorStep !== 'boolean') fields.advisorStep = 'invalid';
  const unitId = has('unitId') && !current ? src.unitId : base.unitId;
  if (typeof unitId !== 'string' || !live(tree, unitId, current ? [current.unitId] : [])) fields.unitId = 'invalid';
  return {
    fields,
    call: {
      code, name, description, sponsor, kind, amountSatang, currency: current ? current.currency : currency, awards, opensOn, closesOn, termId, eligibility, documents,
      committeeIds: committeeIds || [], minReviews, advisorStep: advisorStep === true, unitId,
    },
  };
}

const lockedChanged = (a, b) => LOCKED.some((k) => JSON.stringify(a[k] === undefined ? null : a[k]) !== JSON.stringify(b[k] === undefined ? null : b[k]));

module.exports = {
  CALL_ID, APPLICATION_ID, AWARD_ID, FILE_ID, USER_ID, CODE, DOC_KEY, IDEM, KINDS, CALL_STATUSES, APP_STATUSES, AWARD_STATUSES, END_REASONS, STATEMENT_MAX, NOTE_MAX, MAX_COMMITTEE,
  CALL_KEYS, LOCKED, isPlain, text, longText, readCall, readGpax, lockedChanged,
};
