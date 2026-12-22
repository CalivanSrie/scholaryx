'use strict';

const assert = require('node:assert/strict');

async function standingChecks({ check, root }) {
  const SR = require('../../server/lib/standing/rules');

  await check('standing rules: first terms are not assessed; GPAX below the limits gives retire, low probation or probation; consecutive low probation and probation retire; past the maximum years retires; a summer term folds into the next regular term', async () => {
    const terms = [
      { id: 'T1', kind: 'regular' }, { id: 'T2', kind: 'regular' }, { id: 'S2', kind: 'summer' }, { id: 'T3', kind: 'regular' }, { id: 'T4', kind: 'regular' }, { id: 'T5', kind: 'regular' }, { id: 'T6', kind: 'regular' },
    ];
    const per = (gpas) => Object.entries(gpas).map(([termId, gpa]) => ({ termId, cumulative: { gpa, ca: 9 } }));
    const run = (gpas, extra = {}) => SR.assess({ terms, per: per(gpas), settings: { ...SR.DEFAULTS, ...extra.settings }, maxYears: extra.maxYears || null, yearOf: extra.yearOf || (() => 1) });
    const a = run({ T1: 1.2, T2: 1.4 });
    assert.equal(a.get('T1').status, 'not_assessed');
    assert.deepEqual(a.get('T1').reasonCodes, ['first_terms']);
    assert.equal(a.get('T2').status, 'retire');
    assert.ok(a.get('T2').reasonCodes.includes('retire_below'));
    const b = run({ T1: 2, T2: 1.6, T3: 1.7 });
    assert.equal(b.get('T2').status, 'low_probation');
    assert.equal(b.get('T3').status, 'retire');
    assert.ok(b.get('T3').reasonCodes.includes('consecutive_low_probation'));
    const c = run({ T1: 2, T2: 1.9, T3: 1.7, T4: 1.95, T5: 1.9 });
    assert.deepEqual(['T2', 'T3', 'T4'].map((t) => c.get(t).status), ['probation', 'low_probation', 'probation']);
    assert.equal(c.get('T5').status, 'retire');
    assert.ok(c.get('T5').reasonCodes.includes('consecutive_probation'));
    const d = run({ T1: 2, T2: 1.9, T3: 2.5, T4: 1.9 });
    assert.equal(d.get('T4').status, 'probation', 'a normal term resets the count');
    const e = run({ T1: 3, T2: 3 }, { maxYears: 1, yearOf: (t) => (t.id === 'T2' ? 2 : 1) });
    assert.equal(e.get('T2').status, 'retire');
    assert.deepEqual(e.get('T2').reasonCodes, ['max_years']);
    const f = run({ T1: 3, T2: 3, S2: 1.2, T3: 1.2 });
    assert.equal(f.has('S2'), false, 'the summer term is not assessed on its own');
    assert.equal(f.get('T3').status, 'retire');
    assert.equal(run({ T1: 3, T2: 3, S2: 1.2 }, { settings: { countSummer: true } }).get('S2').status, 'retire');
  });

  await check('standing settings: thresholds in order, counts 1–12, honours second ≤ first, unknown keys refused', async () => {
    const bad = (body) => {
      try {
        SR.readSettings(body, { maxPoints: 4 });
        return null;
      } catch (err) {
        return err.fields;
      }
    };
    assert.equal(bad({}), null);
    assert.ok(bad({ retireBelow: 2.1 }).probationBelow);
    assert.ok(bad({ retireAfterProbation: 13 }).retireAfterProbation);
    assert.ok(bad({ fromRegularTerm: 5 }).fromRegularTerm);
    assert.ok(bad({ honours: { second: 3.7 } })['honours.second']);
    assert.ok(bad({ nope: true }).nope);
    assert.ok(bad({ probationBelow: 2.005 }).probationBelow);
  });

  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, standing: s, engine } = w;
  const L = require('../../server/lib/grades/lock');
  const query = (o = {}) => new URLSearchParams(o);

  try {
    await db.createGrades([w.grade('student', '2567-1', 'GR101', 'C'), w.grade('student', '2567-2', 'GR102', 'F'), w.grade('student2', '2567-1', 'GR101', 'A'), w.grade('student2', '2567-2', 'GR102', 'A'), w.grade('student3', '2567-2', 'GR101', 'B')]);
    let batch;

    await check('standing: the term run makes draft rows from every student with grades in the term; staff in the unit see them and each look is a grade view', async () => {
      const out = await s.computeTerm('2567-2');
      assert.equal(out.computed, 3);
      const row = await db.getStanding(ids.student, '2567-2');
      assert.equal(row.status, 'retire');
      assert.equal(row.gpax, 1);
      assert.equal(row.published, false);
      assert.equal((await db.getStanding(ids.student2, '2567-2')).status, 'normal');
      assert.equal((await db.getStanding(ids.student3, '2567-2')).status, 'not_assessed');
      const office = await s.office(await user('registrar'), query({ termId: '2567-2' }));
      assert.deepEqual(office.items.map((r) => r.userId).sort(), [ids.student, ids.student2].sort(), 'only students of the unit');
      assert.equal((await db.listGradeViews({ studentId: ids.student, limit: 5 }))[0].what, 'standing');
      await assert.rejects(s.office(await user('student'), query({ termId: '2567-2' })), (e) => e.code === 'forbidden');
      await assert.rejects(s.office(await user('admin'), query({ termId: '2567-2' })), (e) => e.code === 'forbidden');
      assert.deepEqual((await s.me(await user('student'))).items, [], 'nothing before publication');
    });

    await check('standing approval: the batch goes registrar then dean with proof; the creator never decides it; a grade change after sending marks it stale and closes the case', async () => {
      const reg = await user('registrar');
      batch = (await s.submit(reg, { termId: '2567-2', unitId: w.units.fac.id }, { prove: w.prove })).batch;
      assert.equal(batch.status, 'pending');
      const c = await db.getCase(batch.caseId);
      assert.deepEqual(c.steps.map((x) => x.stepId), ['registrar', 'dean']);
      assert.deepEqual(Object.keys(c.payload).sort(), ['batchId', 'count', 'digest', 'termId']);
      const def = require('../../server/lib/workflow/types').REGISTRY.get('standing.term');
      assert.equal(await def.eligible(c, reg, { db, step: { stepId: 'registrar' } }), false);
      assert.equal(await def.eligible(c, await user('registrar2'), { db, step: { stepId: 'registrar' } }), true);
      assert.equal(await def.eligible(c, await user('registrarOut'), { db, step: { stepId: 'registrar' } }), false);
      await assert.rejects(s.submit(await user('registrar2'), { termId: '2567-2', unitId: w.units.fac.id }, { prove: w.prove }), (e) => e.code === 'nothing_to_submit');
      await db.createGrades([w.grade('student', '2567-2', 'GR103', 'B')]);
      const again = await s.computeTerm('2567-2');
      assert.ok(again.changed >= 1);
      assert.equal((await db.getStandingBatch(batch.id)).status, 'stale');
      assert.equal((await db.getCase(batch.caseId)).status, 'cancelled');
      assert.equal((await db.getStanding(ids.student, '2567-2')).status, 'low_probation');
    });

    await check('standing approval: after approval the rows are published, the student sees them, a term with a locked row shows pending, and a retired student is listed for a record status change', async () => {
      await db.createGrades([w.grade('student', '2567-2', 'GR104', 'F')]);
      await s.computeTerm('2567-2');
      batch = (await s.submit(await user('registrar'), { termId: '2567-2', unitId: w.units.fac.id }, { prove: w.prove })).batch;
      const c = await db.getCase(batch.caseId);
      await assert.rejects(engine.decide(batch.caseId, await user('registrar2'), { action: 'reject', version: c.version, note: 'x' }, { prove: w.prove }));
      await w.decide('registrar2', batch.caseId);
      await w.decide('dean', batch.caseId);
      assert.equal((await db.getStandingBatch(batch.id)).status, 'published');
      const row = await db.getStanding(ids.student, '2567-2');
      assert.equal(row.published, true);
      const mine = await s.me(await user('student'));
      assert.deepEqual(mine.items.map((x) => x.status), [row.status]);
      assert.equal(await s.retired(ids.student), row.status === 'retire');
      const section = await w.section('GR110', { termId: '2567-2', students: ['student'] });
      await db.createGrades([{ ...w.grade('student', '2567-2', 'GR110', 'B'), sectionId: section.id }]);
      L.useLock({ key: 't3.standing', locked: async ({ sectionIds }) => new Set(sectionIds) });
      try {
        assert.equal((await s.me(await user('student'))).items[0].status, 'pending');
        assert.equal((await s.latestFor(await user('registrar'), await user('student'))).status, row.status, 'staff never see the lock');
      } finally {
        L.dropLock('t3.standing');
      }
      const before = row.version;
      await s.computeTerm('2567-2');
      assert.equal((await db.getStanding(ids.student, '2567-2')).version, before, 'a published row is never recomputed');
      assert.equal(row.status, 'retire');
      const follow = await s.recordStatus(await user('registrar'), query());
      assert.ok(follow.items.some((x) => x.userId === ids.student && x.want === 'dismissed'));
      assert.ok(w.mails.some((m) => m.kind === 'letter' && m.to === ids.student && !/retire|probation|1\.\d\d/i.test(m.text.replace(/academic standing/gi, '').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '').replace(/[A-Za-z0-9_-]{12,}/g, ''))), 'the mail names no status');
    });

    await check('standing: a retired published standing is reported for the registration block; settings need the root unit and proof', async () => {
      await db.saveStandingRows([{ userId: ids.student2, termId: '2567-1', unitId: w.units.dept.id, status: 'retire', gpax: 1.2, ca: 3, reasonCodes: ['retire_below'], batchId: null }]);
      const b = { id: 'sb_check_retired_01', termId: '2567-1', unitId: w.units.dept.id, counts: { retire: 1 }, digest: '', status: 'published', caseId: null, createdBy: 'check' };
      await db.createStandingBatch(b);
      await db.setStandingBatch({ termId: '2567-1', userIds: [ids.student2], batchId: b.id });
      await db.publishStanding(b.id);
      assert.equal(await s.retired(ids.student2), false, 'only the latest published term counts');
      assert.equal(await s.retired(ids.student), (await db.getStanding(ids.student, '2567-2')).status === 'retire');
      const reg = await user('registrar');
      const admin = await user('admin');
      assert.throws(() => s.settingsView(reg), (e) => e.code === 'forbidden', 'the faculty registrar is not at the root unit');
      assert.throws(() => s.settingsView(admin), (e) => e.code === 'forbidden');
    });

    await check('standing: switched off the service is gone and the job skips; data stays', async () => {
      w.off.add('academicStanding');
      try {
        assert.equal(s.on(), false);
        assert.deepEqual(await s.computeDue(), { skipped: 'off' });
      } finally {
        w.off.delete('academicStanding');
      }
      assert.equal((await db.getStandingBatch(batch.id)).status, 'published');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { standingChecks };
