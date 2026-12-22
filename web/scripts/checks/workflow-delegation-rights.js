'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const DAY = 864e5;

async function workflowDelegationRightsChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, engine, ids, user } = w;
  const prove = async () => {};
  const tomorrow = () => new Date(Date.now() + DAY).toISOString();
  const rg = () => ({ roleId: 'registrar', scopeUnitId: w.units.fac.id });
  const person = async (sid, roles, home = w.units.fac.id) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    return id;
  };
  const certificate = async () => {
    const c = await engine.start({
      type: 'docgen.certificate', subjectUserId: ids.student, createdBy: ids.student, unitId: w.units.dept.id,
      title: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, payload: { templateKey: 'transcript', lang: '', origin: '', fields: '' }, context: {},
    });
    assert.equal(c.status, 'pending');
    assert.equal(c.steps[0].status, 'active');
    return c;
  };
  const inboxHas = async (who, caseId) => (await engine.inbox(await user(who))).items.some((x) => x.id === caseId);
  const shut = async (who, caseId, msg) => {
    await assert.rejects(engine.view(caseId, await user(who)), (e) => e.status === 404, `${msg}: view`);
    assert.equal(await inboxHas(who, caseId), false, `${msg}: inbox`);
    const c = await db.getCase(caseId);
    await assert.rejects(engine.decide(caseId, await user(who), { action: 'approve', version: c.version, note: '' }, { prove }), (e) => e.status === 404, `${msg}: decide`);
    assert.equal((await db.getCase(caseId)).steps[0].decisions.length, 0);
  };

  try {
    await check('workflow delegation rights: the delegate of a registrar who was switched off gets not found on a certificate and nothing in the inbox', async () => {
      const reg = await person('wdr-reg1', [rg()]);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(reg));
      const deputy = await person('wdr-dep1', [rg()]);
      await engine.delegate(await user(reg), { toUserId: deputy, endsAt: tomorrow() });
      assert.equal(await inboxHas(deputy, c.id), true);
      await db.updateUser(reg, { active: false });
      await shut(deputy, c.id, 'delegate of a switched-off registrar');
    });

    await check('workflow delegation rights: the delegate of a registrar who lost the registrar role gets not found on a certificate and nothing in the inbox', async () => {
      const reg = await person('wdr-reg2', [rg()]);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(reg));
      const deputy = await person('wdr-dep2', [rg()]);
      await engine.delegate(await user(reg), { toUserId: deputy, endsAt: tomorrow() });
      await db.updateUser(reg, { roles: [{ roleId: 'teacher', scopeUnitId: w.units.dept.id }] });
      await w.access.reload(db);
      await shut(deputy, c.id, 'delegate of a registrar who lost the role');
    });

    await check('workflow delegation rights: a delegate who does not hold the registrar role gets not found on a certificate and nothing in the inbox', async () => {
      const reg = await person('wdr-reg3', [rg()]);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(reg));
      await engine.delegate(await user(reg), { toUserId: ids.teacher2, endsAt: tomorrow() });
      await shut('teacher2', c.id, 'delegate without the registrar role');
    });

    await check('workflow delegation rights: a delegate who holds the registrar role, of an active registrar, still sees the certificate, finds it in the inbox and decides it on their behalf', async () => {
      const reg = await person('wdr-reg4', [rg()]);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(reg));
      const deputy = await person('wdr-dep4', [rg()]);
      assert.ok(!c.steps[0].assignees.includes(deputy));
      await engine.delegate(await user(reg), { toUserId: deputy, endsAt: tomorrow() });
      const v = await engine.view(c.id, await user(deputy));
      assert.equal(v.can.decide, true);
      assert.equal(v.can.onBehalfOf && v.can.onBehalfOf.id, reg);
      assert.equal(await inboxHas(deputy, c.id), true);
      const done = await engine.decide(c.id, await user(deputy), { action: 'approve', version: c.version, note: '' }, { prove });
      assert.equal(done.status, 'approved');
      assert.ok(done.steps[0].decisions.some((d) => d.by === deputy && d.onBehalfOf === reg));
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
  workflowDelegationRightsChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { workflowDelegationRightsChecks };
