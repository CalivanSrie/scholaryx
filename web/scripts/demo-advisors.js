'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { initVault, hasKey, sealText } = require('../server/lib/vault');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/advisors');
const R = require('../server/lib/advisors/rules');
const AR = require('../server/lib/academics/rules');
const store = require('../server/lib/records/store');

const DAY = 864e5;
const TIMES = [['09:00', '09:30'], ['10:00', '10:30'], ['13:30', '14:00'], ['15:00', '15:30']];
const TOPICS = ['Course plan for next term', 'Worried about a failing grade', 'Internship questions'];
const NOTES = [
  { age: 40, kind: 'meeting', shared: true, text: 'Talked about the course plan for next term. Agreed to take two core courses and one elective.' },
  { age: 25, kind: 'note', shared: false, text: 'Seems tired and often late to the first class. Ask about the part-time job next time.' },
  { age: 12, kind: 'followup', shared: true, text: 'Please bring the signed study plan form to the office before the registration week.' },
  { age: 6, kind: 'meeting', shared: false, text: 'Missed two lab sessions because of illness. Agreed to ask the teacher for make-up work.' },
  { age: 3, kind: 'note', shared: true, text: 'คุยเรื่องการฝึกงาน แนะนำให้เริ่มหาที่ฝึกงานตั้งแต่ต้นเทอมหน้า' },
];

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo advising data');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no advisors.`);
  initVault(createSettings({ appConfig: config.app, envState }));
  const some = async (roleId, size) => {
    const list = [...await db.listUsers({ roleId, limit: size }), ...await db.listUsers({ role: roleId, limit: size })];
    return [...new Map(list.filter((u) => u.active !== false).map((u) => [u.id, u])).values()].slice(0, size);
  };
  const teachers = await some('teacher', 2);
  const students = await some('student', 6);
  if (!teachers.length || !students.length) throw new Error('No teacher and student accounts to link. Run the sample data script first.');
  const timezone = AR.DEFAULT_SETTINGS.timezone;
  const now = Date.now();
  const today = R.dayOf(now, timezone);
  const at = (days) => new Date(now + days * DAY).toISOString();
  const pairs = students.map((s, i) => ({ student: s, advisor: teachers[i % teachers.length] }));
  let added = 0;

  const link = pairs.filter(({ student, advisor }) => student.advisorId !== advisor.id || student.advisorRecords !== advisor.id);
  for (const { student, advisor } of link) {
    console.log(`  ${dry ? 'would link' : 'linked'} ${student.studentId || student.id} to ${advisor.name || advisor.id} (confirmed)`);
    added += 1;
  }
  if (!dry && link.length) await db.setAdvisors(link.map(({ student, advisor }) => ({ userId: student.id, advisorId: advisor.id, confirmed: true })));

  for (const advisor of teachers) {
    const mine = pairs.filter((p) => p.advisor.id === advisor.id).map((p) => p.student);
    if (!mine.length) continue;
    if (!(await db.countAdvisorAppointments({ advisorId: advisor.id }))) {
      const rows = [];
      const slot = (day, [start, end], extra) => {
        const date = R.addDays(today, day);
        rows.push({
          date, start, end, startsAt: R.instantOf(date, start, timezone), endsAt: R.instantOf(date, end, timezone), mode: 'in_person', place: 'Advisor office, room 312', link: '', topic: '',
          status: 'open', studentId: null, ...extra,
        });
      };
      const topic = (text) => (hasKey('records') ? `s1:${sealText('records', text)}` : `p1:${text}`);
      TIMES.forEach((t, i) => slot(2 + i, t, {}));
      slot(3, ['11:00', '11:30'], { mode: 'online', place: '', link: 'https://meet.example.edu/advising-demo', status: 'booked', studentId: mine[0].id, topic: topic(TOPICS[0]), bookedBy: 'student', bookedAt: at(-1) });
      slot(5, ['14:00', '14:30'], { status: 'booked', studentId: mine[mine.length - 1].id, topic: topic(TOPICS[2]), bookedBy: 'advisor', bookedAt: at(-1) });
      slot(-6, ['10:00', '10:30'], { status: 'held', studentId: mine[0].id, topic: topic(TOPICS[1]), bookedBy: 'student', bookedAt: at(-8) });
      slot(-4, ['13:00', '13:30'], { status: 'missed', studentId: mine[mine.length - 1].id, bookedBy: 'advisor', bookedAt: at(-6) });
      slot(-2, ['15:30', '16:00'], { status: 'cancelled', studentId: mine[0].id, bookedBy: 'student', bookedAt: at(-5), cancelledBy: 'student', cancelledAt: at(-3) });
      slot(7, ['09:00', '09:30'], { status: 'cancelled', cancelledBy: 'advisor', cancelledAt: at(-1) });
      console.log(`  ${dry ? 'would add' : 'added'} ${rows.length} appointment time(s) for ${advisor.name || advisor.id}`);
      added += rows.length;
      if (!dry) {
        for (const r of rows) await db.saveAdvisorAppointment({ ...r, advisorId: advisor.id }, { expectedVersion: 0 });
      }
    }

    if (!hasKey('records')) {
      console.log('  no records key: sample meeting notes skipped.');
    } else if (!(await db.countAdvisorNotes({ advisorId: advisor.id }))) {
      console.log(`  ${dry ? 'would add' : 'added'} ${NOTES.length} sealed note(s) for ${advisor.name || advisor.id}`);
      added += NOTES.length;
      if (!dry) {
        for (const [i, n] of NOTES.entries()) {
          await db.saveAdvisorNote({
            studentId: mine[i % mine.length].id, advisorId: advisor.id, appointmentId: null, on: R.addDays(today, -n.age), kind: n.kind, sealed: store.seal({ text: n.text }), shared: n.shared,
          }, { expectedVersion: 0 });
        }
      }
    }

    if (!(await db.countAdvisees({ advisorId: advisor.id, flagged: true }))) {
      const rows = mine.map((s, i) => ({
        userId: s.id, advisorId: advisor.id, termId: null, lowGpax: i % 3 === 0, absence: i % 3 === 1 ? 'warn' : null, at: at(-i),
      }));
      console.log(`  ${dry ? 'would flag' : 'flagged'} ${rows.filter((r) => r.lowGpax || r.absence).length} advisee(s) of ${advisor.name || advisor.id}`);
      added += rows.length;
      if (!dry) await db.saveAdvisorFlags(rows);
    }
  }
  console.log(added ? `${added} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
