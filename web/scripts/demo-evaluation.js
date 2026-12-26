'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/evaluation');
const { STANDARD } = require('../server/lib/evaluation/forms');
const { QUICK_TRY } = require('../server/lib/site-mode');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const clockTerms = require('./lib/demo-clock').terms();
const TERM = arg('term', clockTerms.now.id);
const BEFORE = clockTerms.past[clockTerms.past.length - 1].id;
const DAY = 864e5;
const COMMENTS = [
  'สอนเป็นขั้นตอน ตามทันแม้ไม่มีพื้นฐานมาก่อน',
  'อยากได้โจทย์ฝึกเพิ่มก่อนสอบกลางภาค',
  'อธิบายเข้าใจง่าย ยกตัวอย่างประกอบชัดเจน',
  'อยากให้มีเวลาถามตอบท้ายคาบมากขึ้น',
  'การบ้านแต่ละชุดต่อเนื่องกับที่เรียนในคาบ ทำแล้วเข้าใจมากขึ้น',
  'สไลด์ตัวหนังสือเล็ก นั่งหลังห้องอ่านไม่ค่อยเห็น',
];

async function addRound(db, top, termId, form, { opens, closes, counted, finish }) {
  if (await db.countEvaluationRounds({ termId })) return null;
  const sections = (await db.listSections({ termId, limit: 200 })).filter((s) => (s.teacherIds || []).length);
  if (!sections.length) return null;
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const round = await db.saveEvaluationRound({
    termId, unitId: top.id, unitIds: [], form, opensOn: day(opens), closesOn: day(closes), opensAt: new Date(opens).toISOString(),
    closesAt: new Date(closes).toISOString(), minResponses: 5, exemptSectionIds: [], sectionIds: sections.map((s) => s.id).sort(), sectionCount: sections.length, status: 'pending', caseId: null,
    digest: '', note: '', editors: ['system'], createdBy: 'system',
  }, { expectedVersion: 0 });
  await db.publishEvaluationRound({ roundId: round.id, expectedVersion: round.version, unitIds: [top.id], sectionIds: round.sectionIds, at: new Date(opens - 5 * DAY).toISOString() });
  let answered = 0;
  for (const [i, s] of sections.entries()) {
    const students = (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled');
    for (const [k, e] of students.entries()) {
      const answers = Object.fromEntries(STANDARD.questions.filter((q) => q.kind === 'scale').map((q, j) => [q.key, 3 + ((k + j + i) % 3)]));
      const sent = counted(k, i, e.userId);
      if (!sent && !finish) continue;
      await db.recordEvaluation({ roundId: round.id, sectionId: s.id, userId: e.userId, counted: sent, answers: sent ? answers : {}, comment: sent && k % 3 === 0 ? COMMENTS[(k + i) % COMMENTS.length] : '' });
      if (sent) answered += 1;
    }
  }
  if (finish) await db.closeEvaluationRound({ roundId: round.id, at: new Date(closes).toISOString() });
  return { sections: sections.length, answered };
}

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo teaching evaluation');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no teaching evaluation.`);
  const terms = await db.listTerms();
  if (!terms.some((t) => t.id === TERM)) throw new Error(`No term ${TERM}: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  const top = (await db.listOrgUnits()).find((u) => !u.parentId);
  if (!top) throw new Error('No units yet: start the server once so the units are made, then run this again.');
  if (dry) {
    console.log((await db.countEvaluationRounds({ termId: TERM })) ? 'Everything was already there.' : `  would add the evaluation rounds of ${BEFORE} and ${TERM}`);
    process.exit(0);
  }
  const form = { key: STANDARD.key, version: 1, name: STANDARD.name, questions: STANDARD.questions };
  if (!(await db.getEvaluationForm(STANDARD.key))) await db.saveEvaluationForm({ ...STANDARD, updatedBy: 'system' }, { expectedVersion: 0 });
  const now = Date.now();
  const lead = await db.findUserByLogin(QUICK_TRY.student);
  const before = terms.find((t) => t.id === BEFORE);
  const ended = before && before.endsOn ? Math.min(Date.parse(`${before.endsOn}T10:00:00Z`), now - 30 * DAY) : now - 90 * DAY;
  const past = before ? await addRound(db, top, BEFORE, form, { opens: ended - 20 * DAY, closes: ended, counted: (k) => k % 8 !== 7, finish: true }) : null;
  const current = await addRound(db, top, TERM, form, { opens: now - 3 * DAY, closes: now + 14 * DAY, counted: (k, i, userId) => (!lead || userId !== lead.id) && (k + i) % 3 === 0, finish: false });
  if (past) console.log(`  added a closed round for ${BEFORE} over ${past.sections} section(s) with ${past.answered} answer(s)`);
  if (current) console.log(`  added an open round for ${TERM} over ${current.sections} section(s) with ${current.answered} answer(s)`);
  if (!past && !current) console.log('Everything was already there.');
  else if (db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
