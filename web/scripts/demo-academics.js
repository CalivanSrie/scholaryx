'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { createAccess } = require('../server/lib/access');
const R = require('../server/lib/academics/rules');
const { supportedBy } = require('../server/lib/academics');
const { legacyTermOf } = require('../server/lib/academics/legacy');
const { FACULTIES, STUDENTS, FINISHED, PAST_CLASS_FREE, castStudents } = require('./lib/demo-cast');
const catalog = require('./lib/demo-catalog');
const clock = require('./lib/demo-clock');

const NOT_AGAIN = { EE201: PAST_CLASS_FREE, ACC101: ['66010001', '68010003'] };

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const UNIT_CODE = arg('unit', 'it-cs');
const TEACHER = arg('teacher', 'demo-teacher');
const STUDENT = arg('student', '69000001');

const CURRENT = clock.terms().now;
const TERM = { year: CURRENT.year, code: CURRENT.code, kind: 'regular', status: 'teaching', startsOn: CURRENT.startsOn, endsOn: CURRENT.endsOn, name: CURRENT.name };
const EVENTS = clock.events(CURRENT);

const COURSES = [
  ['CS1101', 'Introduction to Programming', 'การเขียนโปรแกรมเบื้องต้น', 3, '3(2-2-5)', []],
  ['CS1102', 'Discrete Mathematics', 'คณิตศาสตร์ดิสครีต', 3, '3(3-0-6)', []],
  ['CS2101', 'Data Structures and Algorithms', 'โครงสร้างข้อมูลและขั้นตอนวิธี', 3, '3(2-2-5)', ['CS1101']],
  ['CS2102', 'Object-Oriented Programming', 'การเขียนโปรแกรมเชิงวัตถุ', 3, '3(2-2-5)', ['CS1101']],
  ['CS2201', 'Database Systems', 'ระบบฐานข้อมูล', 3, '3(2-2-5)', ['CS2101']],
  ['CS2202', 'Computer Organization', 'องค์ประกอบคอมพิวเตอร์', 3, '3(3-0-6)', []],
  ['CS3101', 'Operating Systems', 'ระบบปฏิบัติการ', 3, '3(3-0-6)', ['CS2101', 'CS2202']],
  ['CS3102', 'Computer Networks', 'เครือข่ายคอมพิวเตอร์', 3, '3(2-2-5)', ['CS2202']],
];

const PREREQUISITES = { CS3201: ['CS2101'], CS3402: ['CS3401'], CPE301: ['CPE241'], MKT301: ['MKT101'], MTH311: ['MTH213'] };

const SECTIONS = [
  ['CS2101', '01', [{ day: 1, start: '13:00', end: '16:00', room: 'IT-401' }]],
  ['CS2102', '01', [{ day: 2, start: '13:00', end: '16:00', room: 'IT-Lab2' }]],
  ['CS2201', '01', [{ day: 3, start: '09:00', end: '12:00', room: 'IT-Lab1' }]],
  ['CS3101', '01', [{ day: 3, start: '13:00', end: '15:00', room: 'IT-402' }, { day: 5, start: '13:00', end: '14:00', room: 'IT-402' }]],
  ['CS1101', '01', [{ day: 4, start: '13:00', end: '16:00', room: 'IT-Lab3' }], 'teacher-006'],
  ['CS1102', '01', [{ day: 4, start: '09:00', end: '12:00', room: 'IT-403' }], 'teacher-007'],
  ['CS2202', '01', [{ day: 5, start: '13:00', end: '16:00', room: 'IT-404' }], 'teacher-008'],
  ['CS3102', '01', [{ day: 2, start: '09:00', end: '12:00', room: 'IT-Lab4' }], 'teacher-006'],
];
const ENROLLED = ['CS2101', 'CS2201', 'CS3101'];
const SEED_COURSES = [['CPE101', 'Computer Programming'], ['CPE231', 'Data Structures'], ['EE201', 'Electric Circuits'], ['ACC101', 'Principles of Accounting']];
const CO_TEACHERS = { CPE101: ['teacher-004'], EE201: ['teacher-005'], ACC101: ['teacher-009', 'teacher-010'], CS1102: ['teacher-011'] };
const HOME = { CPE: 'eng', EE: 'eng', ACC: 'business', CS: 'it' };
const PER_STUDENT = 5;
const FULL = 35;

const clashes = (a, b) => a.schedule.some((x) => b.schedule.some((y) => x.day === y.day && x.start < y.end && y.start < x.end));

async function teachIn(db, access, user, unitId) {
  const place = unitId || access.tree().rootId;
  const now = access.assignmentsOf(user);
  if (now.some((a) => a.roleId === 'teacher' && access.tree().covers(a.scopeUnitId, place))) return false;
  await db.updateUser(user.id, { roles: [...now, { roleId: 'teacher', scopeUnitId: place }] });
  return true;
}

async function fillClasses(db, { term, cast, settings, tree, save, access }) {
  for (const [code, en] of SEED_COURSES) {
    const c = await db.getCourse(code);
    if (!c || c.credits) continue;
    const name = catalog.RENAMED[code] || { en, th: c.name.th || en };
    const course = R.readCourse({ code, name, credits: 3, creditPattern: '3(3-0-6)', prerequisites: [], description: { en: '', th: '' }, unitId: c.unitId || '' }, { settings, tree });
    await save(`credits of ${code}`, () => db.saveCourse({ ...course, faculty: c.faculty || '' }));
  }
  const sections = await db.listSections({ termId: term.id, limit: 200 });
  for (const s of sections) {
    if (!s.seats) await save(`seats of ${s.id}`, () => db.saveSection({ ...s, seats: 40 }));
  }
  for (const s of sections) {
    const others = [];
    for (const login of CO_TEACHERS[s.courseCode] || []) {
      const user = await db.findUserByLogin(login);
      if (!user) continue;
      if (access.loaded() && await teachIn(db, access, user, s.unitId)) console.log(`  ${login} may teach in the unit of ${s.id}`);
      if (!(s.teacherIds || []).includes(user.id)) others.push(user.id);
    }
    if (others.length) await save(`second teacher of ${s.id}`, async () => db.saveSection({ ...(await db.getSection(s.id)), teacherIds: [...(s.teacherIds || []), ...others] }));
  }
  const existing = [];
  for (const s of sections) existing.push(...(await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled' || e.status === 'audit'));
  const taken = new Set(existing.map((e) => e.userId));
  const waiting = cast.made.filter((u) => !taken.has(u.id) && !FINISHED.has(u.studentId));
  if (!waiting.length) return;
  const count = new Map(sections.map((s) => [s.id, existing.filter((e) => e.sectionId === s.id).length]));
  const added = [];
  for (const user of waiting) {
    const faculty = (STUDENTS.find((x) => x.studentId === user.studentId) || {}).faculty;
    const weight = (s) => count.get(s.id) - (HOME[s.courseCode.replace(/\d+$/, '')] === faculty ? 3 : 0);
    const mine = [];
    for (const s of [...sections].sort((a, b) => weight(a) - weight(b) || a.id.localeCompare(b.id))) {
      if (mine.length === PER_STUDENT) break;
      if (count.get(s.id) >= FULL || mine.some((m) => m.courseCode === s.courseCode || clashes(m, s))) continue;
      if ((NOT_AGAIN[s.courseCode] || []).includes(user.studentId)) continue;
      mine.push(s);
      count.set(s.id, count.get(s.id) + 1);
      added.push({ userId: user.id, sectionId: s.id });
    }
  }
  await save(`${added.length} enrolments of ${waiting.length} sample student(s)`, () => db.replaceEnrollments(term.id, [...existing, ...added]));
}

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  if (!supportedBy(db)) throw new Error(`The ${db.name} database has no academic records.`);
  const access = createAccess(config.app);
  await access.reload(db);
  const tree = access.tree();
  const unit = access.loaded() ? tree.list.find((u) => u.code === UNIT_CODE) : null;
  if (!unit) console.log(`  unit ${UNIT_CODE} not found: the courses belong to the whole university`);
  const unitId = unit && unit.id !== tree.rootId ? unit.id : null;
  const done = [];
  const save = async (label, fn) => {
    done.push(label);
    console.log(`  ${dry ? 'would add' : 'added'} ${label}`);
    if (!dry) await fn();
  };

  const term = R.readTerm(TERM, { settings });
  const existing = (await db.listTerms()).find((t) => t.id === term.id);
  if (!existing) await save(`term ${term.id}`, () => db.saveTerm(term));
  else if (!existing.startsOn && !existing.endsOn) await save(`dates of term ${term.id}`, () => db.saveTerm({ ...existing, startsOn: term.startsOn, endsOn: term.endsOn }));

  const termIds = new Set([...(await db.listTerms()).map((t) => t.id), term.id]);
  const events = dry && !existing ? [] : await db.listCalendarEvents({ termId: term.id });
  for (const [kind, startsOn, endsOn, en, th] of EVENTS) {
    if (events.some((e) => e.kind === kind && e.startsOn === startsOn && (e.unitId || null) === null)) continue;
    const event = R.readEvent({ termId: term.id, kind, startsOn, endsOn, name: { en, th } }, { settings, tree, termIds });
    await save(`calendar ${kind} ${startsOn}`, () => db.saveCalendarEvent({ ...event, id: `ev_demo_${term.id}_${kind}_${startsOn}`.replace(/[^A-Za-z0-9_-]/g, '_') }));
  }

  for (const [code, en, th, credits, creditPattern, prerequisites] of COURSES) {
    if (await db.getCourse(code)) continue;
    const course = R.readCourse({ code, name: { en, th }, credits, creditPattern, prerequisites, description: { en: '', th: '' }, unitId: unitId || '' }, { settings, tree });
    await save(`course ${code}`, () => db.saveCourse({ ...course, faculty: '' }));
  }

  const facultyUnit = (faculty) => (access.loaded() ? tree.list.find((u) => u.name.th === FACULTIES[faculty].th) : null);
  const extras = new Map(catalog.COURSES.map((c) => [c.code, c]));
  for (const faculty of Object.keys(catalog.PROGRAMS)) {
    for (const code of catalog.planOf(faculty)) {
      const c = extras.get(code);
      if (!c || await db.getCourse(code)) continue;
      const home = /^GE/.test(code) ? null : facultyUnit(faculty);
      const pattern = c.credits === 2 ? '2(1-2-3)' : '3(3-0-6)';
      const course = R.readCourse({ code, name: { en: c.en, th: c.th }, credits: c.credits, creditPattern: pattern, prerequisites: PREREQUISITES[code] || [], description: { en: '', th: '' }, unitId: home ? home.id : '' }, { settings, tree });
      extras.delete(code);
      await save(`course ${code}`, () => db.saveCourse({ ...course, faculty: '' }));
    }
  }

  const curricula = await db.listCurricula({});
  for (const faculty of Object.keys(catalog.PROGRAMS)) {
    const wanted = catalog.curriculumOf(faculty);
    if (curricula.some((c) => c.code === wanted.code)) continue;
    const home = facultyUnit(faculty);
    const c = R.readCurriculum({ ...wanted, unitId: home ? home.id : '' }, { settings, tree });
    await save(`curriculum ${c.code}`, () => db.saveCurriculum({ ...c, id: `cur_demo_${c.code.toLowerCase().replace(/[^a-z0-9]/g, '_')}` }));
  }

  const teacher = await db.findUserByLogin(TEACHER);
  const student = await db.findUserByLogin(STUDENT);
  if (!teacher) console.log(`  account ${TEACHER} not found: the sections have no teacher`);
  if (!student) console.log(`  account ${STUDENT} not found: nobody is enrolled`);
  for (const [courseCode, no, schedule, other] of SECTIONS) {
    const lecturer = (other && await db.findUserByLogin(other)) || teacher;
    const home = lecturer && lecturer.orgUnitId && lecturer.orgUnitId !== tree.rootId ? lecturer.orgUnitId : '';
    const s = R.readSection({ termId: term.id, courseCode, section: no, seats: 40, schedule, unitId: unitId || home }, { tree });
    const current = dry ? null : await db.getSection(s.id);
    if (!current) await save(`section ${s.id}`, () => db.saveSection({ ...s, teacherIds: lecturer ? [lecturer.id] : [] }));
    if (student && ENROLLED.includes(courseCode)) {
      const has = !dry && (await db.listSectionEnrollments({ sectionId: s.id, userId: student.id })).length > 0;
      if (!has) await save(`enrolment of ${STUDENT} in ${s.id}`, () => db.setEnrollment({ sectionId: s.id, userId: student.id, status: 'enrolled', source: 'staff', by: '' }));
    }
  }

  const cast = await castStudents(db);
  if (!dry && cast.made.length && typeof db.replaceEnrollments === 'function') {
    await fillClasses(db, { term, cast, settings, tree, save, access });
    const saved = settings.getOverrides();
    if (!(saved.timetable && saved.timetable.currentTerm)) await save(`current term ${term.id}`, async () => settings.saveOverrides({ ...saved, timetable: { ...saved.timetable, currentTerm: legacyTermOf(term.id) } }));
  }

  console.log(done.length ? `${done.length} item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && done.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
