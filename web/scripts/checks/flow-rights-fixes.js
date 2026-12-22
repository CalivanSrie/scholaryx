'use strict';

const assert = require('node:assert/strict');

const DAY = 864e5;
const tomorrow = () => new Date(Date.now() + DAY).toISOString();

async function refusedWith(p, code, status) {
  let err = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `refused with ${code}`);
  if (code) assert.equal(err.code, code, `${err.code} ${err.message} ${err.detail || ''}`);
  if (status) assert.equal(err.status, status);
  return err;
}

async function gradeAppealChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
  const prove = async () => {};
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const publish = async (s, letters) => {
    const t = await user('teacher');
    const v = await g.view(t, s.id);
    const items = Object.entries(letters).map(([k, letter]) => ({ userId: ids[k] || k, version: 0, letter }));
    await g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items });
    const v2 = await g.view(t, s.id);
    const { caseId } = await g.submit(t, s.id, { version: v2.sheet.version, digest: v2.currentDigest }, { prove });
    await decide('head', caseId);
    await decide('registrar', caseId);
    return db.listGrades({ sectionId: s.id });
  };
  try {
    await check('flow rights F1: a teacher on a grade appeal cannot hand the named teacher step to another teacher by delegation', async () => {
      const s = await section('GR114', { teachers: ['teacher', 'teacher2'], students: ['student'] });
      const [mine] = await publish(s, { student: 'C' });
      const { appeal } = await g.appeal(await user('student'), { gradeId: mine.id, reason: 'Please re-check' });
      let c = await db.getCase(appeal.caseId);
      assert.ok(c.context.teachers.includes(ids.teacher2));
      await db.updateCase(c.id, { steps: c.steps.map((x) => ({ ...x, assignees: [ids.teacher] })) }, { expectedUpdatedAt: c.updatedAt });
      await engine.delegate(await user('teacher'), { toUserId: ids.teacher2, endsAt: tomorrow() });
      const v = await engine.view(appeal.caseId, await user('teacher2')).catch(() => null);
      assert.ok(!v || !v.can.decide, 'the delegate does not decide the named step');
      await assert.rejects(decide('teacher2', appeal.caseId, 'reject', 'no'), (e) => e.status === 403 || e.status === 404);
      c = await db.getCase(appeal.caseId);
      assert.equal(c.steps[0].decisions.length, 0);
      for (const d of await db.listDelegations({ fromUserId: ids.teacher })) await db.deleteDelegation(d.id);
    });
  } finally {
    w.cleanup && w.cleanup();
  }
}

async function requiredStepChecks({ check, root }) {
  const { examWorld } = require('./exams');
  const w = await examWorld(root);
  const { db, engine, flows, ids, user, refused, eligible, prove } = w;
  const types = () => engine.typeList();
  const stepsOf = async (type) => (await types()).find((t) => t.type === type).defaultSteps;
  const swap = async (type, id, change) => (await stepsOf(type)).map((s) => (s.id === id ? { ...s, ...change } : s));
  const byPerm = (permission) => [{ kind: 'permission', permission }];
  try {
    await check('flow rights F2: a flow edit that changes who approves a required step, adds an escalation to it or turns its proof off is refused for every system', async () => {
      const admin = await user('admin');
      const edits = [
        ['assist.request', 'assist', { approvers: byPerm('workflow.manage') }],
        ['exams.publish', 'approve', { approvers: byPerm('workflow.manage') }],
        ['absences.termleave', 'registrar', { approvers: byPerm('workflow.manage') }],
        ['absences.class', 'teacher', { approvers: byPerm('absences.manage') }],
        ['absences.makeup', 'registrar', { requireProof: false }],
        ['competency.results', 'approve', { approvers: byPerm('competency.manage') }],
        ['graduation.apply', 'registrar', { approvers: byPerm('graduation.view') }],
        ['standing.term', 'registrar', { approvers: [{ kind: 'role', roleId: 'dean', scope: 'case' }] }],
        ['transfer.request', 'registrar', { escalateTo: { kind: 'permission', permission: 'workflow.manage' } }],
        ['integrity.case', 'decide', { approvers: [...byPerm('integrity.decide'), ...byPerm('workflow.manage')] }],
      ];
      for (const [type, id, change] of edits) {
        await refused(engine.saveFlow(type, await swap(type, id, change), admin), 'required_steps', 400);
      }
      const renamed = await engine.saveFlow('assist.request', await swap('assist.request', 'assist', { name: { en: 'Assistance office', th: 'หน่วยช่วยเหลือ' }, slaHours: 24, mode: 'all' }), admin);
      assert.equal(renamed.custom, true, 'a new name, time limit or stricter mode is still saved');
      await engine.saveFlow('assist.request', null, admin);
    });

    await check('flow rights F2: a stored flow that hands a required step to workflow.manage is not used, so an admin cannot approve special assistance', async () => {
      const sneaky = await swap('assist.request', 'assist', { approvers: byPerm('workflow.manage') });
      await db.saveWorkflowFlow({ type: 'assist.request', steps: sneaky, updatedBy: ids.admin });
      try {
        assert.equal((await types()).find((t) => t.type === 'assist.request').custom, false);
        const out = await flows.assistance.create(await user('student3'), {
          needs: ['extra_time'], extraMinutes: 15, description: 'x', validFrom: w.isoDay(0), validTo: w.isoDay(100), consentShare: true,
        }, { prove });
        const c = await db.getCase(out.caseId);
        assert.deepEqual(c.steps.find((s) => s.stepId === 'assist').approvers, byPerm('assist.manage'));
        assert.equal(await eligible('admin', c.id), false);
        assert.ok(!c.steps[0].assignees.includes(ids.admin));
      } finally {
        await db.saveWorkflowFlow({ type: 'assist.request', steps: null, updatedBy: ids.admin });
      }
    });
  } finally {
    w.cleanup();
  }
}

async function docWorld(root) {
  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user } = w;
  require('../../server/lib/vault').initVault({ secret: (n) => w.settings.secret(n) || 'flow-rights-key', setSecret() {} });
  const routes = new Map();
  const dctx = { ...w.ctx, auth: { listSessions: () => [] }, config: {} };
  require('../../server/api/docgen').register((m, p, fn) => routes.set(`${m} ${p}`, fn), dctx);
  w.docgen = dctx.docgen;
  const req = { headers: {}, socket: {} };
  const res = () => ({ statusCode: 200, body: null, writeHead(s) { this.statusCode = s; }, end(b) { this.body = b; } });
  const statusOf = async (p) => {
    try {
      await p;
      return 200;
    } catch (e) {
      if (!e.status) throw e;
      return e.status === 403 ? `403 ${e.code}` : e.status;
    }
  };
  w.pdf = async (who, id) => statusOf(routes.get('GET /api/docgen/documents/:id/pdf')({ req, res: res(), user: await user(who), params: { id }, query: new URLSearchParams() }));
  w.listDocs = async (who, q = {}) => (await routes.get('GET /api/docgen/documents')({ user: await user(who), query: new URLSearchParams(q) })).documents.map((d) => d.id);
  w.revoke = async (who, id) => statusOf(routes.get('POST /api/docgen/documents/:id/revoke')({ req, user: await user(who), params: { id }, body: { reason: 'wrong copy' } }));
  w.person = async (sid, roles, home = w.units.fac.id) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    return id;
  };
  w.competencyReport = async (key = 'student') => {
    const c = w.competency;
    const reg = await user('registrar');
    const s = await user(key);
    let batch = (await c.createBatch(reg, { typeKey: 'english_exit', unitId: w.units.fac.id })).batch;
    batch = (await c.saveResults(reg, batch.id, { version: batch.version, items: [{ studentId: s.studentId, takenOn: '2026-01-10', parts: { part1: 60, part2: 50, part3: 45 } }] })).batch;
    const sent = await c.submit(reg, batch.id, { version: batch.version, digest: batch.currentDigest }, { prove: w.prove });
    await w.decide('registrar2', sent.caseId);
    const attempt = (await c.me(s)).tests[0].attempts[0];
    const { result } = await c.printable(s, attempt.id);
    return (await w.docgen.issue({ templateKey: 'competency_report', subjectUserId: s.id, lang: 'en', fields: { result_id: result.id }, issuedBy: s, origin: '' })).document.id;
  };
  w.ids = ids;
  return w;
}

async function docgenRightsChecks({ check, root }) {
  const w = await docWorld(root);
  const { db, ids, user } = w;
  try {
    await w.competency.seed();
    const doc = await w.competencyReport('student');
    const clerk = await w.person('fr-clerk', [{ roleId: 'staff', scopeUnitId: w.units.fac.id }]);

    await check('flow rights F3: an issued competency report is hidden from a docgen.issue holder without competency rights; a competency holder still reads it', async () => {
      assert.equal(w.access.can(await user(clerk), 'docgen.issue', await user('student')), true);
      assert.equal(await w.pdf(clerk, doc), 404);
      assert.ok(!(await w.listDocs(clerk)).includes(doc));
      assert.ok(!(await w.listDocs(clerk, { subjectUserId: ids.student })).includes(doc));
      assert.equal(await w.revoke(clerk, doc), 404);
      assert.equal(await w.pdf('registrar', doc), 200);
      assert.ok((await w.listDocs('registrar')).includes(doc));
      assert.equal(await w.pdf('student', doc), 200);
    });

    await check('flow rights F3: with the competency system off its issued reports are gone for staff and the student alike, and come back when it is on again', async () => {
      w.off.add('competency');
      try {
        assert.equal(await w.pdf('registrar', doc), 404);
        assert.ok(!(await w.listDocs('registrar')).includes(doc));
        assert.equal(await w.pdf('student', doc), 404);
        assert.ok(!(await w.listDocs('student')).includes(doc));
      } finally {
        w.off.delete('competency');
      }
      assert.equal(await w.pdf('student', doc), 200);
      assert.ok((await w.listDocs('student')).includes(doc));
    });

    await check('flow rights F4: revoking an issued transcript needs the same read right as opening it, and nobody revokes a document about themselves', async () => {
      const made = await w.docgen.issue({ templateKey: 'transcript_official', subjectUserId: ids.student2, lang: 'en', fields: {}, issuedBy: await user('registrar'), origin: '' });
      const id = made.document.id;
      assert.equal(await w.revoke(clerk, id), 404, 'no grades.view');
      const reg = ids.registrar;
      w.access.useHolds((u) => (u && u.id === reg ? Date.now() + DAY : 0));
      try {
        assert.equal(await w.revoke('registrar', id), 404, 'held');
      } finally {
        w.access.useHolds(null);
      }
      assert.equal((await db.getIssuedDocument(id)).revokedAt || null, null);
      const self = await w.docgen.issue({ templateKey: 'transcript_official', subjectUserId: ids.registrar, lang: 'en', fields: {}, issuedBy: await user('registrar2'), origin: '' });
      assert.equal(await w.revoke('registrar', self.document.id), '403 own_request');
      assert.equal((await db.getIssuedDocument(self.document.id)).revokedAt || null, null);
    });

    await check('flow rights F5: a held competency.manage holder cannot commit a competency import, issue a competency report or open one', async () => {
      const I = require('../../server/lib/imports');
      require('../../server/lib/competency/imports');
      const type = I.getType('competency-results');
      const reg = ids.registrar;
      const before = (await db.listCompetencyBatches({ typeKey: 'english_entry', limit: 200 })).length;
      const items = [{ line: 2, value: { userId: ids.student2, studentId: (await user('student2')).studentId, orgUnitId: w.units.dept.id, typeKey: 'english_entry', takenOn: '2026-01-11', parts: { part1: 10, part2: 10, part3: 10 } } }];
      const s = await user('student');
      const attempt = (await w.competency.me(s)).tests[0].attempts[0];
      w.access.useHolds((u) => (u && u.id === reg ? Date.now() + DAY : 0));
      try {
        const ctx = { db, user: await user('registrar'), access: w.access, settings: w.settings, state: {} };
        await assert.rejects(type.commit(items, ctx), (e) => e.status === 403 || e.status === 404);
        await assert.rejects(w.docgen.issue({ templateKey: 'competency_report', subjectUserId: s.id, lang: 'en', fields: { result_id: attempt.id }, issuedBy: await user('registrar'), origin: '' }), (e) => e.code === 'docgen_competency_hidden');
        assert.equal(await w.pdf('registrar', doc), 404);
      } finally {
        w.access.useHolds(null);
      }
      assert.equal((await db.listCompetencyBatches({ typeKey: 'english_entry', limit: 200 })).length, before, 'no batch was made while held');
      assert.equal(await w.pdf('registrar', doc), 200);
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

async function transferFlowChecks({ check, root }) {
  const { t4World } = require('./class-lists');
  const w = await t4World(root, 'frt');
  const { db, engine, ids, user, prove, decide } = w;
  const t = w.flows.transfer;
  const live = require('../../server/lib/transfer/live');
  const admin = await user('admin');
  const stepsOf = async () => (await engine.typeList()).find((x) => x.type === 'transfer.request').defaultSteps;
  const submit = async (key) => {
    const me = await user(key);
    const draft = await t.saveDraft(me, { version: ((await t.me(me)).draft || { version: 0 }).version, institution: { name: 'Old University', country: 'TH' }, items: [{ from: { code: 'Q1', name: 'Old Q1', credits: 3, letter: 'B', term: '1/2023' }, to: 'TC101' }] });
    return db.getCase((await t.submit(me, { version: draft.draft.version }, { prove })).request.caseId);
  };
  try {
    await db.updateUser(ids.student2, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
    await check('flow rights F6: a credit transfer flow with an added step reaches that step and its approver decides it instead of the case sticking', async () => {
      const base = await stepsOf();
      const extra = { ...base[1], id: 'office', name: { en: 'Records office', th: 'งานประวัติ' }, approvers: [{ kind: 'permission', permission: 'records.view' }] };
      await engine.saveFlow('transfer.request', [base[0], base[1], extra, base[2]], admin);
      try {
        const c = await submit('student');
        await decide('teacher', c.id);
        await decide('head', c.id);
        const now = await db.getCase(c.id);
        const s = now.steps.find((x) => x.stepId === 'office');
        assert.equal(s.status, 'active');
        assert.ok(s.assignees.includes(ids.office) && !s.stuck, 'the added step has a live approver');
        assert.equal(await t.eligible(now, await user('office'), { stepId: 'office' }), true);
        assert.equal(await t.eligible(now, await user('head'), { stepId: 'office' }), false);
        await decide('office', c.id);
        assert.equal((await db.getCase(c.id)).steps.find((x) => x.stepId === 'registrar').status, 'active');
      } finally {
        await engine.saveFlow('transfer.request', null, admin);
      }
    });

    await check('flow rights F6: parallel advisor and head steps let each of them see the case, and an escalated step accepts its escalation approver', async () => {
      const base = await stepsOf();
      await engine.saveFlow('transfer.request', [{ ...base[0], parallel: true }, { ...base[1], parallel: true }, base[2]], admin);
      try {
        const c = await submit('student2');
        assert.deepEqual(c.steps.filter((x) => x.status === 'active').map((x) => x.stepId), ['advisor', 'head']);
        assert.equal(await t.eligible(c, await user('teacher2'), null), true);
        assert.equal(await t.eligible(c, await user('head'), null), true);
        assert.equal(await t.eligible(c, await user('teacher'), null), false);
        assert.equal(await t.eligible(c, await user('head'), { stepId: 'advisor' }), false);
        const up = { ...c, steps: c.steps.map((x) => (x.stepId === 'head' ? { ...x, escalateTo: { kind: 'permission', permission: 'records.view' }, escalatedAt: new Date().toISOString() } : x)) };
        assert.equal(await t.eligible(up, await user('office'), { stepId: 'head' }), true);
        assert.equal(await t.eligible(c, await user('office'), { stepId: 'head' }), false);
      } finally {
        await engine.saveFlow('transfer.request', null, admin);
      }
    });

    await check('flow rights F7: a head of department whose unit is closed no longer decides a credit transfer or thesis step there', async () => {
      await db.updateUser(ids.student3, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      const c = await submit('student3');
      assert.equal(c.unitId, w.units.dept2.id);
      const far = await db.createUser({ studentId: 'frt-head-far', email: 'frt-head-far@example.org', name: 'Far Head', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: w.units.dept2.id, roles: [{ roleId: 'department_head', scopeUnitId: w.units.dept2.id }, { roleId: 't4_dept', scopeUnitId: w.units.fac2.id }] });
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const at = { ...c, steps: c.steps.map((x) => ({ ...x, status: x.stepId === 'head' ? 'active' : x.stepId === 'advisor' ? 'done' : 'waiting' })) };
      assert.equal(await t.eligible(at, await db.findUserById(far.id), { stepId: 'head' }), true);
      await db.updateOrgUnit(w.units.dept2.id, { active: false });
      await w.access.reload(db);
      try {
        assert.equal(await t.eligible(at, await db.findUserById(far.id), { stepId: 'head' }), false);
        const thesisCase = { ...at, type: 'thesis.topic' };
        assert.equal(live.roleLive(w.access, thesisCase, await db.findUserById(far.id), 'department_head'), false);
      } finally {
        await db.updateOrgUnit(w.units.dept2.id, { active: true });
        await w.access.reload(db);
      }
    });

    await check('flow rights F6: a renamed advisor or thesis advisor step stays out of delegation', async () => {
      const R = require('../../server/lib/workflow/types').REGISTRY;
      assert.equal(R.get('transfer.request').personal({ stepId: 'mentor', approvers: [{ kind: 'advisor' }] }), true);
      assert.equal(R.get('thesis.topic').personal({ stepId: 'supervisor', approvers: [{ kind: 'context', key: 'advisors' }] }), true);
      assert.equal(R.get('transfer.request').personal({ stepId: 'advisor', approvers: [{ kind: 'permission', permission: 'records.view' }] }), false);
    });
  } finally {
    w.close();
  }
}

async function flowRightsFixChecks({ check, root }) {
  await transferFlowChecks({ check, root });
  await gradeAppealChecks({ check, root });
  await requiredStepChecks({ check, root });
  await docgenRightsChecks({ check, root });
}

module.exports = { flowRightsFixChecks };
