'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused } = require('./records');

const DAY = 864e5;

async function recordImportRightsChecks({ check, root }) {
  const w = await world(root);
  const { db, records, engine, access, units } = w;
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
    const id = `rir${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    await require('../lib/grant-keeper').confirmHolders(db, made.id);
    await access.reload(db);
    return made.id;
  }
  const registrar = (label) => person(label, [at('rir_approver', units.fac.id)], units.fac.id);
  const pupil = (label) => person(label, [at('student', units.dept.id)], units.dept.id);
  const studentApprover = (label) => person(label, [at('student', units.dept.id), at('rir_approver', units.fac.id)], units.dept.id);
  const delegate = async (from, to) => engine.delegate(await fresh(from), { toUserId: to, endsAt: new Date(Date.now() + DAY).toISOString() });
  const stepOf = (c) => c.steps.find((s) => s.stepId === 'registrar');
  const batch = async (maker, students) => {
    const out = await records.importBatch(await fresh(maker), await Promise.all(students.map(async (s) => ({ student: await fresh(s), values: { 'other.interests': 'imported' }, resultsAsOf: null }))));
    const rows = await db.listRecordChanges({ caseId: out.caseId, limit: 50 });
    assert.equal(rows.length, students.length);
    return { c: await db.getCase(out.caseId), rows, rowOf: (id) => rows.find((r) => r.userId === id) };
  };
  const shut = async (who, row, msg) => refused(records.changeView(await fresh(who), row.id), 404).catch((e) => { throw new Error(`${msg}: ${e.message}`); });

  await db.createRole({ id: 'rir_approver', name: { en: 'Record approver', th: 'Record approver' }, permissions: ['staff.requests', 'records.approve'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await access.reload(db);

  try {
    await check('records import rights: a student approver whose own record is in an import batch, and the creator of the batch, are not approvers of it', () => quiet(async () => {
      const maker = await registrar('Batch Maker');
      const reg = await registrar('Batch Registrar');
      const stuReg = await studentApprover('Student Registrar');
      const other = await pupil('Batch Pupil');
      const { c } = await batch(maker, [stuReg, other]);
      assert.equal(c.status, 'pending');
      assert.ok(stepOf(c).assignees.includes(reg));
      assert.ok(!stepOf(c).assignees.includes(stuReg), 'the student approver in the batch is an assignee');
      assert.ok(!stepOf(c).assignees.includes(maker), 'the creator of the batch is an assignee');
      assert.equal(await records.eligible(c, await fresh(stuReg)), false);
      assert.equal(await records.eligible(c, await fresh(maker)), false);
      assert.equal(await records.eligible(c, await fresh(reg)), true);
    }));

    await check('records import rights: the delegate of a student approver in the batch reads no row of the batch', () => quiet(async () => {
      const maker = await registrar('Batch Maker 2');
      await registrar('Batch Registrar 2');
      const stuReg = await studentApprover('Student Registrar 2');
      const other = await pupil('Batch Pupil 2');
      const { c, rows, rowOf } = await batch(maker, [stuReg, other]);
      if (!stepOf(c).assignees.includes(stuReg)) {
        const steps = c.steps.map((s) => (s.stepId === 'registrar' ? { ...s, assignees: [...s.assignees, stuReg] } : s));
        await db.updateCase(c.id, { steps }, { expectedUpdatedAt: c.updatedAt });
      }
      const late = await registrar('Batch Late');
      await delegate(stuReg, late);
      for (const row of rows) await shut(late, row, 'an import row to the delegate of a student approver in the batch');
      await shut(late, rowOf(other), 'the other student row to the delegate of a student approver in the batch');
    }));

    await check('records import rights: a student approver in the batch who is a delegate of an approver reads no other row of the batch', () => quiet(async () => {
      const maker = await registrar('Batch Maker 3');
      const reg = await registrar('Batch Registrar 3');
      const stuReg = await studentApprover('Student Registrar 3');
      const other = await pupil('Batch Pupil 3');
      const { rowOf } = await batch(maker, [stuReg, other]);
      await delegate(reg, stuReg);
      await shut(stuReg, rowOf(other), 'another student row to a student approver in the batch acting as a delegate');
      const own = await records.changeView(await fresh(stuReg), rowOf(stuReg).id);
      assert.ok(!own.rows, 'the own row view lists other rows');
    }));

    await check('records import rights: approvers and their delegates who are not in the batch still read every row', () => quiet(async () => {
      const maker = await registrar('Batch Maker 4');
      const reg = await registrar('Batch Registrar 4');
      const students = [await pupil('Batch Pupil 4a'), await pupil('Batch Pupil 4b'), await pupil('Batch Pupil 4c')];
      const { rows } = await batch(maker, students);
      const late = await registrar('Batch Late 4');
      await delegate(reg, late);
      for (const who of [reg, late]) {
        const view = await records.changeView(await fresh(who), rows[0].id);
        assert.equal(view.after['other.interests'], 'imported');
        assert.equal(view.rowsTotal, rows.length - 1);
        assert.ok(view.rows.every((r) => r.after['other.interests'] === 'imported'));
      }
    }));

    await check('records import rights: opening an import batch as a delegate looks up delegations, users and eligibility once per user, not once per row', () => quiet(async () => {
      const maker = await registrar('Batch Maker 5');
      const reg = await registrar('Batch Registrar 5');
      const students = [];
      for (let i = 0; i < 8; i += 1) students.push(await pupil(`Batch Pupil 5-${i}`));
      const { rows } = await batch(maker, students);
      const late = await registrar('Batch Late 5');
      await delegate(reg, late);
      const viewer = await fresh(late);
      const counts = { listDelegations: 0, findUserById: 0, listRecordChanges: 0 };
      const was = {};
      for (const k of Object.keys(counts)) {
        was[k] = db[k];
        db[k] = (...args) => { counts[k] += 1; return was[k].apply(db, args); };
      }
      let view;
      try {
        view = await records.changeView(viewer, rows[0].id);
      } finally {
        Object.assign(db, was);
      }
      assert.equal(view.rowsTotal, rows.length - 1);
      assert.equal(counts.listDelegations, 1, `listDelegations ran ${counts.listDelegations} times`);
      assert.ok(counts.listRecordChanges <= 3, `listRecordChanges ran ${counts.listRecordChanges} times`);
      assert.ok(counts.findUserById <= rows.length + 3, `findUserById ran ${counts.findUserById} times for ${rows.length} rows`);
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
  recordImportRightsChecks({ check, root: path.resolve(__dirname, '..', '..') }).then(() => {
    for (const [mark, name] of results) if (mark !== 'ok') console.log(`FAIL ${name}`);
    console.log(`${results.filter(([m]) => m === 'ok').length}/${results.length} passed`);
    process.exit(results.some(([m]) => m !== 'ok') ? 1 : 0);
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { recordImportRightsChecks };
