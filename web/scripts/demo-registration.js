'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const R = require('../server/lib/academics/rules');
const { supported } = require('../server/lib/registration');
const clock = require('./lib/demo-clock');
const { FINISHED, castStudents } = require('./lib/demo-cast');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const DAY = 864e5;
const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const NEXT = clock.terms().next;
const TERM = { year: NEXT.year, code: NEXT.code, kind: 'regular', status: 'registration', name: NEXT.name };
const DATES = clock.live() ? { startsOn: NEXT.startsOn, endsOn: NEXT.endsOn } : { startsOn: day(100), endsOn: day(220) };
const WINDOWS = [['registration', -3, 14], ['add_drop', -3, 21], ['withdraw', 0, 60]];
const at = (weekday, part, room) => ({ day: weekday, start: part ? '13:00' : '09:00', end: part ? '16:00' : '12:00', room });
const OFFERED = [
  ['ACC101', '01', 30, [at(1, 0, 'BA-101')], 'teacher-002'], ['ACC101', '02', 30, [at(3, 1, 'BA-102')], 'teacher-002'],
  ['GE109', '01', 40, [at(2, 0, 'B-301')], 'teacher-011'], ['GE110', '01', 40, [at(4, 1, 'B-302')], 'teacher-010'], ['GE110', '02', 3, [at(5, 0, 'B-303')], 'teacher-010'],
  ['CPE301', '01', 30, [at(1, 0, 'EN-301')], 'teacher-004'], ['CPE311', '01', 30, [at(2, 1, 'EN-302')], 'teacher-001'], ['CPE321', '01', 30, [at(3, 0, 'EN-303')], 'teacher-003'],
  ['CPE331', '01', 30, [at(4, 0, 'EN-304')], 'teacher-005'], ['CPE351', '01', 30, [at(5, 1, 'EN-305')], 'teacher-004'],
  ['CS3201', '01', 30, [at(2, 0, 'IT-401')], 'teacher-006'], ['CS3301', '01', 30, [at(1, 0, 'IT-Lab1')], 'teacher-007'], ['CS3401', '01', 30, [at(1, 0, 'IT-402')], 'teacher-008'],
  ['CS3501', '01', 30, [at(3, 1, 'IT-403')], 'teacher-008'], ['CS3601', '01', 30, [at(4, 0, 'IT-Lab2')], 'teacher-006'], ['CS3601', '02', 30, [at(5, 0, 'IT-Lab2')], 'teacher-006'],
  ['MKT201', '01', 40, [at(2, 0, 'BA-201')], 'teacher-009'], ['MKT207', '01', 40, [at(3, 0, 'BA-202')], 'teacher-009'], ['MKT301', '01', 40, [at(4, 0, 'BA-203')], 'teacher-010'],
  ['MKT305', '01', 40, [at(5, 1, 'BA-204')], 'teacher-009'], ['MGT202', '01', 40, [at(1, 1, 'BA-205')], 'teacher-002'],
  ['MTH221', '01', 30, [at(1, 1, 'SC-101')], 'teacher-011'], ['MTH231', '01', 30, [at(3, 1, 'SC-102')], 'teacher-011'], ['MTH331', '01', 30, [at(4, 1, 'SC-103')], 'teacher-011'],
];
const ONE_COURSE = [['01', 30, [at(1, 0, 'B-101')]], ['02', 2, [at(3, 1, 'B-102')]]];

async function newTo(db, students, courseCode, count) {
  const out = [];
  for (const user of [...students].reverse()) {
    if (out.length >= count) break;
    if (FINISHED.has(user.studentId)) continue;
    const graded = typeof db.listGrades === 'function' && (await db.listGrades({ userId: user.id, status: 'current', limit: 500 })).some((g) => g.courseCode === courseCode);
    if (!graded) out.push(user);
  }
  return out;
}

async function main() {
  const dry = process.argv.includes('--dry');
  const courseCode = arg('course', '');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo registration');
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no course registration.`);
  const [first] = await db.listCourses({ active: true, limit: 1 });
  if (!(courseCode ? await db.getCourse(courseCode) : first)) throw new Error('No course yet. Run scripts/demo-academics.js first, or name one with --course <code>.');
  let offered = courseCode ? ONE_COURSE.map(([section, seats, schedule]) => [courseCode, section, seats, schedule, '']) : [];
  if (!courseCode) {
    for (const entry of OFFERED) if (await db.getCourse(entry[0])) offered.push(entry);
    if (!offered.length) offered = ONE_COURSE.map(([section, seats, schedule]) => [first.code, section, seats, schedule, '']);
  }
  const done = [];
  const save = async (label, fn) => {
    done.push(label);
    console.log(`  ${dry ? 'would add' : 'added'} ${label}`);
    if (!dry) await fn();
  };
  const termId = `${TERM.year}-${TERM.code}`;
  const terms = await db.listTerms();
  if (!terms.some((t) => t.id === termId)) {
    await save(`term ${termId}`, () => db.saveTerm(R.readTerm({ ...TERM, ...DATES }, { settings })));
  }
  const events = await db.listCalendarEvents({ termId });
  for (const [kind, from, to] of WINDOWS) {
    if (events.some((e) => e.kind === kind)) continue;
    await save(`${kind} window`, () => db.saveCalendarEvent({ id: `demo-reg-${termId}-${kind}`, termId, kind, name: { en: kind, th: kind }, startsOn: day(from), endsOn: day(to), unitId: null }));
  }
  for (const [code, section, seats, schedule, login] of offered) {
    const id = `${termId}|${code}|${section}`;
    if (await db.getSection(id)) continue;
    const course = await db.getCourse(code);
    const teacher = login ? await db.findUserByLogin(login) : null;
    await save(`section ${id}`, () => db.saveSection({ id, termId, courseCode: code, section, teacherIds: teacher ? [teacher.id] : [], seats, schedule, unitId: course.unitId || (teacher && teacher.orgUnitId) || null }));
  }
  const full = `${termId}|GE110|02`;
  if (!courseCode && !dry && await db.getSection(full)) {
    const queued = await db.listSectionEnrollments({ sectionId: full });
    const { made } = await castStudents(db);
    for (const student of queued.length ? [] : await newTo(db, made, 'GE110', 4)) {
      const status = queued.push(student) > 3 ? 'waitlisted' : 'enrolled';
      await save(`${status} place of ${student.studentId} in ${full}`, () => db.setEnrollment({ sectionId: full, userId: student.id, status, source: 'staff', by: '' }));
    }
  }
  console.log(done.length ? `${done.length} item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && done.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
