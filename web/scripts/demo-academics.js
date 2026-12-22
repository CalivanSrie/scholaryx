'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { createAccess } = require('../server/lib/access');
const R = require('../server/lib/academics/rules');
const { supportedBy } = require('../server/lib/academics');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const UNIT_CODE = arg('unit', 'it-cs');
const TEACHER = arg('teacher', 'demo-teacher');
const STUDENT = arg('student', '69000001');

const TERM = {
  year: 2569, code: '2', kind: 'regular', status: 'teaching', startsOn: '2026-11-09', endsOn: '2027-03-19',
  name: { en: 'Semester 2/2569', th: 'ภาคเรียนที่ 2/2569' },
};

const EVENTS = [
  ['registration', '2026-10-26', '2026-11-06', 'Registration', 'ลงทะเบียนเรียน'],
  ['add_drop', '2026-11-09', '2026-11-20', 'Add and drop', 'เพิ่ม-ถอนรายวิชา'],
  ['classes', '2026-11-09', '2027-03-05', 'Classes', 'เปิดภาคเรียน'],
  ['holiday', '2026-12-05', '2026-12-05', 'National Father\'s Day', 'วันพ่อแห่งชาติ'],
  ['holiday', '2026-12-31', '2027-01-01', 'New Year holidays', 'วันหยุดปีใหม่'],
  ['midterm', '2027-01-04', '2027-01-10', 'Midterm exams', 'สอบกลางภาค'],
  ['withdraw', '2027-01-11', '2027-02-12', 'Withdrawal (W)', 'ถอนรายวิชา (W)'],
  ['final', '2027-03-08', '2027-03-19', 'Final exams', 'สอบปลายภาค'],
  ['grade_submission', '2027-03-20', '2027-03-29', 'Grade submission', 'ส่งผลการเรียน'],
  ['grade_release', '2027-04-02', '2027-04-02', 'Grades released', 'ประกาศผลการเรียน'],
];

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

const CURRICULUM = {
  code: 'CS-BSC-2565',
  name: { en: 'Bachelor of Science Program in Computer Science', th: 'หลักสูตรวิทยาศาสตรบัณฑิต สาขาวิชาวิทยาการคอมพิวเตอร์' },
  degree: { en: 'Bachelor of Science (Computer Science)', th: 'วิทยาศาสตรบัณฑิต (วิทยาการคอมพิวเตอร์)' },
  year: 2565,
  totalCredits: 128,
  categories: [
    { key: 'general', name: { en: 'General education', th: 'หมวดวิชาศึกษาทั่วไป' }, minCredits: 30 },
    { key: 'core', name: { en: 'Core courses', th: 'กลุ่มวิชาแกน' }, minCredits: 30 },
    { key: 'major', name: { en: 'Major courses', th: 'กลุ่มวิชาเฉพาะด้าน' }, minCredits: 60 },
  ],
  courses: [
    ['CS1101', 'core'], ['CS1102', 'core'], ['CS2101', 'core'], ['CS2102', 'core'],
    ['CS2201', 'major'], ['CS2202', 'major'], ['CS3101', 'major'], ['CS3102', 'major'],
  ].map(([courseCode, categoryKey]) => ({ courseCode, categoryKey, required: true })),
};

const SECTIONS = [
  ['CS2101', '01', [{ day: 1, start: '09:00', end: '12:00', room: 'IT-401' }]],
  ['CS2102', '01', [{ day: 2, start: '13:00', end: '16:00', room: 'IT-Lab2' }]],
  ['CS2201', '01', [{ day: 3, start: '09:00', end: '12:00', room: 'IT-Lab1' }]],
  ['CS3101', '01', [{ day: 4, start: '09:00', end: '11:00', room: 'IT-402' }, { day: 5, start: '09:00', end: '10:00', room: 'IT-402' }]],
];
const ENROLLED = ['CS2101', 'CS2201', 'CS3101'];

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

  const curricula = await db.listCurricula({});
  if (!curricula.some((c) => c.code === CURRICULUM.code)) {
    const c = R.readCurriculum({ ...CURRICULUM, unitId: unitId || '' }, { settings, tree });
    await save(`curriculum ${c.code}`, () => db.saveCurriculum({ ...c, id: `cur_demo_${c.code.toLowerCase().replace(/[^a-z0-9]/g, '_')}` }));
  }

  const teacher = await db.findUserByLogin(TEACHER);
  const student = await db.findUserByLogin(STUDENT);
  if (!teacher) console.log(`  account ${TEACHER} not found: the sections have no teacher`);
  if (!student) console.log(`  account ${STUDENT} not found: nobody is enrolled`);
  for (const [courseCode, no, schedule] of SECTIONS) {
    const s = R.readSection({ termId: term.id, courseCode, section: no, seats: 40, schedule, unitId: unitId || '' }, { tree });
    const current = dry ? null : await db.getSection(s.id);
    if (!current) await save(`section ${s.id}`, () => db.saveSection({ ...s, teacherIds: teacher ? [teacher.id] : [] }));
    if (student && ENROLLED.includes(courseCode)) {
      const has = !dry && (await db.listSectionEnrollments({ sectionId: s.id, userId: student.id })).length > 0;
      if (!has) await save(`enrolment of ${STUDENT} in ${s.id}`, () => db.setEnrollment({ sectionId: s.id, userId: student.id, status: 'enrolled', source: 'staff', by: '' }));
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
