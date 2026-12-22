'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { assignmentsWorld } = require('./assignments');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function assignmentGradeChecks({ check, root }) {
  const R = require('../../server/lib/assignments/rules');
  const w = await assignmentsWorld(root);
  const { x, db, ids, user, refused, section, audits, clock, flows, iso } = w;
  const g = flows.grades;
  try {
    const s = await section('AS201', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
    const t = await user('teacher');
    const base = (extra) => ({ title: 'Work', instructions: '', dueAt: iso(2 * HOUR), lateUntil: null, latePenaltyPercent: 0, maxScore: 10, maxFiles: 0, allowText: true, ...extra });
    let A;
    let B;

    await check('assignments to grades: the sum per part uses late penalties, missing work counts 0, half-up to two decimals and never above the part maximum', async () => {
      const comps = [{ id: 'hw', max: 25 }, { id: 'q', max: 10 }];
      const as = [
        { id: 'a', gradeComponentId: 'hw', maxScore: 3, status: 'closed', dueAt: iso(-DAY), latePenaltyPercent: 50 },
        { id: 'b', gradeComponentId: 'hw', maxScore: 3, status: 'published', dueAt: iso(-DAY) },
        { id: 'c', gradeComponentId: 'q', maxScore: 0, status: 'published', dueAt: iso(-DAY) },
        { id: 'd', gradeComponentId: 'hw', maxScore: 9, status: 'draft', dueAt: iso(DAY) },
      ];
      const subs = [
        { assignmentId: 'a', userId: 'u1', status: 'scored', score: 2, late: false },
        { assignmentId: 'b', userId: 'u1', status: 'scored', score: 2, late: false },
        { assignmentId: 'a', userId: 'u2', status: 'scored', score: 3, late: true },
      ];
      const out = R.gradeValues({ assignments: as, submissions: subs, userIds: ['u1', 'u2'], components: comps, now: Date.now() });
      assert.deepEqual([out.open, out.unscored], [0, 0]);
      assert.deepEqual(out.values.get('u1'), { hw: 16.67 });
      assert.deepEqual(out.values.get('u2'), { hw: 6.25 });
      assert.equal(R.halfUp(1.005), 1.01);
      const open = R.gradeValues({ assignments: [{ ...as[1], dueAt: iso(HOUR) }], submissions: [], userIds: ['u1'], components: comps, now: Date.now() });
      assert.equal(open.open, 1);
      const unscored = R.gradeValues({ assignments: as, submissions: [...subs, { assignmentId: 'b', userId: 'u2', status: 'submitted', score: null }], userIds: ['u1', 'u2'], components: comps, now: Date.now() });
      assert.equal(unscored.unscored, 1);
    });

    await check('assignments to grades: the part picker shows the grade sheet parts; an unknown part is refused', async () => {
      const v0 = await g.view(t, s.id);
      await g.update(t, s.id, { version: v0.sheet.version, components: [{ id: 'hw', name: { en: 'Homework', th: 'การบ้าน' }, weight: 40, max: 40 }, { id: 'fin', name: { en: 'Final', th: 'ปลายภาค' }, weight: 60, max: 100 }] });
      const view = await x.sectionView(t, s.id, q());
      assert.deepEqual(view.components.map((c) => c.id), ['hw', 'fin']);
      assert.equal(view.canSendToGrades, true);
      assert.equal((await refused(x.create(t, s.id, base({ gradeComponentId: 'zzz' })), 'invalid_fields')).fields.gradeComponentId, 'invalid');
      A = (await x.create(t, s.id, base({ title: 'A', gradeComponentId: 'hw', lateUntil: iso(DAY), latePenaltyPercent: 50 }))).assignment;
      B = (await x.create(t, s.id, base({ title: 'B', gradeComponentId: 'hw', maxScore: 30 }))).assignment;
      const C = (await x.create(t, s.id, base({ title: 'C', maxScore: 5 }))).assignment;
      await x.create(t, s.id, base({ title: 'D draft', gradeComponentId: 'hw', maxScore: 50 }));
      for (const a of [A, B, C]) await x.publish(t, a.id, { version: a.version });
      for (const k of ['student', 'student2', 'student3']) await x.submitWork(await user(k), B.id, { version: 0, text: `B by ${k}` });
      await x.submitWork(await user('student'), A.id, { version: 0, text: 'A on time' });
      clock.add(3 * HOUR);
      const late = (await x.submitWork(await user('student2'), A.id, { version: 0, text: 'A late' })).submission;
      assert.equal(late.late, true);
    });

    await check('assignments to grades: refused while a linked assignment is open or handed-in work is unscored, with counts, and nothing is written', async () => {
      const sheet = (await x.sectionView(t, s.id, q())).sheet;
      const open = await refused(x.sendToGrades(t, s.id, { sheetVersion: sheet.version }), 'still_open', 409);
      assert.deepEqual(open.extra, { count: 1 });
      clock.add(2 * DAY);
      const unscored = await refused(x.sendToGrades(t, s.id, { sheetVersion: sheet.version }), 'unscored', 409);
      assert.deepEqual(unscored.extra, { count: 5 });
      const preview = await x.gradePreview(t, s.id);
      assert.deepEqual([preview.open, preview.unscored, preview.students], [0, 5, 3]);
      assert.deepEqual(preview.components.map((c) => [c.id, c.assignments, c.maxScore]), [['hw', 2, 40]]);
      assert.equal((await db.listGradeAudit({ sectionId: s.id, limit: 100 })).filter((r) => r.what === 'score').length, 0);
    });

    await check('assignments to grades: writes through the grade service as the teacher (GradeAudit rows by the teacher), never publishes, and stale or closed sheets are refused', async () => {
      const subsA = await x.submissionsView(t, A.id, q());
      const subsB = await x.submissionsView(t, B.id, q());
      const v = (list, k) => list.items.find((r) => r.userId === ids[k]).version;
      await x.saveScores(t, A.id, { items: [{ userId: ids.student, version: v(subsA, 'student'), score: 8 }, { userId: ids.student2, version: v(subsA, 'student2'), score: 10 }] });
      await x.saveScores(t, B.id, { items: [{ userId: ids.student, version: v(subsB, 'student'), score: 30 }, { userId: ids.student2, version: v(subsB, 'student2'), score: 15 },
        { userId: ids.student3, version: v(subsB, 'student3'), score: 30 }] });
      const sheet = (await x.sectionView(t, s.id, q())).sheet;
      await refused(x.sendToGrades(t, s.id, { sheetVersion: sheet.version + 1 }), 'sheet_changed', 409);
      const out = await x.sendToGrades(t, s.id, { sheetVersion: sheet.version });
      assert.deepEqual(out, { written: 3, failed: [] });
      const rows = new Map((await g.currentRows(await db.getSection(s.id))).map((r) => [r.userId, r.scores]));
      assert.deepEqual([rows.get(ids.student), rows.get(ids.student2), rows.get(ids.student3)], [{ hw: 38 }, { hw: 20 }, { hw: 30 }]);
      const auditRows = (await db.listGradeAudit({ sectionId: s.id, limit: 100 })).filter((r) => r.what === 'score');
      assert.equal(auditRows.length, 3);
      assert.ok(auditRows.every((r) => r.by === ids.teacher));
      assert.equal((await db.getGradeSheet(s.id)).status, 'open');
      assert.equal((await db.listGrades({ sectionId: s.id, limit: 10 })).length, 0);
      const sent = await db.listSubmissionEvents({ what: 'sent_to_grades', limit: 10 });
      assert.deepEqual(sent.map((e) => e.assignmentId).sort(), [A.id, B.id].sort());
      const audit = audits.filter((e) => e.action === 'assignment_scores_to_grades').pop();
      assert.equal(audit.name, `${s.id} 3`);
      assert.deepEqual(await x.sendToGrades(t, s.id, { sheetVersion: sheet.version }), { written: 3, failed: [] });
      const cur = await db.getGradeSheet(s.id);
      await db.saveGradeSheet({ ...cur, status: 'submitted' }, { expectedVersion: cur.version });
      const locked = await db.getGradeSheet(s.id);
      await refused(x.sendToGrades(t, s.id, { sheetVersion: locked.version }), 'sheet_locked', 409);
      await db.saveGradeSheet({ ...locked, status: 'open' }, { expectedVersion: locked.version });
    });

    await check('assignments to grades: a teacher without grades.enter gets the grade service refusal; with grades off the send and the part picker are gone', async () => {
      const role = (await db.listRoles()).find((r) => r.id === 'teacher');
      await db.updateRole('teacher', { permissions: role.permissions.filter((p) => p !== 'grades.enter') });
      await w.access.reload(db);
      try {
        let step6 = null;
        try {
          await g.update(t, s.id, { version: (await db.getGradeSheet(s.id)).version });
        } catch (err) {
          step6 = err;
        }
        assert.ok(step6 && step6.status >= 403);
        await refused(x.sendToGrades(t, s.id, { sheetVersion: (await db.getGradeSheet(s.id)).version }), step6.code, step6.status);
        assert.equal((await x.sectionView(t, s.id, q())).canSendToGrades, false);
      } finally {
        await db.updateRole('teacher', { permissions: [...role.permissions] });
        await w.access.reload(db);
      }
      w.off.add('grades');
      try {
        await refused(x.gradePreview(t, s.id), 'not_found', 404);
        await refused(x.sendToGrades(t, s.id, { sheetVersion: 1 }), 'not_found', 404);
        const view = await x.sectionView(t, s.id, q());
        assert.deepEqual([view.components, view.sheet, view.canSendToGrades], [null, null, false]);
        const a = view.items.find((i) => i.id === A.id);
        assert.equal(a.gradeComponentId, 'hw', 'the link stays while grades are off');
      } finally {
        w.off.delete('grades');
      }
      clock.reset();
    });
  } finally {
    w.cleanup();
  }
}

async function assignmentScaleChecks({ check, root }) {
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
  const blocks = students / 50;
  const sections = blocks * 8;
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
    await check(`assignments scale (postgres): ${students} students × 8 sections × 5 assignments — submissionCounts and a section list are one query each`, async () => {
      await client.query(`INSERT INTO scx_assignments (id, section_id, term_id, unit_id, title, due_at, max_score, max_files, allow_text, status, version)
        SELECT 'asg_' || $1 || '_' || sec || '_' || n, $1 || '|S' || sec, $1, 'ou_' || $1, 'A' || n, now() - interval '1 day', 10, 1, true, 'closed', 1
        FROM generate_series(0, $2::int - 1) sec, generate_series(1, 5) n`, [tag, sections]);
      await client.query(`INSERT INTO scx_submissions (assignment_id, user_id, section_id, attempt, submitted_at, late, status, score, version)
        SELECT 'asg_' || $1 || '_' || sec || '_' || n, $1 || 'u' || ((sec % $3::int) * 50 + k), $1 || '|S' || sec, 1, now() - interval '2 days', (k % 7 = 0),
          CASE WHEN k % 3 = 0 THEN 'submitted' ELSE 'scored' END, CASE WHEN k % 3 = 0 THEN NULL ELSE 7 END, 1
        FROM generate_series(0, $2::int - 1) sec, generate_series(1, 5) n, generate_series(0, 49) k`, [tag, sections, blocks]);
      await client.query('ANALYZE scx_assignments; ANALYZE scx_submissions');
      const idsAsked = Array.from({ length: 8 }, (_, j) => Array.from({ length: 5 }, (_2, n) => `asg_${tag}_${j * blocks}_${n + 1}`)).flat();
      const c = await counted(() => db.submissionCounts(idsAsked));
      assert.equal(c.n, 1);
      assert.equal(c.out.length, 40);
      assert.ok(c.out.every((r) => r.submitted === 50 && r.scored === 33 && r.late === 8));
      const list = await counted(() => db.listAssignments({ sectionId: `${tag}|S0`, limit: 50, offset: 0 }));
      assert.deepEqual([list.n, list.out.length], [1, 5]);
      const mine = await counted(() => db.listSubmissions({ userId: `${tag}u0`, limit: 200 }));
      assert.equal(mine.n, 1);
      assert.equal(mine.out.length, 40);
    });
  } finally {
    await client.query('DELETE FROM scx_submissions WHERE section_id LIKE $1', [`${tag}|%`]).catch(() => {});
    await client.query('DELETE FROM scx_assignments WHERE term_id = $1', [tag]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { assignmentGradeChecks, assignmentScaleChecks };
