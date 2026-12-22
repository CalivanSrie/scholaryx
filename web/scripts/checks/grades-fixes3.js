'use strict';

const assert = require('node:assert/strict');

const DAY = 864e5;

async function gradeFix3Checks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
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
  const decide = async (who, caseId, action = 'approve') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note: '' }, { prove });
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
    await check('grades fixes3 B1: a past decider, or a delegator whose delegate decided for them, stops reading the closed case once they lose the right; one who keeps it still reads', async () => {
      const rev = await person('grfix3-rev', [at('department_head', w.units.dept.id)]);
      const reg = await person('grfix3-reg', [at('registrar', w.units.fac.id)], w.units.fac.id);
      const s = await section('GR101');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      assert.ok(stepOf(await db.getCase(caseId), 'review').assignees.includes(rev));
      await decide(rev, caseId);
      assert.ok(stepOf(await db.getCase(caseId), 'approve').assignees.includes(reg));
      const late = await person('grfix3-late', [at('registrar', w.units.fac.id)], w.units.fac.id);
      assert.ok(!stepOf(await db.getCase(caseId), 'approve').assignees.includes(late));
      await engine.delegate(await user(reg), { toUserId: late, endsAt: tomorrow() });
      await decide(late, caseId);
      const done = await db.getCase(caseId);
      assert.equal(done.status, 'approved');
      assert.ok(stepOf(done, 'approve').decisions.some((d) => d.by === late && d.onBehalfOf === reg));
      assert.equal((await engine.view(caseId, await user(rev))).status, 'approved', 'a decider who keeps the right reads the closed case');
      assert.equal((await engine.view(caseId, await user(reg))).status, 'approved', 'a delegator who keeps the right reads the closed case');
      assert.equal((await engine.view(caseId, await user(late))).status, 'approved', 'the delegate who decided reads the closed case');
      await setRoles(rev, []);
      await hidden(engine.view(caseId, await user(rev)));
      await setRoles(reg, []);
      await hidden(engine.view(caseId, await user(reg)));
      await db.setEnrollment({ sectionId: s.id, userId: late, status: 'enrolled', source: 'staff', by: 'check' });
      await hidden(engine.view(caseId, await user(late)));
    });

    await check('grades fixes3 B1: deciders of a closed grade change still read it while they hold the right of the step they decided, and not after', async () => {
      const s = await section('GR102');
      await fill(s, { student: 'C', student2: 'C' });
      const first = await submit(s);
      await decide('head', first.caseId);
      await decide('registrar', first.caseId);
      const t = await user('teacher');
      const { change } = await g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'B', reason: 'Re-marked' }] }, { prove });
      const dean = await person('grfix3-dean', [at('dean', w.units.fac.id)], w.units.fac.id);
      await decide('head', change.caseId);
      const deanStep = stepOf(await db.getCase(change.caseId), 'dean');
      const who = deanStep.assignees.includes(dean) ? dean : 'dean';
      await decide(who, change.caseId);
      await decide('registrar', change.caseId);
      assert.equal((await db.getCase(change.caseId)).status, 'approved');
      for (const k of ['head', who, 'registrar']) assert.equal((await engine.view(change.caseId, await user(k))).status, 'approved', `${k} reads the closed change`);
      if (who === dean) {
        await setRoles(dean, []);
        await hidden(engine.view(change.caseId, await user(dean)));
      }
    });

    await check('grades fixes3 B2: a reviewer who did not decide no longer reads the closed sheet case after losing the right of their step, even with another grades right', async () => {
      const co = await person('grfix3-co', [at('department_head', w.units.dept.id)]);
      const s = await section('GR103');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      assert.ok(stepOf(await db.getCase(caseId), 'review').assignees.includes(co));
      await decide('head', caseId);
      await decide('registrar', caseId);
      assert.equal((await engine.view(caseId, await user(co))).status, 'approved', 'the co-reviewer with the right reads the closed case');
      await setRoles(co, [at('registrar', w.units.fac.id)]);
      await confirm();
      assert.ok(w.access.can(await user(co), 'grades.approve', { unitId: w.units.dept.id }), 'the co-reviewer now holds another grades right');
      await hidden(engine.view(caseId, await user(co)));
    });

    await check('grades fixes3 B3: a delegate who may decide the sheet step reads the submitted sheet, but not when the delegator may not see it or the delegate lacks the step right', async () => {
      const reg = await person('grfix3-reg3', [at('registrar', w.units.fac.id)], w.units.fac.id);
      const s = await section('GR104');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      await decide('head', caseId);
      assert.ok(stepOf(await db.getCase(caseId), 'approve').assignees.includes(reg));
      const late = await person('grfix3-late3', [at('registrar', w.units.fac.id)], w.units.fac.id);
      const headOnly = await person('grfix3-head3', [at('department_head', w.units.dept.id)]);
      assert.ok(!stepOf(await db.getCase(caseId), 'approve').assignees.includes(late));
      await engine.delegate(await user(reg), { toUserId: late, endsAt: tomorrow() });
      await engine.delegate(await user(reg), { toUserId: headOnly, endsAt: tomorrow() });
      const v = await engine.view(caseId, await user(late));
      assert.equal(v.can.decide, true, 'the delegate may decide');
      assert.ok((await g.view(await user(late), s.id)).entries.length, 'the delegate reads the sheet it decides');
      await hidden(g.view(await user(headOnly), s.id));
      await setRoles(reg, [at('department_head', w.units.dept.id)]);
      await hidden(g.view(await user(late), s.id));
      await setRoles(reg, [at('registrar', w.units.fac.id)]);
      await confirm();
      assert.ok((await g.view(await user(late), s.id)).entries.length, 'the delegate reads again once the delegator holds the step right');
      await db.updateUser(reg, { active: false });
      await hidden(g.view(await user(late), s.id));
      await db.updateUser(reg, { active: true });
      assert.ok((await g.view(await user(late), s.id)).entries.length);
      await db.setEnrollment({ sectionId: s.id, userId: reg, status: 'enrolled', source: 'staff', by: 'check' });
      await hidden(g.view(await user(late), s.id));
      await g.withdraw(await user('teacher'), s.id);
      await hidden(g.view(await user(late), s.id));
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeFix3Checks };
