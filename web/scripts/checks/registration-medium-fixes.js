'use strict';

const assert = require('node:assert/strict');

async function registrationMediumFixChecks({ check, root }) {
  const { regWorld } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, ids, decide, sec, status, units, reg, user } = w;
  const course = (code, credits = 3, prerequisites = []) => db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits, creditPattern: `${credits}(3-0-6)`, unitId: units.dept.id, prerequisites, description: {}, active: true });
  const isoDay = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
  const offerOf = async (who, sectionId) => (await db.listRegRequests({ userId: ids[who], source: 'waitlist', status: 'pending' })).find((r) => r.items.some((x) => x.sectionId === sectionId)) || null;

  try {
    await check('registration medium fix 7: removing a student whose confirmed waitlist offer waits for approval cancels the case, closes the offer and releases the seat', async () => {
      await course('RM301');
      const s = await sec('RM301', { seats: 1, schedule: [] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student3, status: 'enrolled', source: 'staff', by: 'check' });
      await reg.join(await user('student'), { sectionId: s.id, join: true });
      await db.removeEnrollment(s.id, ids.student3);
      await reg.waitlistJob();
      const offer = await offerOf('student', s.id);
      assert.ok(offer, 'the freed seat is offered');
      const confirmed = await reg.confirm(await user('student'), offer.id);
      const caseId = confirmed.request.caseId;
      assert.ok(caseId);
      await reg.move(await user('registrar'), s.id, { userId: ids.student, to: 'remove', reason: 'left the programme' });
      assert.equal((await db.getCase(caseId)).status, 'cancelled');
      assert.equal((await db.getRegRequest(offer.id)).status, 'withdrawn');
      assert.equal((await db.listSeatHolds({ requestId: offer.id })).length, 0, 'the held seat is released');
      assert.equal(await status(s.id, 'student'), null);
    });

    await check('registration medium fix 8: a rejected or returned waitlist offer takes the student off the waitlist, so the next run offers the seat to the next student', async () => {
      await course('RM302');
      const s = await sec('RM302', { seats: 1, schedule: [] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student3, status: 'enrolled', source: 'staff', by: 'check' });
      await reg.join(await user('student'), { sectionId: s.id, join: true });
      await reg.join(await user('student2'), { sectionId: s.id, join: true });
      await db.removeEnrollment(s.id, ids.student3);
      await reg.waitlistJob();
      const first = await offerOf('student', s.id);
      const confirmed = await reg.confirm(await user('student'), first.id);
      await decide('teacher', confirmed.request.caseId, 'reject', 'not this term');
      assert.equal((await db.getRegRequest(first.id)).status, 'rejected');
      assert.equal(await status(s.id, 'student'), null, 'the rejected student leaves the waitlist');
      await reg.waitlistJob();
      assert.equal(await offerOf('student', s.id), null, 'no new offer to the rejected student');
      const second = await offerOf('student2', s.id);
      assert.ok(second, 'the next student gets the seat');
      const again = await reg.confirm(await user('student2'), second.id);
      await decide('teacher', again.request.caseId, 'return', 'please check');
      assert.equal((await db.getRegRequest(second.id)).status, 'returned');
      assert.equal(await status(s.id, 'student2'), null, 'a returned offer leaves the waitlist too');
    });

    await check('registration medium fix 9: the waitlist job offers no seat while the add window of the section is closed, and offers it once the window opens', async () => {
      await db.saveTerm({ id: '2571-1', year: 2571, code: '1', name: { en: 'Semester 1/2571', th: 'ภาค 1/2571' }, kind: 'regular', startsOn: isoDay(-60), endsOn: isoDay(60), status: 'teaching' });
      await w.event('2571-1', 'withdraw', isoDay(-5), isoDay(5));
      await course('RM303');
      const s = await sec('RM303', { seats: 1, schedule: [], termId: '2571-1' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student3, status: 'enrolled', source: 'staff', by: 'check' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student2, status: 'waitlisted', source: 'registration', by: 'check' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student3, status: 'withdrawn', source: 'staff', by: 'check' });
      await reg.waitlistJob();
      assert.equal(await offerOf('student2', s.id), null, 'no offer while adding is closed');
      assert.equal((await db.listSeatHolds({ sectionId: s.id })).length, 0);
      assert.equal(await status(s.id, 'student2'), 'waitlisted', 'the student keeps the place');
      await w.event('2571-1', 'add_drop', isoDay(-1), isoDay(3));
      await reg.waitlistJob();
      assert.ok(await offerOf('student2', s.id), 'offered once the add window opens');
    });

    await check('registration medium fix 10: approving an add for a full section whose waitlist already reaches its maximum refuses the item with waitlist_full instead of waitlisting past the cap', async () => {
      await course('RM304');
      await course('RM305');
      const s = await sec('RM304', { seats: 0, schedule: [] });
      const free = await sec('RM305', { seats: 5, schedule: [] });
      w.regSettings({ waitlist: { enabled: true, max: 1, offerHours: 48 } });
      try {
        await db.setEnrollment({ sectionId: s.id, userId: ids.student2, status: 'waitlisted', source: 'registration', by: 'check' });
        const out = await w.submit('student', [{ action: 'add', sectionId: s.id }, { action: 'add', sectionId: free.id }]);
        await decide('teacher', out.caseId);
        if ((await db.getCase(out.caseId)).status === 'pending') await decide('registrar', out.caseId);
        const r = await db.getRegRequest(out.request.id);
        assert.deepEqual(r.items.map((x) => [x.sectionId, x.result, x.code]), [[s.id, 'refused', 'waitlist_full'], [free.id, 'applied', null]]);
        assert.equal(await status(s.id, 'student'), null);
        assert.equal((await db.listSectionEnrollments({ sectionId: s.id, status: 'waitlisted' })).length, 1);
      } finally {
        w.resetSettings();
      }
    });

    await check('registration medium fix 11: a make-up exam set for another student does not count as an exam clash, while a make-up exam set for the student still does', async () => {
      await course('RM306');
      await course('RM307');
      const a = await sec('RM306', { seats: 10, schedule: [] });
      const b = await sec('RM307', { seats: 10, schedule: [] });
      const day = isoDay(45);
      const slots = [
        { id: 'm1', sectionId: a.id, termId: '2569-1', kind: 'final', date: isoDay(44), start: '09:00', end: '11:00', status: 'published', published: { date: isoDay(44), start: '09:00', end: '11:00', forUserIds: [] } },
        { id: 'm2', sectionId: a.id, termId: '2569-1', kind: 'makeup', date: day, start: '09:00', end: '11:00', forUserIds: [ids.student2], status: 'published', published: { date: day, start: '09:00', end: '11:00', forUserIds: [ids.student2] } },
        { id: 'm3', sectionId: b.id, termId: '2569-1', kind: 'final', date: day, start: '10:00', end: '12:00', status: 'published', published: { date: day, start: '10:00', end: '12:00', forUserIds: [] } },
      ];
      db.listExamSlots = async ({ sectionIds }) => slots.filter((s) => sectionIds.includes(s.sectionId));
      try {
        const items = [{ action: 'add', sectionId: a.id }, { action: 'add', sectionId: b.id }];
        assert.ok(!(await w.cart('student', items)).checks.some((c) => c.code === 'exam_clash'), 'a make-up exam for another student is not a clash');
        assert.ok((await w.cart('student2', items)).checks.some((c) => c.code === 'exam_clash'), 'a make-up exam for this student is');
      } finally {
        delete db.listExamSlots;
        await w.cart('student', []);
        await w.cart('student2', []);
      }
    });

    await check('registration medium fix 12: a holder of registration.approve alone can export the registration results of their units, while the imports themselves stay with registration.manage', async () => {
      await course('RM308');
      const s = await sec('RM308', { seats: 10, schedule: [] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      await db.createRole({ id: 'rm_approver', name: { en: 'Registration approver', th: 'ผู้อนุมัติการลงทะเบียน' }, permissions: ['registration.approve'], builtIn: false });
      const approver = await db.createUser({ studentId: 'rmappr1', email: 'rmappr1@example.org', name: 'Reg Approver', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.fac.id, roles: [{ roleId: 'rm_approver', scopeUnitId: units.fac.id }] });
      await w.access.reload(db);
      require('../../server/lib/registration/imports');
      const routes = new Map();
      require('../../server/api/imports').register((m, p, fn) => routes.set(`${m} ${p}`, fn), { db, settings: w.settings, access: w.access, auth: {}, features: w.features });
      let body = '';
      const res = { writeHead() {}, setHeader() {}, end(b) { body = String(b || ''); } };
      await routes.get('GET /api/imports/:type/export')({ user: approver, req: {}, res, params: { type: 'registration-results' }, query: new URLSearchParams({ termId: '2569-1', format: 'csv' }) });
      assert.match(body, /RM308/, 'the export lists the results');
      const types = (await routes.get('GET /api/imports/types')({ user: approver, req: {}, query: new URLSearchParams() })).types.map((t) => t.key);
      assert.ok(!types.includes('registration-requests') && !types.includes('section-class-codes'), 'no import for an approver');
      await w.refused(routes.get('GET /api/imports/:type/export')({ user: approver, req: {}, res, params: { type: 'section-class-codes' }, query: new URLSearchParams({ termId: '2569-1' }) }), 'staff_only', 403);
      await w.refused(routes.get('GET /api/imports/:type/template')({ user: approver, req: {}, res, params: { type: 'registration-requests' }, query: new URLSearchParams() }), 'staff_only', 403);
      const page = require('node:fs').readFileSync(require('node:path').join(root, 'public/js/pages/registration-office.js'), 'utf8');
      assert.ok(page.includes("office ? 'imports'"), 'the exports tab shows for every registration office holder');
    });

    await check('registration medium fix 13: the add window shown to a student is the add/drop window while it is open, even when the registration window has ended, and the next window to come when none is open', async () => {
      await db.saveTerm({ id: '2572-1', year: 2572, code: '1', name: { en: 'Semester 1/2572', th: 'ภาค 1/2572' }, kind: 'regular', startsOn: isoDay(-60), endsOn: isoDay(60), status: 'registration' });
      await w.event('2572-1', 'registration', isoDay(-20), isoDay(-15));
      await w.event('2572-1', 'add_drop', isoDay(-1), isoDay(3));
      const open = await reg.windowsFor('2572-1', null);
      assert.deepEqual(open.add, { startsOn: isoDay(-1), endsOn: isoDay(3), open: true });
      await db.saveTerm({ id: '2572-2', year: 2572, code: '2', name: { en: 'Semester 2/2572', th: 'ภาค 2/2572' }, kind: 'regular', startsOn: isoDay(-60), endsOn: isoDay(60), status: 'registration' });
      await w.event('2572-2', 'registration', isoDay(-20), isoDay(-15));
      await w.event('2572-2', 'add_drop', isoDay(4), isoDay(9));
      assert.deepEqual((await reg.windowsFor('2572-2', null)).add, { startsOn: isoDay(4), endsOn: isoDay(9), open: false }, 'the window still to come');
    });

    await check('registration medium fix 14: with the grades system off a submitted or pass/fail grade sheet no longer refuses a withdrawal or shows the course as SU on the page or the result document', async () => {
      await course('RM309');
      const s = await sec('RM309', { seats: 10, schedule: [] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student2, status: 'enrolled', source: 'staff', by: 'check' });
      await db.saveGradeSheet({ ...(await w.grades.blankSheet(s)), status: 'submitted', mode: 'su' }, { expectedVersion: 0 });
      const student = await user('student2');
      const studyType = async () => (await reg.enrolledRows(student, '2569-1', { viewer: student })).rows.find((r) => r.sectionId === s.id).studyType;
      const docType = async () => {
        require('../../server/lib/registration/docgen');
        const src = require('../../server/lib/docgen').SOURCES.get('registration.table');
        const out = await src.resolve(student, { lang: 'en', db, access: w.access, settings: w.settings, features: w.features, fields: { termId: '2569-1' }, viewer: student });
        return out.rows.find((r) => r[0] === 'RM309')[2];
      };
      const items = [{ action: 'withdraw', sectionId: s.id }];
      assert.ok((await w.cart('student2', items)).checks.some((c) => c.code === 'grades_submitted'), 'grades on: refused');
      assert.equal(await studyType(), 'SU');
      assert.equal(await docType(), 'SU');
      w.off.add('grades');
      try {
        assert.ok(!(await w.cart('student2', items)).checks.some((c) => c.code === 'grades_submitted'), 'grades off: the grade sheet is not read');
        assert.equal(await studyType(), 'GD');
        assert.equal(await docType(), 'GD');
      } finally {
        w.off.delete('grades');
        await w.cart('student2', []);
      }
    });

    await check('registration medium fix 15: while registration is on no new academics.enrolment case is started, and the old type starts again once registration is off', async () => {
      await course('RM310');
      const s = await sec('RM310', { seats: 10, schedule: [] });
      const flow = require('../../server/lib/approvals').attach(w.ctx).enrolment;
      await w.refused(flow.start({ userId: ids.student3, sectionId: s.id }), 'not_found', 404);
      assert.equal((await db.listCases({ type: 'academics.enrolment', subjectUserId: ids.student3, limit: 10 })).length, 0);
      w.off.add('registration');
      try {
        const c = await flow.start({ userId: ids.student3, sectionId: s.id });
        assert.equal(c.type, 'academics.enrolment');
        await w.engine.cancel(c.id, await user('student3'));
      } finally {
        w.off.delete('registration');
      }
    });

    await check('registration medium fix 16: giving the built-in roles only rights that are not privileged reloads the role cache at once, so the new rights work without a second restart', async () => {
      const P = require('../../server/lib/permissions');
      const { grantRoles } = require('../../server/lib/registration/migrate');
      const def = P.BUILT_IN_ROLES.find((r) => r.id === 'teacher');
      const roles = [{ ...def, permissions: def.permissions.filter((k) => !['integrity.report', 'attendance.take', 'assignments.teach'].includes(k)) }];
      const fake = { listRoles: async () => roles, updateRole: async (id, patch) => Object.assign(roles.find((r) => r.id === id), patch), listUsers: async () => [] };
      let saved = {};
      const settings = { audit() {}, get: () => saved, getOverrides: () => saved, saveOverrides: (o) => { saved = o; } };
      let reloads = 0;
      const access = { reload: async () => { reloads += 1; }, assignmentsOf: () => [] };
      const changed = await grantRoles({ db: fake, access, settings });
      assert.equal(changed.length, 1, JSON.stringify(changed));
      assert.ok(roles[0].permissions.includes('integrity.report'));
      assert.ok(['integrity.report', 'attendance.take', 'assignments.teach'].every((k) => !P.PROTECTED.has(k)), 'none of them is privileged');
      assert.equal(reloads, 1, 'the role cache is reloaded');
    });

    await check('registration medium fix 18: a passing grade replaced by a later failing attempt no longer meets a prerequisite, while a counted pass still does', async () => {
      await course('RM390');
      await course('RM311', 3, ['RM390']);
      const s = await sec('RM311', { seats: 10, schedule: [] });
      const summary = require('../../server/lib/grades/summary');
      const real = summary.rowsFor;
      const row = (termId, earn, repeat) => ({ termId, courseCode: 'RM390', credits: 3, letter: earn ? 'D' : 'F', earn, locked: false, repeat });
      let rows = [row('2568-1', true, 'superseded'), row('2568-2', false, 'counted')];
      summary.rowsFor = async () => ({ rows });
      try {
        const items = [{ action: 'add', sectionId: s.id }];
        assert.ok((await w.cart('student', items)).checks.some((c) => c.code === 'missing_prerequisite'), 'the counted attempt failed');
        rows = [row('2568-1', false, 'superseded'), row('2568-2', true, 'counted')];
        assert.ok(!(await w.cart('student', items)).checks.some((c) => c.code === 'missing_prerequisite'), 'the counted attempt passed');
      } finally {
        summary.rowsFor = real;
        await w.cart('student', []);
      }
    });

    await check('registration medium fix 19: a registration import whose students no single unit of the importer covers is refused line by line at preview, and changed lines at saving come back as a list the import panel shows', async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/registration/imports');
      const type = imports.getType('registration-requests');
      await course('RM312');
      const s = await sec('RM312', { seats: 10, schedule: [] });
      const far = await db.createUser({ studentId: 'rmfar01', email: 'rmfar01@example.org', name: 'Far Student', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] });
      const both = await db.createUser({ studentId: 'rmboth1', email: 'rmboth1@example.org', name: 'Two Unit Registrar', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.dept.id, roles: [{ roleId: 'registrar', scopeUnitId: units.dept.id }, { roleId: 'registrar', scopeUnitId: units.dept2.id }] });
      await w.access.reload(db);
      const ctx = { db, settings: w.settings, access: w.access, user: both, state: {} };
      const near = await type.parseRow({ student_id: (await user('student')).studentId, term_id: '2569-1', section_id: s.id, action: 'add' }, ctx);
      const away = await type.parseRow({ student_id: 'rmfar01', term_id: '2569-1', section_id: s.id, action: 'add' }, ctx);
      assert.ok(near.value && away.value, JSON.stringify([near.errors, away.errors]));
      const items = [{ line: 2, value: near.value }, { line: 3, value: away.value }];
      assert.deepEqual((await type.checkAll(items, ctx)).map((e) => [e.line, e.code]), [[3, 'units_mixed']]);
      assert.deepEqual(await type.checkAll(items.slice(0, 1), ctx), [], 'one unit is fine');
      const B = require('../../server/lib/registration/blocks');
      B.useBlock({ key: 'rm_hold', feature: 'registration', blocked: async ({ studentId }) => (studentId === ids.student ? { code: 'fees_unpaid' } : null) });
      try {
        const err = await type.commit(items.slice(0, 1), ctx).catch((e) => e);
        assert.equal(err.code, 'import_has_errors');
        const list = JSON.parse(err.detail);
        assert.ok(Array.isArray(list), 'a plain list of lines');
        assert.deepEqual(list.map((e) => [e.line, e.code]), [[2, 'blocked']]);
      } finally {
        B.dropBlock('rm_hold');
      }
      assert.ok(far.id);
    });

    await check('registration medium fix 17: section search reads the sections of all matching courses in one query, a registration import reads each student, section, course and section list once, and the results export reads the students in batches', async () => {
      const calls = new Map();
      const spy = (name) => {
        const real = db[name];
        db[name] = async (...args) => {
          calls.set(name, [...(calls.get(name) || []), args[0]]);
          return real.apply(db, args);
        };
        return () => { db[name] = real; };
      };
      const count = (name, pick = () => true) => (calls.get(name) || []).filter(pick).length;
      const made = [];
      for (const code of ['RMS01', 'RMS02', 'RMS03']) {
        await course(code);
        made.push(await sec(code, { seats: 10, schedule: [] }));
      }
      const undo = ['listSections', 'findUserById', 'getSection', 'getCourse', 'listSectionEnrollments'].map(spy);
      try {
        const found = await reg.searchSections(await user('student'), new URLSearchParams({ termId: '2569-1', q: 'RMS' }));
        assert.equal(found.total, 3);
        assert.deepEqual(found.items.map((x) => x.courseCode), ['RMS01', 'RMS02', 'RMS03']);
        assert.equal(count('listSections'), 1, 'one query for every matching course');

        const imports = require('../../server/lib/imports');
        require('../../server/lib/registration/imports');
        const type = imports.getType('registration-requests');
        const registrar = await user('registrar');
        const student = await user('student2');
        const items = made.map((s, i) => ({ line: i + 2, value: { userId: student.id, orgUnitId: student.orgUnitId || null, termId: '2569-1', sectionId: s.id, courseCode: s.courseCode, action: 'add' } }));
        calls.clear();
        const out = await type.commit(items, { db, settings: w.settings, access: w.access, user: registrar, state: {} });
        assert.equal(out.pending, 3);
        assert.equal(count('findUserById', (id) => id === student.id), 1, 'the student is read once');
        assert.equal(count('listSectionEnrollments', (a) => a && a.sectionId && a.userId), 0, 'no per row enrolment query');
        await w.engine.cancel(out.caseId, registrar);

        for (const s of made) await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
        calls.clear();
        const rows = await imports.getType('registration-results').exportRows({ db, settings: w.settings, access: w.access, user: registrar, state: {} }, new URLSearchParams({ termId: '2569-1' }));
        assert.ok(rows.filter((r) => r.course_code.startsWith('RMS')).length >= 3);
        assert.equal(count('findUserById'), 0, 'the students are read in batches');
      } finally {
        undo.forEach((f) => f());
      }
    });

    await check('registration S12: credits with one decimal add up exactly, so 4.3 + 6 + 5.9 + 5.8 = 22 is not over a 22-credit limit', async () => {
      await db.saveTerm({ id: '2572-1', year: 2572, code: '1', name: { en: 'Semester 1/2572', th: 'ภาค 1/2572' }, kind: 'regular', startsOn: isoDay(-30), endsOn: isoDay(90), status: 'registration' });
      await w.event('2572-1', 'registration', isoDay(-5), isoDay(5));
      const items = [];
      for (const [code, credits] of [['RMD1', 4.3], ['RMD2', 6], ['RMD3', 5.9], ['RMD4', 5.8]]) {
        await course(code, credits);
        items.push({ action: 'add', sectionId: (await sec(code, { termId: '2572-1' })).id });
      }
      const out = await w.cart('student3', items, '2572-1');
      assert.deepEqual(out.checks.map((c) => c.code), [], 'no exception at exactly the limit');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { registrationMediumFixChecks };
