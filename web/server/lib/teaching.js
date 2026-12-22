'use strict';

/**
 * About a teacher: user.teaching = { faculties: [..], department }. The courses they teach are not typed
 * in here: they come from the class timetable (server/lib/timetable.js), so nothing is entered twice.
 * One teacher may teach in several faculties; one course may be taught by several teachers.
 *   - a faculty is listed once (compared without case or extra spaces)
 *   - the same name as another teacher (after removing titles such as อ. ดร. ผศ.) needs a confirmation
 */

const { HttpError } = require('./http');
const { facultyKey } = require('./access');
const { facultyNames } = require('./org');

const MAX_FACULTIES = 10;
const TITLES = /^(ศาสตราจารย์|รองศาสตราจารย์|ผู้ช่วยศาสตราจารย์|อาจารย์|ศ\.|รศ\.|ผศ\.|อ\.|ดร\.|นพ\.|พญ\.|prof\.?|assoc\.?|asst\.?|dr\.?|mr\.?|ms\.?|mrs\.?)\s*/i;

const text = (v, max) => (typeof v === 'string' ? v.normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, max) : '');

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

/**
 * Checks the teaching details from the admin form. Returns the clean value or throws 400 with
 * fields.teachingFaculties saying what is wrong (e.g. "duplicate:คณะ…").
 */
function teachingFrom(input, { faculty = '' } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const faculties = [];
  const seenFaculty = new Set();
  for (const raw of Array.isArray(src.faculties) ? src.faculties : []) {
    const f = text(raw, 120);
    if (!f) continue;
    const key = facultyKey(f);
    if (seenFaculty.has(key)) throw invalid({ teachingFaculties: `duplicate:${f}` });
    seenFaculty.add(key);
    faculties.push(f);
  }
  // A teacher always teaches in at least their own faculty.
  if (!faculties.length && text(faculty, 120)) faculties.push(text(faculty, 120));
  if (!faculties.length) throw invalid({ teachingFaculties: 'required' });
  if (faculties.length > MAX_FACULTIES) throw invalid({ teachingFaculties: 'too_many' });

  return { faculties, department: text(src.department, 120) };
}

/** A name without academic titles, spaces or case, to spot the same person entered twice. */
function nameKey(name) {
  let n = String(name || '').normalize('NFC').trim();
  for (let i = 0; i < 4 && TITLES.test(n); i++) n = n.replace(TITLES, '');
  return n.replace(/\s+/g, '').toLowerCase();
}

/** Faculties a teacher teaches in (falls back to their own faculty). */
const facultiesOf = (t) => (t.teaching && t.teaching.faculties && t.teaching.faculties.length ? t.teaching.faculties : [t.faculty].filter(Boolean));

/**
 * Teachers for the staff picker: matches name, faculties, department, or a course they teach this term
 * (coursesOf: Map teacherId → [{ code, name }] from the timetable). Teachers in `faculty` come first.
 */
function searchTeachers(teachers, { q = '', faculty = '', coursesOf = new Map(), limit = 20, tree = null } = {}) {
  const needle = String(q).normalize('NFC').trim().toLowerCase();
  const home = facultyKey(faculty);
  const out = [];
  for (const t of teachers) {
    const teaching = t.teaching || {};
    const courses = coursesOf.get(t.id) || [];
    const faculties = facultiesOf(t);
    const matchedCourses = needle
      ? courses.filter((c) => c.code.toLowerCase().includes(needle) || c.name.toLowerCase().includes(needle))
      : [];
    const hay = [t.name, nameKey(t.name), teaching.department || '', ...faculties].join(' ').toLowerCase();
    if (needle && !hay.includes(needle) && !matchedCourses.length) continue;
    out.push({
      id: t.id,
      name: t.name,
      faculty: t.faculty || '',
      facultyName: facultyNames(t, tree),
      faculties,
      department: teaching.department || '',
      courses: courses.slice(0, 20),
      matchedCourses,
      sameFaculty: Boolean(home) && faculties.some((f) => facultyKey(f) === home),
    });
  }
  out.sort((a, b) => (b.sameFaculty - a.sameFaculty)
    || (b.matchedCourses.length - a.matchedCourses.length)
    || a.name.localeCompare(b.name, 'th'));
  return out.slice(0, limit);
}

async function listTeachers(db, access, { active, limit = 5000 } = {}) {
  const signing = access.roles().map((r) => r.id).filter((id) => access.rolePermissions(id).has('sign.requests'));
  const lists = await Promise.all([
    db.listUsers({ role: 'teacher', active, limit }),
    ...signing.map((roleId) => db.listUsers({ roleId, active, limit })),
  ]);
  const found = new Map();
  for (const u of lists.flat()) if (!found.has(u.id) && access.is.teacher(u)) found.set(u.id, u);
  return [...found.values()];
}

module.exports = { teachingFrom, nameKey, searchTeachers, facultiesOf, listTeachers };
