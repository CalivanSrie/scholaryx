'use strict';

const assert = require('node:assert/strict');

const DAY = 864e5;

async function gradeFix4Checks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
  const { DEFS } = require('../../server/lib/approvals/grades');
  const prove = async () => {};
  const refused = async (p) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'refused');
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
  const reads = async (who, s, msg) => assert.ok((await g.view(await user(who), s.id)).entries.length, msg);
  const dh = () => at('department_head', w.units.dept.id);
  const rg = () => at('registrar', w.units.fac.id);

  try {
    await check('grades fixes4 D1: a delegate who decided another step of the sheet in an earlier round does not read the resubmitted sheet through a delegation', async () => {
      const dual = await person('grfix4-dual', [dh(), rg()], w.units.fac.id);
      const reg = await person('grfix4-reg', [rg()], w.units.fac.id);
      const s = await section('GR101');
      await fill(s, { student: 'A', student2: 'B' });
      const first = await submit(s);
      assert.ok(stepOf(await db.getCase(first.caseId), 'review').assignees.includes(dual));
      await decide(dual, first.caseId, 'return', 'Check the totals');
      assert.equal((await db.getGradeSheet(s.id)).deciders[dual], 'review');
      const second = await submit(s);
      await decide('head', second.caseId);
      const c2 = await db.getCase(second.caseId);
      assert.equal(stepOf(c2, 'approve').status, 'active');
      assert.ok(stepOf(c2, 'approve').assignees.includes(reg));
      assert.ok(!stepOf(c2, 'approve').assignees.includes(dual), 'the round 1 reviewer is not an approver');
      const late = await person('grfix4-late', [rg()], w.units.fac.id);
      await engine.delegate(await user(reg), { toUserId: dual, endsAt: tomorrow() });
      await engine.delegate(await user(reg), { toUserId: late, endsAt: tomorrow() });
      await reads(late, s, 'a fresh delegate of the approver reads the sheet');
      assert.ok(stepOf(c2, 'review').assignees.includes(dual), 'the round 1 reviewer is a co-reviewer of round 2');
      await hidden(g.view(await user(dual), s.id));
      await g.withdraw(await user('teacher'), s.id);
    });

    await check('grades fixes4 D1: a reviewer who decided and then lost the review right does not read the sheet through a delegation from the approver', async () => {
      const dual = await person('grfix4-dual2', [dh(), rg()], w.units.fac.id);
      const reg = await person('grfix4-reg2', [rg()], w.units.fac.id);
      const s = await section('GR102');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      await decide(dual, caseId);
      const c = await db.getCase(caseId);
      assert.ok(stepOf(c, 'review').decisions.some((d) => d.by === dual));
      assert.ok(stepOf(c, 'approve').assignees.includes(reg));
      await engine.delegate(await user(reg), { toUserId: dual, endsAt: tomorrow() });
      await reads(dual, s, 'the reviewer reads while holding the review right');
      await setRoles(dual, [rg()]);
      await hidden(engine.view(caseId, await user(dual)));
      await hidden(g.view(await user(dual), s.id));
      await g.withdraw(await user('teacher'), s.id);
    });

    await check('grades fixes4 D1: on an approval step every approver must decide, a delegator who already approved does not open the sheet to a delegate; one who has not still does', async () => {
      const steps = DEFS.find((d) => d[0] === 'grades.sheet')[2].map((x) => (x.id === 'approve' ? { ...x, mode: 'all' } : x));
      await db.saveWorkflowFlow({ type: 'grades.sheet', steps, updatedBy: ids.admin });
      try {
        const reg1 = await person('grfix4-r1', [rg()], w.units.fac.id);
        const reg2 = await person('grfix4-r2', [rg()], w.units.fac.id);
        const s = await section('GR103');
        await fill(s, { student: 'A', student2: 'B' });
        const { caseId } = await submit(s);
        await decide('head', caseId);
        const c = await db.getCase(caseId);
        assert.equal(stepOf(c, 'approve').mode, 'all');
        assert.ok(stepOf(c, 'approve').assignees.includes(reg1) && stepOf(c, 'approve').assignees.includes(reg2));
        await decide(reg1, caseId);
        const after = await db.getCase(caseId);
        assert.equal(after.status, 'pending');
        assert.equal(stepOf(after, 'approve').status, 'active');
        const late = await person('grfix4-late3', [rg()], w.units.fac.id);
        const late2 = await person('grfix4-late4', [rg()], w.units.fac.id);
        assert.ok(!stepOf(after, 'approve').assignees.includes(late) && !stepOf(after, 'approve').assignees.includes(late2));
        await engine.delegate(await user(reg1), { toUserId: late, endsAt: tomorrow() });
        await engine.delegate(await user(reg2), { toUserId: late2, endsAt: tomorrow() });
        await reads(late2, s, 'the delegate of an approver who has not decided reads the sheet');
        await hidden(g.view(await user(late), s.id));
        await g.withdraw(await user('teacher'), s.id);
      } finally {
        await db.saveWorkflowFlow({ type: 'grades.sheet', steps: null, updatedBy: ids.admin });
      }
    });

    await check('grades fixes4 D4: a reviewer whose delegate decided the review for them still reads the pending sheet while they hold the review right, and not after', async () => {
      const hd = await person('grfix4-hd', [dh()]);
      const s = await section('GR104');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      assert.ok(stepOf(await db.getCase(caseId), 'review').assignees.includes(hd));
      const deputy = await person('grfix4-deputy', [dh()]);
      assert.ok(!stepOf(await db.getCase(caseId), 'review').assignees.includes(deputy));
      await engine.delegate(await user(hd), { toUserId: deputy, endsAt: tomorrow() });
      await decide(deputy, caseId);
      const c = await db.getCase(caseId);
      assert.ok(stepOf(c, 'review').decisions.some((d) => d.by === deputy && d.onBehalfOf === hd));
      assert.equal(stepOf(c, 'approve').status, 'active');
      assert.equal((await engine.view(caseId, await user(hd))).status, 'pending');
      assert.equal(g.rights.assigneeOf(await user(hd), c), true);
      await reads(hd, s, 'the delegator reads the pending sheet');
      await setRoles(hd, []);
      await hidden(g.view(await user(hd), s.id));
      await g.withdraw(await user('teacher'), s.id);
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeFix4Checks };
