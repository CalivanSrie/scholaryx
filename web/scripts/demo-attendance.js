'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/attendance');
const { newSecret } = require('../server/lib/attendance/qr');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const TERM = arg('term', '2569-2');
const WEEKS = Math.max(1, Math.min(15, Number(arg('weeks', '6')) || 6));
const DAY = 864e5;
const plus = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const STATUS = ['present', 'present', 'present', 'present', 'present', 'present', 'late', 'present', 'absent', 'present'];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo attendance');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no attendance.`);
  const term = (await db.listTerms()).find((t) => t.id === TERM);
  if (!term || !term.startsOn) throw new Error(`No term ${TERM} with dates: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  const today = new Date().toISOString().slice(0, 10);
  let added = 0;
  for (const [i, s] of (await db.listSections({ termId: TERM, limit: 200 })).entries()) {
    if (await db.countAttendanceSessions({ sectionId: s.id })) continue;
    const students = (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled' || e.status === 'audit');
    for (let w = 0; w < WEEKS; w += 1) {
      const date = plus(term.startsOn, w * 7 + (i % 5));
      if (date > today) break;
      console.log(`  ${dry ? 'would add' : 'added'} ${s.courseCode} ${s.section} ${date}`);
      added += 1;
      if (dry) continue;
      const at = `${date}T02:00:00.000Z`;
      const session = await db.saveAttendanceSession({
        id: `ats_${crypto.randomUUID()}`, sectionId: s.id, termId: TERM, unitId: s.unitId || null, date, mode: 'manual', startsAt: at, lateAfter: at, endsAt: at,
        status: 'open', secret: newSecret(), openedBy: (s.teacherIds || [])[0] || 'system', closedAt: null, closedBy: null, counts: {},
      }, { expectedVersion: 0 });
      const items = students.map((e, k) => ({ mark: { userId: e.userId, status: STATUS[(k * 3 + w + i) % STATUS.length], source: 'teacher', at }, expectedVersion: 0 }));
      for (let x = 0; x < items.length; x += 200) await db.saveAttendanceMarks(session.id, { items: items.slice(x, x + 200), changes: [] });
      await db.closeAttendanceSession({ sessionId: session.id, expectedVersion: session.version, missing: [], at, by: 'system' });
    }
  }
  console.log(added ? `${added} class session(s) ${dry ? 'would be' : 'were'} added as sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
