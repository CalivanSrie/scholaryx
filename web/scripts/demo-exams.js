'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/exams');
const { assignSeats } = require('../server/lib/exams/seats');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const TERM = arg('term', '2569-2');
const DAY = 864e5;
const plus = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo exam timetable');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no exam timetable.`);
  const term = (await db.listTerms()).find((t) => t.id === TERM);
  if (!term) throw new Error(`No term ${TERM}: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  const sections = await db.listSections({ termId: TERM, limit: 200 });
  const have = await db.listExamSlots({ termId: TERM, limit: 5000 });
  const mid = plus(term.startsOn, Math.max(1, Math.floor((Date.parse(term.endsOn) - Date.parse(term.startsOn)) / DAY / 2)));
  const fin = plus(term.endsOn, -10);
  let added = 0;
  for (const [i, s] of sections.entries()) {
    for (const [kind, date] of [['midterm', plus(mid, i % 5)], ['final', plus(fin, i % 5)]]) {
      if (have.some((x) => x.sectionId === s.id && x.kind === kind && x.status !== 'cancelled')) continue;
      const start = i % 2 ? '13:00' : '09:00';
      const end = i % 2 ? '16:00' : '12:00';
      const rooms = [{ room: `${300 + (i % 10)}`, building: 'A', campusId: '', capacity: Math.max(10, Number(s.seats) || 40), assist: false }, { room: 'A-ASSIST', building: 'A', campusId: '', capacity: 4, assist: true }];
      console.log(`  ${dry ? 'would add' : 'added'} ${s.courseCode} ${s.section} ${kind} ${date} ${start}`);
      added += 1;
      if (dry) continue;
      const at = new Date().toISOString();
      const slot = await db.saveExamSlot({
        termId: TERM, sectionId: s.id, unitId: s.unitId || null, kind, date, start, end, rooms, invigilatorIds: [], forUserIds: [], note: { en: '', th: '' },
        status: 'published', round: 1, editors: [], batchId: null, published: { date, start, end, rooms, invigilatorIds: [], forUserIds: [], note: { en: '', th: '' } }, cancel: false, publishedAt: at,
      }, { expectedVersion: 0 });
      const ids = (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled' || e.status === 'audit').map((e) => e.userId);
      const users = [];
      for (const id of ids) users.push(await db.findUserById(id));
      await db.replaceExamSeats(slot.id, assignSeats(users.filter(Boolean), rooms));
    }
  }
  console.log(added ? `${added} exam(s) ${dry ? 'would be' : 'were'} added as published sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
