'use strict';

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { supported } = require('../server/lib/evaluation');
const { STANDARD } = require('../server/lib/evaluation/forms');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const TERM = arg('term', '2569-2');
const DAY = 864e5;
const COMMENTS = [
  'Clear explanations and helpful examples.',
  'More practice problems before the exam would help.',
  'อธิบายเข้าใจง่าย ยกตัวอย่างประกอบชัดเจน',
  'อยากให้มีเวลาถามตอบท้ายคาบมากขึ้น',
];

async function main() {
  const dry = process.argv.includes('--dry');
  loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo teaching evaluation');
  const db = await createDb(config.database, { root: config.root });
  if (!supported(db)) throw new Error(`The ${db.name} database has no teaching evaluation.`);
  const term = (await db.listTerms()).find((t) => t.id === TERM);
  if (!term) throw new Error(`No term ${TERM}: run node scripts/demo-academics.js first, or name another with --term <id>.`);
  if (await db.countEvaluationRounds({ termId: TERM })) {
    console.log('Everything was already there.');
    process.exit(0);
  }
  const top = (await db.listOrgUnits()).find((u) => !u.parentId);
  if (!top) throw new Error('No units yet: start the server once so the units are made, then run this again.');
  const sections = (await db.listSections({ termId: TERM, limit: 200 })).filter((s) => (s.teacherIds || []).length);
  if (!sections.length) throw new Error(`No section with a teacher in ${TERM}.`);
  const now = Date.now();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  console.log(`  ${dry ? 'would add' : 'added'} a closed round for ${TERM} over ${sections.length} section(s)`);
  if (dry) process.exit(0);
  const form = { key: STANDARD.key, version: 1, name: STANDARD.name, questions: STANDARD.questions };
  if (!(await db.getEvaluationForm(STANDARD.key))) await db.saveEvaluationForm({ ...STANDARD, updatedBy: 'system' }, { expectedVersion: 0 });
  const round = await db.saveEvaluationRound({
    termId: TERM, unitId: top.id, unitIds: [], form, opensOn: day(now - 20 * DAY), closesOn: day(now - 2 * DAY), opensAt: new Date(now - 20 * DAY).toISOString(),
    closesAt: new Date(now - DAY).toISOString(), minResponses: 5, exemptSectionIds: [], sectionIds: sections.map((s) => s.id).sort(), sectionCount: sections.length, status: 'pending', caseId: null,
    digest: '', note: '', editors: ['system'], createdBy: 'system',
  }, { expectedVersion: 0 });
  await db.publishEvaluationRound({ roundId: round.id, expectedVersion: round.version, unitIds: [top.id], sectionIds: round.sectionIds, at: new Date(now - 25 * DAY).toISOString() });
  let answered = 0;
  for (const [i, s] of sections.entries()) {
    const students = (await db.listSectionEnrollments({ sectionId: s.id })).filter((e) => e.status === 'enrolled');
    for (const [k, e] of students.entries()) {
      if ((k * 37 + i) % 100 >= 75) continue;
      const answers = Object.fromEntries(STANDARD.questions.filter((q) => q.kind === 'scale').map((q, j) => [q.key, 3 + ((k + j + i) % 3)]));
      await db.recordEvaluation({ roundId: round.id, sectionId: s.id, userId: e.userId, counted: true, answers, comment: k % 4 === 0 ? COMMENTS[(k + i) % COMMENTS.length] : '' });
      answered += 1;
    }
  }
  await db.closeEvaluationRound({ roundId: round.id, at: new Date(now - DAY).toISOString() });
  console.log(`A closed teaching evaluation round with ${answered} answer(s) was added as sample data.`);
  if (db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
