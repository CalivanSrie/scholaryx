'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const G = require('../server/lib/graduation/rules');
const T = require('../server/lib/competency/types');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const STUDENT = arg('student', '69000001');
const CURRICULUM = arg('curriculum', '');

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo graduation data');
  const settings = createSettings({ appConfig: config.app, envState });
  const db = await createDb(config.database, { root: config.root });
  for (const m of ['saveCurriculumRules', 'saveCompetencyType', 'saveCompetencyBatch', 'replaceCompetencyResults', 'settleCompetencyResults']) {
    if (typeof db[m] !== 'function') throw new Error(`The ${db.name} database has no graduation or competency data.`);
  }
  const done = [];
  const save = async (label, fn) => {
    done.push(label);
    console.log(`  ${dry ? 'would add' : 'added'} ${label}`);
    if (!dry) await fn();
  };

  for (const t of T.SEEDS) {
    if (!(await db.getCompetencyType(t.key))) await save(`test type ${t.key}`, () => db.saveCompetencyType({ ...t, updatedBy: 'demo' }, { expectedVersion: 0 }));
  }

  const student = await db.findUserByLogin(STUDENT);
  if (!student) throw new Error(`No account ${STUDENT}. Add the demo student first, or name another with --student <id>.`);
  const rec = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(student.id) : null;
  const curriculumId = CURRICULUM || (rec && rec.open && rec.open.curriculumId) || ((await db.listCurricula())[0] || {}).id;
  const curriculum = curriculumId ? await db.getCurriculum(curriculumId) : null;
  if (!curriculum) console.log('  no curriculum found: run node scripts/demo-academics.js first, or name one with --curriculum <id>');
  else if (await db.getCurriculumRules(curriculum.id)) console.log(`  the rules of ${curriculum.code} are already there`);
  else {
    const rules = G.defaultsFor(curriculum);
    await save(`graduation rules of ${curriculum.code}`, () => db.saveCurriculumRules({ ...rules, tests: ['english_exit'], updatedBy: 'demo' }, { expectedVersion: 0 }));
  }
  if (curriculum && typeof db.saveStudentRecord === 'function' && !(rec && rec.open && rec.open.curriculumId)) {
    await save(`curriculum ${curriculum.code} in the record of ${STUDENT}`, async () => {
      await db.saveStudentRecord({ userId: student.id, open: { ...((rec && rec.open) || {}), curriculumId: curriculum.id }, sealed: rec ? rec.sealed : '' }, { expectedVersion: rec ? rec.version : 0 });
      if (typeof db.addRecordHistory === 'function') {
        await db.addRecordHistory({ id: crypto.randomUUID(), userId: student.id, at: new Date().toISOString(), by: 'demo', action: 'demo_data', fields: ['curriculumId'], changeId: null });
      }
    });
  }

  const have = await db.listCompetencyResults({ userId: student.id, limit: 50 });
  if (have.some((r) => r.typeKey === 'english_exit')) console.log(`  the test result of ${STUDENT} is already there`);
  else {
    await save(`approved english_exit result of ${STUDENT}`, async () => {
      const type = await db.getCompetencyType('english_exit');
      const id = `cb_demo_${crypto.createHash('sha256').update(student.id).digest('base64url').slice(0, 16)}`;
      const copy = { key: type.key, name: type.name, parts: type.parts, pass: type.pass, certificate: type.certificate, version: type.version };
      const batch = await db.saveCompetencyBatch({ id, typeKey: type.key, unitId: student.orgUnitId || null, type: copy, count: 0, digest: '', editors: ['demo'], status: 'open', caseId: null, createdBy: 'demo' }, { expectedVersion: 0 });
      const parts = { part1: 62, part2: 55, part3: 48 };
      const out = await db.replaceCompetencyResults(id, { batchVersion: batch.version, results: [{ userId: student.id, typeKey: type.key, takenOn: '2026-02-14', parts, total: T.totalOf(parts), typeVersion: type.version, source: 'import' }] });
      await db.saveCompetencyBatch({ ...out.batch, status: 'approved' }, { expectedVersion: out.batch.version });
      await db.settleCompetencyResults(id, { status: 'current', passed: { [out.results[0].id]: T.passedOf(copy, parts) } });
    });
  }

  console.log(done.length ? `${done.length} item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && done.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
