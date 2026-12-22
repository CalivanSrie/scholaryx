'use strict';

const assert = require('node:assert/strict');

async function gradeMathFixChecks({ check, root }) {
  const S = require('../../server/lib/grades/scale');
  const M = await S.loadMath();
  const graded = (termId, courseCode, credits, points, earn = points > 0) => ({ termId, courseCode, credits, points, gpa: true, earn, register: true });
  const su = (termId, courseCode, credits, letter) => ({ termId, courseCode, credits, points: null, gpa: false, earn: letter === 'S', register: true });

  await check('grades math fix 3: imported terms the system does not list take their place by year and term code, so cumulative figures and repeat latest follow real time', async () => {
    const rows = [
      graded('2568-2', 'MA101', 3, 3),
      graded('2568-1', 'CS101', 3, 4),
      graded('2566-1', 'CS101', 3, 0),
      graded('2567-2', 'GE100', 2, 2),
    ];
    const per = M.cumulative(['2568-1', '2568-2'], rows, { repeat: 'latest' });
    assert.deepEqual(per.map((t) => t.termId), ['2566-1', '2567-2', '2568-1', '2568-2'], 'imported terms come first, in year and code order');
    assert.deepEqual(per[0].cumulative, { register: 3, earn: 0, ca: 3, gp: 0, gpa: 0 }, '2566-1: F 3 credits → 0 / 3');
    assert.deepEqual(per[1].cumulative, { register: 5, earn: 2, ca: 5, gp: 4, gpa: 0.8 }, '2567-2: F 3 + C 2 → 4 / 5 = 0.80');
    assert.deepEqual(per[2].cumulative, { register: 8, earn: 5, ca: 5, gp: 16, gpa: 3.2 }, '2568-1: A replaces F → (2×2 + 3×4) / 5 = 16 / 5 = 3.20');
    assert.deepEqual(per[3].cumulative, { register: 11, earn: 8, ca: 8, gp: 25, gpa: 3.12 }, '2568-2: + B 3 → 25 / 8 = 3.125 truncated to 3.12');
    assert.equal(per[0].rows[0].repeat, 'superseded', 'the older F is the superseded attempt');
    assert.equal(per[2].rows[0].repeat, 'counted', 'the later A counts');
    assert.deepEqual(per[0].term, { register: 3, earn: 0, ca: 3, gp: 0, gpa: 0 }, 'the term figure still shows the F of that term');

    const tail = M.cumulative(['2568-1', '~remaining'], [graded('~remaining', 'X1', 3, 4), graded('2569-1', 'X2', 3, 2), graded('2568-1', 'X3', 3, 3), graded('legacy', 'X4', 3, 1)], {});
    assert.deepEqual(tail.map((t) => t.termId), ['2568-1', '2569-1', '~remaining', 'legacy'], 'a later imported term sits before the what-if sentinel; an id that is not a term goes last');
    assert.deepEqual(tail[2].cumulative, { register: 9, earn: 9, ca: 9, gp: 27, gpa: 3 }, '(3 + 2 + 4) × 3 / 9 = 3.00');

    const same = M.cumulative(['2568-1', '2568-3'], [graded('2568-3', 'Y1', 3, 4), graded('2568-2', 'Y1', 3, 1)], { repeat: 'latest' });
    assert.deepEqual(same.map((t) => t.termId), ['2568-2', '2568-3'], 'an imported term of the same year sits by its code');
    assert.deepEqual(same[1].cumulative, { register: 6, earn: 3, ca: 3, gp: 12, gpa: 4 }, 'the 2568-3 A is the latest attempt → 4.00');
  });

  await check('grades math fix 10: under repeat best a passed S outranks a failed F, a graded pass outranks the S, and latest still takes the last attempt', async () => {
    const fs = [graded('2568-1', 'GE101', 3, 0), su('2568-2', 'GE101', 3, 'S')];
    const best = M.cumulative(['2568-1', '2568-2'], fs, { repeat: 'best' });
    assert.deepEqual(best[1].cumulative, { register: 6, earn: 3, ca: 0, gp: 0, gpa: null }, 'F then S: the S counts, the F leaves CA → C.Earn 3, CA 0, GPAX none');
    assert.deepEqual(best.map((t) => t.rows[0].repeat), ['superseded', 'counted']);
    const sf = M.cumulative(['2568-1', '2568-2'], [su('2568-1', 'GE101', 3, 'S'), graded('2568-2', 'GE101', 3, 0)], { repeat: 'best' });
    assert.deepEqual(sf[1].cumulative, { register: 6, earn: 3, ca: 0, gp: 0, gpa: null }, 'S then F: the S is still the best attempt');
    const fsd = M.cumulative(['2568-1', '2568-2', '2569-1'], [...fs, graded('2569-1', 'GE101', 3, 1)], { repeat: 'best' });
    assert.deepEqual(fsd[2].cumulative, { register: 9, earn: 3, ca: 3, gp: 3, gpa: 1 }, 'F, S, D: the D (1.00) is the best → 3 × 1 / 3 = 1.00');
    const ss = M.markRepeats([{ ...su('t', 'Z', 3, 'S'), order: 0 }, { ...su('t', 'Z', 3, 'S'), order: 1 }], 'best');
    assert.deepEqual(ss.map((r) => r.repeat), ['superseded', 'counted'], 'two S: the tie goes to the latest');
    const latest = M.cumulative(['2568-1', '2568-2'], fs, { repeat: 'latest' });
    assert.deepEqual(latest[1].cumulative, { register: 6, earn: 3, ca: 0, gp: 0, gpa: null });
    const dbest = M.cumulative(['2568-1', '2568-2'], [graded('2568-1', 'H1', 3, 1), graded('2568-2', 'H1', 3, 0)], { repeat: 'best' });
    assert.deepEqual(dbest[1].cumulative, { register: 6, earn: 3, ca: 3, gp: 3, gpa: 1 }, 'graded attempts still rank by points: D over F');
  });

  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, ids, user } = w;
  const now = new Date().toISOString();
  const stored = (id, who, termId, sectionId, courseCode, letter, points, flags = {}) => ({
    id, userId: ids[who] || who, termId, sectionId, courseCode, courseName: { en: courseCode, th: courseCode }, credits: 3, creditPattern: '', unitId: w.units.dept.id,
    letter, points, gpa: points !== null, earn: points !== null && points > 0, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: now, publishedBy: 'check', caseId: null, ...flags,
  });
  const conflict = (field) => (err) => err.code === 'SCX_CONFLICT' && err.field === field;
  const refused = async (p, code) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    assert.equal(err.code, code, `${err.code} ${err.message}`);
  };

  try {
    await check('grades math fix 3: a student\'s grade rows put an imported older term first, so the retaken course counts once', async () => {
      await db.createGrades([
        stored('gr_mf3_0001', 'student3', '2565-1', null, 'GR101', 'F', 0),
        stored('gr_mf3_0002', 'student3', '2567-1', null, 'GR101', 'A', 4),
      ]);
      const out = await require('../../server/lib/grades/summary').rowsFor(w.ctx, null, await user('student3'));
      const mine = out.rows.filter((r) => r.gradeId.startsWith('gr_mf3_'));
      assert.deepEqual(mine.map((r) => [r.termId, r.letter, r.repeat]), [['2565-1', 'F', 'superseded'], ['2567-1', 'A', 'counted']]);
      assert.deepEqual(out.per[out.per.length - 1].cumulative, { register: 6, earn: 3, ca: 3, gp: 12, gpa: 4 }, 'A replaces F → 12 / 3 = 4.00');
    });

    await check('grades math fix 16: the distribution mean uses each grade\'s stored points, not today\'s scale', async () => {
      const s = await w.section('GR110', { termId: '2567-3', students: [] });
      await db.createGrades([
        stored('gr_mf16_0001', 'student', '2567-3', s.id, 'GR110', 'B+', 3.2),
        stored('gr_mf16_0002', 'taHead', '2567-3', s.id, 'GR110', 'A-', 3.7),
        stored('gr_mf16_0003', 'student3', '2567-3', s.id, 'GR110', 'C', 2),
        stored('gr_mf16_0004', 'teacher', '2567-3', s.id, 'GR110', 'S', null, { gpa: false, earn: true }),
      ]);
      const dist = await g.distribution(await user('registrar'), new URLSearchParams('termId=2567-3'));
      const one = dist.sections.find((x) => x.sectionId === s.id);
      assert.deepEqual(one.counts, { 'B+': 1, 'A-': 1, C: 1, S: 1 });
      assert.equal(one.total, 4);
      assert.equal(one.mean, 2.96, '(3.20 + 3.70 + 2.00) / 3 = 8.90 / 3 = 2.966… truncated; S has no points');
      assert.equal(dist.overall.mean, 2.96);
    });

    await check('grades math fix 17: the study plan treats a course as passed only from a counted attempt whose stored grade earns credit', async () => {
      await db.createGrades([
        stored('gr_mf17_0001', 'student2', '2567-1', null, 'GR112', 'D', 1),
        stored('gr_mf17_0002', 'student2', '2567-2', null, 'GR112', 'F', 0),
        stored('gr_mf17_0003', 'student2', '2567-1', null, 'GR113', 'A-', 3.7),
      ]);
      const restore = { getStudentRecord: db.getStudentRecord, getCurriculum: db.getCurriculum };
      db.getStudentRecord = async (id) => (id === ids.student2 ? { open: { curriculumId: 'cur_mf17' } } : null);
      db.getCurriculum = async (id) => (id === 'cur_mf17' ? { id, totalCredits: 9, courses: [{ courseCode: 'GR111', required: true }, { courseCode: 'GR112', required: true }, { courseCode: 'GR113', required: true }] } : null);
      try {
        const plan = await g.myPlan(await user('student2'));
        assert.deepEqual(plan.remaining.map((c) => c.courseCode).sort(), ['GR111', 'GR112'], 'GR112: the later F supersedes the D; GR113: the stored A- earns although today\'s scale has no A-');
      } finally {
        Object.assign(db, restore);
      }
    });

    await check('grades math fix 19: json updateGrades refuses a second current grade and checks a repeated id against its own earlier patch, all or none', async () => {
      await db.createGrades([
        stored('gr_mf19_0001', 'student', '2567-1', null, 'GR105', 'B', 3, { status: 'void' }),
        stored('gr_mf19_0002', 'student', '2567-1', null, 'GR105', 'A', 4),
        stored('gr_mf19_0003', 'student', '2567-1', null, 'GR106', 'C', 2),
      ]);
      await assert.rejects(db.updateGrades([{ id: 'gr_mf19_0003', patch: { letter: 'B' }, expectedVersion: 1 }, { id: 'gr_mf19_0001', patch: { status: 'current' }, expectedVersion: 1 }]), conflict('duplicate'));
      assert.deepEqual([(await db.getGrade('gr_mf19_0001')).status, (await db.getGrade('gr_mf19_0003')).letter, (await db.getGrade('gr_mf19_0003')).version], ['void', 'C', 1], 'nothing changed');
      await assert.rejects(db.updateGrades([{ id: 'gr_mf19_0003', patch: { letter: 'B' }, expectedVersion: 1 }, { id: 'gr_mf19_0003', patch: { letter: 'D' }, expectedVersion: 1 }]), conflict('version'));
      assert.deepEqual([(await db.getGrade('gr_mf19_0003')).letter, (await db.getGrade('gr_mf19_0003')).version], ['C', 1], 'nothing changed');
      const two = await db.updateGrades([{ id: 'gr_mf19_0003', patch: { letter: 'B' }, expectedVersion: 1 }, { id: 'gr_mf19_0003', patch: { letter: 'D' }, expectedVersion: 2 }]);
      assert.deepEqual(two.map((x) => [x.letter, x.version]), [['B', 2], ['D', 3]], 'a chained second patch of the same id applies like postgres');
      const swap = await db.updateGrades([{ id: 'gr_mf19_0002', patch: { status: 'void' }, expectedVersion: 1 }, { id: 'gr_mf19_0001', patch: { status: 'current' }, expectedVersion: 1 }]);
      assert.deepEqual(swap.map((x) => x.status), ['void', 'current'], 'voiding first then restoring is allowed');
    });

    await check('grades math fix 21: a never-saved section whose students are all withdrawn or audit can be submitted', async () => {
      const s = await w.section('GR109', { termId: '2567-3', students: [] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'withdrawn', source: 'staff', by: 'check' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student2, status: 'audit', source: 'staff', by: 'check' });
      const t = await user('teacher');
      const v = await g.view(t, s.id);
      assert.equal(v.sheet.version, 0);
      const out = await g.submit(t, s.id, { version: 0, digest: v.currentDigest }, { prove: async () => {} });
      assert.ok(out);
      assert.equal((await db.getGradeSheet(s.id)).status, 'submitted');
      const empty = await w.section('GR108', { termId: '2567-3', students: [] });
      const ve = await g.view(t, empty.id);
      await refused(g.submit(t, empty.id, { version: 0, digest: ve.currentDigest }, { prove: async () => {} }), 'incomplete');
      const open = await w.section('GR107', { termId: '2567-3', students: ['student'] });
      const vo = await g.view(t, open.id);
      await refused(g.submit(t, open.id, { version: 0, digest: vo.currentDigest }, { prove: async () => {} }), 'incomplete');
      await refused(g.submit(t, open.id, { version: 3, digest: vo.currentDigest }, { prove: async () => {} }), 'sheet_changed');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { gradeMathFixChecks };
