'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const HOUR = 3600e3;
const LOCK = '-LOCK-';

async function evaluationLockChecks({ check, root }) {
  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, units, grades: g } = w;
  const role = (await db.listRoles()).find((r) => r.id === 'registrar');
  await db.updateRole('registrar', { permissions: [...new Set([...role.permissions, 'evaluation.manage'])] });
  const teacherRole = (await db.listRoles()).find((r) => r.id === 'teacher');
  await db.updateRole('teacher', { permissions: [...new Set([...teacherRole.permissions, 'assignments.teach'])] });
  await w.access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await w.access.reload(db);
  const routes = [];
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null };
  const route = (method, pattern, handler) => routes.push({ method, pattern, handler });
  for (const m of ['notifications', 'evaluation', 'assignments']) require(`../../server/api/${m}`).register(route, ctx);
  const notificationsOf = async (u) => routes.find((r) => r.method === 'GET' && r.pattern === '/api/notifications').handler({ user: u });
  const x = require('../../server/lib/evaluation').forCtx(ctx);
  const asg = require('../../server/lib/assignments').forCtx(ctx);
  const transcript = require('../../server/lib/grades/transcript');
  const { SOURCES } = require('../../server/lib/docgen');
  const { rowsFor, resultsFor } = require('../../server/lib/grades/summary');
  const RG = require('../../server/lib/registration/rules');
  const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
  const now = () => new Date().toISOString();
  const day = (n) => require('../../server/lib/evaluation/rules').addDays(x.today(), n);
  const base = { db, access: w.access, settings: w.settings, features: w.features };

  try {
    const sec = async (code, students) => {
      const s = { id: `2567-2|${code}|01`, termId: '2567-2', courseCode: code, section: '01', teacherIds: [ids.teacher], seats: 40, schedule: [], unitId: units.dept.id };
      await db.saveSection(s);
      for (const k of students) await db.setEnrollment({ sectionId: s.id, userId: ids[k], status: 'enrolled', source: 'staff', by: 'check' });
      return db.getSection(s.id);
    };
    const locked = await sec('GR102', ['student', 'student2']);
    const scores = await sec('GR105', ['student']);
    const incomplete = await sec('GR104', ['student']);
    await db.createGrades([
      w.grade('student', '2567-1', 'GR101', 'A'),
      w.grade('student', '2567-2', 'GR102', 'F', { sectionId: locked.id }),
      w.grade('student2', '2567-2', 'GR102', 'B', { sectionId: locked.id }),
      { ...w.grade('student', '2567-1', 'GR104', 'F', { sectionId: incomplete.id }), letter: 'I', points: null, gpa: false, earn: false },
    ]);
    await db.saveGradeSheet({ sectionId: scores.id, termId: '2567-2', courseCode: 'GR105', unitId: units.dept.id, status: 'open', showScores: true, components: [{ id: 'mid', name: { en: 'Mid', th: 'กลางภาค' }, weight: 100, max: 100 }], cutoffs: [] }, { expectedVersion: 0 });
    const sheet = await db.getGradeSheet(scores.id);
    await db.saveGradeEntries(scores.id, { sheetVersion: sheet.version, items: [{ entry: { userId: ids.student, scores: { mid: 77 } }, expectedVersion: 0 }] });
    const assignment = await db.saveAssignment({
      sectionId: locked.id, termId: '2567-2', unitId: units.dept.id, title: 'Lab', instructions: '', attachmentIds: [], opensAt: null, dueAt: '2025-01-10T00:00:00.000Z', lateUntil: null, latePenaltyPercent: 0,
      maxScore: 20, maxFiles: 0, allowText: true, gradeComponentId: null, scoresReleased: true, releasedAt: now(), status: 'closed', editors: [ids.teacher], createdBy: ids.teacher, publishedAt: now(),
    }, { expectedVersion: 0 });
    await db.saveSubmission({ assignmentId: assignment.id, userId: ids.student, sectionId: locked.id, attempt: 1, fileIds: [], text: 'work', submittedAt: now(), late: false, status: 'scored', score: 17, feedback: 'Strong method', note: '', scoredBy: ids.teacher, scoredAt: now() }, { expectedVersion: 0 });
    await db.saveCourse({ code: 'GR190', name: { en: 'Course GR190', th: 'วิชา GR190' }, credits: 3, creditPattern: '3(3-0-6)', unitId: units.dept.id, prerequisites: ['GR102'], description: {}, active: true });
    await db.saveTerm({ id: '2599-1', year: 2599, code: '1', name: { en: 'Semester 1/2599', th: 'ภาค 1/2599' }, kind: 'regular', startsOn: day(30), endsOn: day(150), status: 'registration' });
    await db.saveCalendarEvent({ id: 'evlock-reg', termId: '2599-1', kind: 'registration', name: { en: 'Registration', th: 'ลงทะเบียน' }, startsOn: day(-5), endsOn: day(5), unitId: null });
    await db.saveSection({ id: '2599-1|GR190|01', termId: '2599-1', courseCode: 'GR190', section: '01', teacherIds: [ids.teacher], seats: 40, schedule: [], unitId: units.dept.id });
    await db.saveStandingRows([{ userId: ids.student, termId: '2567-2', status: 'normal', gpax: 2, gpa: 2, batchId: 'evlock' }]);
    await db.publishStanding('evlock');

    const officer = await user('registrar');
    const round = (await x.createRound(officer, { termId: '2567-2', unitId: units.dept.id, formKey: 'standard', opensOn: day(2), closesOn: day(10) })).round;
    const v = await x.roundView(officer, round.id);
    const { caseId } = await x.submitRound(officer, round.id, { version: v.round.version, digest: v.digest }, { prove: async () => {} });
    await w.decide('registrar2', caseId);
    const published = await db.getEvaluationRound(round.id);
    assert.equal(published.status, 'published');
    const opened = await db.saveEvaluationRound({ ...published, opensAt: new Date(Date.now() - HOUR).toISOString() }, { expectedVersion: published.version });
    const student = await user('student');
    const registrar = await user('registrar');
    const asked = [locked.id, scores.id, incomplete.id];

    const exits = async (viewer = student) => {
      const out = {};
      out.me = await g.me(student);
      out.scores = await g.myScores(student, q({ termId: '2567-2' }));
      out.plan = await g.myPlan(student);
      out.transcript = await transcript.viewOf(base, viewer, student);
      out.table = transcript.tableRows(out.transcript, 'en');
      out.gpax = await SOURCES.get('grades.gpax').resolve(student, { ...base, viewer: registrar, template: { approval: 'none' }, lang: 'en' });
      out.earned = await SOURCES.get('grades.credits_earned').resolve(student, { ...base, viewer: registrar, template: { approval: 'none' }, lang: 'en' });
      out.results = await resultsFor(base, student, student);
      out.graduation = await w.graduation.me(student, q());
      out.standing = await w.standing.me(student);
      out.assignments = await asg.me(student, q({ termId: '2567-2', status: 'all' }));
      out.notifications = await notificationsOf(student);
      return out;
    };

    await check('evaluation lock (real round): the lock is registered at load, opens with the round and covers only the sections with a tally the student is enrolled in', async () => {
      const L = require('../../server/lib/grades/lock');
      assert.ok(L.LOCKS.has('evaluation'));
      assert.equal(L.LOCKS.get('evaluation').feature, 'evaluation');
      assert.deepEqual(L.LOCKS.get('evaluation').link.href, '/evaluation');
      assert.deepEqual((await db.evaluationPending({ userId: ids.student, sectionIds: asked, now: now() })).sort(), asked.slice().sort());
      assert.deepEqual(await db.evaluationPending({ userId: ids.student, sectionIds: asked, now: new Date(Date.parse(opened.opensAt) - HOUR).toISOString() }), [], 'never before opening');
      assert.deepEqual(await db.evaluationPending({ userId: ids.student3, sectionIds: asked, now: now() }), [], 'not enrolled');
      assert.deepEqual(await db.evaluationPending({ userId: ids.student, sectionIds: ['2599-1|GR190|01'], now: now() }), [], 'no tally');
    });

    let lockedView;
    await check('evaluation lock exits 1-7, 10-12, 14: grades, scores, plan, transcripts, document sources, record figures, graduation, standing, prerequisites and assignment scores show -LOCK- without the letter', async () => {
      const e = await exits();
      lockedView = e;
      const row = e.me.terms.flatMap((t) => t.rows).find((r) => r.courseCode === 'GR102');
      assert.deepEqual([row.letter, row.points, row.locked], [null, null, true]);
      assert.equal(e.me.lockLink.href, '/evaluation');
      assert.equal(e.me.overall.gpa, 4, 'GPAX of the unlocked grade only');
      assert.equal(e.scores.sections.length, 0, 'no scores of a locked section');
      assert.ok(e.plan.remaining.some((c) => c.courseCode === 'GR102'));
      assert.ok(transcript.anyLocked(e.transcript));
      assert.ok(JSON.stringify(e.table).includes(LOCK));
      await assert.rejects(SOURCES.get('grades.table').resolve(student, { ...base, viewer: registrar, template: { approval: 'required' }, lang: 'en' }), (err) => err.code === 'grades_locked' && err.status === 409);
      assert.equal(e.gpax, '4.00');
      assert.equal(e.earned, '3');
      assert.deepEqual([e.results.gpax, e.results.creditsCounted, e.results.creditsEarned], [4, 3, 3]);
      const gr = e.graduation.courses.find((c) => c.courseCode === 'GR102');
      assert.equal(gr.attempts[0].letter, LOCK);
      assert.equal(e.standing.items.find((i) => i.termId === '2567-2').status, 'pending');
      const regSvc = require('../../server/lib/approvals').attach(ctx).registration;
      const out = await RG.evaluate(regSvc, { student, termId: '2599-1', items: [{ itemId: 'i1', action: 'add', sectionId: '2599-1|GR190|01' }] });
      assert.ok(!out.checks.some((c) => c.code === 'missing_prerequisite'), 'a locked attempt counts as satisfied');
      const sub = e.assignments.items.find((i) => i.id === assignment.id).submission;
      assert.equal(sub.locked, true);
      assert.ok(sub.score === null || sub.score === undefined);
      assert.equal(e.assignments.lockLink.href, '/evaluation');
    });

    await check('evaluation lock exits 5, 8, 9, 13: the official transcript request is refused, mails and notifications carry no letter, the I to F mail is skipped, an appeal is 404', async () => {
      assert.ok(transcript.anyLocked(await transcript.viewOf(base, student, student)), 'the request route answers 409 grades_locked');
      const from = w.mails.length;
      await g.incompleteJob();
      assert.equal((await db.listGrades({ sectionId: incomplete.id }))[0].letter, 'F', 'the rule still applies');
      assert.ok(!w.mails.slice(from).some((m) => m.to === ids.student), 'no I to F mail to a student while locked');
      g.mails.resultsPublished(student, { courseCode: 'GR102', termId: '2567-2' });
      const mail = w.mails[w.mails.length - 1];
      assert.equal(mail.to, ids.student);
      assert.ok(!/"F"|\bF\b/.test(JSON.parse(mail.text)[2].body.en.join(' ')));
      const n = await notificationsOf(student);
      assert.ok(!/"letter"|"points"|Strong method|"score":17/.test(JSON.stringify(n)));
      const grade = (await db.listGrades({ sectionId: locked.id })).find((x2) => x2.userId === ids.student);
      await w.refused(g.appeal(student, { gradeId: grade.id, reason: 'Please check' }), 'not_found');
    });

    await check('evaluation lock exits 15, 18: staff and system views stay unlocked; no student answer holds the locked letter, its points or a GPA that counts it', async () => {
      const staff = await g.studentFor(registrar, ids.student);
      assert.equal(staff.terms.flatMap((t) => t.rows).find((r) => r.courseCode === 'GR102').letter, 'F');
      assert.equal((await resultsFor(base, registrar, student)).gpax, 1.33);
      assert.equal((await rowsFor(base, null, student)).rows.find((r) => r.courseCode === 'GR102').letter, 'F');
      const grad = await w.graduation.studentFor(registrar, ids.student, q());
      assert.equal(grad.courses.find((c) => c.courseCode === 'GR102').attempts[0].letter, 'F');
      const mine = await g.me(student);
      const views = { ...lockedView, me: { terms: mine.terms, overall: mine.overall }, scores: await g.myScores(student, q({ termId: '2567-2' })) };
      for (const [name, value] of Object.entries(views)) {
        const text = JSON.stringify(value, (k, val) => (k === 'scale' ? undefined : val));
        assert.ok(!/"letter":"F"|"points":0[,}]/.test(text), `${name} holds the letter`);
        assert.ok(!/1\.33/.test(text), `${name} holds a GPA with the locked grade`);
        assert.ok(!text.includes('"score":17') && !text.includes('"mid":77') && !text.includes('Strong method'), `${name} holds a locked score`);
      }
    });

    await check('evaluation lock exit 17: the system switched off unlocks every exit at once', async () => {
      w.off.add('evaluation');
      try {
        const row = (await g.me(student)).terms.flatMap((t) => t.rows).find((r) => r.courseCode === 'GR102');
        assert.deepEqual([row.letter, row.locked], ['F', false]);
        assert.equal((await g.myScores(student, q({ termId: '2567-2' }))).sections.length, 1);
        assert.equal((await w.standing.me(student)).items.find((i) => i.termId === '2567-2').status, 'normal');
      } finally {
        w.off.delete('evaluation');
      }
    });

    await check('evaluation lock exit 16: after the student evaluates every exit shows the grade again; a late evaluation unlocks too', async () => {
      for (const s of [locked, scores]) {
        await x.answer(student, s.id, { roundId: round.id, answers: Object.fromEntries(['preparation', 'clarity', 'materials', 'fairness', 'feedback', 'punctuality', 'respect', 'questions', 'class_time', 'overall'].map((k) => [k, 4])) });
      }
      const r = await db.getEvaluationRound(round.id);
      const closedAt = new Date(Date.now() - 60000).toISOString();
      await db.saveEvaluationRound({ ...r, closesAt: closedAt }, { expectedVersion: r.version });
      const late = await x.answer(student, incomplete.id, { roundId: round.id, answers: Object.fromEntries(['preparation', 'clarity', 'materials', 'fairness', 'feedback', 'punctuality', 'respect', 'questions', 'class_time', 'overall'].map((k) => [k, 2])) });
      assert.equal(late.counted, false);
      assert.deepEqual(await db.evaluationPending({ userId: ids.student, sectionIds: asked, now: now() }), []);
      const e = await exits();
      assert.equal(e.me.terms.flatMap((t) => t.rows).find((rr) => rr.courseCode === 'GR102').letter, 'F');
      assert.equal(e.scores.sections.length, 1);
      assert.equal(e.results.gpax, 1.33);
      assert.equal(e.graduation.courses.find((c) => c.courseCode === 'GR102').attempts[0].letter, 'F');
      assert.ok(lockedView.graduation.digest && e.graduation.digest && lockedView.graduation.digest !== e.graduation.digest, 'the apply digest follows the view the student saw');
      assert.equal(e.standing.items.find((i) => i.termId === '2567-2').status, 'normal');
      assert.equal(e.assignments.items.find((i) => i.id === assignment.id).submission.score, 17);
      assert.ok(!transcript.anyLocked(e.transcript));
      const regSvc = require('../../server/lib/approvals').attach(ctx).registration;
      const out = await RG.evaluate(regSvc, { student, termId: '2599-1', items: [{ itemId: 'i1', action: 'add', sectionId: '2599-1|GR190|01' }] });
      assert.ok(out.checks.some((c) => c.code === 'missing_prerequisite'), 'the failed attempt now counts as failed');
    });
  } finally {
    if (typeof w.cleanup === 'function') w.cleanup();
  }
}

async function evaluationLockScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const sections = (students / 50) * 8;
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
    await check(`evaluation lock scale (postgres): ${students} students × 8 sections — evaluationPending is one query per call`, async () => {
      await client.query('INSERT INTO scx_terms (id, year, code) VALUES ($1, 2999, $1)', [tag]);
      await client.query('INSERT INTO scx_courses (code) VALUES ($1)', [tag]);
      await client.query('INSERT INTO scx_users (id, student_id, email, name, password_hash) VALUES ($1, $1, $1 || \'@example.org\', $1, \'x\')', [`${tag}u0`]);
      await client.query(`INSERT INTO scx_sections (id, term_id, course_code, section, teacher_ids, unit_id) SELECT $1 || '|S' || n, $1, $1, n::text, '["t"]'::jsonb, 'ou_' || $1 FROM generate_series(0, 7) n`, [tag]);
      await client.query(`INSERT INTO scx_enrollments (section_id, user_id, term_id, status) SELECT $1 || '|S' || n, $1 || 'u0', $1, 'enrolled' FROM generate_series(0, 7) n`, [tag]);
      await client.query(`INSERT INTO scx_evaluation_rounds (id, term_id, unit_id, form, opens_on, closes_on, opens_at, closes_at, min_responses, status, created_by)
        VALUES ('evr_' || $1, $1, 'ou_' || $1, '{}'::jsonb, '2000-01-01', '2000-01-02', now() - interval '1 day', now() + interval '1 day', 5, 'published', 'fx')`, [tag]);
      await client.query(`INSERT INTO scx_evaluation_tallies (round_id, section_id, term_id, unit_id, course_code)
        SELECT 'evr_' || $1, $1 || '|S' || n, $1, 'ou_' || $1, $1 FROM generate_series(0, $2::int - 1) n`, [tag, sections]);
      await client.query(`INSERT INTO scx_evaluation_done (round_id, section_id, user_id, counted)
        SELECT 'evr_' || $1, $1 || '|S' || (k % $3::int), $1 || 'x' || k, TRUE FROM generate_series(1, $2::int * 8) k`, [tag, students, sections]);
      await client.query(`INSERT INTO scx_evaluation_done (round_id, section_id, user_id, counted) SELECT 'evr_' || $1, $1 || '|S' || n, $1 || 'u0', TRUE FROM generate_series(0, 2) n`, [tag]);
      await client.query('ANALYZE scx_evaluation_tallies; ANALYZE scx_evaluation_done; ANALYZE scx_evaluation_rounds');
      const ids = Array.from({ length: 8 }, (_, n) => `${tag}|S${n}`);
      const one = await counted(() => db.evaluationPending({ userId: `${tag}u0`, sectionIds: ids, now: new Date().toISOString() }));
      assert.equal(one.n, 1);
      assert.deepEqual(one.out.sort(), ids.slice(3).sort());
    });
  } finally {
    await client.query('DELETE FROM scx_evaluation_done WHERE round_id = $1', [`evr_${tag}`]).catch(() => {});
    await client.query('DELETE FROM scx_evaluation_tallies WHERE round_id = $1', [`evr_${tag}`]).catch(() => {});
    await client.query('DELETE FROM scx_evaluation_rounds WHERE id = $1', [`evr_${tag}`]).catch(() => {});
    await client.query('DELETE FROM scx_enrollments WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_sections WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id = $1', [`${tag}u0`]).catch(() => {});
    await client.query('DELETE FROM scx_courses WHERE code = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_terms WHERE id = $1', [tag]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { evaluationLockChecks, evaluationLockScaleChecks };
