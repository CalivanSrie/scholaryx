'use strict';

const assert = require('node:assert/strict');

const DAY = 864e5;

async function gradeFix2Checks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
  const { DEFS } = require('../../server/lib/approvals/grades');
  const prove = async () => {};
  const refused = async (p, code, status) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    if (code) assert.equal(err.code, code, `${err.code} ${err.message}`);
    if (status) assert.equal(err.status, status);
    return err;
  };
  const hidden = async (p) => {
    const err = await refused(p);
    assert.ok(err.status === 404 || err.status === 403, `hidden: ${err.status} ${err.code}`);
  };
  const fill = async (s, letters, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    const items = Object.entries(letters).map(([k, letter]) => ({ userId: ids[k] || k, version: (v.entries.find((e) => e.userId === (ids[k] || k)) || { version: 0 }).version, letter }));
    return g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items });
  };
  const submit = async (s, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    return g.submit(t, s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
  };
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const sheet = (s) => db.getGradeSheet(s.id);
  const publish = async (s, letters) => {
    await fill(s, letters);
    const { caseId } = await submit(s);
    await decide('head', caseId);
    await decide('registrar', caseId);
    assert.equal((await sheet(s)).status, 'published', `${s.id} published`);
    return db.listGrades({ sectionId: s.id });
  };
  const confirm = async () => {
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
  };
  const person = async (sid, roles, home = w.units.dept.id) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await confirm();
    return id;
  };
  const setRoles = async (id, roles) => {
    await db.updateUser(id, { roles });
    await w.access.reload(db);
  };
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  const stepOf = (c, id) => c.steps.find((x) => x.stepId === id);
  const tomorrow = () => new Date(Date.now() + DAY).toISOString();

  try {
    await check('grades fixes2 F1: a reviewer still sees the sheet case after deciding, also once it is closed, and so does a co-reviewer who did not decide', async () => {
      const co = await person('grfix2-co', [at('department_head', w.units.dept.id)]);
      const s = await section('GR101');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      assert.ok(stepOf(await db.getCase(caseId), 'review').assignees.includes(co));
      await decide('head', caseId);
      assert.equal((await engine.view(caseId, await user('head'))).status, 'pending', 'the decider reads the case after deciding');
      const coView = await engine.view(caseId, await user(co));
      assert.equal(coView.can.decide, false, 'the co-reviewer only reads');
      await decide('registrar', caseId);
      assert.equal((await engine.view(caseId, await user('registrar'))).status, 'approved', 'the last decider reads the closed case');
      assert.equal((await engine.view(caseId, await user('head'))).status, 'approved');
      assert.equal((await sheet(s)).status, 'published');
    });

    await check('grades fixes2 F1: with parallel steps a delegate acts on the step their delegator holds, and a person on both steps who lost one right still decides the other', async () => {
      const steps = DEFS.find((d) => d[0] === 'grades.sheet')[2].map((x) => ({ ...x, parallel: true }));
      await db.saveWorkflowFlow({ type: 'grades.sheet', steps, updatedBy: ids.admin });
      try {
        const dual = await person('grfix2-dual', [at('department_head', w.units.dept.id), at('registrar', w.units.fac.id)], w.units.fac.id);
        const s = await section('GR102');
        await fill(s, { student: 'A', student2: 'B' });
        const { caseId } = await submit(s);
        const c = await db.getCase(caseId);
        assert.ok(stepOf(c, 'review').assignees.includes(dual) && stepOf(c, 'approve').assignees.includes(dual));
        const late = await person('grfix2-late', [at('registrar', w.units.fac.id)], w.units.fac.id);
        assert.ok(!stepOf(await db.getCase(caseId), 'approve').assignees.includes(late));
        await engine.delegate(await user('registrar'), { toUserId: late, endsAt: tomorrow() });
        const row = (await engine.inbox(await user(late))).items.find((x) => x.id === caseId);
        assert.ok(row, 'the delegate sees the case in the inbox');
        assert.equal(row.step.stepId, 'approve');
        assert.equal(row.onBehalfOf && row.onBehalfOf.id, ids.registrar);
        await setRoles(dual, [at('department_head', w.units.dept.id)]);
        const v = await engine.view(caseId, await user(dual));
        assert.equal(v.can.stepId, 'review', 'the person decides the step they still hold the right for');
        await decide(dual, caseId);
        await decide(late, caseId);
        const done = await db.getCase(caseId);
        assert.equal(done.status, 'approved');
        assert.ok(stepOf(done, 'approve').decisions.some((d) => d.by === late && d.onBehalfOf === ids.registrar));
      } finally {
        await db.saveWorkflowFlow({ type: 'grades.sheet', steps: null, updatedBy: ids.admin });
      }
    });

    await check('grades fixes2 F2: a grades flow that makes a required step conditional is neither saved nor used', async () => {
      const admin = await user('admin');
      const change = DEFS.find((d) => d[0] === 'grades.change')[2];
      const sheetSteps = DEFS.find((d) => d[0] === 'grades.sheet')[2];
      await refused(engine.saveFlow('grades.change', change.map((x) => (x.id === 'registrar' ? { ...x, onlyIf: 'never' } : x)), admin), 'required_steps', 400);
      await refused(engine.saveFlow('grades.sheet', sheetSteps.map((x) => (x.id === 'review' ? { ...x, onlyIf: 'never' } : x)), admin), 'required_steps', 400);
      const fast = { ...change[0], id: 'fast', name: { en: 'Fast', th: 'เร็ว' } };
      const sneaky = [fast, ...change.filter((x) => x.id !== 'dean').map((x) => ({ ...x, onlyIf: 'never' }))];
      await refused(engine.saveFlow('grades.change', sneaky, admin), 'required_steps', 400);
      const s = await section('GR103');
      await publish(s, { student: 'C', student2: 'C' });
      await db.saveWorkflowFlow({ type: 'grades.change', steps: sneaky, updatedBy: ids.admin });
      try {
        assert.equal((await engine.typeList()).find((x) => x.type === 'grades.change').custom, false);
        const t = await user('teacher');
        const { change: made } = await g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'B', reason: 'Re-marked' }] }, { prove });
        const c = await db.getCase(made.caseId);
        assert.deepEqual(c.steps.map((x) => x.stepId), ['review', 'dean', 'registrar']);
        assert.ok(!c.steps.some((x) => x.onlyIf), 'the default steps run');
        await g.withdrawChange(t, made.id);
      } finally {
        await db.saveWorkflowFlow({ type: 'grades.change', steps: null, updatedBy: ids.admin });
      }
    });

    await check('grades fixes2 F3: the registrar step of a grade change needs grades.approve, also for a delegate', async () => {
      const headOnly = await person('grfix2-head3', [at('department_head', w.units.dept.id)]);
      const s = await section('GR104');
      const list = await publish(s, { student: 'C', student2: 'C' });
      const t = await user('teacher');
      const { change } = await g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'B', reason: 'Re-marked' }] }, { prove });
      const c = await db.getCase(change.caseId);
      assert.equal(await g.changeEligible(c, await user(headOnly), { stepId: 'registrar' }), false);
      assert.equal(await g.changeEligible(c, await user(headOnly), { stepId: 'review' }), true);
      assert.equal(await g.changeEligible(c, await user('registrar'), { stepId: 'registrar' }), true);
      assert.equal(await g.changeEligible(c, await user('registrar'), { stepId: 'review' }), false);
      await engine.delegate(await user('registrar'), { toUserId: headOnly, endsAt: tomorrow() });
      await decide('head', change.caseId);
      await decide('dean', change.caseId);
      assert.equal(stepOf(await db.getCase(change.caseId), 'registrar').status, 'active');
      await refused(decide(headOnly, change.caseId), 'not_your_step', 403);
      const grade = list.find((x) => x.userId === ids.student);
      assert.equal((await db.getGrade(grade.id)).letter, 'C', 'nothing applied');
      await g.withdrawChange(t, change.id);
    });

    await check('grades fixes2 F4: a reviewer who is now enrolled in the section, or lost the right of their step, no longer reads the draft sheet', async () => {
      const b = await person('grfix2-both', [at('department_head', w.units.dept.id), at('registrar', w.units.fac.id)], w.units.fac.id);
      const s = await section('GR105');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      const review = stepOf(await db.getCase(caseId), 'review');
      assert.ok(review.assignees.includes(ids.taHead) && review.assignees.includes(b));
      assert.ok((await g.view(await user('taHead'), s.id)).entries.length);
      assert.ok((await g.view(await user(b), s.id)).entries.length);
      await db.setEnrollment({ sectionId: s.id, userId: ids.taHead, status: 'enrolled', source: 'staff', by: 'check' });
      await hidden(g.view(await user('taHead'), s.id));
      await setRoles(b, [at('registrar', w.units.fac.id)]);
      await hidden(g.view(await user(b), s.id));
      assert.ok((await g.view(await user('head'), s.id)).entries.length, 'a reviewer with the right still reads');
      await g.withdraw(await user('teacher'), s.id);
    });

    await check('grades fixes2 F10: a co-teacher who withdraws a sheet is the one in the case history and the audit, also when the submitter was switched off', async () => {
      const s = await section('GR106', { teachers: ['teacher', 'teacher2'] });
      await fill(s, { student: 'A', student2: 'B' });
      const first = await submit(s);
      const from = w.audits.length;
      await g.withdraw(await user('teacher2'), s.id);
      const c = await db.getCase(first.caseId);
      assert.equal(c.status, 'cancelled');
      assert.equal(c.history.find((h) => h.action === 'cancelled').by, ids.teacher2);
      const cancelled = w.audits.slice(from).filter((a) => a.action === 'workflow_cancelled');
      assert.equal(cancelled.length, 1);
      assert.equal(cancelled[0].by, ids.teacher2);
      assert.equal((await sheet(s)).status, 'open');
      const row = (await db.listGradeAudit({ sectionId: s.id })).find((x) => x.what === 'sheet' && x.from === 'submitted' && x.to === 'open');
      assert.equal(row.by, ids.teacher2);
      const second = await submit(s);
      await db.updateUser(ids.teacher, { active: false });
      try {
        await g.withdraw(await user('teacher2'), s.id);
        assert.equal((await db.getCase(second.caseId)).status, 'cancelled');
        assert.equal((await sheet(s)).status, 'open');
      } finally {
        await db.updateUser(ids.teacher, { active: true });
      }
      await refused(g.withdraw(await user('teacher2'), s.id), 'case_closed', 409);
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeFix2Checks };
