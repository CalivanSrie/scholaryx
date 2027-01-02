'use strict';

const assert = require('node:assert/strict');

async function registrationFixChecks({ check, root }) {
  const { regWorld } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, ids, decide, submit, sec, status, units } = w;
  const course = (code, credits = 3) => db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits, creditPattern: `${credits}(3-0-6)`, unitId: units.dept.id, prerequisites: [], description: {}, active: true });
  const isoDay = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
  const B = require('../../server/lib/registration/blocks');

  try {
    await check('registration fix 1: approving a request checks the rules again, so a second request for the same course, credits over the limit together, a new block or a graded withdrawal is refused, while a closed window does not stop a late approval', async () => {
      await course('RF210');
      const s1 = await sec('RF210', { seats: 10, schedule: [] });
      await db.saveSection({ ...s1, id: '2569-1|RF210|02', section: '02' });
      const s2 = await db.getSection('2569-1|RF210|02');
      const r1 = await submit('student', [{ action: 'add', sectionId: s1.id }]);
      const r2 = await submit('student', [{ action: 'add', sectionId: s2.id }]);
      await decide('teacher', r1.caseId);
      await decide('registrar', r1.caseId);
      assert.equal(await status(s1.id, 'student'), 'enrolled');
      await w.refused(decide('teacher', r2.caseId), 'registration_changed', 409);
      assert.equal(await status(s2.id, 'student'), null, 'no second section of the same course');
      await decide('teacher', r2.caseId, 'reject', 'already registered');

      for (const code of ['RF211', 'RF212', 'RF213', 'RF214']) await course(code);
      const many = [];
      for (const code of ['RF211', 'RF212', 'RF213', 'RF214']) many.push(await sec(code, { seats: 10, schedule: [] }));
      w.settings.saveOverrides({ ...w.settings.getOverrides(), academics: { ...(w.settings.getOverrides().academics || {}), creditLimit: 9 } });
      try {
        const a = await submit('student2', many.slice(0, 2).map((s) => ({ action: 'add', sectionId: s.id })));
        const b = await submit('student2', many.slice(2).map((s) => ({ action: 'add', sectionId: s.id })));
        assert.deepEqual((await db.getRegRequest(b.request.id)).exceptions, [], 'each request alone is under the limit');
        await decide('teacher', a.caseId);
        await decide('registrar', a.caseId);
        await w.refused(decide('teacher', b.caseId), 'registration_changed', 409);
        assert.equal(await status(many[2].id, 'student2'), null, 'the head of department was not asked, so nothing is applied');
        await decide('teacher', b.caseId, 'reject', 'over the limit');
      } finally {
        const o = w.settings.getOverrides();
        delete o.academics;
        w.settings.saveOverrides({ ...o });
      }

      await course('RF215');
      const s5 = await sec('RF215', { seats: 10, schedule: [] });
      const blocked = await submit('student3', [{ action: 'add', sectionId: s5.id }]);
      B.useBlock({ key: 'rf_fees', feature: 'registration', blocked: async ({ studentId }) => (studentId === ids.student3 ? { code: 'fees_unpaid' } : null) });
      try {
        await w.refused(decide('teacherFar', blocked.caseId), 'registration_changed', 409);
      } finally {
        B.dropBlock('rf_fees');
      }
      await decide('teacherFar', blocked.caseId);

      await db.saveTerm({ id: '2570-1', year: 2570, code: '1', name: { en: 'Semester 1/2570', th: 'ภาค 1/2570' }, kind: 'regular', startsOn: isoDay(-30), endsOn: isoDay(90), status: 'registration' });
      const window = { id: 'rf-ev-1', termId: '2570-1', kind: 'registration', name: { en: 'registration', th: 'registration' }, startsOn: isoDay(-5), endsOn: isoDay(5), unitId: null };
      await db.saveCalendarEvent(window);
      await db.saveCalendarEvent({ ...window, id: 'rf-ev-2', kind: 'withdraw' });
      await course('RF216');
      const late = await sec('RF216', { seats: 10, schedule: [], termId: '2570-1' });
      const lateReq = await submit('student3', [{ action: 'add', sectionId: late.id }], '2570-1');
      await db.saveCalendarEvent({ ...window, startsOn: isoDay(-9), endsOn: isoDay(-8) });
      await decide('teacherFar', lateReq.caseId);
      await decide('registrarOut', lateReq.caseId);
      assert.equal(await status(late.id, 'student3'), 'enrolled', 'a request sent in time is approved after the window closed');

      const wd = await submit('student3', [{ action: 'withdraw', sectionId: late.id }], '2570-1');
      await db.saveGradeSheet({ ...(await w.grades.blankSheet(late)), status: 'submitted' }, { expectedVersion: 0 });
      await w.refused(decide('teacherFar', wd.caseId), 'registration_changed', 409);
      assert.equal(await status(late.id, 'student3'), 'enrolled', 'no withdrawal once the grades are submitted');
    });

    await check('registration fix 3: a registration import line follows the registration rules: a closed term, a student not studying, a graded withdrawal, a block and the same course twice are refused at preview, at saving and at approval', async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/registration/imports');
      const type = imports.getType('registration-requests');
      const registrar = await w.user('registrar');
      const ctx = () => ({ db, settings: w.settings, access: w.access, user: registrar, state: {} });
      const sid = async (k) => (await w.user(k)).studentId;
      const parse = async (k, termId, sectionId, action = 'add') => type.parseRow({ student_id: await sid(k), term_id: termId, section_id: sectionId, action }, ctx());
      const codeOf = (out) => (out.errors && out.errors[0] ? out.errors[0].code : null);

      await db.saveTerm({ id: '2568-2', year: 2568, code: '2', name: { en: 'Semester 2/2568', th: 'ภาค 2/2568' }, kind: 'regular', startsOn: isoDay(-200), endsOn: isoDay(-100), status: 'closed' });
      await course('RF220');
      const old = await sec('RF220', { termId: '2568-2', seats: 10, schedule: [] });
      assert.equal(codeOf(await parse('student', '2568-2', old.id)), 'term_not_open');

      await course('RF221');
      await course('RF222');
      const graded = await sec('RF221', { seats: 10, schedule: [] });
      await db.setEnrollment({ sectionId: graded.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      await db.saveGradeSheet({ ...(await w.grades.blankSheet(graded)), status: 'submitted' }, { expectedVersion: 0 });
      assert.equal(codeOf(await parse('student', '2569-1', graded.id, 'withdraw')), 'grades_submitted');
      assert.equal(codeOf(await parse('student', '2569-1', graded.id, 'add')), 'already_enrolled');

      const open = await sec('RF222', { seats: 10, schedule: [] });
      if (typeof db.saveStudentRecord === 'function') {
        await db.saveStudentRecord({ userId: ids.student2, open: { status: 'dismissed' }, sealed: '' }, { expectedVersion: 0 });
        assert.equal(codeOf(await parse('student2', '2569-1', open.id)), 'student_status');
        const rec = await db.getStudentRecord(ids.student2);
        await db.saveStudentRecord({ ...rec, open: { status: 'studying' } }, { expectedVersion: rec.version });
      }

      await db.saveSection({ ...open, id: '2569-1|RF222|02', section: '02' });
      const a = await parse('student2', '2569-1', open.id);
      const b = await parse('student2', '2569-1', '2569-1|RF222|02');
      assert.ok(a.value && b.value);
      const dup = await type.checkAll([{ line: 2, value: a.value }, { line: 3, value: b.value }], ctx());
      assert.deepEqual(dup.map((e) => [e.line, e.code]), [[3, 'duplicate_course']], 'one course in two sections for one student');

      B.useBlock({ key: 'rf_hold', feature: 'registration', blocked: async ({ studentId }) => (studentId === ids.student2 ? { code: 'fees_unpaid' } : null) });
      try {
        assert.equal(codeOf(await parse('student2', '2569-1', open.id)), 'blocked');
        const err = await type.commit([{ line: 2, value: a.value }], ctx()).catch((e) => e);
        assert.equal(err.code, 'import_has_errors', 'saving checks the rules again');
        assert.match(err.detail, /blocked/);
        const home = structuredClone(await db.findUserById(ids.student2));
        await db.updateUser(ids.student2, { orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] });
        await w.access.reload(db);
        try {
          const moved = await type.commit([{ line: 2, value: a.value }], ctx()).catch((e) => e);
          assert.deepEqual(JSON.parse(moved.detail).map((e) => e.code), ['out_of_scope'], 'nothing else is told about a student who left the units');
        } finally {
          await db.updateUser(ids.student2, { orgUnitId: home.orgUnitId, roles: home.roles });
          await w.access.reload(db);
        }
      } finally {
        B.dropBlock('rf_hold');
      }
      const made = await type.commit([{ line: 2, value: a.value }], ctx());
      B.useBlock({ key: 'rf_hold', feature: 'registration', blocked: async ({ studentId }) => (studentId === ids.student2 ? { code: 'fees_unpaid' } : null) });
      try {
        await w.refused(decide('registrar2', made.caseId), 'registration_changed', 409);
      } finally {
        B.dropBlock('rf_hold');
      }
      assert.equal(await status(open.id, 'student2'), null);
      await decide('registrar2', made.caseId);
      assert.equal(await status(open.id, 'student2'), 'enrolled');
    });

    await check('registration fix 6: a pending request whose enrolments changed can still be rejected or returned, and its seat hold is released', async () => {
      await course('RF201');
      await course('RF202');
      const a = await sec('RF201', { seats: 10, schedule: [] });
      const b = await sec('RF202', { seats: 10, schedule: [] });
      const one = await submit('student', [{ action: 'add', sectionId: a.id }]);
      await db.setEnrollment({ sectionId: a.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      await decide('teacher', one.caseId, 'reject', 'enrolled by the office');
      assert.equal((await db.getRegRequest(one.request.id)).status, 'rejected');
      assert.equal((await db.listSeatHolds({ requestId: one.request.id })).length, 0);
      const two = await submit('student', [{ action: 'add', sectionId: b.id }]);
      await db.setEnrollment({ sectionId: b.id, userId: ids.student, status: 'waitlisted', source: 'staff', by: 'check' });
      await decide('teacher', two.caseId, 'return', 'please check');
      assert.equal((await db.getRegRequest(two.request.id)).status, 'returned');
      assert.equal((await db.listSeatHolds({ requestId: two.request.id })).length, 0);
      await db.removeEnrollment(a.id, ids.student);
      await db.removeEnrollment(b.id, ids.student);
      assert.equal(await status(a.id, 'student'), null);
    });

    await check('registration fix 7: when the database fails while the seat of a rejected request is given back, the next try gives it back', async () => {
      await course('RF230');
      const s = await sec('RF230', { seats: 10, schedule: [] });
      const one = await submit('student', [{ action: 'add', sectionId: s.id }]);
      const held = async () => (await db.listSeatHolds({ requestId: one.request.id })).length;
      assert.equal(await held(), 1);
      const back = require('./registration-flow').inSteps(db);
      const real = db.releaseSeats;
      db.releaseSeats = async () => { throw new Error('the database went away'); };
      try {
        await decide('teacher', one.caseId, 'reject', 'full').catch(() => {});
      } finally {
        db.releaseSeats = real;
        back();
      }
      assert.deepEqual([(await db.getRegRequest(one.request.id)).status, await held()], ['rejected', 1]);
      await w.engine.runEffects();
      assert.equal(await held(), 0);
    });

    await check('registration fix 2: an import case cannot be decided by anyone whose own enrolment is a row of it, and each imported student holds their own seat', async () => {
      await course('RF203');
      const s = await sec('RF203', { seats: 5, schedule: [] });
      const registrar = await w.user('registrar');
      const row = (userId) => ({ userId, action: 'add', sectionId: s.id, courseCode: 'RF203', credits: 3, baseStatus: null });
      const r = await w.reg.startImport(registrar, [row(ids.student), row(ids.student2), row(ids.registrar2)], { unitId: units.fac.id, termId: '2569-1' });
      const c = await db.getCase(r.caseId);
      const def = w.engine.types.get('registration.import');
      assert.equal(await def.eligible(c, await w.user('registrar2'), { db, step: { stepId: 'registrar' } }), false, 'a row of the import is their own enrolment');
      assert.equal(await def.eligible(c, await w.user('both'), { db, step: { stepId: 'registrar' } }), true, 'another registrar of the unit decides it');
      const holds = await db.listSeatHolds({ requestId: r.id });
      assert.deepEqual(holds.map((h) => h.userId).sort(), [ids.student, ids.student2, ids.registrar2].sort(), 'one seat per imported student');
      assert.ok(!holds.some((h) => h.userId === registrar.id), 'no seat is held for the importer');
      assert.equal((await db.seatCounts([s.id]))[0].held, 3);
      const again = await w.reg.startImport(registrar, [row(ids.student3)], { unitId: units.fac.id, termId: '2569-1' });
      assert.deepEqual((await db.listSeatHolds({ requestId: again.id })).map((h) => h.userId), [ids.student3], 'a second import by the same person holds seats too');
      await w.engine.cancel(r.caseId, registrar);
      await w.engine.cancel(again.caseId, registrar);
      assert.equal((await db.seatCounts([s.id]))[0].held, 0);
    });

    await check('registration fix 4: a published probation standing of the latest term sends a cart over the probation credit limit to the head of department', async () => {
      require('../../server/lib/standing/blocks');
      await course('RF204');
      await course('RF205');
      const a = await sec('RF204', { seats: 10, schedule: [] });
      const b = await sec('RF205', { seats: 10, schedule: [] });
      const row = (termId, status, batchId) => ({ userId: ids.student3, termId, unitId: units.dept.id, status, gpax: 1.6, ca: 30, reasonCodes: [], batchId });
      await db.saveStandingRows([row('2567-1', 'normal', 'sb_rf_1'), row('2567-2', 'probation', 'sb_rf_2')]);
      await db.publishStanding('sb_rf_1');
      await db.publishStanding('sb_rf_2');
      w.regSettings({ probationMaxCredits: 3 });
      try {
        const items = [{ action: 'add', sectionId: a.id }, { action: 'add', sectionId: b.id }];
        const out = await w.cart('student3', items);
        assert.ok(out.checks.some((c) => c.code === 'probation_limit'), JSON.stringify(out.checks));
        assert.ok(out.cart.exceptions.includes('probation_limit'));
        w.off.add('academicStanding');
        assert.ok(!(await w.cart('student3', items)).checks.some((c) => c.code === 'probation_limit'), 'standing off, no probation check');
        w.off.delete('academicStanding');
        await db.saveStandingRows([row('2567-3', 'normal', 'sb_rf_3')]);
        await db.publishStanding('sb_rf_3');
        assert.ok(!(await w.cart('student3', items)).checks.some((c) => c.code === 'probation_limit'), 'a later normal standing lifts it');
      } finally {
        w.off.delete('academicStanding');
        w.resetSettings();
        await w.cart('student3', []);
      }
    });

    await check('registration fix 5: saving a class code import checks again that the account is not paused and that each section is still in its units', async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/registration/imports');
      const type = imports.getType('section-class-codes');
      await course('RF206');
      const s = await sec('RF206', { seats: 10, schedule: [] });
      const registrar = await w.user('registrar');
      const ctx = { db, settings: w.settings, access: w.access, user: registrar, state: {} };
      let saved = null;
      const tokens = { save: (id, r) => { saved = r; return 'rf5'; }, load: () => saved, consume: () => {} };
      const csv = Buffer.from(`section_id,class_code\n${s.id},rfcode1\n`);
      const prove = { prove: async () => {} };
      const moved = await imports.preview(type, csv, ctx, tokens);
      assert.ok(moved.token, JSON.stringify(moved.errors));
      await db.saveSection({ ...s, unitId: units.dept2.id });
      const err = await imports.commit(type, { token: moved.token, skipInvalid: false }, ctx, tokens, prove).catch((e) => e);
      assert.equal(err.code, 'import_has_errors', 'the section left the registrar\'s units');
      assert.match(err.detail, /out_of_scope/);
      assert.equal(await db.getSectionLink(s.id), null);
      await db.saveSection({ ...s, unitId: units.dept.id });
      const paused = await imports.preview(type, csv, ctx, tokens);
      assert.ok(paused.token);
      const held = w.access.isHeld;
      w.access.isHeld = (u) => Boolean(u) && u.id === registrar.id;
      try {
        const e2 = await imports.commit(type, { token: paused.token, skipInvalid: false }, ctx, tokens, prove).catch((e) => e);
        assert.equal(e2.status, 403, 'a paused account saves nothing');
      } finally {
        w.access.isHeld = held;
      }
      assert.equal(await db.getSectionLink(s.id), null);
      const ok = await imports.commit(type, { token: paused.token, skipInvalid: false }, ctx, tokens, prove);
      assert.equal(ok.created, 1);
      assert.equal((await db.getSectionLink(s.id)).classCode, 'rfcode1');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
  await transferImportFixChecks({ check, root });
}

async function transferImportFixChecks({ check, root }) {
  const { t4World } = require('./class-lists');
  const w = await t4World(root, 'rf');
  const { db, ids, user, units } = w;
  const imports = require('../../server/lib/imports');
  require('../../server/lib/transfer/imports');
  const type = imports.getType('transfer-credits');
  const ctxOf = async (who) => ({ db, settings: w.settings, access: w.access, user: await user(who), state: {} });
  const line = async (who, code, credits) => ({ student_id: (await user(who)).studentId, curriculum_id: w.curriculumId, course_code: code, credits, institution: 'Old University', country: 'TH' });

  try {
    await check('transfer import fix 2: an imported transferred course always carries the credits of the course, never the number written in the file', async () => {
      const office = await ctxOf('office');
      const wrong = await type.parseRow(await line('student', 'TC101', 30), office);
      assert.deepEqual(wrong.errors, [{ column: 'credits', code: 'not_course_credits' }]);
      const right = await type.parseRow(await line('student', 'TC101', 3), office);
      assert.ok(right.value, JSON.stringify(right.errors));
      const out = await type.commit([{ line: 2, value: { ...right.value, credits: 30 } }, { line: 3, value: { ...right.value, courseCode: 'TC102', credits: 30 } }], office);
      assert.equal(out.created, 1, JSON.stringify(out.errors));
      const r = (await db.listTransferRequests({ userId: ids.student, status: 'pending' }))[0];
      assert.deepEqual(r.items.map((i) => [i.to, i.credits, i.from.credits]), [['TC101', 3, 3], ['TC102', 3, 3]], 'the course credits, not the file');
      await w.flows.transfer.withdraw(await user('student'), r.id);
    });

    await check('transfer import fix 3: saving a transferred credit import checks again that each student is still in the importer\'s units', async () => {
      const office = await ctxOf('office');
      let saved = null;
      const tokens = { save: (id, r) => { saved = r; return 'rft'; }, load: () => saved, consume: () => {} };
      const csv = Buffer.from(`student_id,curriculum_id,course_code,credits,institution,country\n${(await user('student2')).studentId},${w.curriculumId},TC103,3,Old University,TH\n`);
      const seen = await imports.preview(type, csv, office, tokens);
      assert.ok(seen.token, JSON.stringify(seen.errors));
      await db.updateUser(ids.student2, { orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] });
      await w.access.reload(db);
      try {
        const err = await imports.commit(type, { token: seen.token, skipInvalid: false }, await ctxOf('office'), tokens, { prove: async () => {} }).catch((e) => e);
        assert.equal(err.code, 'import_has_errors', 'the student moved out of the importer\'s units');
        assert.match(err.detail, /out_of_scope/);
        assert.equal(await db.countTransferRequests({ userId: ids.student2, status: 'pending' }), 0);
      } finally {
        await db.updateUser(ids.student2, { orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] });
        await w.access.reload(db);
      }
      const ok = await imports.commit(type, { token: seen.token, skipInvalid: false }, await ctxOf('office'), tokens, { prove: async () => {} });
      assert.equal(ok.created, 1);
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { registrationFixChecks, transferImportFixChecks };
