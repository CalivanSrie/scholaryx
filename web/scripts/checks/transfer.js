'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { t4World, adapters } = require('./class-lists');

async function transferChecks({ check, root }) {
  const w = await t4World(root, 'tr');
  const { db, user, ids, refused, prove, decide, engine } = w;
  const t = w.flows.transfer;
  const from = (code, letter = 'B') => ({ code, name: `Old ${code}`, credits: 3, letter, term: '1/2023' });
  const body = (items, version) => ({ version, institution: { name: 'Old University', country: 'TH' }, items });
  const caseOf = async (r) => db.getCase(r.caseId);

  try {
    await check('transfer: drafts check each course: in the curriculum, not passed, not transferred, earlier points and the share of the curriculum', async () => {
      const me = await user('student');
      const first = await t.saveDraft(me, body([{ from: from('X1'), to: 'TC101' }, { from: from('X2', 'D'), to: 'TC102' }, { from: from('X3'), to: 'TC106' }], 0));
      const codes = first.checks.map((c) => c.code).sort();
      assert.deepEqual(codes, ['not_in_curriculum', 'points_too_low']);
      const many = await t.saveDraft(me, body(['TC101', 'TC102', 'TC103', 'TC104'].map((c, i) => ({ from: from(`Y${i}`), to: c })), first.draft.version));
      assert.ok(many.checks.some((c) => c.code === 'share_exceeded'), 'four courses (12 of 12 credits) pass the 75% share');
      await refused(t.saveDraft(me, body([{ from: from('Z'), to: 'TC101' }], 0)), 'draft_changed', 409);
      await refused(t.submit(me, { version: many.draft.version }, { prove }), 'transfer_not_allowed', 409);
      await refused(t.saveDraft(await user('office'), body([], 0)), 'forbidden', 403);
    });

    let request;
    await check('transfer: a submitted request starts one case with ids, a count and a digest only; nothing is credited before approval', async () => {
      const me = await user('student');
      const mine = await t.me(me);
      const draft = await t.saveDraft(me, body([{ from: from('A1'), to: 'TC101' }, { from: from('A2', 'A'), to: 'TC102' }], mine.draft.version));
      assert.deepEqual(draft.checks, []);
      const out = await t.submit(me, { version: draft.draft.version }, { prove });
      request = out.request;
      const c = await caseOf(request);
      assert.equal(c.type, 'transfer.request');
      assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'decisions', 'digest', 'requestId']);
      assert.ok(!JSON.stringify(c).includes('Old University') && !JSON.stringify(c.payload).includes('"A"'));
      assert.deepEqual(c.steps.map((s) => s.stepId), ['advisor', 'head', 'registrar']);
      assert.deepEqual((await db.listTransferCredits({ userId: ids.student })), []);
      await refused(t.submit(me, { version: 1 }, { prove }), 'nothing_to_submit', 409);
    });

    await check('transfer approvals: the advisor, then the head of department, then the registrar; live rules, the far registrar and the admin are never eligible', async () => {
      const c = await caseOf(request);
      assert.equal(await t.eligible(c, await user('teacher2'), { stepId: 'advisor' }), false);
      assert.equal(await t.eligible(c, await user('teacher'), { stepId: 'advisor' }), true);
      assert.equal(await t.eligible(c, await user('officeFar'), { stepId: 'registrar' }), false);
      assert.equal(await t.eligible(c, await user('admin'), { stepId: 'registrar' }), false);
      assert.equal(await t.eligible(c, await user('office'), { stepId: 'registrar' }), true);
      await db.updateUser(ids.student, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      assert.equal(await t.eligible(c, await user('teacher'), { stepId: 'advisor' }), false, 'a former advisor cannot decide');
      await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      const flowSteps = (await engine.typeList()).find((x) => x.type === 'transfer.request');
      assert.ok(flowSteps);
      await refused(engine.saveFlow('transfer.request', flowSteps.steps.filter((s) => s.id !== 'registrar'), await user('admin')), 'required_steps', 400);
      const def = require('../../server/lib/workflow/types').REGISTRY.get('transfer.request');
      assert.deepEqual(c.steps.map((s) => def.personal(s)), [true, false, false], 'no delegation on the advisor step');
      await decide('teacher', c.id);
      await decide('head', c.id);
      assert.equal((await caseOf(request)).steps.find((s) => s.stepId === 'registrar').status, 'active');
    });

    await check('transfer: the registrar decides each course before approving; the decisions are in the digest; credits appear only after approval', async () => {
      const c = await caseOf(request);
      await refused(decide('office', c.id), 'transfer_undecided', 409);
      await refused(t.decideItems(await user('teacher2'), request.id, { version: 1, items: [] }), 'not_found', 404);
      const r = await db.getTransferRequest(request.id);
      const before = r.digest;
      const view = await t.view(await user('office'), request.id);
      assert.equal(view.canDecideItems, true);
      const done = await t.decideItems(await user('office'), request.id, { version: r.version, items: [{ itemId: r.items[0].itemId, decision: 'accepted' }, { itemId: r.items[1].itemId, decision: 'refused', note: 'too old' }] });
      assert.notEqual((await db.getTransferRequest(request.id)).digest, before);
      assert.equal(done.request.items[1].decision, 'refused');
      const views = await db.listGradeViews({ studentId: ids.student });
      assert.ok(views.some((v) => v.what === 'transfer'), 'staff reading grade rows through transfer add a GradeView');
      await decide('office2', c.id);
      assert.equal((await db.getTransferRequest(request.id)).status, 'applied');
      const credits = await db.listTransferCredits({ userId: ids.student, status: 'current' });
      assert.deepEqual(credits.map((x) => x.courseCode), ['TC101']);
      const again = await t.saveDraft(await user('student'), body([{ from: from('B1'), to: 'TC101' }], 0));
      assert.ok(again.checks.some((x) => x.code === 'already_transferred'));
    });

    await check('transfer: voiding a credit needs the right over the student, a reason and is written to the change history', async () => {
      const credit = (await db.listTransferCredits({ userId: ids.student, status: 'current' }))[0];
      await refused(t.voidCredit(await user('officeFar'), credit.id, { reason: 'x' }, { prove }), 'not_found', 404);
      await refused(t.voidCredit(await user('office'), credit.id, {}, { prove }), 'invalid_fields', 400);
      const out = await t.voidCredit(await user('office'), credit.id, { reason: 'entered by mistake' }, { prove });
      assert.equal(out.credit.status, 'void');
      assert.ok(w.audits.some((a) => a.action === 'transfer_credit_voided' && !a.name.includes('mistake')));
      await refused(t.voidCredit(await user('office'), credit.id, { reason: 'again' }, { prove }), 'already_void', 409);
    });

    await check('transfer: the guard refuses a decision after the request changed; settings are validated and need the root unit', async () => {
      const me = await user('student');
      const d = (await t.me(me)).draft;
      const s = await t.submit(me, { version: d.version }, { prove });
      const r = await db.getTransferRequest(s.request.id);
      await db.saveTransferRequest({ ...r, items: [...r.items, { ...r.items[0], itemId: 'i9', to: 'TC105' }] }, { expectedVersion: r.version });
      await refused(decide('teacher', s.caseId), 'transfer_changed', 409);
      await refused(t.saveSettings(await user('office'), { maxShare: 0.5, password: 'x' }, { prove }), 'forbidden', 403);
      const { readSettings } = require('../../server/lib/transfer');
      assert.deepEqual(readSettings({ maxShare: 0.5, minPoints: 1.75 }), { maxShare: 0.5, minPoints: 1.75 });
      assert.throws(() => readSettings({ maxShare: 2 }));
      assert.throws(() => readSettings({ other: 1 }));
    });

    await check('transfer: feature off → the service is off; data stays', async () => {
      w.off.add('creditTransfer');
      assert.equal(t.on(), false);
      w.off.delete('creditTransfer');
      assert.equal(t.on(), true);
      assert.ok((await db.listTransferRequests({ userId: ids.student })).length >= 2);
    });

    await check('transfer data: both adapters keep one draft per student, versions, credits and voiding', async () => {
      for (const { name, db: d, cleanup } of await adapters(root)) {
        try {
          const tag = crypto.randomBytes(4).toString('hex');
          const r = { id: `tr_${tag}aaaaaaaa`, userId: `u${tag}`, status: 'draft', caseId: null, curriculumId: 'c', institution: { name: 'X', country: 'TH' }, items: [], evidenceIds: [] };
          const a = await d.saveTransferRequest(r, { expectedVersion: 0 });
          assert.equal(a.version, 1, name);
          await assert.rejects(d.saveTransferRequest({ ...r, id: `tr_${tag}bbbbbbbb` }, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'draft');
          await assert.rejects(d.saveTransferRequest(r, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT');
          const b = await d.saveTransferRequest({ ...a, status: 'pending', caseId: `wf_${tag}` }, { expectedVersion: 1 });
          assert.deepEqual([b.version, b.status], [2, 'pending']);
          assert.equal((await d.listTransferRequests({ caseId: `wf_${tag}` }))[0].id, r.id);
          assert.equal(await d.countTransferRequests({ userId: `u${tag}`, status: 'pending' }), 1);
          const made = await d.createTransferCredits([{ id: `tc_${tag}_1`, userId: `u${tag}`, curriculumId: 'c', courseCode: 'TC101', credits: 3, requestId: r.id }]);
          assert.equal(made.length, 1);
          assert.equal((await d.createTransferCredits([{ id: `tc_${tag}_1`, userId: `u${tag}`, courseCode: 'TC101', credits: 3 }])).length, 0, 'the same credit twice is one');
          assert.equal((await d.voidTransferCredit(`tc_${tag}_1`, { by: 'x' })).status, 'void');
          assert.equal(await d.voidTransferCredit(`tc_${tag}_1`, { by: 'x' }), null);
          assert.deepEqual((await d.listTransferCredits({ userId: `u${tag}`, status: 'current' })), []);
        } finally {
          await cleanup();
        }
      }
    });
  } finally {
    w.close();
  }
}

module.exports = { transferChecks };
