'use strict';

const crypto = require('node:crypto');
const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { refuseWhileRunning } = require('../server/lib/running-server');
const G = require('../server/lib/graduation/rules');
const T = require('../server/lib/competency/types');
const { initVault, hasKey } = require('../server/lib/vault');
const F = require('../server/lib/records/fields');
const records = require('../server/lib/records/store');
const { STUDENTS, FINISHED, yearOfEntry, facultyOf, castStudents } = require('./lib/demo-cast');
const { PROGRAMS } = require('./lib/demo-catalog');
const clock = require('./lib/demo-clock');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const GROUP_OF = { eng: 'วศ.คอม', it: 'ทส.', business: 'บธ.', sci: 'วท.' };
const STUDENT = arg('student', '69000001');
const CURRICULUM = arg('curriculum', '');

function detailsOf(user, curriculum, n) {
  const known = STUDENTS.find((s) => s.studentId === user.studentId);
  const year = /^\d{8}$/.test(user.studentId || '') ? yearOfEntry(user.studentId) : null;
  const name = String(user.name || '');
  const pad = (v, size = 2) => String(v).padStart(size, '0');
  const nameEn = known ? known.nameEn : user.studentId === '64000001' ? 'Jirayu Jaidee' : '';
  return {
    curriculumId: curriculum.id,
    ...(name ? { 'name.th': name } : {}),
    ...(nameEn ? { 'name.en': nameEn } : {}),
    ...(year ? {
      level: 'bachelor', status: 'studying', programType: 'regular', 'admission.year': year - 543, cohortGroup: `${GROUP_OF[facultyOf(user)]} ${pad(year % 100)}/1`,
      'birth.date': user.studentId === '64000001' ? '2003-03-14' : `${year - 543 - 19}-${pad(1 + (n * 5) % 12)}-${pad(1 + (n * 7) % 28)}`,
      nationality: 'TH', mobile: `+6680000${pad(n + 1, 4)}`,
      'registered.number': `${99 - (n % 60)}/${1 + (n % 9)}`, 'registered.moo': String(1 + (n % 8)), 'registered.province': 4, 'registered.district': 1302, 'registered.subdistrict': 130206, 'registered.postcode': '12120',
    } : {}),
  };
}

async function fillRecord({ db, save, user, curriculum, n }) {
  const row = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(user.id) : null;
  const readable = hasKey('records');
  const now = readable ? records.recordOf(row, user) : { values: { ...((row && row.open) || {}) }, resultsAsOf: null, consent: null };
  const wanted = detailsOf(user, curriculum, n);
  const added = Object.keys(wanted).filter((key) => (readable || F.OPEN_KEYS.has(key)) && (row === null || now.values[key] === undefined));
  if (!added.length) return;
  await save(`${added.length} field(s) in the record of ${user.studentId}`, async () => {
    const values = { ...now.values };
    for (const key of added) values[key] = F.cleanValue(F.BY_KEY.get(key), wanted[key]);
    const shaped = readable ? records.shapeOf(values, now.resultsAsOf, now.consent) : { open: values, sealed: row ? row.sealed : '' };
    await db.saveStudentRecord({ userId: user.id, ...shaped }, { expectedVersion: row ? row.version : 0 });
    if (typeof db.addRecordHistory === 'function') {
      await db.addRecordHistory({ id: crypto.randomUUID(), userId: user.id, at: new Date().toISOString(), by: 'demo', action: 'demo_data', fields: added, changeId: null });
    }
  });
}

async function passEnglish({ db, save, user }) {
  const have = await db.listCompetencyResults({ userId: user.id, limit: 50 });
  if (have.some((r) => r.typeKey === 'english_exit')) return;
  await save(`approved english_exit result of ${user.studentId}`, async () => {
    const type = await db.getCompetencyType('english_exit');
    const id = `cb_demo_${crypto.createHash('sha256').update(user.id).digest('base64url').slice(0, 16)}`;
    const copy = { key: type.key, name: type.name, parts: type.parts, pass: type.pass, certificate: type.certificate, version: type.version };
    const batch = await db.saveCompetencyBatch({ id, typeKey: type.key, unitId: user.orgUnitId || null, type: copy, count: 0, digest: '', editors: ['demo'], status: 'open', caseId: null, createdBy: 'demo' }, { expectedVersion: 0 });
    const parts = { part1: 62, part2: 55, part3: 48 };
    const takenOn = clock.plus(clock.terms().past[2].endsOn, -60);
    const out = await db.replaceCompetencyResults(id, { batchVersion: batch.version, results: [{ userId: user.id, typeKey: type.key, takenOn, parts, total: T.totalOf(parts), typeVersion: type.version, source: 'import' }] });
    await db.saveCompetencyBatch({ ...out.batch, status: 'approved' }, { expectedVersion: out.batch.version });
    await db.settleCompetencyResults(id, { status: 'current', passed: { [out.results[0].id]: T.passedOf(copy, parts) } });
  });
}

async function main() {
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT);
  const config = loadConfig();
  if (!dry) refuseWhileRunning(config.database, config.root, 'the demo graduation data');
  const settings = createSettings({ appConfig: config.app, envState });
  initVault(settings);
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
  const cast = await castStudents(db);
  const people = [student, ...cast.made.filter((u) => u.id !== student.id)];
  const curricula = await db.listCurricula();
  const named = CURRICULUM ? await db.getCurriculum(CURRICULUM) : null;
  if (!curricula.length) console.log('  no curriculum found: run node scripts/demo-academics.js first, or name one with --curriculum <id>');
  for (const curriculum of curricula) {
    if (await db.getCurriculumRules(curriculum.id)) continue;
    const rules = G.defaultsFor(curriculum);
    await save(`graduation rules of ${curriculum.code}`, () => db.saveCurriculumRules({ ...rules, tests: ['english_exit'], updatedBy: 'demo' }, { expectedVersion: 0 }));
  }

  const passing = new Set([STUDENT, ...FINISHED]);
  for (const [n, user] of people.entries()) {
    const program = PROGRAMS[facultyOf(user)];
    const curriculum = named || curricula.find((c) => c.code === program.code) || curricula[0] || null;
    if (curriculum && typeof db.saveStudentRecord === 'function') await fillRecord({ db, save, user, curriculum, n });
    if (passing.has(user.studentId)) await passEnglish({ db, save, user });
  }

  console.log(done.length ? `${done.length} item(s) ${dry ? 'would be' : 'were'} added.` : 'Everything was already there.');
  if (!dry && done.length && db.name === 'json') console.log('Restart the server so it reads the new records.');
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
