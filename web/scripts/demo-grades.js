'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const R = require('../server/lib/academics/rules');
const S = require('../server/lib/grades/scale');
const { supported } = require('../server/lib/grades');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const STUDENT = arg('student', '69000001');
const TEACHER = arg('teacher', 'demo-teacher');

const TERMS = [
  { year: 2568, code: '1', kind: 'regular', status: 'closed', startsOn: '2025-06-16', endsOn: '2025-10-17', name: { en: 'Semester 1/2568', th: 'ภาคเรียนที่ 1/2568' } },
  { year: 2568, code: '2', kind: 'regular', status: 'closed', startsOn: '2025-11-10', endsOn: '2026-03-20', name: { en: 'Semester 2/2568', th: 'ภาคเรียนที่ 2/2568' } },
  { year: 2569, code: '1', kind: 'regular', status: 'closed', startsOn: '2026-06-15', endsOn: '2026-10-16', name: { en: 'Semester 1/2569', th: 'ภาคเรียนที่ 1/2569' } },
];

const RESULTS = [
  ['2568-1', 'CS1101', 'B+'],
  ['2568-1', 'CS1102', 'A'],
  ['2568-2', 'CS2202', 'C+'],
  ['2568-2', 'CS1102', 'B'],
  ['2569-1', 'CS2102', 'B+'],
];

const SHEET = {
  courseCode: 'CS2101',
  section: '01',
  components: [
    { id: 'quiz', name: { en: 'Quizzes', th: 'แบบทดสอบย่อย' }, weight: 20, max: 20 },
    { id: 'midterm', name: { en: 'Midterm', th: 'สอบกลางภาค' }, weight: 30, max: 60 },
    { id: 'final', name: { en: 'Final', th: 'สอบปลายภาค' }, weight: 50, max: 100 },
  ],
  scores: { quiz: 17, midterm: 44 },
};

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo grades');
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no grades.`);
  const student = await db.findUserByLogin(STUDENT);
  if (!student) throw new Error(`No account ${STUDENT}. Add the demo student first, or name another with --student <id>.`);
  const done = [];
  const save = async (label, fn) => {
    done.push(label);
    console.log(`  ${dry ? 'would add' : 'added'} ${label}`);
    if (!dry) await fn();
  };

  const known = new Set((await db.listTerms()).map((t) => t.id));
  for (const t of TERMS) {
    const term = R.readTerm(t, { settings });
    if (!known.has(term.id)) await save(`term ${term.id}`, () => db.saveTerm(term));
  }

  const scale = S.settingsOf(settings);
  const have = await db.listGrades({ userId: student.id, status: 'current', limit: 500 });
  const rows = [];
  for (const [termId, courseCode, letter] of RESULTS) {
    if (have.some((g) => g.termId === termId && g.courseCode === courseCode)) continue;
    const course = await db.getCourse(courseCode);
    if (!course) {
      console.log(`  course ${courseCode} not found: run node scripts/demo-academics.js first`);
      continue;
    }
    const f = S.flagsOf(scale.scale, letter);
    rows.push({
      id: `gr_demo_${crypto.createHash('sha256').update(`${student.id}|${termId}|${courseCode}`).digest('base64url').slice(0, 20)}`,
      userId: student.id, termId, sectionId: null, courseCode, courseName: course.name, credits: Number(course.credits), creditPattern: course.creditPattern || '',
      letter, points: f.points, gpa: f.gpa, earn: f.earn, register: f.register, scaleVersion: scale.scaleVersion, source: 'import', status: 'current', version: 1,
      publishedAt: `${TERMS.find((t) => `${t.year}-${t.code}` === termId).endsOn}T12:00:00.000Z`, publishedBy: 'demo', caseId: null, unitId: student.orgUnitId || null,
    });
  }
  if (rows.length) await save(`${rows.length} earlier result(s) of ${STUDENT}`, () => db.createGrades(rows));

  const teacher = await db.findUserByLogin(TEACHER);
  const sections = await db.listSections({ termId: '2569-2', limit: 1000 });
  const section = sections.find((s) => s.courseCode === SHEET.courseCode && s.section === SHEET.section);
  if (!section) console.log(`  section ${SHEET.courseCode} ${SHEET.section} of 2569-2 not found: run node scripts/demo-academics.js first`);
  else if (await db.getGradeSheet(section.id)) console.log(`  the grade sheet of ${section.id} is already there`);
  else {
    await save(`open grade sheet of ${section.id} with scores so far`, async () => {
      const now = new Date().toISOString();
      const sheet = await db.saveGradeSheet({
        sectionId: section.id, termId: section.termId, courseCode: section.courseCode, unitId: section.unitId || null, mode: 'letter', components: SHEET.components, cutoffs: {},
        showScores: true, status: 'open', version: 0, round: 0, digest: '', scale: null, caseId: null, returned: null, signatures: [], editors: teacher ? [teacher.id] : [], deciders: {},
        releaseOn: null, publishedAt: null, publishedBy: null, createdAt: now, updatedAt: now,
      }, { expectedVersion: 0 });
      const enrolled = (await db.listSectionEnrollments({ sectionId: section.id })).filter((e) => e.status === 'enrolled');
      if (enrolled.length) {
        await db.saveGradeEntries(section.id, {
          sheetVersion: sheet.version,
          editor: teacher ? teacher.id : null,
          items: enrolled.map((e) => ({ entry: { userId: e.userId, scores: { ...SHEET.scores }, total: null, proposed: null, letter: null, override: false, reason: '', updatedBy: teacher ? teacher.id : '' }, expectedVersion: 0 })),
        });
      }
    });
  }

  console.log(done.length ? `${done.length} item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && done.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
