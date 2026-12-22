'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const DAY = 864e5;

async function workflowVisibleFixChecks({ check, root }) {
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
  const notFound = async (p, msg) => {
    const err = await refused(p);
    assert.equal(err.status, 404, `${msg}: ${err.status} ${err.code}`);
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
  const person = async (sid, roles, home = w.units.dept.id) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    return id;
  };
  const stepOf = (c, id) => c.steps.find((x) => x.stepId === id);
  const tomorrow = () => new Date(Date.now() + DAY).toISOString();
  const rg = () => ({ roleId: 'registrar', scopeUnitId: w.units.fac.id });
  const allMode = async (fn) => {
    const steps = DEFS.find((d) => d[0] === 'grades.sheet')[2].map((x) => (x.id === 'approve' ? { ...x, mode: 'all' } : x));
    await db.saveWorkflowFlow({ type: 'grades.sheet', steps, updatedBy: ids.admin });
    try {
      await fn();
    } finally {
      await db.saveWorkflowFlow({ type: 'grades.sheet', steps: null, updatedBy: ids.admin });
    }
  };
  const opened = async (code) => {
    const s = await section(code);
    await fill(s, { student: 'A', student2: 'B' });
    const { caseId } = await submit(s);
    await decide('head', caseId);
    const c = await db.getCase(caseId);
    assert.equal(stepOf(c, 'approve').mode, 'all');
    assert.equal(stepOf(c, 'approve').status, 'active');
    return { s, caseId };
  };
  const inboxHas = async (who, caseId) => (await engine.inbox(await user(who))).items.some((x) => x.id === caseId);

  try {
    await check('workflow visible fixes: on an every-approver step, the delegate of an approver who already decided gets not found on the case, its notes and history, and nothing in the inbox', async () => {
      await allMode(async () => {
        const reg1 = await person('wvfix-r1', [rg()], w.units.fac.id);
        const { s, caseId } = await opened('GR110');
        assert.ok(stepOf(await db.getCase(caseId), 'approve').assignees.includes(reg1));
        await decide(reg1, caseId, 'approve', 'Checked the totals');
        const c = await db.getCase(caseId);
        assert.equal(c.status, 'pending');
        assert.equal(stepOf(c, 'approve').status, 'active');
        const late = await person('wvfix-late1', [rg()], w.units.fac.id);
        assert.ok(!c.participants.includes(late) && !stepOf(c, 'approve').assignees.includes(late));
        await engine.delegate(await user(reg1), { toUserId: late, endsAt: tomorrow() });
        await notFound(engine.view(caseId, await user(late)), 'the delegate of a decided approver');
        assert.equal(await inboxHas(late, caseId), false);
        const err = await refused(decide(late, caseId));
        assert.equal(err.status, 404);
        await g.withdraw(await user('teacher'), s.id);
      });
    });

    await check('workflow visible fixes: on an every-approver step, the delegate of an approver who has not decided still sees the case, finds it in the inbox and decides it on their behalf', async () => {
      await allMode(async () => {
        const reg1 = await person('wvfix-r2', [rg()], w.units.fac.id);
        const reg2 = await person('wvfix-r3', [rg()], w.units.fac.id);
        const { s, caseId } = await opened('GR111');
        await decide(reg1, caseId);
        const late = await person('wvfix-late2', [rg()], w.units.fac.id);
        await engine.delegate(await user(reg2), { toUserId: late, endsAt: tomorrow() });
        const v = await engine.view(caseId, await user(late));
        assert.equal(v.status, 'pending');
        assert.equal(v.can.decide, true);
        assert.equal(v.can.stepId, 'approve');
        assert.equal(v.can.onBehalfOf && v.can.onBehalfOf.id, reg2);
        assert.equal(await inboxHas(late, caseId), true);
        await decide(late, caseId);
        const c = await db.getCase(caseId);
        assert.ok(stepOf(c, 'approve').decisions.some((d) => d.by === late && d.onBehalfOf === reg2));
        if (c.status === 'pending') {
          const again = await engine.view(caseId, await user(late));
          assert.equal(again.can.decide, false);
          assert.equal(await inboxHas(late, caseId), false);
          await g.withdraw(await user('teacher'), s.id);
        }
      });
    });

    await check('workflow visible fixes: once a delegate decided for an approver, neither that approver nor another decided approver opens the case to a fresh delegate, and the deciding delegate gets no second decision', async () => {
      await allMode(async () => {
        const reg1 = await person('wvfix-r4', [rg()], w.units.fac.id);
        const reg3 = await person('wvfix-r5', [rg()], w.units.fac.id);
        const { s, caseId } = await opened('GR112');
        const deputy = await person('wvfix-deputy', [rg()], w.units.fac.id);
        await engine.delegate(await user(reg1), { toUserId: deputy, endsAt: tomorrow() });
        await decide(deputy, caseId);
        await decide(reg3, caseId);
        const c = await db.getCase(caseId);
        assert.equal(c.status, 'pending');
        assert.ok(stepOf(c, 'approve').decisions.some((d) => d.by === deputy && d.onBehalfOf === reg1));
        const late = await person('wvfix-late3', [rg()], w.units.fac.id);
        await engine.delegate(await user(reg1), { toUserId: late, endsAt: tomorrow() });
        await notFound(engine.view(caseId, await user(late)), 'a fresh delegate of an approver decided for by a deputy');
        const late2 = await person('wvfix-late4', [rg()], w.units.fac.id);
        await engine.delegate(await user(reg3), { toUserId: late2, endsAt: tomorrow() });
        await engine.delegate(await user(reg1), { toUserId: late2, endsAt: tomorrow() });
        await notFound(engine.view(caseId, await user(late2)), 'a delegate of two decided approvers');
        assert.equal(await inboxHas(late2, caseId), false);
        await engine.delegate(await user(reg3), { toUserId: deputy, endsAt: tomorrow() });
        const v = await engine.view(caseId, await user(deputy));
        assert.equal(v.can.decide, false);
        assert.equal(await inboxHas(deputy, caseId), false);
        const err = await refused(decide(deputy, caseId));
        assert.equal(err.status, 409);
        assert.equal(err.code, 'already_decided');
        await g.withdraw(await user('teacher'), s.id);
      });
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['FAIL', `${name} — ${err.message}`]);
    }
  };
  workflowVisibleFixChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { workflowVisibleFixChecks };
