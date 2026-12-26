'use strict';

const { parseCsv: readCsv } = require('./csv');
const { termIdOf, legacyTermOf, normalizeSectionId } = require('./academics/legacy');
const { currentTermId } = require('./academics');
const { pick, defaultLang } = require('./languages');
const { facultyNames } = require('./org');

/**
 * Class timetable from the university's registration system, and who is related to whom.
 *
 *   course      { code, name, faculty }                                   per term
 *   section     { id, term, courseCode, section, teacherIds[], schedule[{ day, start, end, room }] }
 *   enrollment  { userId, sectionId }                                     a student in a section
 *   advisor     user.advisorId                                            the student's advisor
 *
 * Imported from CSV files exported by the registration system (admin back office), or provided
 * directly by a custom database adapter. A teacher is related to a student when they are the
 * student's advisor, or teach a section the student is enrolled in this term.
 *
 * CSV files: UTF-8, first line is the header, comma-separated, quotes allowed.
 *   sections:    course_code,course_name,faculty,section,teacher_ids,day,start,end,room
 *                (one line per meeting; teacher_ids are account numbers separated by ;
 *                 start and end as HH:MM; 8:00, 08:00:00 and 08.00 are read too)
 *   enrollments: student_id,course_code,section
 *   advisors:    student_id,advisor_id
 * An import with any wrong line imports nothing and lists the lines to fix.
 */

const TERM = /^(\d{4}\/[1-3]|\d{4}-[a-z0-9]{1,8})$/;
const COURSE_CODE = /^[A-Z0-9][A-Z0-9-]{1,15}$/;
const SECTION = /^[A-Za-z0-9-]{1,10}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_ROWS = 200000;
const parseCsv = (text) => readCsv(text, { maxRows: MAX_ROWS });
const MAX_ERRORS = 50;

const DAYS = {
  1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7,
  mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7,
  'จ': 1, 'อ': 2, 'พ': 3, 'พฤ': 4, 'ศ': 5, 'ส': 6, 'อา': 7,
  'จันทร์': 1, 'อังคาร': 2, 'พุธ': 3, 'พฤหัสบดี': 4, 'ศุกร์': 5, 'เสาร์': 6, 'อาทิตย์': 7,
};

/** Rows as objects by header name, with their file line; reports a missing column once. */
function records(text, columns) {
  if (text && typeof text === 'object') return text;
  const parsed = parseCsv(text);
  if (parsed.error) return { error: parsed.error, line: parsed.line };
  const { rows } = parsed;
  if (!rows.length) return { error: 'empty' };
  const header = rows[0].cells.map((h) => h.toLowerCase());
  const missing = columns.filter((c) => !header.includes(c));
  if (missing.length) return { error: `missing_columns:${missing.join(',')}`, line: rows[0].line };
  return { rows: rows.slice(1).map((r) => ({ ...Object.fromEntries(header.map((h, k) => [h, r.cells[k] || ''])), line: r.line })) };
}

function collector() {
  const errors = [];
  return {
    errors,
    add(line, code, value = '') {
      if (errors.length < MAX_ERRORS) errors.push({ line, code, value: String(value).slice(0, 80) });
    },
  };
}

const COLUMNS = {
  sections: ['course_code', 'course_name', 'faculty', 'section', 'teacher_ids', 'day', 'start', 'end'],
  enrollments: ['student_id', 'course_code', 'section'],
  advisors: ['student_id', 'advisor_id'],
};

const readFile = (text, kind) => records(text, COLUMNS[kind]);

function accountNumbers(parsed, kind) {
  const out = new Set();
  if (!parsed || !parsed.rows) return [];
  for (const r of parsed.rows) {
    if (kind === 'sections') {
      for (const num of r.teacher_ids.split(/[;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean)) out.add(num);
    } else {
      if (r.student_id) out.add(r.student_id.toLowerCase());
      if (kind === 'advisors' && r.advisor_id) out.add(r.advisor_id.toLowerCase());
    }
  }
  return [...out];
}

const sectionId = (term, code, section) => `${termIdOf(term)}|${code}|${section}`;
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const BY_ROLE = { teacher: (u) => u.role === 'teacher', student: (u) => u.role === 'student' };
/**
 * A clock time as HH:MM. Excel saves times as "8:00" or "08:00:00", and Thai writing uses "08.00", so those
 * are read too; anything else is left as it is (and refused as bad_time).
 */
function clockTime(value) {
  const m = /^(\d{1,2})[:.](\d{2})(?:[:.]00)?$/.exec(value);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : value;
}

/**
 * Sections file → { courses, sections } for one term.
 * @param {Map<string, object>} accounts account number (lower case) → user
 */
function readSections(text, term, accounts, is = BY_ROLE) {
  const parsed = records(text, COLUMNS.sections);
  if (parsed.error) return { errors: [{ line: parsed.line || 1, code: parsed.error }] };
  const { errors, add } = collector();
  const courses = new Map();
  const sections = new Map();
  for (const r of parsed.rows) {
    const code = r.course_code.toUpperCase();
    const sec = r.section;
    if (!COURSE_CODE.test(code)) { add(r.line, 'bad_course_code', r.course_code); continue; }
    if (!r.course_name) { add(r.line, 'no_course_name', code); continue; }
    if (!SECTION.test(sec)) { add(r.line, 'bad_section', sec); continue; }
    const day = DAYS[r.day.toLowerCase()] || DAYS[r.day];
    if (!day) { add(r.line, 'bad_day', r.day); continue; }
    r.start = clockTime(r.start);
    r.end = clockTime(r.end);
    if (!TIME.test(r.start) || !TIME.test(r.end) || toMinutes(r.start) >= toMinutes(r.end)) { add(r.line, 'bad_time', `${r.start}-${r.end}`); continue; }

    const teacherIds = [];
    let bad = false;
    for (const num of r.teacher_ids.split(/[;|]/).map((x) => x.trim()).filter(Boolean)) {
      const t = accounts.get(num.toLowerCase());
      if (!t || !is.teacher(t)) { add(r.line, 'unknown_teacher', num); bad = true; continue; }
      if (t.active === false) { add(r.line, 'teacher_turned_off', num); bad = true; continue; }
      if (!teacherIds.includes(t.id)) teacherIds.push(t.id);
    }
    if (bad) continue;
    if (!teacherIds.length) { add(r.line, 'no_teacher', code); continue; }

    const course = courses.get(code);
    if (course && (course.name !== r.course_name || course.faculty !== r.faculty)) { add(r.line, 'conflicting_course', code); continue; }
    if (!course) courses.set(code, { code, name: r.course_name, faculty: r.faculty });

    const id = sectionId(term, code, sec);
    const meeting = { day, start: r.start, end: r.end, room: r.room || '' };
    const existing = sections.get(id);
    if (existing) {
      if (JSON.stringify([...existing.teacherIds].sort()) !== JSON.stringify([...teacherIds].sort())) { add(r.line, 'conflicting_teachers', `${code} ${sec}`); continue; }
      if (existing.schedule.some((m) => m.day === day && m.start === r.start)) { add(r.line, 'duplicate_meeting', `${code} ${sec}`); continue; }
      existing.schedule.push(meeting);
    } else {
      sections.set(id, { id, term, courseCode: code, section: sec, teacherIds, schedule: [meeting] });
    }
  }
  if (!parsed.rows.length) add(1, 'empty');
  return { errors, courses: [...courses.values()], sections: [...sections.values()] };
}

/** Enrollments file → [{ userId, sectionId }], plus warnings for time clashes. */
function readEnrollments(text, term, accounts, sectionList, is = BY_ROLE) {
  const parsed = records(text, COLUMNS.enrollments);
  if (parsed.error) return { errors: [{ line: parsed.line || 1, code: parsed.error }] };
  const { errors, add } = collector();
  const byId = new Map(sectionList.map((s) => [s.id, s]));
  const seen = new Set();
  const courseOf = new Map(); // userId|course → section, to stop two sections of one course
  const out = [];
  let duplicates = 0;
  for (const r of parsed.rows) {
    const student = accounts.get(r.student_id.toLowerCase());
    if (!student) { add(r.line, 'unknown_student', r.student_id); continue; }
    if (!is.student(student)) { add(r.line, 'not_a_student', r.student_id); continue; }
    const code = r.course_code.toUpperCase();
    const id = sectionId(term, code, r.section);
    if (!byId.has(id)) { add(r.line, 'unknown_section', `${code} ${r.section}`); continue; }
    const key = `${student.id}|${id}`;
    if (seen.has(key)) { duplicates += 1; continue; }
    const other = courseOf.get(`${student.id}|${code}`);
    if (other) { add(r.line, 'two_sections_same_course', `${r.student_id} ${code}`); continue; }
    seen.add(key);
    courseOf.set(`${student.id}|${code}`, id);
    out.push({ userId: student.id, sectionId: id });
  }
  if (!parsed.rows.length) add(1, 'empty');

  // Warn (do not refuse) when a student's classes overlap in time.
  const warnings = [];
  const perStudent = new Map();
  for (const e of out) perStudent.set(e.userId, [...(perStudent.get(e.userId) || []), byId.get(e.sectionId)]);
  for (const [userId, list] of perStudent) {
    const meetings = list.flatMap((s) => s.schedule.map((m) => ({ ...m, code: s.courseCode })));
    for (let i = 0; i < meetings.length; i++) {
      for (let k = i + 1; k < meetings.length; k++) {
        const a = meetings[i];
        const b = meetings[k];
        if (a.day === b.day && toMinutes(a.start) < toMinutes(b.end) && toMinutes(b.start) < toMinutes(a.end) && warnings.length < MAX_ERRORS) {
          const who = [...accounts.values()].find((u) => u.id === userId);
          warnings.push({ code: 'time_clash', value: `${who ? who.studentId : userId}: ${a.code} / ${b.code}` });
        }
      }
    }
  }
  return { errors, enrollments: out, duplicates, warnings };
}

/** Advisors file → [{ userId, advisorId }]. */
function readAdvisors(text, accounts, is = BY_ROLE) {
  const parsed = records(text, COLUMNS.advisors);
  if (parsed.error) return { errors: [{ line: parsed.line || 1, code: parsed.error }] };
  const { errors, add } = collector();
  const seen = new Map();
  for (const r of parsed.rows) {
    const student = accounts.get(r.student_id.toLowerCase());
    const advisor = accounts.get(r.advisor_id.toLowerCase());
    if (!student) { add(r.line, 'unknown_student', r.student_id); continue; }
    if (!is.student(student)) { add(r.line, 'not_a_student', r.student_id); continue; }
    if (!advisor || !is.teacher(advisor)) { add(r.line, 'unknown_teacher', r.advisor_id); continue; }
    if (seen.has(student.id) && seen.get(student.id) !== advisor.id) { add(r.line, 'two_advisors', r.student_id); continue; }
    seen.set(student.id, advisor.id);
  }
  if (!parsed.rows.length) add(1, 'empty');
  return { errors, pairs: [...seen].map(([userId, advisorId]) => ({ userId, advisorId })) };
}

// ---------- Who is related to a student ----------

/** The current term: the one chosen in the back office, or the latest imported. */
async function currentTerm(db, settings) {
  if (typeof db.listTerms === 'function') return legacyTermOf(await currentTermId(db, settings));
  const chosen = ((settings.get().timetable || {}).currentTerm) || '';
  if (chosen) return chosen;
  const terms = await db.listTimetableTerms();
  return terms.map((t) => t.term).sort().pop() || '';
}

/**
 * What the timetable gives this person now: someone to ask for a signature (their advisor, or a teacher of a
 * class they are in this term) and whether they teach a section this term. Both false with no timetable
 * and no advisor, so the screens leave out what would only open an empty list.
 * @returns {Promise<{ canAsk: boolean, teaches: boolean }>}
 */
async function timetableReach(db, settings, user, is = BY_ROLE) {
  const out = { canAsk: false, teaches: false };
  const askable = async (id) => {
    const t = id && id !== user.id ? await db.findUserById(id) : null;
    return Boolean(t && is.teacher(t) && t.active !== false);
  };
  out.canAsk = await askable(user.advisorId);
  if (typeof db.listTimetableTerms !== 'function') return out;
  const term = await currentTerm(db, settings);
  if (!term) return out;
  if (typeof db.listSections === 'function') {
    const termId = termIdOf(term);
    if (is.teacher(user)) out.teaches = (await db.listSections({ termId, teacherId: user.id, limit: 1 })).length > 0;
    if (out.canAsk) return out;
    const mine = await db.listEnrollments(term, user.id);
    const own = new Set(mine);
    const sections = own.size ? (await db.listSections({ termId, ids: [...own], limit: own.size })).filter((s) => own.has(s.id)) : [];
    for (const id of new Set(sections.flatMap((s) => s.teacherIds || []))) {
      if (await askable(id)) {
        out.canAsk = true;
        break;
      }
    }
    return out;
  }
  const { sections } = await db.getTimetable(term);
  if (is.teacher(user)) out.teaches = sections.some((s) => s.teacherIds.includes(user.id));
  if (!out.canAsk) {
    const mine = new Set(await db.listEnrollments(term, user.id));
    for (const id of new Set(sections.filter((s) => mine.has(s.id)).flatMap((s) => s.teacherIds))) {
      if (await askable(id)) {
        out.canAsk = true;
        break;
      }
    }
  }
  return out;
}

const courseName = (course, settings, lang = '') => (course ? pick(course.names, lang || defaultLang(settings), settings) || course.name || '' : '');

async function localizeSigners(db, requests, lang, settings, tree) {
  const terms = new Map();
  const faculties = new Map();
  async function namesOf(term) {
    if (!terms.has(term)) terms.set(term, new Map(typeof db.getTimetable === 'function' ? (await db.getTimetable(term)).courses.map((c) => [c.code, courseName(c, settings, lang)]) : []));
    return terms.get(term);
  }
  async function facultyOf(s) {
    if (!faculties.has(s.userId)) {
      const teacher = await db.findUserById(s.userId);
      faculties.set(s.userId, teacher ? facultyNames(teacher, tree)[lang] || '' : '');
    }
    return faculties.get(s.userId) || s.faculty;
  }
  const out = [];
  for (const r of requests) {
    const signers = [];
    for (const s of r.signers || []) {
      const name = s.course && s.course.term ? (await namesOf(s.course.term)).get(s.course.code) : '';
      signers.push({ ...s, ...(s.faculty ? { faculty: await facultyOf(s) } : {}), ...(name ? { course: { ...s.course, name } } : {}) });
    }
    out.push(r.signers ? { ...r, signers, ...(r.mine ? { mine: signers.find((s) => s.id === r.mine.id) || r.mine } : {}) } : r);
  }
  return out;
}

/**
 * Everything a student can ask for a signature: advisor and the sections they are enrolled in.
 * @returns {{ term, advisorId, sections: [{ id, courseCode, courseName, faculty, section, teacherIds, schedule }] }}
 */
async function relationsOf(db, settings, student, lang = '') {
  const out = { term: '', advisorId: student.advisorId || null, sections: [] };
  if (typeof db.listTimetableTerms !== 'function') return out;
  out.term = await currentTerm(db, settings);
  if (!out.term) return out;
  const { courses, sections } = await db.getTimetable(out.term);
  const mine = new Set(await db.listEnrollments(out.term, student.id));
  const courseBy = new Map(courses.map((c) => [c.code, c]));
  out.sections = sections.filter((s) => mine.has(s.id)).map((s) => ({
    id: s.id,
    courseCode: s.courseCode,
    courseName: courseName(courseBy.get(s.courseCode), settings, lang),
    faculty: (courseBy.get(s.courseCode) || {}).faculty || '',
    section: s.section,
    teacherIds: s.teacherIds,
    schedule: s.schedule,
  })).sort((a, b) => a.courseCode.localeCompare(b.courseCode));
  return out;
}

/**
 * Whether `teacherId` may be asked for this reason. Returns the course snapshot for "course".
 * relation: 'advisor' | 'course' (with sectionId)
 */
function relationHolds(rel, teacherId, { relation, sectionId: sid }) {
  if (relation === 'advisor') return rel.advisorId === teacherId ? { ok: true } : { ok: false };
  if (relation === 'course') {
    const s = rel.sections.find((x) => x.id === normalizeSectionId(sid));
    if (!s || !s.teacherIds.includes(teacherId)) return { ok: false };
    return { ok: true, course: { term: rel.term, sectionId: s.id, code: s.courseCode, name: s.courseName, section: s.section } };
  }
  return { ok: false };
}

module.exports = {
  TERM, MAX_ROWS, parseCsv, readFile, accountNumbers, readSections, readEnrollments, readAdvisors, currentTerm, timetableReach, relationsOf, relationHolds, sectionId, localizeSigners,
};
