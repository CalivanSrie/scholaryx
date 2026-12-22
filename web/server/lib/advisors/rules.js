'use strict';

const DAY = 864e5;
const APPOINTMENT_ID = /^ava_[0-9a-f-]{36}$/;
const NOTE_ID = /^avn_[0-9a-f-]{36}$/;
const USER_ID = /^[A-Za-z0-9_.:|-]{1,80}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MODES = ['in_person', 'online'];
const KINDS = ['meeting', 'note', 'followup'];
const STATUSES = ['open', 'booked', 'held', 'missed', 'cancelled'];
const RANK = { ok: 0, warn: 1, limit: 2 };
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩]/g;

const validDate = (d) => typeof d === 'string' && DATE.test(d) && d >= '1900-01-01' && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const validTime = (t) => typeof t === 'string' && TIME.test(t);
const minutesOf = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const timeOf = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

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
  const guess = Date.parse(`${date}T${time}:00Z`);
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

function plain(v, max, multiline = false) {
  if (typeof v !== 'string') return '';
  let s = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL, '');
  s = multiline ? s.replace(/\t/g, ' ').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  return Array.from(s.trim()).slice(0, max).join('').trim();
}

function meetingLink(v) {
  if (typeof v !== 'string' || !v.trim()) return '';
  const s = v.trim();
  if (s.length > 300 || /[\s<>"']/.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) return null;
    return u.toString().length <= 300 ? u.toString() : null;
  } catch {
    return null;
  }
}

const worstLevel = (list) => (list || []).reduce((w, x) => ((RANK[x.level] || 0) > (RANK[w] || 0) ? x.level : w), 'ok');
const reaches = (level, threshold) => threshold !== 'off' && (RANK[level] || 0) >= (RANK[threshold] || 99);

module.exports = {
  DAY, APPOINTMENT_ID, NOTE_ID, USER_ID, MODES, KINDS, STATUSES, RANK, validDate, validTime, minutesOf, timeOf, addDays, weekdayOf, offsetAt, instantOf, dayOf, plain, meetingLink,
  worstLevel, reaches,
};
