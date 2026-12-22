'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused, pdf } = require('./records');

const DAY = 864e5;

async function recordDelegationFixChecks({ check, root }) {
  const w = await world(root);
  const { db, records, engine, access, units, ids } = w;
  const { DEFS } = require('../../server/lib/approvals/records');
  const said = [];
  const consoleWas = { log: console.log, warn: console.warn, error: console.error };
  const quiet = async (fn) => {
    for (const k of Object.keys(consoleWas)) console[k] = (...parts) => said.push(parts.map(String).join(' '));
    try {
      return await fn();
    } finally {
      Object.assign(console, consoleWas);
    }
  };
  const at = (roleId, scopeUnitId) => ({ roleId, scopeUnitId });
  const fresh = (id) => db.findUserById(id);
  async function person(label, roles, home) {
    const id = `rdx${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    await require('../lib/grant-keeper').confirmHolders(db, made.id);
    await access.reload(db);
    return made.id;
  }
  const registrar = (label) => person(label, [at('rdx_approver', units.fac.id)], units.fac.id);
  const pupil = (label) => person(label, [at('student', units.dept.id)], units.dept.id);
  const decide = async (who, caseId) => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await fresh(who), { action: 'approve', version: c.version, note: 'checked' }, { prove: async () => {} });
  };
  const delegate = async (from, to) => engine.delegate(await fresh(from), { toUserId: to, endsAt: new Date(Date.now() + DAY).toISOString() });
  const stepOf = (c) => c.steps.find((s) => s.stepId === 'registrar');
  const allMode = async (type, fn) => {
    const steps = DEFS.find((d) => d[0] === type)[2].map((x) => ({ ...x, mode: 'all' }));
    await db.saveWorkflowFlow({ type, steps, updatedBy: ids.admin });
    try {
      return await fn();
    } finally {
      await db.saveWorkflowFlow({ type, steps: null, updatedBy: ids.admin });
    }
  };
  const evidenceChange = async (studentId) => {
    const s = await fresh(studentId);
    const file = (await records.saveEvidence(s, pdf())).evidence.id;
    return (await records.submit(s, { group: 'personal', values: { 'birth.date': '2000-01-15' }, evidenceFileId: file })).change;
  };
  const opened = async (label) => {
    const student = await pupil(label);
    const reg1 = await registrar(`${label} R1`);
    const reg2 = await registrar(`${label} R2`);
    const change = await allMode('record.evidence', () => evidenceChange(student));
    const c = await db.getCase(change.caseId);
    assert.equal(c.type, 'record.evidence');
    assert.equal(stepOf(c).mode, 'all');
    assert.ok(stepOf(c).assignees.includes(reg1) && stepOf(c).assignees.includes(reg2));
    return { student, reg1, reg2, change };
  };
  const reads = async (who, change) => {
    const view = await records.changeView(await fresh(who), change.id);
    assert.equal(view.after['birth.date'], '2000-01-15');
    assert.ok((await records.evidenceOf(await fresh(who), change.id)).buffer.length);
  };
  const shut = async (who, change, msg) => {
    await refused(records.changeView(await fresh(who), change.id), 404).catch((e) => { throw new Error(`${msg} (change): ${e.message}`); });
    await refused(records.evidenceOf(await fresh(who), change.id), 404).catch((e) => { throw new Error(`${msg} (evidence): ${e.message}`); });
  };
  const putIn = async (caseId, id) => {
    const c = await db.getCase(caseId);
    const steps = c.steps.map((s) => (s.stepId === 'registrar' ? { ...s, assignees: [...new Set([...s.assignees, id])] } : s));
    await db.updateCase(caseId, { steps }, { expectedUpdatedAt: c.updatedAt });
  };

  await db.createRole({ id: 'rdx_approver', name: { en: 'Record approver', th: 'ผู้อนุมัติระเบียน' }, permissions: ['staff.requests', 'records.approve'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await access.reload(db);

  try {
    await check('records delegation fixes: on an every-approver step, the delegate of an approver who already decided reads neither the change nor its evidence', () => quiet(async () => {
      const { reg1, change } = await opened('Decided Pupil');
      await decide(reg1, change.caseId);
      const c = await db.getCase(change.caseId);
      assert.equal(c.status, 'pending');
      assert.equal(stepOf(c).status, 'active');
      assert.ok(stepOf(c).assignees.includes(reg1));
      const late = await registrar('Late One');
      await delegate(reg1, late);
      await shut(late, change, 'the delegate of a decided approver');
      await reads(reg1, change);
    }));

    await check('records delegation fixes: the delegate of an approver a deputy already decided for reads neither the change nor its evidence', () => quiet(async () => {
      const { reg1, change } = await opened('Deputy Pupil');
      const deputy = await registrar('Deputy');
      await delegate(reg1, deputy);
      await decide(deputy, change.caseId);
      const c = await db.getCase(change.caseId);
      assert.equal(c.status, 'pending');
      assert.ok(stepOf(c).decisions.some((d) => d.by === deputy && d.onBehalfOf === reg1));
      const late = await registrar('Late Two');
      await delegate(reg1, late);
      await shut(late, change, 'the delegate of an approver decided for by a deputy');
      await reads(deputy, change);
    }));

    await check('records delegation fixes: the delegate of an approver who has not decided still reads the change and its evidence', () => quiet(async () => {
      const { reg1, reg2, change } = await opened('Open Pupil');
      await decide(reg1, change.caseId);
      const late = await registrar('Late Three');
      await delegate(reg2, late);
      await reads(late, change);
      await decide(late, change.caseId);
      const c = await db.getCase(change.caseId);
      assert.ok(stepOf(c).decisions.some((d) => d.by === late && d.onBehalfOf === reg2));
      await reads(late, change);
    }));

    await check('records delegation fixes: a delegation from the student of the case or from its creator opens nothing, even when they sit among the approvers', () => quiet(async () => {
      const subject = await person('Student Registrar X', [at('student', units.dept.id), at('rdx_approver', units.fac.id)], units.dept.id);
      await registrar('Subject Case R1');
      await registrar('Subject Case R2');
      const reg1 = await person('Creating Registrar', [at('registrar', units.fac.id)], units.fac.id);
      const own = await allMode('record.evidence', () => evidenceChange(subject));
      await putIn(own.caseId, subject);
      const late = await registrar('Late Four');
      await delegate(subject, late);
      await shut(late, own, 'the delegate of the student of the case');
      const student = await pupil('Created Pupil');
      const made = (await records.registry(await fresh(reg1), await fresh(student), { 'other.interests': 'from the registrar' })).change;
      const c = await db.getCase(made.caseId);
      assert.equal(c.createdBy, reg1);
      await putIn(made.caseId, reg1);
      const late2 = await registrar('Late Five');
      await delegate(reg1, late2);
      await refused(records.changeView(await fresh(late2), made.id), 404).catch((e) => { throw new Error(`the delegate of the creator: ${e.message}`); });
    }));

    await check('records delegation fixes: in an import batch on an every-approver step, the delegate of a decided approver sees no row, and the delegate of one who has not decided sees them all', () => quiet(async () => {
      const maker = await registrar('Import Maker');
      const reg1 = await registrar('Import R1');
      const reg2 = await registrar('Import R2');
      const students = [await pupil('Import A'), await pupil('Import B')];
      const out = await allMode('record.import', async () => records.importBatch(await fresh(maker), await Promise.all(students.map(async (s) => ({ student: await fresh(s), values: { 'other.interests': 'imported' }, resultsAsOf: null })))));
      const c0 = await db.getCase(out.caseId);
      assert.equal(stepOf(c0).mode, 'all');
      assert.ok(stepOf(c0).assignees.includes(reg1) && stepOf(c0).assignees.includes(reg2));
      await decide(reg1, out.caseId);
      assert.equal((await db.getCase(out.caseId)).status, 'pending');
      const rows = await db.listRecordChanges({ caseId: out.caseId, limit: 10 });
      const late = await registrar('Import Late One');
      await delegate(reg1, late);
      for (const row of rows) await refused(records.changeView(await fresh(late), row.id), 404).catch((e) => { throw new Error(`an import row to the delegate of a decided approver: ${e.message}`); });
      const late2 = await registrar('Import Late Two');
      await delegate(reg2, late2);
      const view = await records.changeView(await fresh(late2), rows[0].id);
      assert.equal(view.after['other.interests'], 'imported');
      assert.equal(view.rowsTotal, rows.length - 1);
    }));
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
  recordDelegationFixChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { recordDelegationFixChecks };
