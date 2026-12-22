'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused } = require('./records');

async function recordAssigneeRightsChecks({ check, root }) {
  const w = await world(root);
  const { db, records, access, units } = w;
  const { newUnitId } = require('../../server/lib/org');
  const keeper = require('../lib/grant-keeper');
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
    const id = `ray${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    await keeper.confirmHolders(db, made.id);
    await access.reload(db);
    return made.id;
  }
  const setRoles = async (id, roles) => {
    await db.updateUser(id, { roles });
    await keeper.confirmHolders(db, id);
    await access.reload(db);
  };
  const registrar = (label) => person(label, [at('ray_approver', units.fac.id)], units.fac.id);
  const pupil = (label, unit = units.dept) => person(label, [at('student', unit.id)], unit.id);
  const studentApprover = (label) => person(label, [at('student', units.dept.id), at('ray_approver', units.fac.id)], units.dept.id);
  const stepOf = (c) => c.steps.find((s) => s.stepId === 'registrar');
  const batch = async (maker, students) => {
    const out = await records.importBatch(await fresh(maker), await Promise.all(students.map(async (s) => ({ student: await fresh(s), values: { 'other.interests': 'imported' }, resultsAsOf: null }))));
    const rows = await db.listRecordChanges({ caseId: out.caseId, limit: 50 });
    assert.equal(rows.length, students.length);
    return { c: await db.getCase(out.caseId), rows, rowOf: (id) => rows.find((r) => r.userId === id) };
  };
  const putIn = async (caseId, id) => {
    const c = await db.getCase(caseId);
    const steps = c.steps.map((s) => (s.stepId === 'registrar' ? { ...s, assignees: [...new Set([...s.assignees, id])] } : s));
    await db.updateCase(caseId, { steps }, { expectedUpdatedAt: c.updatedAt });
  };
  const reads = async (who, row, others) => {
    const view = await records.changeView(await fresh(who), row.id);
    assert.equal(view.after['other.interests'], 'imported');
    assert.equal(view.rowsTotal, others);
    assert.ok(view.rows.every((r) => r.after['other.interests'] === 'imported'));
  };
  const shut = async (who, row, msg) => refused(records.changeView(await fresh(who), row.id), 404).catch((e) => { throw new Error(`${msg}: ${e.message}`); });

  await db.createRole({ id: 'ray_approver', name: { en: 'Record approver', th: 'Record approver' }, permissions: ['staff.requests', 'records.approve'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const deptB = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: units.fac.id, code: 'ray-deptb', name: { en: 'ray-deptb', th: 'ray-deptb' }, subtype: '', siteCode: '', active: true, sort: 9 });
  await access.reload(db);

  const wide = async (label) => {
    const maker = await registrar(`${label} Maker`);
    const reg = await registrar(`${label} Registrar`);
    const stuA = await pupil(`${label} Pupil A`);
    const stuB = await pupil(`${label} Pupil B`, deptB);
    const got = await batch(maker, [stuA, stuB]);
    assert.equal(got.c.status, 'pending');
    assert.equal(got.c.unitId, units.fac.id);
    assert.ok(stepOf(got.c).assignees.includes(reg));
    await reads(reg, got.rowOf(stuA), 1);
    return { ...got, reg, stuA, stuB };
  };

  try {
    await check('records assignee rights: an assignee of an import batch whose unit scope was narrowed below the batch reads no row of it', () => quiet(async () => {
      const { c, rows, rowOf, reg, stuA } = await wide('Narrowed');
      await setRoles(reg, [at('ray_approver', units.dept.id)]);
      assert.ok(access.can(await fresh(reg), 'records.approve', { orgUnitId: units.dept.id }), 'the narrowed assignee lost the right on the department too');
      assert.ok(stepOf(await db.getCase(c.id)).assignees.includes(reg));
      assert.equal(await records.eligible(await db.getCase(c.id), await fresh(reg)), false);
      await shut(reg, rowOf(stuA), 'the row of a student still in the narrowed scope to an assignee no longer eligible');
      for (const row of rows) await shut(reg, row, 'an import row to an assignee whose scope was narrowed');
    }));

    await check('records assignee rights: an assignee who lost the approve right reads no row of the batch', () => quiet(async () => {
      const { rows, reg } = await wide('Lost');
      await setRoles(reg, []);
      for (const row of rows) await shut(reg, row, 'an import row to an assignee who lost the right');
    }));

    await check('records assignee rights: an assignee who is switched off or on hold reads no row of the batch until they are back', () => quiet(async () => {
      const { rows, rowOf, reg, stuA } = await wide('Held');
      access.useHolds((u) => (u && u.id === reg ? Date.now() + 3600e3 : 0));
      try {
        for (const row of rows) await shut(reg, row, 'an import row to an assignee on hold');
      } finally {
        access.useHolds(() => 0);
      }
      await reads(reg, rowOf(stuA), 1);
      await db.updateUser(reg, { active: false });
      await access.reload(db);
      for (const row of rows) await shut(reg, row, 'an import row to a switched-off assignee');
    }));

    await check('records assignee rights: a student approver in a batch opened before the fix who is still an assignee reads no other row of it', () => quiet(async () => {
      const maker = await registrar('Old Batch Maker');
      const reg = await registrar('Old Batch Registrar');
      const stuReg = await studentApprover('Old Batch Student Registrar');
      const others = [await pupil('Old Batch Pupil 1'), await pupil('Old Batch Pupil 2', deptB)];
      const { c, rows, rowOf } = await batch(maker, [stuReg, ...others]);
      await putIn(c.id, stuReg);
      assert.ok(stepOf(await db.getCase(c.id)).assignees.includes(stuReg));
      for (const row of rows.filter((r) => r.userId !== stuReg)) await shut(stuReg, row, 'another student row to a student approver in the batch who is an assignee');
      const own = await records.changeView(await fresh(stuReg), rowOf(stuReg).id);
      assert.ok(!own.rows, 'the own row view lists other rows');
      await reads(reg, rowOf(others[0]), rows.length - 1);
    }));

    await check('records assignee rights: an assignee who still holds the right over the whole batch reads every row', () => quiet(async () => {
      const { rows, reg } = await wide('Kept');
      for (const row of rows) await reads(reg, row, rows.length - 1);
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
  recordAssigneeRightsChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { recordAssigneeRightsChecks };
