'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/assignments');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const TERM = arg('term', require('./lib/demo-clock').terms().now.id);
const DAY = 864e5;
const PLAN = [
  {
    title: (name) => `สรุปบทอ่านที่ 2 วิชา${name}`, days: -10, maxScore: 10, maxFiles: 1, allowText: true, late: 3, penalty: 10, done: 0.9,
    instructions: 'อ่านเอกสารประกอบบทที่ 2 แล้วสรุปประเด็นสำคัญ 3 ข้อ พร้อมยกตัวอย่างหนึ่งตัวอย่าง ความยาวไม่เกินหนึ่งหน้า',
  },
  {
    title: (name) => `แบบฝึกหัดที่ 3 วิชา${name}`, days: -3, maxScore: 20, maxFiles: 2, allowText: false, late: 0, penalty: 0, done: 0.7,
    instructions: 'ทำข้อ 1-5 ท้ายบทที่ 4 แสดงวิธีทำทุกข้อ ส่งเป็นไฟล์ PDF ไฟล์เดียว เขียนชื่อและรหัสประจำตัวที่หัวกระดาษ',
  },
  {
    title: (name) => `รายงานสั้น วิชา${name}`, days: 7, maxScore: 30, maxFiles: 1, allowText: true, late: 2, penalty: 20, done: 0.2,
    instructions: 'เลือกกรณีตัวอย่างจากงานจริงหนึ่งกรณี อธิบายว่าใช้เนื้อหาของรายวิชาอย่างไร พร้อมอ้างอิงแหล่งที่มา ความยาวไม่เกินสามหน้า',
  },
];
const ANSWERS = [
  'สรุปสามประเด็นอยู่ในย่อหน้าแรก ตัวอย่างอยู่ในย่อหน้าสุดท้ายครับ',
  'ส่งงานค่ะ ข้อที่ยังไม่แน่ใจคือประเด็นที่สาม ขอคำแนะนำเพิ่มเติมด้วยค่ะ',
  'เลือกกรณีร้านกาแฟใกล้มหาวิทยาลัย และอธิบายตามหัวข้อในบทเรียนครับ',
];
const FEEDBACK = [
  'อธิบายดี เพิ่มตัวอย่างอีกหนึ่งกรณีจะสมบูรณ์ขึ้น',
  'วิธีทำถูกต้อง แต่สรุปข้อ 3 ยังไม่ครบ',
  'เนื้อหาครบ ระวังการอ้างอิงแหล่งที่มา',
  '',
];
const OFFSET = 7 * 3600e3;
const lastMinute = (ms) => new Date(Date.parse(`${new Date(ms + OFFSET).toISOString().slice(0, 10)}T23:59:00+07:00`)).toISOString();

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo assignments');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no assignments.`);
  const term = (await db.listTerms()).find((t) => t.id === TERM);
  if (!term) throw new Error(`No term ${TERM}: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  const now = Date.now();
  let added = 0;
  for (const [i, s] of (await db.listSections({ termId: TERM, limit: 200 })).entries()) {
    if (await db.countAssignments({ sectionId: s.id })) continue;
    const teacher = (s.teacherIds || [])[0];
    if (!teacher) continue;
    const students = (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled' || e.status === 'audit');
    const course = typeof db.getCourse === 'function' ? await db.getCourse(s.courseCode) : null;
    const name = (course && (course.name.th || course.name.en)) || s.courseCode;
    for (const p of PLAN) {
      console.log(`  ${dry ? 'would add' : 'added'} ${s.courseCode} ${s.section} ${p.title(name)}`);
      added += 1;
      if (dry) continue;
      const dueAt = lastMinute(now + p.days * DAY);
      const closed = p.days < 0 && p.days + p.late < 0;
      const a = await db.saveAssignment({
        id: `asg_${crypto.randomUUID()}`, sectionId: s.id, termId: TERM, unitId: s.unitId || null, title: p.title(name), instructions: p.instructions, attachmentIds: [], opensAt: null, dueAt,
        lateUntil: p.late ? new Date(Date.parse(dueAt) + p.late * DAY).toISOString() : null, latePenaltyPercent: p.penalty, maxScore: p.maxScore, maxFiles: p.maxFiles, allowText: p.allowText,
        gradeComponentId: null, scoresReleased: closed, releasedAt: closed ? new Date(now).toISOString() : null, status: closed ? 'closed' : 'published', editors: [teacher], createdBy: teacher,
        publishedAt: new Date(now - 20 * DAY).toISOString(),
      }, { expectedVersion: 0 });
      const handed = students.filter((_, k) => (k * 37 + i) % 100 < p.done * 100);
      const items = handed.map((e, k) => {
        const at = new Date(Math.min(now, Date.parse(a.lateUntil || dueAt), Date.parse(dueAt) - DAY + (k % 3) * DAY)).toISOString();
        const late = Date.parse(at) > Date.parse(dueAt);
        return {
          submission: {
            assignmentId: a.id, userId: e.userId, sectionId: s.id, attempt: 1, fileIds: [], text: p.allowText ? ANSWERS[(k + i) % ANSWERS.length] : '', submittedAt: at, late,
            status: closed ? 'scored' : 'submitted', resubmitUntil: null, score: closed ? Math.round(p.maxScore * (0.5 + ((k * 13 + i * 7) % 50) / 100) * 2) / 2 : null, feedback: closed ? FEEDBACK[(k + i) % FEEDBACK.length] : '', note: '',
            scoredBy: closed ? teacher : null, scoredAt: closed ? new Date(now).toISOString() : null,
          },
          expectedVersion: 0,
        };
      });
      for (let x = 0; x < items.length; x += 200) await db.saveScores(a.id, { items: items.slice(x, x + 200), events: [] });
    }
  }
  console.log(added ? `${added} assignment(s) ${dry ? 'would be' : 'were'} added as sample data.` : 'Everything was already there.');
  if (!dry && added && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
