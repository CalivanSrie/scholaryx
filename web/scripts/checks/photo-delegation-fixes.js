'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { world } = require('./request-approvals');
const { makeWebp } = require('../lib/test-files');

const TYPE = 'record.photo';
const DAY = 864e5;

async function photoDelegationFixChecks({ check, root }) {
  const w = await world(root);
  try {
    const RP = require('../../server/lib/record-photos');
    const workflow = require('../../server/lib/workflow');
    const { createFileStore } = require('../../server/lib/uploads');
    const { db, access, engine, units } = w;
    RP.registerType(workflow);
    const uploads = createFileStore(path.join(w.tmp, 'uploads'));
    const flow = RP.attach({ ...w.ctx, uploads, features: { on: () => true }, demoGuard: { isProtected: () => false } });
    await db.createRole({ id: 'pd_approver', name: { en: 'Approver', th: 'ผู้อนุมัติ' }, permissions: ['records.approve'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    const approverRoles = [{ roleId: 'pd_approver', scopeUnitId: units.fac.id }];
    const person = async (name, roles, home = units.dept.id) => {
      const id = `pd${crypto.randomBytes(4).toString('hex')}`;
      const u = await db.createUser({ studentId: id, email: `${id}@example.org`, name, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
      await require('../lib/grant-keeper').confirmHolders(db, u.id);
      await access.reload(db);
      return db.findUserById(u.id);
    };
    const fresh = (u) => db.findUserById(u.id);
    const photo = await makeWebp(600, 800);
    const square = await makeWebp(128, 128);
    const submit = async (s) => flow.submit(await fresh(s), Buffer.concat([photo, square]), '0,0,600');
    const decide = async (sent, user) => {
      const c = await db.getCase(sent.caseId);
      return engine.decide(c.id, await fresh(user), { action: 'approve', version: c.version, note: '' }, { prove: async () => {} });
    };
    const delegate = (from, to) => db.createDelegation({
      id: `dg_${crypto.randomBytes(12).toString('base64url')}`, fromUserId: from.id, toUserId: to.id,
      startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + DAY).toISOString(), note: '', createdAt: new Date().toISOString(),
    });
    const readable = async (viewer, subject, sent) => {
      const v = await fresh(viewer);
      const out = [];
      for (const t of [() => flow.of(v, subject.id), () => flow.open(v, sent.id, '')]) {
        try {
          await t();
          out.push(true);
        } catch (err) {
          assert.equal(err.status, 404, `${err.status} ${err.code}`);
          out.push(false);
        }
      }
      return out;
    };
    const everyApprover = async (fn) => {
      const steps = [{
        id: 'registrar', name: { en: 'Registrar', th: 'ทะเบียน' }, approvers: [{ kind: 'role', roleId: 'pd_approver' }], mode: 'all', parallel: false, slaHours: 0, escalateTo: null, requireProof: false,
      }];
      const reg1 = await person('Approver One', approverRoles, units.fac.id);
      const reg2 = await person('Approver Two', approverRoles, units.fac.id);
      await engine.saveFlow(TYPE, steps, reg1);
      try {
        const s = await person('Photo Student', [{ roleId: 'student', scopeUnitId: units.dept.id }]);
        const sent = await submit(s);
        await decide(sent, reg1);
        assert.equal((await db.getCase(sent.caseId)).status, 'pending');
        await fn({ reg1, reg2, s, sent });
      } finally {
        await engine.saveFlow(TYPE, null, reg1);
      }
    };

    await check('photo delegation fixes: on an every-approver step, the delegate of an approver who already decided cannot open the pending photo on either route, and the approver who decided still can', async () => {
      await everyApprover(async ({ reg1, s, sent }) => {
        const late = await person('Late Delegate', approverRoles, units.fac.id);
        await delegate(reg1, late);
        assert.deepEqual(await readable(late, s, sent), [false, false]);
        assert.deepEqual(await readable(reg1, s, sent), [true, true]);
      });
    });

    await check('photo delegation fixes: the delegate of an approver who has not decided opens the photo, and once someone decided for that approver a second delegate is refused while the one who decided keeps reading', async () => {
      await everyApprover(async ({ reg2, s, sent }) => {
        const late = await person('Late Delegate', approverRoles, units.fac.id);
        const other = await person('Other Delegate', approverRoles, units.fac.id);
        await delegate(reg2, late);
        await delegate(reg2, other);
        assert.deepEqual(await readable(late, s, sent), [true, true]);
        assert.deepEqual(await readable(other, s, sent), [true, true]);
        await decide(sent, late);
        const c = await db.getCase(sent.caseId);
        assert.ok(c.steps.flatMap((x) => x.decisions || []).some((d) => d.by === late.id && d.onBehalfOf === reg2.id));
        assert.deepEqual(await readable(late, s, sent), [true, true]);
        if (c.status === 'pending') assert.deepEqual(await readable(other, s, sent), [false, false]);
      });
    });
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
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
  photoDelegationFixChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { photoDelegationFixChecks };
