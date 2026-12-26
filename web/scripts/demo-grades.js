'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const R = require('../server/lib/academics/rules');
const S = require('../server/lib/grades/scale');
const { supported } = require('../server/lib/grades');
const { FINISHED, PAST_CLASS_FREE, WEAK, NOT_YET, yearOfEntry, facultyOf, castStudents } = require('./lib/demo-cast');
const { planOf } = require('./lib/demo-catalog');
const clock = require('./lib/demo-clock');

const LETTERS = {
  usual: ['A', 'B+', 'B', 'B+', 'C+', 'B', 'A', 'C+', 'B', 'C'],
  strong: ['A', 'B+', 'B', 'B+', 'B', 'A', 'B+', 'B'],
  weak: ['D+', 'C', 'D', 'C+', 'D', 'C', 'D+'],
};
const PER_TERM = 5;
const LEAD_PER_TERM = 3;
const SLOTS = [1, 2, 3, 4, 5, 6].flatMap((day) => [['09:00', '12:00'], ['13:00', '16:00'], ['16:30', '19:30']].map(([start, end]) => ({ day, start, end })));

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const STUDENT = arg('student', '69000001');
const TEACHER = arg('teacher', 'demo-teacher');

const { now: NOW_TERM, past: PAST_TERMS } = clock.terms();
const TERMS = PAST_TERMS.map(({ year, code, kind, startsOn, endsOn, name }) => ({ year, code, kind, status: 'closed', startsOn, endsOn, name }));

const RESULTS = [
  [PAST_TERMS[0].id, 'CS1101', 'B+'],
  [PAST_TERMS[0].id, 'CS1102', 'D'],
  [PAST_TERMS[1].id, 'CS2202', 'C+'],
  [PAST_TERMS[1].id, 'CS1102', 'B'],
  [PAST_TERMS[2].id, 'CS2102', 'B+'],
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

const chunks = (list, size, count) => Array.from({ length: count }, (_, i) => list.slice(i * size, (i + 1) * size));
const spread = (list, count) => Array.from({ length: count }, (_, i) => list.slice(Math.floor((i * list.length) / count), Math.floor(((i + 1) * list.length) / count)));

async function termsSince(db, settings, save, year) {
  const known = new Set((await db.listTerms()).map((t) => t.id));
  const terms = [];
  for (let index = year * 2; index <= PAST_TERMS[2].index; index += 1) {
    const t = clock.term(index);
    terms.push(t);
    if (known.has(t.id)) continue;
    const term = R.readTerm({ year: t.year, code: t.code, kind: t.kind, status: 'closed', startsOn: t.startsOn, endsOn: t.endsOn, name: t.name }, { settings });
    await save(`term ${term.id}`, () => db.saveTerm(term));
  }
  return terms;
}

async function history({ db, scale, save, cast }) {
  const settings = createSettings({ appConfig: loadConfig().app, envState: loadSecretsEnv(ROOT) });
  const people = [...(cast.lead ? [cast.lead] : []), ...cast.made];
  const first = Math.min(PAST_TERMS[0].year, ...people.map((u) => yearOfEntry(u.studentId)));
  const all = await termsSince(db, settings, save, first);
  const current = new Map((await db.listSections({ termId: NOW_TERM.id, limit: 1000 })).map((s) => [s.id, s.courseCode]));
  const rows = [];
  for (const [k, user] of people.entries()) {
    const lead = Boolean(cast.lead) && user.id === cast.lead.id;
    const own = await db.listGrades({ userId: user.id, status: 'current', limit: 500 });
    if (!lead && own.length) continue;
    const busy = new Set((await db.listSectionEnrollments({ userId: user.id, status: 'enrolled' })).filter((e) => current.has(e.sectionId)).map((e) => current.get(e.sectionId)));
    for (const code of [...own.map((g) => g.courseCode), ...(NOT_YET[user.studentId] || [])]) busy.add(code);
    if (lead || PAST_CLASS_FREE.includes(user.studentId)) busy.add('EE201');
    const pool = planOf(facultyOf(user)).filter((code) => !busy.has(code));
    const terms = all.filter((t) => t.year >= Math.min(yearOfEntry(user.studentId), PAST_TERMS[2].year) && (!lead || t.index < PAST_TERMS[0].index));
    if (!terms.length || (lead && own.some((g) => g.termId < PAST_TERMS[0].id))) continue;
    const done = FINISHED.has(user.studentId);
    const letters = LETTERS[done ? 'strong' : WEAK.includes(user.studentId) ? 'weak' : 'usual'];
    for (const [i, codes] of (done ? spread(pool, terms.length) : chunks(pool, lead ? LEAD_PER_TERM : PER_TERM, terms.length)).entries()) {
      const t = terms[i];
      for (const [c, code] of codes.entries()) {
        const course = await db.getCourse(code);
        if (!course || !Number(course.credits)) continue;
        const letter = letters[(k * 3 + i + c) % letters.length];
        const f = S.flagsOf(scale.scale, letter);
        rows.push({
          id: `gr_demo_${crypto.createHash('sha256').update(`${user.id}|${t.id}|${code}`).digest('base64url').slice(0, 20)}`,
          userId: user.id, termId: t.id, sectionId: null, courseCode: code, courseName: course.name, credits: Number(course.credits), creditPattern: course.creditPattern || '',
          letter, points: f.points, gpa: f.gpa, earn: f.earn, register: f.register, scaleVersion: scale.scaleVersion, source: 'import', status: 'current', version: 1,
          publishedAt: `${t.endsOn}T12:00:00.000Z`, publishedBy: 'demo', caseId: null, unitId: user.orgUnitId || null,
        });
      }
    }
  }
  if (rows.length) await save(`${rows.length} earlier result(s) of the sample students`, () => db.createGrades(rows));
  await lastTermClasses({ db, save, people });
}

async function lastTermClasses({ db, save, people }) {
  const term = PAST_TERMS[2];
  const taken = new Map();
  for (const user of people) {
    for (const g of await db.listGrades({ userId: user.id, status: 'current', limit: 500 })) {
      if (g.termId !== term.id || g.courseCode === 'EE201') continue;
      if (!taken.has(g.courseCode)) taken.set(g.courseCode, []);
      taken.get(g.courseCode).push(user);
    }
  }
  const have = new Map((await db.listSections({ termId: term.id, limit: 1000 })).map((s) => [s.id, s]));
  const lecturers = (await db.listUsers({ role: 'teacher', active: true, limit: 100 })).sort((a, b) => a.studentId.localeCompare(b.studentId));
  const units = new Map((await db.listOrgUnits()).map((u) => [u.id, u.name.th]));
  const loads = new Map();
  const lecturerOf = (course) => {
    const home = lecturers.filter((u) => u.faculty === units.get(course && course.unitId));
    const pool = home.length ? home : lecturers;
    const found = pool.reduce((best, u) => (!best || (loads.get(u.id) || 0) < (loads.get(best.id) || 0) ? u : best), null);
    if (found) loads.set(found.id, (loads.get(found.id) || 0) + 1);
    return found ? [found.id] : [];
  };
  const slots = new Map();
  const busy = new Map();
  const order = [...taken.keys()].sort((a, b) => taken.get(b).length - taken.get(a).length || a.localeCompare(b));
  const used = new Map();
  for (const code of order) {
    const id = `${term.id}|${code}|01`;
    const users = taken.get(code);
    const free = SLOTS.map((slot, i) => [slot, i]).filter(([, i]) => users.every((u) => !(busy.get(u.id) || new Set()).has(i))).sort((a, b) => (used.get(a[1]) || 0) - (used.get(b[1]) || 0) || a[1] - b[1]);
    const [slot, i] = free[0] || [null, -1];
    slots.set(code, i);
    used.set(i, (used.get(i) || 0) + 1);
    for (const u of users) busy.set(u.id, (busy.get(u.id) || new Set()).add(i));
    if (have.has(id)) continue;
    const course = await db.getCourse(code);
    const room = `${/^GE/.test(code) ? 'B' : code.replace(/\d+$/, '')}-${201 + (i % 8)}`;
    await save(`section ${id}`, () => db.saveSection({ id, termId: term.id, courseCode: code, section: '01', teacherIds: lecturerOf(course), seats: Math.max(40, users.length), schedule: slot ? [{ ...slot, room }] : [], unitId: (course && course.unitId) || null }));
  }
  const existing = await db.listSectionEnrollments({ termId: term.id });
  const seen = new Set(existing.map((e) => `${e.userId}|${e.sectionId}`));
  const added = [...taken].flatMap(([code, users]) => users.map((u) => ({ userId: u.id, sectionId: `${term.id}|${code}|01` }))).filter((e) => !seen.has(`${e.userId}|${e.sectionId}`));
  if (added.length) await save(`${added.length} enrolments of last term`, () => db.replaceEnrollments(term.id, [...existing.filter((e) => e.status === 'enrolled' || e.status === 'audit'), ...added]));
}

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

  const cast = await castStudents(db);
  if (cast.made.length) await history({ db, scale, save, cast });

  const teacher = await db.findUserByLogin(TEACHER);
  const sections = await db.listSections({ termId: NOW_TERM.id, limit: 1000 });
  const section = sections.find((s) => s.courseCode === SHEET.courseCode && s.section === SHEET.section);
  if (!section) console.log(`  section ${SHEET.courseCode} ${SHEET.section} of ${NOW_TERM.id} not found: run node scripts/demo-academics.js first`);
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
          items: enrolled.map((e, k) => ({
            entry: { userId: e.userId, scores: e.userId === student.id ? { ...SHEET.scores } : { quiz: 11 + (k * 7) % 10, midterm: 28 + (k * 11) % 31 }, total: null, proposed: null, letter: null, override: false, reason: '', updatedBy: teacher ? teacher.id : '' },
            expectedVersion: 0,
          })),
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
