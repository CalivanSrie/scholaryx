'use strict';

const ID = /^ann[-_][A-Za-z0-9-]{1,60}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const IDEM_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const REF = /^[A-Za-z0-9_|.:-]{1,80}$/;
const LISTS = ['roles', 'unitIds', 'admitYears', 'sectionIds', 'curriculumIds'];
const CAPS = { roles: 10, unitIds: 50, admitYears: 10, sectionIds: 50, curriculumIds: 20 };
const PLACES = ['unitIds', 'sectionIds', 'curriculumIds'];
const STATES = ['unread', 'read', 'unacked', 'acked'];
const CHUNK = 2000;
const MAX_AHEAD_DAYS = 730;
const CREATE_FIELDS = ['titleTh', 'titleEn', 'bodyTh', 'bodyEn', 'important', 'audience', 'requireAck', 'ackBy', 'expiresOn', 'idemKey', 'publicPage'];
const EDIT_FIELDS = ['version', 'titleTh', 'titleEn', 'bodyTh', 'bodyEn', 'important', 'audience', 'requireAck', 'ackBy', 'expiresOn', 'publicPage'];
const DAY = 864e5;

function validDate(v) {
  if (typeof v !== 'string' || !DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

function audienceError() {
  const err = new Error('audience_invalid');
  err.code = 'audience_invalid';
  return err;
}

function readAudience(given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw audienceError();
  for (const k of Object.keys(given)) if (k !== 'kind' && !LISTS.includes(k)) throw audienceError();
  if (given.kind !== 'everyone' && given.kind !== 'groups') throw audienceError();
  const out = { kind: given.kind };
  for (const k of LISTS) {
    const v = given[k] === undefined || given[k] === null ? [] : given[k];
    if (!Array.isArray(v) || v.length > CAPS[k]) throw audienceError();
    const items = k === 'admitYears'
      ? v.map((y) => (typeof y === 'string' && /^\d{4}$/.test(y) ? Number(y) : y))
      : v;
    for (const x of items) {
      if (k === 'admitYears' ? !(Number.isInteger(x) && x >= 1950 && x <= 2100) : !(typeof x === 'string' && REF.test(x))) throw audienceError();
    }
    out[k] = [...new Set(items)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  const total = LISTS.reduce((n, k) => n + out[k].length, 0);
  if (out.kind === 'everyone' && total) throw audienceError();
  if (out.kind === 'groups' && !total) throw audienceError();
  return out;
}

const sameAudience = (a, b) => JSON.stringify(readAudienceLoose(a)) === JSON.stringify(readAudienceLoose(b));

function readAudienceLoose(v) {
  const src = v && typeof v === 'object' ? v : {};
  const out = { kind: src.kind === 'groups' ? 'groups' : 'everyone' };
  for (const k of LISTS) out[k] = [...new Set(Array.isArray(src[k]) ? src[k] : [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

module.exports = {
  ID, DATE, IDEM_KEY, LISTS, CAPS, PLACES, STATES, CHUNK, MAX_AHEAD_DAYS, CREATE_FIELDS, EDIT_FIELDS, DAY, validDate, addDays, readAudience, readAudienceLoose, sameAudience,
};
