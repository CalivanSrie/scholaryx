'use strict';

const RESOURCE_ID = /^brs_[0-9a-f-]{36}$/;
const BOOKING_ID = /^bk_[0-9a-f-]{36}$/;
const CODE = /^[A-Za-z0-9._-]{1,30}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIRST_DATE = '1900-01-01';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KINDS = ['room', 'equipment'];
const AUDIENCES = ['all', 'staff'];
const STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'expired', 'checked_out', 'returned'];
const HOLDING = ['pending', 'approved', 'checked_out'];
const STEP = 15;
const DAY = 864e5;
const MAX_SPAN_DAYS = 31;
const RULE_DEFAULTS = { days: [1, 2, 3, 4, 5], opensAt: '08:00', closesAt: '18:00', minMinutes: 30, maxMinutes: 240, maxDays: 7, leadDays: 30, noticeHours: 0 };

const minutes = (t) => (typeof t === 'string' && TIME.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : NaN);
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const validDate = (v) => typeof v === 'string' && DATE.test(v) && v >= FIRST_DATE && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const weekday = (date) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
const onGrid = (t) => Number.isFinite(minutes(t)) && minutes(t) % STEP === 0;

const formats = new Map();
function formatFor(kind, timezone, make) {
  const key = `${kind}|${timezone}`;
  let f = formats.get(key);
  if (!f) {
    f = make();
    if (formats.size < 200) formats.set(key, f);
  }
  return f;
}

function offsetAt(ms, timezone) {
  try {
    const p = Object.fromEntries(formatFor('offset', timezone, () => new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    })).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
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
    return formatFor('day', timezone, () => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function roomSlots(date, start, end) {
  const out = [];
  for (let m = minutes(start); m < minutes(end); m += STEP) out.push(`${date}T${clock(m)}`);
  return out;
}

function daySlots(fromDate, toDate) {
  const out = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) out.push(d);
  return out;
}

const slotsOf = (b) => (b.kind === 'room' ? roomSlots(b.date, b.start, b.end) : daySlots(b.fromDate, b.toDate));
const overlaps = (aStart, aEnd, bStart, bEnd) => minutes(aStart) < minutes(bEnd) && minutes(bStart) < minutes(aEnd);
const sameRoom = (a, b) => {
  const low = (v) => String(v || '').trim().toLowerCase();
  return Boolean(low(a.room)) && low(a.room) === low(b.room) && (!low(a.building) || !low(b.building) || low(a.building) === low(b.building))
    && (!a.campusId || !b.campusId || a.campusId === b.campusId);
};

function spans(list, kind) {
  const out = [];
  for (const s of list) {
    const status = s.status === 'pending' ? 'pending' : 'held';
    const end = kind === 'room' ? `${s.slot.slice(0, 11)}${clock(minutes(s.slot.slice(11)) + STEP)}` : addDays(s.slot, 1);
    const last = out[out.length - 1];
    if (last && last.status === status && last.to === s.slot) last.to = end;
    else out.push({ from: s.slot, to: end, status });
  }
  return out;
}

module.exports = {
  RESOURCE_ID, BOOKING_ID, CODE, DATE, TIME, KINDS, AUDIENCES, STATUSES, HOLDING, STEP, DAY, MAX_SPAN_DAYS, RULE_DEFAULTS,
  minutes, clock, validDate, addDays, daysBetween, weekday, onGrid, offsetAt, instantOf, dayOf, roomSlots, daySlots, slotsOf, overlaps, sameRoom, spans,
};
