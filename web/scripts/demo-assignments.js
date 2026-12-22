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

const TERM = arg('term', '2569-2');
const DAY = 864e5;
const PLAN = [
  { title: { en: 'Reading summary', th: 'สรุปบทอ่าน' }, days: -10, maxScore: 10, maxFiles: 1, allowText: true, late: 3, penalty: 10, done: 0.9 },
  { title: { en: 'Problem set', th: 'แบบฝึกหัด' }, days: -3, maxScore: 20, maxFiles: 2, allowText: false, late: 0, penalty: 0, done: 0.7 },
  { title: { en: 'Short report', th: 'รายงานสั้น' }, days: 7, maxScore: 30, maxFiles: 1, allowText: true, late: 2, penalty: 20, done: 0.2 },
];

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
    for (const p of PLAN) {
      const lang = i % 2 ? 'th' : 'en';
      console.log(`  ${dry ? 'would add' : 'added'} ${s.courseCode} ${s.section} ${p.title.en}`);
      added += 1;
      if (dry) continue;
      const dueAt = new Date(now + p.days * DAY).toISOString();
      const closed = p.days < 0 && p.days + p.late < 0;
      const a = await db.saveAssignment({
        id: `asg_${crypto.randomUUID()}`, sectionId: s.id, termId: TERM, unitId: s.unitId || null, title: p.title[lang], instructions: '', attachmentIds: [], opensAt: null, dueAt,
        lateUntil: p.late ? new Date(Date.parse(dueAt) + p.late * DAY).toISOString() : null, latePenaltyPercent: p.penalty, maxScore: p.maxScore, maxFiles: p.maxFiles, allowText: p.allowText,
        gradeComponentId: null, scoresReleased: closed, releasedAt: closed ? new Date(now).toISOString() : null, status: closed ? 'closed' : 'published', editors: [teacher], createdBy: teacher,
        publishedAt: new Date(now - 20 * DAY).toISOString(),
      }, { expectedVersion: 0 });
      const handed = students.filter((_, k) => (k * 37 + i) % 100 < p.done * 100);
      const items = handed.map((e, k) => {
        const at = new Date(Math.min(now, Date.parse(dueAt) - DAY + (k % 3) * DAY)).toISOString();
        const late = Date.parse(at) > Date.parse(dueAt);
        return {
          submission: {
            assignmentId: a.id, userId: e.userId, sectionId: s.id, attempt: 1, fileIds: [], text: p.allowText ? 'Sample answer' : '', submittedAt: at, late,
            status: closed ? 'scored' : 'submitted', resubmitUntil: null, score: closed ? Math.round(p.maxScore * (0.5 + ((k * 13) % 50) / 100) * 100) / 100 : null, feedback: '', note: '',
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
