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
const { sampleStudents } = require('./lib/demo-cast');

const DAY = 864e5;
const TIMES = [['09:00', '09:30'], ['10:00', '10:30'], ['13:30', '14:00'], ['15:00', '15:30']];
const TOPICS = ['ปรึกษาแผนการเรียนภาคเรียนหน้า', 'ปรึกษาเรื่องคะแนนกลางภาค', 'สอบถามเรื่องสหกิจศึกษา'];
const NOTES = [
  { age: 40, kind: 'meeting', shared: true, text: 'คุยแผนการเรียนภาคเรียนหน้า ตกลงลงวิชาแกน 2 วิชาและวิชาเลือก 1 วิชา' },
  { age: 25, kind: 'note', shared: false, text: 'ดูอ่อนเพลียและมาสายคาบเช้าบ่อย ครั้งหน้าถามเรื่องงานพิเศษ' },
  { age: 12, kind: 'followup', shared: true, text: 'นำแบบแผนการเรียนที่ลงชื่อแล้วมาส่งที่ห้องพักอาจารย์ก่อนสัปดาห์ลงทะเบียน' },
  { age: 6, kind: 'meeting', shared: false, text: 'ขาดปฏิบัติการสองครั้งเพราะป่วย ตกลงให้ขอทำงานชดเชยกับอาจารย์ผู้สอน' },
  { age: 3, kind: 'note', shared: true, text: 'คุยเรื่องการฝึกงาน แนะนำให้เริ่มหาที่ฝึกงานตั้งแต่ต้นภาคเรียนหน้า' },
];
const FOLLOW_UP = { age: 9, kind: 'followup', shared: true, text: 'ติดตามผลกลางภาค แนะนำให้เข้าติวก่อนสอบปลายภาคและมาพบอีกครั้งในเดือนหน้า' };
const PLACE = 'ห้องพักอาจารย์ 312';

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
  const everyTeacher = await some('teacher', 100);
  const preferred = ['teacher-001', 'teacher-003'].map((login) => everyTeacher.find((t) => t.studentId === login)).filter(Boolean);
  const teachers = [...preferred, ...everyTeacher.filter((t) => !preferred.includes(t))].slice(0, 2);
  const cast = (await sampleStudents(db, 100, 6)).filter((s) => !s.advisorId || teachers.some((t) => t.id === s.advisorId));
  const students = cast.length > 6 ? cast.slice(0, 10) : await some('student', 6);
  if (!teachers.length || !students.length) throw new Error('No teacher and student accounts to link. Run the sample data script first.');
  const timezone = AR.DEFAULT_SETTINGS.timezone;
  const now = Date.now();
  const today = R.dayOf(now, timezone);
  const at = (days) => new Date(now + days * DAY).toISOString();
  const pairs = students.map((s, i) => ({ student: s, advisor: teachers.find((t) => t.id === s.advisorId) || teachers[i % teachers.length] }));
  const holidays = (await Promise.all((await db.listTerms()).map((t) => db.listCalendarEvents({ termId: t.id })))).flat().filter((e) => e.kind === 'holiday');
  const free = (date) => [0, 6].includes(R.weekdayOf(date)) || ['12-31', '01-01'].includes(date.slice(5)) || holidays.some((h) => h.startsOn <= date && date <= h.endsOn);
  const workDay = (offset) => {
    let date = today;
    for (let left = Math.abs(offset); left > 0;) {
      date = R.addDays(date, Math.sign(offset));
      if (!free(date)) left -= 1;
    }
    return date;
  };
  const topic = (text) => (hasKey('records') ? `s1:${sealText('records', text)}` : `p1:${text}`);
  const slotOf = (day, [start, end], extra) => {
    const date = workDay(day);
    return { date, start, end, startsAt: R.instantOf(date, start, timezone), endsAt: R.instantOf(date, end, timezone), mode: 'in_person', place: PLACE, link: '', topic: '', status: 'open', studentId: null, ...extra };
  };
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
      const slot = (day, time, extra) => rows.push(slotOf(day, time, extra));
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
            studentId: mine[i % mine.length].id, advisorId: advisor.id, appointmentId: null, on: workDay(-n.age), kind: n.kind, sealed: store.seal({ text: n.text }), shared: n.shared,
          }, { expectedVersion: 0 });
        }
      }
    }
  }

  const others = cast.length > 6 ? await sampleStudents(db, 100, 6) : [];
  for (const advisor of everyTeacher.filter((t) => !teachers.includes(t))) {
    const mine = others.filter((s) => s.advisorId === advisor.id);
    if (!mine.length || await db.countAdvisorAppointments({ advisorId: advisor.id })) continue;
    const rows = [
      ...TIMES.map((t, i) => slotOf(2 + i, t, {})),
      slotOf(4, ['11:00', '11:30'], { status: 'booked', studentId: mine[0].id, topic: topic(TOPICS[0]), bookedBy: 'student', bookedAt: at(-1) }),
      slotOf(-5, ['14:00', '14:30'], { status: 'held', studentId: mine[mine.length - 1].id, topic: topic(TOPICS[1]), bookedBy: 'student', bookedAt: at(-9) }),
    ];
    console.log(`  ${dry ? 'would add' : 'added'} ${rows.length} appointment time(s) for ${advisor.name || advisor.id}`);
    added += rows.length;
    if (dry) continue;
    for (const r of rows) await db.saveAdvisorAppointment({ ...r, advisorId: advisor.id }, { expectedVersion: 0 });
    if (hasKey('records')) await db.saveAdvisorNote({ studentId: mine[0].id, advisorId: advisor.id, appointmentId: null, on: workDay(-FOLLOW_UP.age), kind: FOLLOW_UP.kind, sealed: store.seal({ text: FOLLOW_UP.text }), shared: FOLLOW_UP.shared }, { expectedVersion: 0 });
  }
  console.log(added ? `${added} sample row(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
