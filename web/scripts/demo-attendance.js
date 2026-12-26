'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/attendance');
const { newSecret } = require('../server/lib/attendance/qr');
const { QUICK_TRY } = require('../server/lib/site-mode');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const TERM = arg('term', require('./lib/demo-clock').terms().now.id);
const WEEKS = Math.max(1, Math.min(15, Number(arg('weeks', '15')) || 15));
const DAY = 864e5;
const MINUTE = 6e4;
const plus = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekdayOf = (date) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

function meetingsOf(term, section, holidays, today) {
  const out = [];
  for (const meeting of section.schedule || []) {
    const first = plus(term.startsOn, (Number(meeting.day) - weekdayOf(term.startsOn) + 7) % 7);
    for (let week = 0; week < WEEKS; week += 1) {
      const date = plus(first, week * 7);
      if (date >= today || (term.endsOn && date > term.endsOn)) break;
      if (!holidays.some((h) => h.startsOn <= date && date <= h.endsOn)) out.push({ ...meeting, date });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
}

function statusOf({ k, j, near, short }) {
  if (near && j % 2 === 0 && j / 2 < short) return 'absent';
  if (!near && (k * 5 + j) % 23 === 4) return 'absent';
  return (k * 3 + j) % 17 === 6 ? 'late' : 'present';
}

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo attendance');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no attendance.`);
  const term = (await db.listTerms()).find((t) => t.id === TERM);
  if (!term || !term.startsOn) throw new Error(`No term ${TERM} with dates: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  const today = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
  const holidays = (await db.listCalendarEvents({ termId: TERM })).filter((e) => e.kind === 'holiday');
  const lead = await db.findUserByLogin(QUICK_TRY.student);
  let added = 0;
  for (const [i, s] of (await db.listSections({ termId: TERM, limit: 200 })).entries()) {
    if (await db.countAttendanceSessions({ sectionId: s.id })) continue;
    const students = (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled' || e.status === 'audit');
    const others = students.filter((e) => !lead || e.userId !== lead.id);
    const nearest = others.length ? others[(i * 3) % others.length].userId : null;
    const short = Math.ceil(0.15 * 15 * Math.max(1, (s.schedule || []).length));
    for (const [j, meeting] of meetingsOf(term, s, holidays, today).entries()) {
      console.log(`  ${dry ? 'would add' : 'added'} ${s.courseCode} ${s.section} ${meeting.date}`);
      added += 1;
      if (dry) continue;
      const startsAt = Date.parse(`${meeting.date}T${meeting.start}:00+07:00`);
      const endsAt = Math.min(Date.parse(`${meeting.date}T${meeting.end}:00+07:00`), startsAt + 180 * MINUTE);
      const at = new Date(startsAt).toISOString();
      const session = await db.saveAttendanceSession({
        id: `ats_${crypto.randomUUID()}`, sectionId: s.id, termId: TERM, unitId: s.unitId || null, date: meeting.date, mode: 'manual', startsAt: at, lateAfter: new Date(startsAt + 15 * MINUTE).toISOString(), endsAt: new Date(endsAt).toISOString(),
        status: 'open', secret: newSecret(), openedBy: (s.teacherIds || [])[0] || 'system', closedAt: null, closedBy: null, counts: {},
      }, { expectedVersion: 0 });
      const items = students.map((e, k) => ({ mark: { userId: e.userId, status: statusOf({ k: k + i, j, near: e.userId === nearest, short }), source: 'teacher', at }, expectedVersion: 0 }));
      for (let x = 0; x < items.length; x += 200) await db.saveAttendanceMarks(session.id, { items: items.slice(x, x + 200), changes: [] });
      await db.closeAttendanceSession({ sessionId: session.id, expectedVersion: session.version, missing: [], at: new Date(endsAt).toISOString(), by: 'system' });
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
