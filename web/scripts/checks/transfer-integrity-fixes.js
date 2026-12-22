'use strict';

const assert = require('node:assert/strict');
const { t4World } = require('./class-lists');

async function transferDecisionChecks({ check, root }) {
  const w = await t4World(root, 'tf');
  const { db, user, ids, refused, prove, decide, engine } = w;
  const t = w.flows.transfer;
  const from = (code) => ({ code, name: `Old ${code}`, credits: 3, letter: 'B', term: '1/2023' });
  const body = (items, version) => ({ version, institution: { name: 'Old University', country: 'TH' }, items });
  try {
    await check('transfer F4-1: course decisions are bound to the case, so a registrar approving an older view of the decisions is refused and credits follow the decisions that were approved', async () => {
      const me = await user('student');
      const draft = await t.saveDraft(me, body([{ from: from('A1'), to: 'TC101' }, { from: from('A2'), to: 'TC102' }], 0));
      const { request } = await t.submit(me, { version: draft.draft.version }, { prove });
      await decide('teacher', request.caseId);
      await decide('head', request.caseId);
      let r = await db.getTransferRequest(request.id);
      const [i1, i2] = r.items.map((i) => i.itemId);
      await t.decideItems(await user('office'), request.id, { version: r.version, items: [{ itemId: i1, decision: 'accepted' }, { itemId: i2, decision: 'refused', note: 'no' }] });
      const seen = await db.getCase(request.caseId);
      r = await db.getTransferRequest(request.id);
      await t.decideItems(await user('office2'), request.id, { version: r.version, items: [{ itemId: i2, decision: 'accepted' }] });
      const now = await db.getCase(request.caseId);
      assert.notEqual(now.version, seen.version, 'changing a decision changes the case version');
      assert.equal(now.steps.find((s) => s.stepId === 'advisor').status, 'done', 'earlier steps stay decided');
      await refused(engine.decide(request.caseId, await user('office'), { action: 'approve', version: seen.version }, { prove }), 'case_changed', 409);
      assert.deepEqual(await db.listTransferCredits({ userId: ids.student }), []);
      await db.updateCase(now.id, { payload: seen.payload }, { expectedUpdatedAt: now.updatedAt });
      await refused(decide('office', request.caseId), 'transfer_changed', 409);
      const lag = await db.getCase(request.caseId);
      await db.updateCase(lag.id, { payload: now.payload }, { expectedUpdatedAt: lag.updatedAt });
      await decide('office', request.caseId);
      const credits = await db.listTransferCredits({ userId: ids.student, status: 'current' });
      assert.deepEqual(credits.map((c) => c.courseCode).sort(), ['TC101', 'TC102']);
    });
  } finally {
    w.close();
  }
}

async function integrityRoundChecks({ check, root }) {
  const w = await t4World(root, 'if');
  const { db, user, ids, refused, prove, decide, engine, units } = w;
  const t = w.flows.integrity;
  const made = await db.createUser({ studentId: 'ifboth01', email: 'ifboth01@example.org', name: 'Both Rights', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.fac.id, roles: [{ roleId: 't4_office', scopeUnitId: units.fac.id }, { roleId: 't4_decide', scopeUnitId: units.fac.id }] });
  ids.both = made.id;
  await require('../lib/grant-keeper').confirmHolders(db);
  await w.access.reload(db);
  const report = async (kind) => t.report(await user('teacher'), { studentId: ids.student, sectionId: w.section.id, kind, description: 'seen copying' }, { prove });
  const propose = async (who, id) => {
    const v = await t.view(await user(who), id);
    await t.propose(await user(who), id, { version: v.integrity.version, code: 'warning' });
  };
  try {
    await check('integrity F4-4: a case sent back from the decision cannot be investigated by the person who sent it back, and whoever investigated an earlier round cannot decide a later one', async () => {
      const first = await report('cheating_exam');
      await propose('office', first.integrity.id);
      await decide('office', first.caseId);
      await decide('both', first.caseId, 'return', 'look again');
      let c = await db.getCase(first.caseId);
      assert.equal(c.status, 'pending');
      assert.equal(c.steps.find((s) => s.status === 'active').stepId, 'investigate');
      assert.equal(await t.eligible(c, await user('both'), { stepId: 'investigate' }), false, 'the person who sent it back does not investigate');
      assert.ok(!c.steps.find((s) => s.stepId === 'investigate').assignees.includes(ids.both));
      assert.equal(await t.eligible(c, await user('office'), { stepId: 'investigate' }), true, 'the earlier investigator investigates again');
      const second = await report('plagiarism');
      await propose('both', second.integrity.id);
      await decide('both', second.caseId);
      await decide('decider', second.caseId, 'return', 'look again');
      await propose('office', second.integrity.id);
      await decide('office', second.caseId);
      c = await db.getCase(second.caseId);
      assert.equal(c.steps.find((s) => s.status === 'active').stepId, 'decide');
      assert.equal(await t.eligible(c, await user('both'), { stepId: 'decide' }), false, 'an investigator of an earlier round does not decide');
      assert.ok(!c.steps.find((s) => s.stepId === 'decide').assignees.includes(ids.both));
      assert.equal(await t.eligible(c, await user('decider'), { stepId: 'decide' }), true);
    });

    await check('integrity F4-4: the investigation step cannot be sent back, and a case sent back from the decision reopens even when the student account is switched off', async () => {
      const out = await report('fabrication');
      await refused(decide('office', out.caseId, 'return', 'nothing to fix'), 'invalid_fields', 400);
      assert.equal((await db.getCase(out.caseId)).steps[0].decisions.length, 0);
      await propose('office', out.integrity.id);
      await decide('office', out.caseId);
      await db.updateUser(ids.student, { active: false });
      try {
        await decide('decider', out.caseId, 'return', 'look again');
        const c = await db.getCase(out.caseId);
        assert.equal(c.status, 'pending', 'the case is open at the investigation again');
        assert.equal(c.steps.find((s) => s.status === 'active').stepId, 'investigate');
        assert.ok(w.audits.some((a) => a.action === 'workflow_revised' && a.by === ids.decider));
      } finally {
        await db.updateUser(ids.student, { active: true });
      }
    });
  } finally {
    w.close();
  }
}

async function movedStudentChecks({ check, root }) {
  const w = await t4World(root, 'iu');
  const { db, user, ids, prove, decide, engine, units } = w;
  const from = (code) => ({ code, name: `Old ${code}`, credits: 3, letter: 'B', term: '1/2023' });
  try {
    await check('transfer and integrity F4-6: when the student moves to another faculty, open credit transfer and integrity cases follow them to the new faculty', async () => {
      const me = await user('student');
      const draft = await w.flows.transfer.saveDraft(me, { version: 0, institution: { name: 'Old University', country: 'TH' }, items: [{ from: from('M1'), to: 'TC101' }] });
      const tr = await w.flows.transfer.submit(me, { version: draft.draft.version }, { prove });
      await decide('teacher', tr.caseId);
      const ic = await w.flows.integrity.report(await user('teacher'), { studentId: ids.student, sectionId: w.section.id, kind: 'plagiarism', description: 'copied a report' }, { prove });
      assert.ok((await db.getCase(ic.caseId)).steps[0].assignees.includes(ids.office));
      await db.updateUser(ids.student, { orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] });
      await w.access.reload(db);
      const t1 = await engine.refresh(tr.caseId);
      assert.equal(t1.unitId, units.dept2.id, 'the transfer case moves with the student');
      assert.equal(await w.flows.transfer.eligible(t1, await user('head'), { stepId: 'head' }), false, 'the head of the old department no longer decides');
      const i1 = await engine.refresh(ic.caseId);
      assert.equal(i1.unitId, units.dept2.id, 'the integrity case moves with the student');
      const investigate = i1.steps.find((s) => s.stepId === 'investigate');
      assert.ok(investigate.assignees.includes(ids.officeFar), 'the investigator of the new faculty is assigned');
      assert.ok(!investigate.assignees.includes(ids.office), 'the investigator of the old faculty is not');
      assert.equal(investigate.stuck, false);
    });
  } finally {
    w.close();
  }
}

async function transferIntegrityFixChecks({ check, root }) {
  await transferDecisionChecks({ check, root });
  await integrityRoundChecks({ check, root });
  await movedStudentChecks({ check, root });
}

module.exports = { transferIntegrityFixChecks };
