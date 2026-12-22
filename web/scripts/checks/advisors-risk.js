'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const HOUR = 3600e3;
const QUESTIONS = ['preparation', 'clarity', 'materials', 'fairness', 'feedback', 'punctuality', 'respect', 'questions', 'class_time', 'overall'];
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function advisorsRiskChecks({ check, root }) {
  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, units } = w;
  const add = async (id, keys) => {
    const r = (await db.listRoles()).find((x) => x.id === id);
    await db.updateRole(id, { permissions: [...new Set([...r.permissions, ...keys])] });
  };
  await add('registrar', ['evaluation.manage', 'advisors.manage']);
  await add('teacher', ['advisors.advise']);
  await w.access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await w.access.reload(db);
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null };
  const evaluation = require('../../server/lib/evaluation').forCtx(ctx);
  const adv = require('../../server/lib/advisors').forCtx(ctx);
  const { resultsFor } = require('../../server/lib/grades/summary');
  const base = { db, access: w.access, settings: w.settings, features: w.features };
  const day = (n) => require('../../server/lib/evaluation/rules').addDays(evaluation.today(), n);
  const PLANTED = /(?<!\d)1\.14\d*(?!\d)/;

  try {
    await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
    const s = { id: '2567-2|GR102|01', termId: '2567-2', courseCode: 'GR102', section: '01', teacherIds: [ids.teacher], seats: 40, schedule: [], unitId: units.dept.id };
    await db.saveSection(s);
    await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
    await db.createGrades([w.grade('student', '2567-1', 'GR101', 'C', { credits: 4 }), w.grade('student', '2567-2', 'GR102', 'F', { sectionId: s.id })]);
    const officer = await user('registrar');
    const round = (await evaluation.createRound(officer, { termId: '2567-2', unitId: units.dept.id, formKey: 'standard', opensOn: day(2), closesOn: day(10) })).round;
    const v = await evaluation.roundView(officer, round.id);
    const { caseId } = await evaluation.submitRound(officer, round.id, { version: v.round.version, digest: v.digest }, { prove: async () => {} });
    await w.decide('registrar2', caseId);
    const published = await db.getEvaluationRound(round.id);
    assert.equal(published.status, 'published');
    await db.saveEvaluationRound({ ...published, opensAt: new Date(Date.now() - HOUR).toISOString() }, { expectedVersion: published.version });
    const student = await user('student');
    const teacher = await user('teacher');

    await check('advisors risk (real evaluation round): a locked F neither counts in the advisor\'s GPAX nor flags the student; the view adds an advising grade view', async () => {
      assert.equal((await resultsFor(base, officer, student)).gpax.toFixed(2), '1.14', 'staff figures still count the F');
      const view = await adv.advisee(teacher, ids.student);
      assert.equal(view.results.gpax, 2);
      assert.equal(view.results.creditsEarned, 4);
      assert.ok((await db.listGradeViews({ studentId: ids.student, limit: 20 })).some((g) => g.what === 'advising' && g.viewerId === ids.teacher));
      const run = await adv.riskRun();
      assert.ok(run.checked >= 1);
      const row = (await adv.advisees(teacher, q())).items.find((x) => x.userId === ids.student);
      assert.deepEqual(row.flags, {});
      assert.equal((await adv.advisees(teacher, q({ flagged: 1 }))).total, 0);
    });

    await check('advisors risk (real evaluation round): after the student evaluates, the next run flags a low GPAX and the advisor gets one notice without any figure', async () => {
      const since = Date.now() - 1000;
      await evaluation.answer(student, s.id, { roundId: round.id, answers: Object.fromEntries(QUESTIONS.map((k) => [k, 4])) });
      assert.equal((await resultsFor(base, student, student)).gpax.toFixed(2), '1.14');
      await adv.riskRun();
      const list = await adv.advisees(teacher, q({ flagged: 1 }));
      assert.deepEqual(list.items.map((x) => [x.userId, x.flags.lowGpax]), [[ids.student, true]]);
      const notices = await adv.noticesFor(teacher, since);
      const flagged = notices.filter((n) => n.kind === 'advisees_flagged');
      assert.equal(flagged.length, 1);
      const office = await adv.office(officer, q());
      const stored = (await db.listAdvisees({ advisorId: ids.teacher, userId: ids.student, limit: 1 }))[0].flag;
      assert.deepEqual(Object.keys(stored).sort(), ['absence', 'checkedAt', 'flaggedAt', 'lowGpax', 'termId']);
      const text = JSON.stringify([notices, list, office, w.settings.get(), stored]);
      assert.ok(!PLANTED.test(text) && !/"gpax"|"gpa"|"letter"/.test(text), 'no GPA in notices, lists, settings or flags');
      assert.ok(!PLANTED.test(JSON.stringify(w.mails || [])));
    });

    await check('advisors risk: with grades off the job clears the GPAX flag and pages ignore the stored one; a GPAX threshold of 0 turns the flag off', async () => {
      w.off.add('grades');
      try {
        assert.deepEqual((await adv.advisees(teacher, q())).items.find((x) => x.userId === ids.student).flags, {});
        await adv.riskRun();
      } finally {
        w.off.delete('grades');
      }
      assert.equal((await adv.advisees(teacher, q({ flagged: 1 }))).total, 0);
      await adv.riskRun();
      assert.equal((await adv.advisees(teacher, q({ flagged: 1 }))).total, 1);
      adv.saveSettings('advisors', { ...adv.config(), lowGpax: 0 });
      try {
        await adv.riskRun();
        assert.equal((await adv.advisees(teacher, q({ flagged: 1 }))).total, 0);
      } finally {
        adv.saveSettings('advisors', { ...adv.config(), lowGpax: 2 });
      }
    });
  } finally {
    if (typeof w.cleanup === 'function') w.cleanup();
  }
}

async function advisorsScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const teachers = 600;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const { createAdvisors } = require('../../server/lib/advisors');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`advisors scale (postgres): ${students} students and ${teachers} advisors — advisee, office, count and load lists are one query each and one risk run checks 2,000 students`, async () => {
      await client.query(`INSERT INTO scx_users (id, student_id, email, name, password_hash, role) SELECT $1 || 't' || k, $1 || 't' || k, $1 || 't' || k || '@example.org', $1 || ' teacher ' || k, 'x', 'teacher'
        FROM generate_series(0, $2::int - 1) k`, [tag, teachers]);
      await client.query(`INSERT INTO scx_users (id, student_id, email, name, password_hash, role, advisor_id, advisor_records)
        SELECT $1 || 's' || lpad(k::text, 6, '0'), $1 || 's' || k, $1 || 's' || k || '@example.org', $1 || ' student ' || k, 'x', 'student', $1 || 't' || (k % $3::int),
          CASE WHEN k % 20 = 0 THEN NULL ELSE $1 || 't' || (k % $3::int) END
        FROM generate_series(0, $2::int - 1) k`, [tag, students, teachers]);
      await client.query(`INSERT INTO scx_advisor_flags (user_id, advisor_id, term_id, low_gpax, absence, flagged_at, checked_at)
        SELECT $1 || 's' || lpad(k::text, 6, '0'), $1 || 't' || (k % $3::int), NULL, TRUE, NULL, now(), now() FROM generate_series(1, $2::int - 1, 10) k WHERE k % 20 <> 0`, [tag, students, teachers]);
      await client.query('ANALYZE scx_users; ANALYZE scx_advisor_flags');
      const advisorId = `${tag}t1`;
      const list = await counted(() => db.listAdvisees({ advisorId, limit: 50, offset: 0 }));
      assert.equal(list.n, 1);
      assert.ok(list.out.length > 0);
      const count = await counted(() => db.countAdvisees({ advisorId }));
      assert.deepEqual([count.n, count.out], [1, Array.from({ length: students }, (_, k) => k).filter((k) => k % teachers === 1 && k % 20 !== 0).length]);
      const flagged = await counted(() => db.listAdvisees({ advisorId, flagged: true, limit: 50, offset: 0 }));
      assert.equal(flagged.n, 1);
      const office = await counted(() => db.listAdvisingStudents({ q: tag, advisor: 'unconfirmed', limit: 50, offset: 0 }));
      assert.deepEqual([office.n, office.out.length], [1, 50]);
      const officeTotal = await counted(() => db.countAdvisingStudents({ q: tag, advisor: 'unconfirmed' }));
      assert.deepEqual([officeTotal.n, officeTotal.out], [1, Math.ceil(students / 20)]);
      const counts = await counted(() => db.advisingCounts({}));
      assert.equal(counts.n, 1);
      assert.ok(counts.out.students >= students && counts.out.unconfirmed >= students / 20);
      const loads = await counted(() => db.advisorLoads({ since: new Date(Date.now() - 90 * 864e5).toISOString(), limit: 50, offset: 0 }));
      assert.equal(loads.n, 1);
      assert.ok(loads.out.length === 50 && loads.out[0].total >= teachers - teachers / 20 && loads.out[0].advisees >= loads.out[49].advisees);
      let overrides = {};
      const settings = { get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; }, audit() {} };
      const access = { tree: () => ({ rootId: '', byId: new Map(), descendants: () => [] }), can: () => false, is: { student: () => true }, isHeld: () => false };
      const svc = createAdvisors({ db, settings, access, features: { on: (k) => k === 'advisors' }, log: { warn() {}, log() {} } });
      const calls = { studentsForRisk: 0, saveAdvisorFlags: 0 };
      const orig = { studentsForRisk: db.studentsForRisk, saveAdvisorFlags: db.saveAdvisorFlags };
      for (const k of Object.keys(calls)) db[k] = async (...a) => { calls[k] += 1; return orig[k].apply(db, a); };
      const started = Date.now();
      let run;
      try {
        run = await svc.riskRun();
      } finally {
        Object.assign(db, orig);
      }
      assert.equal(run.checked, 2000);
      assert.deepEqual(calls, { studentsForRisk: 10, saveAdvisorFlags: 10 });
      assert.ok(Date.now() - started < 60e3);
    });
  } finally {
    await client.query('DELETE FROM scx_advisor_flags WHERE user_id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_advisor_flags WHERE advisor_id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { advisorsRiskChecks, advisorsScaleChecks };
