'use strict';

const assert = require('node:assert/strict');

async function competencyChecks({ check, root }) {
  const T = require('../../server/lib/competency/types');

  await check('competency pass modes: total, each part and both; a missing part never passes a part rule', async () => {
    const parts = [{ key: 'a', max: 100 }, { key: 'b', max: 100 }];
    const type = (pass) => ({ parts, pass });
    assert.equal(T.passedOf(type({ mode: 'total', total: 120 }), { a: 70, b: 50 }), true);
    assert.equal(T.passedOf(type({ mode: 'total', total: 120 }), { a: 70, b: 49 }), false);
    assert.equal(T.passedOf(type({ mode: 'each', each: { a: 50, b: 50 } }), { a: 90, b: 49 }), false);
    assert.equal(T.passedOf(type({ mode: 'each', each: { a: 50, b: 50 } }), { a: 50, b: 50 }), true);
    assert.equal(T.passedOf(type({ mode: 'each', each: { a: 50 } }), { a: null, b: 90 }), false);
    assert.equal(T.passedOf(type({ mode: 'both', total: 150, each: { a: 50 } }), { a: 100, b: 49 }), false);
    assert.equal(T.passedOf(type({ mode: 'both', total: 150, each: { a: 50 } }), { a: 60, b: 90 }), true);
    assert.throws(() => T.readType({ key: 'x_1', name: { en: 'X' }, parts: [], pass: { mode: 'total', total: 1 } }), (e) => Boolean(e.fields && e.fields.parts));
    assert.throws(() => T.readType({ key: 'x_1', name: { en: 'X' }, parts: [{ key: 'p', name: { en: 'P' }, max: 10 }], pass: { mode: 'total', total: 11 } }), (e) => Boolean(e.fields && e.fields['pass.total']));
    assert.throws(() => T.readType({ key: 'Bad', name: { en: 'X' }, parts: [{ key: 'p', name: { en: 'P' }, max: 10 }], pass: { mode: 'total', total: 5 } }), (e) => Boolean(e.fields && e.fields.key));
  });

  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, competency: c } = w;
  const query = (o = {}) => new URLSearchParams(o);
  const studentNo = async (key) => (await user(key)).studentId;

  try {
    await check('competency: the three test types are added once at first start and never again', async () => {
      assert.equal(await c.seed(), 3);
      assert.equal(await c.seed(), 0);
      const types = await db.listCompetencyTypes();
      assert.deepEqual(types.map((t) => t.key), ['english_entry', 'english_exit', 'it_exit']);
      assert.ok(types.every((t) => t.parts.length === 3 && t.pass.mode === 'total' && t.pass.total === 150 && t.certificate));
    });

    let batch;
    await check('competency: results are entered in a batch of the unit; a student outside the unit is refused; results stay invisible to the student until approval', async () => {
      const reg = await user('registrar');
      batch = (await c.createBatch(reg, { typeKey: 'english_exit', unitId: w.units.fac.id })).batch;
      await assert.rejects(c.saveResults(reg, batch.id, { version: batch.version, items: [{ studentId: await studentNo('student3'), takenOn: '2026-01-10', parts: { part1: 50 } }] }), (e) => Boolean(e.fields && e.fields['items.0.studentId'] === 'out_of_scope'));
      await assert.rejects(c.saveResults(reg, batch.id, { version: batch.version, items: [{ studentId: await studentNo('student'), takenOn: '2026-01-10', parts: { part1: 101 } }] }), (e) => Boolean(e.fields && e.fields['items.0.parts.part1']));
      const out = await c.saveResults(reg, batch.id, { version: batch.version, items: [
        { studentId: await studentNo('student'), takenOn: '2026-01-10', parts: { part1: 60, part2: 50, part3: 45 } },
        { studentId: await studentNo('student2'), takenOn: '2026-01-10', parts: { part1: 40, part2: 40, part3: 40 } },
      ] });
      batch = out.batch;
      assert.equal(batch.items.length, 2);
      assert.equal(batch.items.find((x) => x.userId === ids.student).total, 155);
      assert.deepEqual((await c.me(await user('student'))).tests, []);
      await assert.rejects(c.saveResults(reg, batch.id, { version: 1, items: [{ studentId: await studentNo('student'), takenOn: '2026-01-10', parts: { part1: 1 } }] }), (e) => e.code === 'batch_changed');
      await assert.rejects(c.createBatch(await user('admin'), { typeKey: 'english_exit', unitId: w.units.fac.id }), (e) => e.code === 'forbidden');
    });

    await check('competency approval: proof is asked; the editor is never eligible, another holder is; the guard refuses when the batch changed; approval makes results current with pass decided from the type in the batch', async () => {
      const reg = await user('registrar');
      const before = w.proofs.n;
      await assert.rejects(c.submit(reg, batch.id, { version: batch.version, digest: '0'.repeat(64) }, { prove: w.prove }), (e) => e.code === 'results_changed');
      const sent = await c.submit(reg, batch.id, { version: batch.version, digest: batch.currentDigest }, { prove: w.prove });
      assert.equal(w.proofs.n, before + 1);
      const cs = await db.getCase(sent.caseId);
      assert.deepEqual(cs.steps.map((s) => s.stepId), ['approve']);
      assert.deepEqual(Object.keys(cs.payload).sort(), ['batchId', 'count', 'digest', 'typeKey']);
      const def = require('../../server/lib/workflow/types').REGISTRY.get('competency.results');
      assert.equal(await def.eligible(cs, reg, { db, step: { stepId: 'approve' } }), false);
      assert.equal(await def.eligible(cs, await user('registrar2'), { db, step: { stepId: 'approve' } }), true);
      assert.equal(await def.eligible(cs, await user('registrarOut'), { db, step: { stepId: 'approve' } }), false);
      await assert.rejects(c.saveResults(reg, batch.id, { version: (await db.getCompetencyBatch(batch.id)).version, items: [{ studentId: await studentNo('student'), takenOn: '2026-01-10', parts: { part1: 1 } }] }), (e) => e.code === 'batch_locked');
      const stored = await db.getCompetencyBatch(batch.id);
      await db.saveCompetencyBatch({ ...stored, type: { ...stored.type, pass: { mode: 'total', total: 10, each: {} } } }, { expectedVersion: stored.version });
      await assert.rejects(w.decide('registrar2', sent.caseId), (e) => e.code === 'results_changed');
      const back = await db.getCompetencyBatch(batch.id);
      await db.saveCompetencyBatch({ ...back, type: stored.type }, { expectedVersion: back.version });
      await w.decide('registrar2', sent.caseId);
      assert.equal((await db.getCompetencyBatch(batch.id)).status, 'approved');
      const mine = await c.me(await user('student'));
      assert.equal(mine.tests.length, 1);
      assert.deepEqual(mine.tests[0].attempts.map((a) => [a.total, a.passed]), [[155, true]]);
      assert.equal((await c.me(await user('student2'))).tests[0].attempts[0].passed, false);
    });

    await check('competency: every attempt is kept; an import fills an open batch; the graduation check counts a passed required test', async () => {
      const reg = await user('registrar');
      const students = await db.listUsers({ ids: [ids.student2], limit: 1 });
      const open = await c.importBatchFor(reg, 'english_exit', students);
      await c.fill(reg, open, [{ studentId: await studentNo('student2'), takenOn: '2026-03-01', parts: { part1: 80, part2: 80, part3: 0 } }], { source: 'import' });
      const fresh = (await c.batch(reg, open.id)).batch;
      await c.submit(reg, open.id, { version: fresh.version, digest: fresh.currentDigest }, { prove: w.prove });
      await w.decide('registrar2', fresh.caseId || (await db.getCompetencyBatch(open.id)).caseId);
      const attempts = (await c.me(await user('student2'))).tests[0].attempts;
      assert.deepEqual(attempts.map((a) => a.passed), [false, true]);
      const rules = await db.getCurriculumRules('cur-gd');
      await db.saveCurriculumRules({ ...rules, tests: ['english_exit', 'it_exit'] }, { expectedVersion: rules.version });
      const check2 = await w.graduation.me(await user('student2'), query());
      assert.deepEqual(check2.summary.tests.map((x) => [x.typeKey, x.passed]), [['english_exit', true], ['it_exit', false]]);
      w.off.add('competency');
      try {
        assert.equal((await w.graduation.me(await user('student2'), query())).summary.tests, null, 'with the system off the test lines are left out');
        assert.equal(c.on(), false);
      } finally {
        w.off.delete('competency');
      }
    });

    await check('competency report: only a current result of a certificate type prints, as an issued document with a /verify code', async () => {
      const { createDocgen } = require('../../server/lib/docgen');
      require('../../server/lib/competency/docgen');
      require('../../server/lib/vault').initVault({ secret: () => 'competency-check-key', setSecret() {} });
      const docgen = createDocgen({ db, access: w.access, settings: w.settings, features: w.features });
      const s = await user('student');
      const result = (await c.me(s)).tests[0].attempts[0];
      const { result: r } = await c.printable(s, result.id);
      const made = await docgen.issue({ templateKey: 'competency_report', subjectUserId: s.id, lang: 'en', fields: { result_id: r.id }, issuedBy: s, origin: 'https://edu.example.org' });
      assert.ok(made.document.code);
      assert.ok(Buffer.isBuffer(made.pdf) || made.pdf instanceof Uint8Array);
      assert.match(docgen.openSnapshot(made.document).verifyUrl, /\/verify\?code=/);
      await assert.rejects(c.printable(await user('student2'), result.id), (e) => e.code === 'not_found');
      await assert.rejects(docgen.issue({ templateKey: 'competency_report', subjectUserId: s.id, lang: 'en', fields: { result_id: r.id }, issuedBy: await user('student2') }), (e) => e.code === 'docgen_competency_hidden');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { competencyChecks };
