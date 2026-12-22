'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const R = require('../server/lib/academics/rules');
const { supported } = require('../server/lib/registration');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const DAY = 864e5;
const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const TERM = { year: 2570, code: '1', kind: 'regular', status: 'registration', name: { en: 'Semester 1/2570 (registration demo)', th: 'ภาคเรียนที่ 1/2570 (ตัวอย่างการลงทะเบียน)' } };
const WINDOWS = [['registration', -3, 14], ['add_drop', -3, 21], ['withdraw', 0, 60]];
const SECTIONS = [['01', 30, [{ day: 1, start: '09:00', end: '12:00', room: 'DEMO-101' }]], ['02', 2, [{ day: 3, start: '13:00', end: '16:00', room: 'DEMO-102' }]]];

async function main() {
  const dry = process.argv.includes('--dry');
  const courseCode = arg('course', '');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo registration');
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no course registration.`);
  const courses = await db.listCourses({ active: true, limit: 5 });
  const course = courseCode ? await db.getCourse(courseCode) : courses[0];
  if (!course) throw new Error('No course yet. Run scripts/demo-academics.js first, or name one with --course <code>.');
  const done = [];
  const save = async (label, fn) => {
    done.push(label);
    console.log(`  ${dry ? 'would add' : 'added'} ${label}`);
    if (!dry) await fn();
  };
  const termId = `${TERM.year}-${TERM.code}`;
  const terms = await db.listTerms();
  if (!terms.some((t) => t.id === termId)) {
    await save(`term ${termId}`, () => db.saveTerm(R.readTerm({ ...TERM, startsOn: day(-7), endsOn: day(120) }, { settings })));
  }
  const events = await db.listCalendarEvents({ termId });
  for (const [kind, from, to] of WINDOWS) {
    if (events.some((e) => e.kind === kind)) continue;
    await save(`${kind} window`, () => db.saveCalendarEvent({ id: `demo-reg-${termId}-${kind}`, termId, kind, name: { en: kind, th: kind }, startsOn: day(from), endsOn: day(to), unitId: null }));
  }
  for (const [section, seats, schedule] of SECTIONS) {
    const id = `${termId}|${course.code}|${section}`;
    if (await db.getSection(id)) continue;
    await save(`section ${id}`, () => db.saveSection({ id, termId, courseCode: course.code, section, teacherIds: [], seats, schedule, unitId: course.unitId || null }));
  }
  console.log(done.length ? `${done.length} item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && done.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
