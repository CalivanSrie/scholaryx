'use strict';

const { HttpError } = require('../http');
const languages = require('../languages');

const TERM_ID = /^[0-9]{4}-[a-z0-9]{1,8}$/;
const TERM_ID_MAX = 13;
const TERM_CODE = /^[a-z0-9]{1,8}$/;
const COURSE_CODE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;
const CURRICULUM_CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/;
const CATEGORY_KEY = /^[a-z0-9][a-z0-9_-]{0,29}$/;
const SECTION = /^[A-Za-z0-9-]{1,10}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIRST_DATE = '1900-01-01';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CREDIT_PATTERN = /^(\d{1,2}(?:\.\d)?)\((\d{1,2})-(\d{1,2})-(\d{1,2})\)$/;
const PATTERNS = ['two_summer', 'three', 'quarters', 'custom'];
const ERAS = ['BE', 'CE'];
const TERM_KINDS = ['regular', 'summer'];
const TERM_STATUSES = ['planning', 'registration', 'teaching', 'grading', 'closed'];
const EVENT_KINDS = ['registration', 'add_drop', 'withdraw', 'classes', 'midterm', 'final', 'grade_submission', 'grade_release', 'holiday', 'other'];
const ENROLLMENT_STATUSES = ['enrolled', 'waitlisted', 'withdrawn', 'audit'];
const ENROLLMENT_SOURCES = ['import', 'staff', 'registration'];
const COUNTED = ['enrolled', 'audit'];
const DEFAULT_SETTINGS = { pattern: 'two_summer', timezone: 'Asia/Bangkok', yearEra: 'BE', creditLimit: 22 };
const CREDIT_LIMIT = { min: 1, max: 60 };
const validCreditLimit = (v) => Number.isInteger(v) && v >= CREDIT_LIMIT.min && v <= CREDIT_LIMIT.max;
const MEETING_KINDS = ['C', 'L', 'R', 'S', 'T'];
const LIMITS = { name: 160, description: 2000, room: 40, building: 40, roomType: 40, meetings: 20, teachers: 20, prerequisites: 20, categories: 30, courses: 400 };
const DAYS = {
  1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7,
  mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7,
  'จ': 1, 'อ': 2, 'พ': 3, 'พฤ': 4, 'ศ': 5, 'ส': 6, 'อา': 7,
  'จันทร์': 1, 'อังคาร': 2, 'พุธ': 3, 'พฤหัสบดี': 4, 'ศุกร์': 5, 'เสาร์': 6, 'อาทิตย์': 7,
};

function termParam(value, { legacy = false } = {}) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > TERM_ID_MAX) throw new HttpError(400, 'bad_term');
  if (!TERM_ID.test(value) && !(legacy && /^[0-9]{4}\/[1-3]$/.test(value))) throw new HttpError(400, 'bad_term');
  return value;
}

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const plain = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const longText = (v, max) => (typeof v === 'string' ? v.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().slice(0, max) : '');

function pair(v, max, long = false) {
  const src = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const read = long ? longText : text;
  return { en: read(src.en, max), th: read(src.th, max) };
}

function nameCheck(name, { settings, required }) {
  return required && languages.textMissing(name, settings) ? 'required' : '';
}

function validDate(s) {
  if (typeof s !== 'string' || !DATE.test(s) || s < FIRST_DATE) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function validZone(zone) {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function settingsOf(settings) {
  const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).academics : null;
  const src = saved && typeof saved === 'object' ? saved : {};
  return {
    pattern: PATTERNS.includes(src.pattern) ? src.pattern : DEFAULT_SETTINGS.pattern,
    timezone: validZone(src.timezone) ? src.timezone : DEFAULT_SETTINGS.timezone,
    yearEra: ERAS.includes(src.yearEra) ? src.yearEra : DEFAULT_SETTINGS.yearEra,
    creditLimit: validCreditLimit(Number(src.creditLimit)) ? Number(src.creditLimit) : DEFAULT_SETTINGS.creditLimit,
  };
}

function readSettings(body, current = DEFAULT_SETTINGS) {
  const fields = {};
  const out = { pattern: text(body.pattern, 20), timezone: text(body.timezone, 64), yearEra: text(body.yearEra, 4), creditLimit: current.creditLimit };
  if (body.creditLimit !== undefined) {
    const n = typeof body.creditLimit === 'string' && /^\d{1,3}$/.test(body.creditLimit.trim()) ? Number(body.creditLimit.trim()) : body.creditLimit;
    if (validCreditLimit(n)) out.creditLimit = n;
    else fields.creditLimit = 'invalid';
  }
  if (!PATTERNS.includes(out.pattern)) fields.pattern = 'invalid';
  if (!validZone(out.timezone)) fields.timezone = 'invalid';
  if (!ERAS.includes(out.yearEra)) fields.yearEra = 'invalid';
  if (Object.keys(fields).length) throw invalid(fields);
  return out;
}

const dayFormats = new Map();
function today(timezone) {
  try {
    let f = dayFormats.get(timezone);
    if (!f) {
      f = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
      if (dayFormats.size < 200) dayFormats.set(timezone, f);
    }
    return f.format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function datesOf(body, fields, { required = true } = {}) {
  const startsOn = text(body.startsOn, 10);
  const endsOn = text(body.endsOn, 10);
  if (startsOn || required) if (!validDate(startsOn)) fields.startsOn = startsOn ? 'invalid' : 'required';
  if (endsOn || required) if (!validDate(endsOn)) fields.endsOn = endsOn ? 'invalid' : 'required';
  if (!fields.startsOn && !fields.endsOn && startsOn && endsOn && endsOn < startsOn) fields.endsOn = 'before_start';
  return { startsOn: startsOn || null, endsOn: endsOn || null };
}

function readTerm(body, { settings } = {}) {
  const fields = {};
  const year = num(body.year);
  if (!Number.isInteger(year) || year < 1900 || year > 2800) fields.year = 'invalid';
  const code = text(body.code, 20).toLowerCase();
  if (!TERM_CODE.test(code)) fields.code = code ? 'invalid' : 'required';
  const name = pair(body.name, LIMITS.name);
  const nameError = nameCheck(name, { settings, required: true });
  if (nameError) fields.name = nameError;
  const kind = body.kind === undefined || body.kind === '' ? 'regular' : text(body.kind, 10);
  if (!TERM_KINDS.includes(kind)) fields.kind = 'invalid';
  const status = body.status === undefined || body.status === '' ? 'planning' : text(body.status, 20);
  if (!TERM_STATUSES.includes(status)) fields.status = 'invalid';
  const dates = datesOf(body, fields);
  if (Object.keys(fields).length) throw invalid(fields);
  return { id: `${year}-${code}`, year, code, name, kind, startsOn: dates.startsOn, endsOn: dates.endsOn, status };
}

function readEvent(body, { settings, tree, termIds }) {
  const fields = {};
  const termId = text(body.termId, 30);
  if (!TERM_ID.test(termId) || !termIds.has(termId)) fields.termId = termId ? 'unknown' : 'required';
  const kind = text(body.kind, 20);
  if (!EVENT_KINDS.includes(kind)) fields.kind = kind ? 'invalid' : 'required';
  const name = pair(body.name, LIMITS.name);
  const nameError = nameCheck(name, { settings, required: kind === 'other' });
  if (nameError) fields.name = nameError;
  const dates = datesOf(body, fields);
  const unitId = unitOf(body.unitId, tree, fields);
  if (Object.keys(fields).length) throw invalid(fields);
  return { termId, kind, name, startsOn: dates.startsOn, endsOn: dates.endsOn, unitId };
}

function unitOf(value, tree, fields, key = 'unitId') {
  const id = text(value, 80);
  if (!id) return null;
  if (!tree || !tree.byId.has(id)) {
    fields[key] = 'unknown';
    return null;
  }
  return id === tree.rootId ? null : id;
}

function codeList(value, max) {
  const raw = Array.isArray(value) ? value : plain(value).split(/[\s,;|]+/);
  const out = [];
  for (const x of raw) {
    const code = text(x, 20).toUpperCase();
    if (code && !out.includes(code)) out.push(code);
  }
  return out.slice(0, max + 1);
}

function readCourse(body, { settings, tree, code: fixedCode = null }) {
  const fields = {};
  const code = fixedCode || text(body.code, 40).toUpperCase();
  if (!COURSE_CODE.test(code)) fields.code = code ? 'invalid' : 'required';
  const name = pair(body.name, LIMITS.name);
  const nameError = nameCheck(name, { settings, required: true });
  if (nameError) fields.name = nameError;
  const credits = num(body.credits);
  if (!Number.isFinite(credits) || credits < 0 || credits > 99 || Math.abs(Math.round(credits * 10) - credits * 10) > 1e-9) fields.credits = 'invalid';
  const creditPattern = text(body.creditPattern, 20).replace(/\s+/g, '');
  if (creditPattern) {
    const m = CREDIT_PATTERN.exec(creditPattern);
    if (!m) fields.creditPattern = 'invalid';
    else if (!fields.credits && Number(m[1]) !== credits) fields.creditPattern = 'credits_differ';
  }
  const unitId = unitOf(body.unitId, tree, fields);
  const prerequisites = codeList(body.prerequisites, LIMITS.prerequisites);
  if (prerequisites.length > LIMITS.prerequisites) fields.prerequisites = 'too_many';
  else if (prerequisites.some((p) => !COURSE_CODE.test(p))) fields.prerequisites = 'invalid';
  else if (prerequisites.includes(code)) fields.prerequisites = 'self';
  const description = pair(body.description, LIMITS.description, true);
  const descriptionError = nameCheck(description, { settings, required: false });
  if (descriptionError) fields.description = descriptionError;
  if (Object.keys(fields).length) throw invalid(fields);
  return { code, name, credits, creditPattern, unitId, prerequisites, description, active: body.active !== false };
}

async function prerequisiteProblem(db, course, known = new Map()) {
  const lookup = async (code) => {
    if (known.has(code)) return known.get(code);
    const found = await db.getCourse(code);
    known.set(code, found);
    return found;
  };
  for (const p of course.prerequisites) if (!(await lookup(p))) return `unknown:${p}`;
  const seen = new Set();
  const stack = [...course.prerequisites];
  while (stack.length) {
    const code = stack.pop();
    if (code === course.code) return 'cycle';
    if (seen.has(code) || seen.size > 2000) continue;
    seen.add(code);
    const c = await lookup(code);
    if (c) stack.push(...(c.prerequisites || []));
  }
  return '';
}

function readCurriculum(body, { settings, tree }) {
  const fields = {};
  const code = text(body.code, 60);
  if (!CURRICULUM_CODE.test(code)) fields.code = code ? 'invalid' : 'required';
  const name = pair(body.name, LIMITS.name);
  const nameError = nameCheck(name, { settings, required: true });
  if (nameError) fields.name = nameError;
  const degree = pair(body.degree, LIMITS.name);
  const degreeError = nameCheck(degree, { settings, required: false });
  if (degreeError) fields.degree = degreeError;
  const year = num(body.year);
  if (!Number.isInteger(year) || year < 1900 || year > 2800) fields.year = 'invalid';
  const totalCredits = num(body.totalCredits);
  if (!Number.isFinite(totalCredits) || totalCredits < 0 || totalCredits > 999) fields.totalCredits = 'invalid';
  const unitId = unitOf(body.unitId, tree, fields);
  const categories = [];
  const rawCategories = Array.isArray(body.categories) ? body.categories : [];
  if (rawCategories.length > LIMITS.categories) fields.categories = 'too_many';
  for (const c of rawCategories.slice(0, LIMITS.categories)) {
    const key = text(c && c.key, 30).toLowerCase();
    const cname = pair(c && c.name, LIMITS.name);
    const minCredits = num(c && c.minCredits);
    if (!CATEGORY_KEY.test(key) || categories.some((x) => x.key === key)) fields.categories = 'invalid';
    else if (nameCheck(cname, { settings, required: true })) fields.categories = 'name_required';
    else if (!Number.isFinite(minCredits) || minCredits < 0 || minCredits > 999) fields.categories = 'invalid';
    else categories.push({ key, name: cname, minCredits });
  }
  const courses = [];
  const rawCourses = Array.isArray(body.courses) ? body.courses : [];
  if (rawCourses.length > LIMITS.courses) fields.courses = 'too_many';
  for (const c of rawCourses.slice(0, LIMITS.courses)) {
    const courseCode = text(c && c.courseCode, 40).toUpperCase();
    const categoryKey = text(c && c.categoryKey, 30).toLowerCase();
    if (!COURSE_CODE.test(courseCode) || courses.some((x) => x.courseCode === courseCode)) fields.courses = 'invalid';
    else if (!categories.some((x) => x.key === categoryKey)) fields.courses = 'unknown_category';
    else courses.push({ courseCode, categoryKey, required: Boolean(c && c.required) });
  }
  if (!fields.totalCredits && !fields.categories && categories.reduce((n, c) => n + c.minCredits, 0) > totalCredits) fields.totalCredits = 'below_categories';
  if (Object.keys(fields).length) throw invalid(fields);
  return { code, unitId, name, degree, year, totalCredits, categories, courses, active: body.active !== false };
}

function clockTime(value) {
  const m = /^(\d{1,2})[:.](\d{2})(?:[:.]00)?$/.exec(plain(value).trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : plain(value).trim();
}
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

function readMeeting(m) {
  if (!m || typeof m !== 'object') return null;
  const dayText = plain(m.day).trim();
  const day = DAYS[dayText.toLowerCase()] || DAYS[dayText];
  const start = clockTime(m.start);
  const end = clockTime(m.end);
  if (!day || !TIME.test(start) || !TIME.test(end) || minutes(start) >= minutes(end)) return null;
  const bare = (v, max) => text(plain(v).replace(/\|/g, ' '), max);
  const out = { day, start, end, room: bare(m.room, LIMITS.room) };
  const kind = plain(m.kind).trim().toUpperCase();
  if (kind) {
    if (!MEETING_KINDS.includes(kind)) return null;
    out.kind = kind;
  }
  const campusId = plain(m.campusId).trim();
  if (campusId) {
    if (!/^ou_[A-Za-z0-9_-]{4,40}$/.test(campusId)) return null;
    out.campusId = campusId;
  }
  const building = bare(m.building, LIMITS.building);
  if (building) out.building = building;
  const roomType = bare(m.roomType, LIMITS.roomType);
  if (roomType) out.roomType = roomType;
  return out;
}

function parseSchedule(textValue, { campusOf = null } = {}) {
  const out = [];
  for (const part of plain(textValue).split(';').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\S+)\s+(\d{1,2}[:.]\d{2})\s*-\s*(\d{1,2}[:.]\d{2})(?:\s+(.*))?$/.exec(part);
    if (!m) return null;
    const [roomText, ...extra] = (m[4] || '').split('|');
    let campusId = '';
    if (extra[1] && extra[1].trim()) {
      campusId = campusOf ? campusOf(extra[1].trim()) : '';
      if (!campusId) return null;
    }
    const meeting = readMeeting({ day: m[1], start: m[2], end: m[3], room: roomText.trim(), kind: extra[0] || '', campusId, building: extra[2] || '', roomType: extra[3] || '' });
    if (!meeting) return null;
    out.push(meeting);
  }
  return out;
}

function scheduleText(schedule, { codeOf = null } = {}) {
  return (schedule || []).map((m) => {
    const base = `${m.day} ${m.start}-${m.end}${m.room ? ` ${m.room}` : ''}`;
    const campus = m.campusId ? (codeOf ? codeOf(m.campusId) : m.campusId) : '';
    const extra = [m.kind || '', campus, m.building || '', m.roomType || ''];
    return extra.some(Boolean) ? `${base}${m.room ? '' : ' '}|${extra.join('|')}` : base;
  }).join('; ');
}

function readSection(body, { tree, fixed = null }) {
  const fields = {};
  const termId = fixed ? fixed.termId : text(body.termId, 30);
  const courseCode = fixed ? fixed.courseCode : text(body.courseCode, 40).toUpperCase();
  const section = fixed ? fixed.section : text(body.section, 20);
  if (!TERM_ID.test(termId)) fields.termId = termId ? 'invalid' : 'required';
  if (!COURSE_CODE.test(courseCode)) fields.courseCode = courseCode ? 'invalid' : 'required';
  if (!SECTION.test(section)) fields.section = section ? 'invalid' : 'required';
  let seats = null;
  if (body.seats !== undefined && body.seats !== null && body.seats !== '') {
    seats = num(body.seats);
    if (!Number.isInteger(seats) || seats < 0 || seats > 100000) fields.seats = 'invalid';
  }
  const rawSchedule = Array.isArray(body.schedule) ? body.schedule : [];
  const schedule = [];
  if (rawSchedule.length > LIMITS.meetings) fields.schedule = 'too_many';
  for (const m of rawSchedule.slice(0, LIMITS.meetings)) {
    const meeting = readMeeting(m);
    if (!meeting) {
      fields.schedule = 'invalid';
      break;
    }
    if (schedule.some((x) => x.day === meeting.day && minutes(x.start) < minutes(meeting.end) && minutes(meeting.start) < minutes(x.end))) {
      fields.schedule = 'overlap';
      break;
    }
    if (meeting.campusId && !(tree && tree.byId && tree.byId.has(meeting.campusId) && tree.byId.get(meeting.campusId).kind === 'campus')) {
      fields.schedule = 'invalid';
      break;
    }
    schedule.push(meeting);
  }
  const unitId = unitOf(body.unitId, tree, fields);
  if (Object.keys(fields).length) throw invalid(fields);
  return { id: `${termId}|${courseCode}|${section}`, termId, courseCode, section, seats, schedule, unitId };
}

function unitChain(tree, unitId) {
  if (!tree || !unitId || !tree.byId.has(unitId)) return [null];
  return [...tree.ancestors(unitId).filter((id) => id !== tree.rootId), null];
}

function windowOf(events, { kind, unitId = null, tree }) {
  const matching = events.filter((e) => e.kind === kind);
  for (const level of unitChain(tree, unitId)) {
    const here = matching.filter((e) => (e.unitId || null) === level);
    if (here.length) {
      return {
        startsOn: here.map((e) => e.startsOn).sort()[0],
        endsOn: here.map((e) => e.endsOn).sort().pop(),
      };
    }
  }
  return null;
}

function currentTermOf(terms, { chosen = '', today: day = '', withSections = null } = {}) {
  if (!terms.length) return '';
  if (chosen && terms.some((t) => t.id === chosen)) return chosen;
  const running = terms.filter((t) => t.status !== 'planning' && t.status !== 'closed' && t.startsOn && t.endsOn && t.startsOn <= day && day <= t.endsOn);
  if (running.length) return running[running.length - 1].id;
  const taught = withSections ? terms.filter((t) => withSections.has(t.id)) : [];
  if (taught.length) return taught[taught.length - 1].id;
  const open = terms.filter((t) => t.status !== 'planning' && t.status !== 'closed');
  return (open.length ? open[open.length - 1] : terms[terms.length - 1]).id;
}

module.exports = {
  TERM_ID, TERM_ID_MAX, termParam, TERM_CODE, COURSE_CODE, CURRICULUM_CODE, CATEGORY_KEY, SECTION, CREDIT_PATTERN, PATTERNS, ERAS, TERM_KINDS, TERM_STATUSES, EVENT_KINDS,
  ENROLLMENT_STATUSES, ENROLLMENT_SOURCES, COUNTED, DEFAULT_SETTINGS, CREDIT_LIMIT, LIMITS, DAYS,
  invalid, text, pair, nameCheck, validDate, validZone, settingsOf, readSettings, today, readTerm, readEvent, readCourse, codeList,
  prerequisiteProblem, readCurriculum, readMeeting, MEETING_KINDS, parseSchedule, scheduleText, readSection, unitOf, windowOf, currentTermOf, clockTime,
};
