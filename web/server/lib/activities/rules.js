'use strict';

const crypto = require('node:crypto');

const ACTIVITY_ID = /^act_[0-9a-f-]{36}$/;
const CLAIM_ID = /^acl_[0-9a-f-]{36}$/;
const HOURS_ID = /^ah_[0-9a-f-]{36}$/;
const FILE_ID = /^af_[a-f0-9]{32}$/;
const REF = /^AC-[0-9A-HJKMNP-TV-Z]{8}$/;
const SESSION_ID = /^s[0-9]{1,2}$/;
const CATEGORY_KEY = /^[a-z][a-z0-9_]{1,29}$/;
const IDEM_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIRST_DATE = '1900-01-01';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const AUDIENCES = ['students', 'all'];
const SIGN_UPS = ['required', 'open'];
const STATUSES = ['draft', 'open', 'closed', 'confirmed', 'cancelled'];
const CLAIM_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'];
const DAY = 864e5;
const HOUR = 36e5;
const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LIMITS = {
  name: 160, description: 4000, place: 200, link: 300, sessions: 30, sessionMinutes: [15, 720], capacity: [1, 20000], staff: 30, unitIds: 50,
  categories: 20, categoryName: 60, claimTitle: 160, claimFiles: 3, claimWindowDays: 365, claimMinutes: [15, 100000], reason: 200,
  claimMaxMinutes: [60, 6000], checkinWindowMinutes: [0, 180], codeSeconds: [30, 300], editDays: [0, 90], dailySignUps: [1, 100],
};

const minutesOf = (t) => (typeof t === 'string' && TIME.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : NaN);
const validDate = (v) => typeof v === 'string' && DATE.test(v) && v >= FIRST_DATE && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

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

function instantOf(date, time, timezone) {
  const guess = Date.parse(`${date}T${time || '00:00'}:00Z`);
  let at = guess - offsetAt(guess, timezone);
  at = guess - offsetAt(at, timezone);
  return new Date(at).toISOString();
}

function dayOf(ms, timezone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function newRef() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += BASE32[bytes[i] & 31];
  return `AC-${out}`;
}

function crockford(buffer, length) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < length) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
    if (out.length >= length) break;
  }
  return out;
}

function hoursText(minutes) {
  const m = Number.isFinite(minutes) && minutes > 0 ? Math.floor(minutes) : 0;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

const sessionWindow = (s, timezone, around = 0) => ({
  from: Date.parse(instantOf(s.date, s.start, timezone)) - around * 60000,
  to: Date.parse(instantOf(s.date, s.end, timezone)) + around * 60000,
});

const spanOf = (sessions, timezone) => {
  const list = sessions.map((s) => sessionWindow(s, timezone));
  return {
    firstStartsAt: new Date(Math.min(...list.map((x) => x.from))).toISOString(),
    lastEndsAt: new Date(Math.max(...list.map((x) => x.to))).toISOString(),
  };
};

const lastSessionDate = (sessions) => sessions.reduce((m, s) => (s.date > m ? s.date : m), '');
const firstSessionDate = (sessions) => sessions.reduce((m, s) => (!m || s.date < m ? s.date : m), '');

module.exports = {
  ACTIVITY_ID, CLAIM_ID, HOURS_ID, FILE_ID, REF, SESSION_ID, CATEGORY_KEY, IDEM_KEY, DATE, TIME, AUDIENCES, SIGN_UPS, STATUSES, CLAIM_STATUSES, DAY, HOUR, LIMITS,
  minutesOf, validDate, addDays, daysBetween, offsetAt, instantOf, dayOf, newRef, crockford, hoursText, sessionWindow, spanOf, lastSessionDate, firstSessionDate,
};
