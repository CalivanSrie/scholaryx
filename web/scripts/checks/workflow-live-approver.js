'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const DAY = 864e5;
const HOUR = 36e5;

async function workflowLiveApproverChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { defineType } = require('../../server/lib/workflow/types');
  const { newUnitId } = require('../../server/lib/org');
  const w = await gradeWorld(root);
  const { db, engine, ids, user, units } = w;
  const prove = async () => {};
  const tomorrow = () => new Date(Date.now() + DAY).toISOString();
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  let n = 0;
  const person = async (label, roles, home = units.fac.id) => {
    n += 1;
    const sid = `wla${n}${label}`.slice(0, 30);
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    return id;
  };
  const student = async (label, advisorId = '') => {
    const id = await person(label, [at('student', units.dept.id)], units.dept.id);
    if (advisorId) await db.updateUser(id, { advisorId, advisorRecords: advisorId });
    return id;
  };
  const certificate = async (unitId = units.dept.id, subject = ids.student) => {
    const c = await engine.start({
      type: 'docgen.certificate', subjectUserId: subject, createdBy: subject, unitId,
      title: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, payload: { templateKey: 'transcript', lang: '', origin: '', fields: '' }, context: {},
    });
    assert.equal(c.steps[0].status, 'active');
    return c;
  };
  const enrolment = async (subject, unitId) => {
    const c = await engine.start({
      type: 'academics.enrolment', subjectUserId: subject, createdBy: subject, unitId,
      title: { en: 'Enrol', th: 'ลงทะเบียน' }, payload: { sectionId: 'x', termId: '2567-1', courseCode: 'GR101', credits: 3 }, context: {},
    });
    assert.equal(c.steps[0].stepId, 'advisor');
    assert.equal(c.steps[0].status, 'active');
    return c;
  };
  const inboxHas = async (who, caseId, eng = engine) => (await eng.inbox(await user(who))).items.some((x) => x.id === caseId);
  const shut = async (who, caseId, msg, eng = engine) => {
    await assert.rejects(eng.view(caseId, await user(who)), (e) => e.status === 404, `${msg}: view`);
    assert.equal(await inboxHas(who, caseId, eng), false, `${msg}: inbox`);
    const c = await db.getCase(caseId);
    const before = c.steps.reduce((k, s) => k + s.decisions.length, 0);
    await assert.rejects(eng.decide(caseId, await user(who), { action: 'approve', version: c.version, note: '' }, { prove }), (e) => e.status === 404, `${msg}: decide`);
    assert.equal((await db.getCase(caseId)).steps.reduce((k, s) => k + s.decisions.length, 0), before, `${msg}: no decision`);
  };
  const decidesFor = async (who, caseId, onBehalfOf, msg, eng = engine) => {
    const v = await eng.view(caseId, await user(who));
    assert.equal(v.can.decide, true, `${msg}: can decide`);
    assert.equal(v.can.onBehalfOf ? v.can.onBehalfOf.id : null, onBehalfOf, `${msg}: on behalf of`);
    assert.equal(await inboxHas(who, caseId, eng), true, `${msg}: inbox`);
    return v;
  };
  const lend = async (from, to) => engine.delegate(await user(from), { toUserId: to, endsAt: tomorrow() });

  try {
    await check('workflow live approver: an advisor step is decided by the advisor in person; a delegate who is a teacher or who only holds another right that can be handed on is not asked, and the registrar step after it is handed on and its details are shown to the delegate', async () => {
      const adv = await person('adv1', [at('teacher', units.dept.id)], units.dept.id);
      const peer = await person('peer1', [at('teacher', units.dept.id)], units.dept.id);
      const fin = await person('fin1', [at('finance', units.fac2.id)], units.fac2.id);
      const stu = await student('stu1', adv);
      const c = await enrolment(stu, units.fac2.id);
      assert.deepEqual(c.steps[0].assignees, [adv]);
      await lend(adv, peer);
      await lend(adv, fin);
      await shut(peer, c.id, 'teacher delegate of an advisor');
      await shut(fin, c.id, 'finance delegate of an advisor');
      await decidesFor(adv, c.id, null, 'the advisor himself');
      const after = await engine.decide(c.id, await user(adv), { action: 'approve', version: c.version, note: '' }, { prove });
      const dep = await person('dep1', [at('registrar', units.fac2.id)], units.fac2.id);
      const reg = after.steps.find((s) => s.stepId === 'registrar');
      assert.equal(reg.status, 'active');
      const first = reg.assignees[0];
      assert.ok(!reg.assignees.includes(dep));
      assert.ok(first, 'a registrar is asked');
      await lend(first, dep);
      const v = await decidesFor(dep, c.id, first, 'registrar delegate on the registrar step');
      assert.ok(v.details.length > 0, 'details shown to the delegate');
    });

    await check('workflow live approver: an advisor who is no longer the advisor, is switched off, on a personal hold or no longer a teacher cannot see or decide the advisor step', async () => {
      const adv = await person('adv2', [at('teacher', units.dept.id)], units.dept.id);
      const other = await person('adv2b', [at('teacher', units.dept.id)], units.dept.id);
      const stu = await student('stu2', adv);
      const c = await enrolment(stu, units.dept.id);
      await decidesFor(adv, c.id, null, 'before any change');
      await db.updateUser(stu, { advisorId: other, advisorRecords: other });
      await shut(adv, c.id, 'former advisor');
      await db.updateUser(stu, { advisorId: adv, advisorRecords: adv });
      await db.updateUser(adv, { active: false });
      await shut(adv, c.id, 'switched-off advisor');
      await db.updateUser(adv, { active: true });
      w.access.useHolds((u) => (u && u.id === adv ? Date.now() + DAY : 0));
      try {
        await shut(adv, c.id, 'advisor on a personal hold');
      } finally {
        w.access.useHolds(null);
      }
      await decidesFor(adv, c.id, null, 'after the hold');
      await db.updateUser(adv, { roles: [at('student', units.dept.id)] });
      await w.access.reload(db);
      await shut(adv, c.id, 'advisor who is no longer a teacher');
    });

    await check('workflow live approver: a registrar who lost the registrar role is no longer asked: the certificate is not found, not in the inbox and cannot be issued by them', async () => {
      const reg = await person('reg4', [at('registrar', units.fac.id)]);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(reg));
      await decidesFor(reg, c.id, null, 'registrar before the change');
      await db.updateUser(reg, { roles: [at('teacher', units.dept.id)] });
      await w.access.reload(db);
      await shut(reg, c.id, 'former registrar');
    });

    await check('workflow live approver: a registrar or delegate on a personal hold cannot see or decide a certificate until it ends, while a hold on a whole sign-in source does not stop them', async () => {
      const { createProtectedHolds } = require('../../server/lib/protected-holds');
      const reg = await person('reg5', [at('registrar', units.fac.id)]);
      const dep = await person('dep5', [at('registrar', units.top.id)], units.top.id);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(reg));
      await lend(ids.registrar, dep);
      const holds = createProtectedHolds({ db, settings: w.settings, access: w.access, log: { warn() {}, log() {} } });
      await holds.load();
      w.access.useHolds(holds.heldUntil);
      try {
        await holds.holdSource('mail', { fields: ['host'] });
        assert.equal(w.access.isHeld(await user(reg)), true, 'the source hold covers the registrar');
        await decidesFor(reg, c.id, null, 'registrar under a source hold');
        await decidesFor(dep, c.id, ids.registrar, 'delegate under a source hold');
        await holds.hold(reg, { reason: 'password_reset' });
        await holds.hold(dep, { reason: 'password_reset' });
        await shut(reg, c.id, 'registrar on a personal hold');
        await shut(dep, c.id, 'delegate on a personal hold');
      } finally {
        w.access.useHolds(null);
      }
      await decidesFor(reg, c.id, null, 'registrar after the hold');
      await decidesFor(dep, c.id, ids.registrar, 'delegate after the hold');
    });

    await check('workflow live approver: after a step escalates to the dean, a head of department who is the dean\'s delegate cannot decide for the dean; a delegate who is a dean can', async () => {
      let clock = Date.now();
      const map = new Map();
      defineType(map, 'checks.livehead', {
        feature: 'workflow',
        name: { en: 'Head check', th: 'ตรวจหัวหน้า' },
        defaultSteps: [{ id: 'head', name: { en: 'Head', th: 'หัวหน้า' }, approvers: [{ kind: 'role', roleId: 'department_head', scope: 'case' }], mode: 'all', slaHours: 1, escalateTo: { kind: 'role', roleId: 'dean', scope: 'case' } }],
      });
      const eng = createEngine({ db, access: w.access, settings: w.settings, now: () => clock, types: map, features: w.features });
      const stu = await student('stu6');
      const c = await eng.start({ type: 'checks.livehead', subjectUserId: stu, createdBy: stu, unitId: units.dept.id, title: { en: 'x', th: 'x' }, payload: {}, context: {} });
      assert.ok(c.steps[0].assignees.length >= 2);
      assert.ok(!c.steps[0].assignees.includes(ids.dean));
      clock += 3 * HOUR;
      await eng.runSla();
      const up = await db.getCase(c.id);
      assert.ok(up.steps[0].escalated.includes(ids.dean), 'escalated to the dean');
      const head3 = await person('head6', [at('department_head', units.dept.id)], units.dept.id);
      const dean2 = await person('dean6', [at('dean', units.fac.id)]);
      await eng.delegate(await user(ids.dean), { toUserId: head3, endsAt: new Date(clock + DAY).toISOString() });
      await eng.delegate(await user(ids.dean), { toUserId: dean2, endsAt: new Date(clock + DAY).toISOString() });
      await shut(head3, c.id, 'head of department for an escalated dean', eng);
      assert.equal((await db.getCase(c.id)).status, 'pending');
      await decidesFor(dean2, c.id, ids.dean, 'dean delegate', eng);
    });

    await check('workflow live approver: a dean who also heads a department is asked only as dean once a step escalates to them; a head of department as their delegate cannot decide for them, and after losing the dean role they cannot decide and the SLA run takes them off the step', async () => {
      let clock = Date.now();
      const map = new Map();
      defineType(map, 'checks.livehead2', {
        feature: 'workflow',
        name: { en: 'Head check', th: 'ตรวจหัวหน้า' },
        defaultSteps: [{ id: 'head', name: { en: 'Head', th: 'หัวหน้า' }, approvers: [{ kind: 'role', roleId: 'department_head', scope: 'case' }], mode: 'all', slaHours: 1, escalateTo: { kind: 'role', roleId: 'dean', scope: 'case' } }],
      });
      const eng = createEngine({ db, access: w.access, settings: w.settings, now: () => clock, types: map, features: w.features });
      const both = await person('dean11', [at('dean', units.fac.id), at('department_head', units.fac.id)]);
      const stu = await student('stu11');
      const c = await eng.start({ type: 'checks.livehead2', subjectUserId: stu, createdBy: stu, unitId: units.dept.id, title: { en: 'x', th: 'x' }, payload: {}, context: {} });
      assert.ok(!c.steps[0].assignees.includes(both));
      clock += 3 * HOUR;
      await eng.runSla();
      assert.ok((await db.getCase(c.id)).steps[0].escalated.includes(both), 'escalated to the dean');
      const head = await person('head11', [at('department_head', units.dept.id)], units.dept.id);
      await eng.delegate(await user(both), { toUserId: head, endsAt: new Date(clock + DAY).toISOString() });
      await shut(head, c.id, 'head of department for an escalated dean who also heads a department', eng);
      await decidesFor(both, c.id, null, 'the dean in person', eng);
      await db.updateUser(both, { roles: [at('department_head', units.fac.id)] });
      await w.access.reload(db);
      await shut(both, c.id, 'former dean who still heads a department', eng);
      await eng.runSla();
      const after = await db.getCase(c.id);
      assert.equal(after.status, 'pending');
      assert.ok(!after.steps[0].assignees.includes(both), 'taken off the step');
      assert.ok(!after.steps[0].escalated.includes(both), 'no longer escalated');
    });

    await check('workflow live approver: on types without their own eligibility the SLA run takes off people who are no longer approvers of the step and asks the current ones, never approving the step on its own', async () => {
      const regGone = await person('reg12', [at('registrar', units.fac.id)]);
      const cert = await certificate();
      assert.ok(cert.steps[0].assignees.includes(regGone));
      await db.updateUser(regGone, { roles: [at('teacher', units.dept.id)] });
      await w.access.reload(db);
      await engine.runSla();
      const cert2 = await db.getCase(cert.id);
      assert.ok(!cert2.steps[0].assignees.includes(regGone), 'former registrar taken off');
      assert.ok(cert2.steps[0].assignees.includes(ids.registrar), 'other registrars kept');
      assert.equal(cert2.steps[0].status, 'active');

      const adv = await person('adv12', [at('teacher', units.dept.id)], units.dept.id);
      const next = await person('adv12b', [at('teacher', units.dept.id)], units.dept.id);
      const stu = await student('stu12', adv);
      const en = await enrolment(stu, units.dept.id);
      await db.updateUser(stu, { advisorId: next, advisorRecords: next });
      await engine.runSla();
      const en2 = await db.getCase(en.id);
      assert.deepEqual(en2.steps[0].assignees, [next], 'the new advisor is asked');
      assert.equal(en2.steps[0].status, 'active');
      assert.equal(en2.steps[0].decisions.length, 0);
      await db.updateUser(next, { roles: [at('student', units.dept.id)] });
      await w.access.reload(db);
      await engine.runSla();
      const en3 = await db.getCase(en.id);
      assert.deepEqual(en3.steps[0].assignees, [], 'an advisor who is no longer a teacher is taken off');
      assert.equal(en3.steps[0].stuck, true);
      assert.equal(en3.status, 'pending');

      const map = new Map();
      defineType(map, 'checks.pruneall', {
        feature: 'workflow',
        name: { en: 'All heads', th: 'หัวหน้าทุกคน' },
        defaultSteps: [{ id: 'heads', name: { en: 'Heads', th: 'หัวหน้า' }, approvers: [{ kind: 'role', roleId: 'department_head', scope: 'case' }], mode: 'all' }],
      });
      const eng = createEngine({ db, access: w.access, settings: w.settings, types: map, features: w.features });
      const stu2 = await student('stu12b');
      let all = await eng.start({ type: 'checks.pruneall', subjectUserId: stu2, createdBy: stu2, unitId: units.dept.id, title: { en: 'x', th: 'x' }, payload: {}, context: {} });
      const heads = all.steps[0].assignees;
      assert.ok(heads.length >= 2);
      const last = heads[heads.length - 1];
      for (const id of heads.slice(0, -1)) all = await eng.decide(all.id, await user(id), { action: 'approve', version: all.version, note: '' }, { prove });
      await db.updateUser(last, { roles: [at('teacher', units.dept.id)] });
      await w.access.reload(db);
      await eng.runSla();
      const all2 = await db.getCase(all.id);
      assert.equal(all2.status, 'pending', 'not approved by the SLA run');
      assert.equal(all2.steps[0].status, 'active');
      assert.ok(!all2.steps[0].assignees.includes(last));
      assert.equal(all2.steps[0].stuck, true);
    });

    await check('workflow live approver: a university-wide registrar can be the delegate of a faculty registrar, and adding a faculty registrar later does not break a university registrar\'s delegation', async () => {
      const regRoot = await person('regRoot7', [at('registrar', units.top.id)], units.top.id);
      const c = await certificate();
      assert.ok(c.steps[0].assignees.includes(ids.registrar));
      assert.ok(!c.steps[0].assignees.includes(regRoot));
      await lend(ids.registrar, regRoot);
      await decidesFor(regRoot, c.id, ids.registrar, 'university registrar for a faculty registrar');
      const facX = await db.createOrgUnit({ id: newUnitId(), kind: 'faculty', parentId: (await db.listOrgUnits()).find((u) => u.code === 'gr-campus').id, code: 'wla-facx', name: { en: 'facx', th: 'facx' }, subtype: 'faculty', siteCode: '', active: true, sort: 9 });
      const deptX = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: facX.id, code: 'wla-deptx', name: { en: 'deptx', th: 'deptx' }, subtype: '', siteCode: '', active: true, sort: 9 });
      await w.access.reload(db);
      const c2 = await certificate(deptX.id);
      assert.ok(c2.steps[0].assignees.includes(regRoot));
      const regRoot2 = await person('regRoot7b', [at('registrar', units.top.id)], units.top.id);
      await person('regX7', [at('registrar', facX.id)], facX.id);
      await lend(regRoot, regRoot2);
      await decidesFor(regRoot, c2.id, null, 'university registrar after a faculty registrar was added');
      await decidesFor(regRoot2, c2.id, regRoot, 'delegate of a university registrar after a faculty registrar was added');
    });

    await check('workflow live approver: a delegate\'s inbox and summary over many certificates never list role holders and look people up a fixed number of times', async () => {
      const subject = await student('stu8');
      const made = [];
      for (let i = 0; i < 30; i += 1) made.push((await certificate(units.dept.id, subject)).id);
      const dep = await person('dep8', [at('registrar', units.fac.id)]);
      await lend(ids.registrar, dep);
      const calls = { listUsers: 0, findUserById: 0 };
      const orig = { listUsers: db.listUsers, findUserById: db.findUserById };
      db.listUsers = (...a) => { calls.listUsers += 1; return orig.listUsers.apply(db, a); };
      db.findUserById = (...a) => { calls.findUserById += 1; return orig.findUserById.apply(db, a); };
      let sum;
      try {
        sum = await engine.summary(await orig.findUserById.call(db, dep));
      } finally {
        db.listUsers = orig.listUsers;
        db.findUserById = orig.findUserById;
      }
      assert.ok(sum.waiting >= 30, `waiting ${sum.waiting}`);
      assert.equal(calls.listUsers, 0, 'role holders listed');
      assert.ok(calls.findUserById <= 5, `user lookups ${calls.findUserById}`);
      const items = (await engine.inbox(await user(dep), { limit: 50 })).items.map((x) => x.id);
      assert.ok(made.every((id) => items.includes(id)));
    });

    await check('workflow live approver: on a document request, a teacher asked to sign cannot hand the signing on; the delegate, even a teacher, gets not found and nothing in the inbox', async () => {
      const t = await person('sig9', [at('teacher', units.dept.id)], units.dept.id);
      const t2 = await person('sig9b', [at('teacher', units.dept.id)], units.dept.id);
      const stu = await student('stu9');
      const c = await engine.start({
        type: 'requests.document', subjectUserId: stu, createdBy: stu, unitId: units.dept.id,
        title: { en: 'Request', th: 'คำร้อง' }, payload: { requestId: 'none', content: 'v1' }, context: { signers: [t] },
      });
      assert.equal(c.steps[0].stepId, 'signers');
      assert.deepEqual(c.steps[0].assignees, [t]);
      await lend(t, t2);
      await shut(t2, c.id, 'delegate of a teacher asked to sign');
      await decidesFor(t, c.id, null, 'teacher asked to sign');
    });

    await check('workflow live approver: a type can mark a step as decided only in person; delegates of that step are not asked, while the same step on a type without the mark is handed on', async () => {
      const map = new Map();
      const steps = [{ id: 'reg', name: { en: 'Registrar', th: 'ทะเบียน' }, approvers: [{ kind: 'role', roleId: 'registrar', scope: 'case' }] }];
      defineType(map, 'checks.inperson', { feature: 'workflow', name: { en: 'In person', th: 'ด้วยตนเอง' }, defaultSteps: steps, personal: (s) => s.stepId === 'reg' });
      defineType(map, 'checks.handon', { feature: 'workflow', name: { en: 'Hand on', th: 'มอบได้' }, defaultSteps: steps });
      const eng = createEngine({ db, access: w.access, settings: w.settings, types: map, features: w.features });
      const reg = await person('reg10', [at('registrar', units.fac.id)]);
      const stu = await student('stu10');
      const start = (type) => eng.start({ type, subjectUserId: stu, createdBy: stu, unitId: units.dept.id, title: { en: 'x', th: 'x' }, payload: {}, context: {} });
      const own = await start('checks.inperson');
      const lent = await start('checks.handon');
      const dep = await person('dep10', [at('registrar', units.fac.id)]);
      assert.ok(own.steps[0].assignees.includes(reg));
      await eng.delegate(await user(reg), { toUserId: dep, endsAt: tomorrow() });
      await shut(dep, own.id, 'delegate on an in-person step', eng);
      await decidesFor(reg, own.id, null, 'registrar in person', eng);
      const v = await eng.view(lent.id, await user(dep));
      assert.equal(v.can.decide, true, 'delegate on an ordinary step');
      assert.ok(v.can.onBehalfOf && v.can.onBehalfOf.id !== dep);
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
  workflowLiveApproverChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { workflowLiveApproverChecks };
