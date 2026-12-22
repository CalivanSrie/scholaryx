'use strict';

const assert = require('node:assert/strict');

const DAY = 864e5;
const isoDay = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

async function gradeFixChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section, mails } = w;
  const L = require('../../server/lib/grades/lock');
  const S = require('../../server/lib/grades/scale');
  const I = require('../../server/lib/imports');
  require('../../server/lib/grades/imports');
  const { DEFS } = require('../../server/lib/approvals/grades');
  const prove = async () => {};
  const refused = async (p, code, status) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    if (code) assert.equal(err.code, code, `${err.code} ${err.message}`);
    if (status) assert.equal(err.status, status);
    return err;
  };
  const hidden = async (p) => {
    const err = await refused(p);
    assert.ok(err.status === 404 || err.status === 403, `hidden: ${err.status} ${err.code}`);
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
  const sheet = (s) => db.getGradeSheet(s.id);
  const publish = async (s, letters) => {
    await fill(s, letters);
    const { caseId } = await submit(s);
    await decide('head', caseId);
    await decide('registrar', caseId);
    assert.equal((await sheet(s)).status, 'published', `${s.id} published`);
    return db.listGrades({ sectionId: s.id });
  };
  const confirm = async () => {
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
  };
  const person = async (sid, roles, home = w.units.dept.id) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await confirm();
    return id;
  };
  const setRoles = async (id, roles) => {
    await db.updateUser(id, { roles });
    await w.access.reload(db);
  };
  const ctxOf = async (who) => ({ db, user: await user(who), access: w.access, settings: w.settings, state: {} });
  const spy = (name, calls) => {
    const orig = db[name];
    db[name] = async (...args) => {
      calls.push([name, args[0] || {}]);
      return orig.apply(db, args);
    };
    return () => { db[name] = orig; };
  };
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });

  try {
    await check('grades fixes C1 C3: the I to F job never mails a student about a locked course and leaves a grade with an open change alone', async () => {
      const a = await section('GR101', { students: ['student', 'student2'] });
      const listA = await publish(a, { student: 'I', student2: 'A' });
      const b = await section('GR102', { students: ['student', 'student2'] });
      const listB = await publish(b, { student: 'A', student2: 'I' });
      const gradeA = listA.find((x) => x.userId === ids.student);
      const gradeB = listB.find((x) => x.userId === ids.student2);
      const { change } = await g.createChange(await user('teacher'), { sectionId: b.id, items: [{ userId: ids.student2, to: 'B', reason: 'Work handed in' }] }, { prove });
      L.useLock({ key: 'fix.c1', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === a.id)) });
      try {
        const from = mails.length;
        await g.incompleteJob();
        assert.equal((await db.getGrade(gradeA.id)).letter, 'F', 'the rule is still applied');
        const sent = mails.slice(from);
        assert.ok(!sent.some((m) => m.to === ids.student), 'no mail to the student about a locked course');
        assert.ok(sent.some((m) => m.to === ids.teacher), 'the teachers are mailed');
        assert.equal((await db.getGrade(gradeB.id)).letter, 'I', 'a grade with an open change stays');
        assert.equal((await db.getGradeChange(change.id)).status, 'pending');
      } finally {
        L.dropLock('fix.c1');
      }
    });

    await check('grades fixes C2: a score or grade import commit checks the teacher, the open sheet and the sheet version again, and the store refuses entries on a sheet that is not open', async () => {
      const type = I.getType('grade-letters');
      const s = await section('GR103', { teachers: ['teacher', 'teacher2'] });
      await fill(s, { student: 'B' });
      const first = await sheet(s);
      const value = () => ({ sectionId: s.id, userId: ids.student2, letter: 'A', reason: '', entryVersion: 0, sheetVersion: first.version });
      const entryOf = async (k) => (await db.listGradeEntries(s.id)).find((e) => e.userId === ids[k]);
      await db.saveSection({ ...s, teacherIds: [ids.teacher2] });
      try {
        const out = await type.commit([{ line: 2, value: value() }], await ctxOf('teacher'));
        assert.ok(out.errors.some((e) => e.line === 2), 'a teacher taken off the section is refused');
        assert.equal(await entryOf('student2'), undefined);
      } finally {
        await db.saveSection({ ...s, teacherIds: [ids.teacher, ids.teacher2] });
      }
      const t = await user('teacher');
      await g.update(t, s.id, { version: first.version, showScores: true });
      const stale = await type.commit([{ line: 3, value: value() }], await ctxOf('teacher'));
      assert.ok(stale.errors.some((e) => e.line === 3 && e.code === 'entry_changed'), 'the sheet changed since the preview');
      assert.equal(await entryOf('student2'), undefined);
      await fill(s, { student2: 'A' });
      await submit(s);
      const locked = await sheet(s);
      const before = await entryOf('student');
      await assert.rejects(db.saveGradeEntries(s.id, { sheetVersion: locked.version, items: [{ entry: { userId: ids.student, letter: 'F' }, expectedVersion: before.version }] }), (e) => e.code === 'SCX_CONFLICT');
      assert.equal((await entryOf('student')).letter, 'B');
      await g.withdraw(t, s.id);
    });

    await check('grades fixes G1: a paused or out-of-scope assignee and a creator who lost the right no longer read the draft sheet or the grade change', async () => {
      const extra = await person('grfix-head', [at('department_head', w.units.dept.id)]);
      const s = await section('GR104');
      await fill(s, { student: 'A', student2: 'B' });
      await submit(s);
      const head = await user('head');
      assert.ok((await g.view(head, s.id)).entries.length, 'the assignee reads the sheet');
      assert.ok((await g.view(await user(extra), s.id)).entries.length);
      w.access.useHolds((u) => (u && u.id === ids.head ? Date.now() + 3600e3 : 0));
      try {
        await hidden(g.view(head, s.id));
      } finally {
        w.access.useHolds(() => 0);
      }
      await setRoles(extra, [at('department_head', w.units.dept2.id)]);
      await hidden(g.view(await user(extra), s.id));
      await g.withdraw(await user('teacher'), s.id);

      const p = await section('GR105', { teachers: ['teacher', 'teacher2'] });
      await publish(p, { student: 'C', student2: 'C' });
      const t = await user('teacher');
      const { change } = await g.createChange(t, { sectionId: p.id, items: [{ userId: ids.student, to: 'B', reason: 'Re-marked' }] }, { prove });
      assert.equal((await g.changeView(t, change.id)).change.items[0].to, 'B');
      assert.equal((await g.changeView(head, change.id)).change.items[0].to, 'B');
      await db.saveSection({ ...p, teacherIds: [ids.teacher2] });
      try {
        await hidden(g.changeView(await user('teacher'), change.id));
      } finally {
        await db.saveSection({ ...p, teacherIds: [ids.teacher, ids.teacher2] });
      }
      w.access.useHolds((u) => (u && u.id === ids.head ? Date.now() + 3600e3 : 0));
      try {
        await hidden(g.changeView(head, change.id));
      } finally {
        w.access.useHolds(() => 0);
      }
      await g.withdrawChange(t, change.id);
    });

    await check('grades fixes G2: the audit list of one student shows a scoped reviewer only the rows of sections in their units', async () => {
      const far = await section('GR106', { termId: '2567-2', teachers: ['teacherFar'], students: ['student'], unitId: w.units.dept2.id });
      await fill(far, { student: 'D' }, 'teacherFar');
      const near = await section('GR106', { students: ['student'] });
      await fill(near, { student: 'B' });
      const out = await g.auditList(await user('head'), new URLSearchParams({ userId: ids.student, limit: '200' }));
      assert.ok(out.items.some((x) => x.sectionId === near.id));
      assert.ok(!out.items.some((x) => x.sectionId === far.id), 'never a section outside the units');
      assert.equal(out.total, out.items.length);
    });

    await check('grades fixes G3: an earlier results import commit checks every student again, refuses the importer and duplicates, and never falls back to the top unit', async () => {
      const type = I.getType('grades-history');
      const two = await person('grfix-reg2', [at('registrar', w.units.dept.id), at('registrar', w.units.dept2.id)]);
      const dual = await person('grfix-dual', [at('student', w.units.dept.id), at('registrar', w.units.fac.id)]);
      assert.ok(w.access.can(await user(two), 'grades.manage', await user('student')));
      const row = (userId) => ({ userId, termId: '2566-1', courseCode: 'GR101', credits: 3, letter: 'B', unitId: w.units.dept.id });
      const count = () => db.countGradeChanges({ kind: 'import' });
      const before = await count();
      await refused(type.commit([{ line: 2, value: row(ids.student) }, { line: 3, value: { ...row(ids.student3), unitId: w.units.dept2.id } }], await ctxOf(two)), 'forbidden', 403);
      await setRoles(two, [at('registrar', w.units.dept2.id)]);
      const codes = async (p) => JSON.parse((await refused(p, 'import_has_errors', 409)).detail).map((e) => e.code);
      assert.deepEqual(await codes(type.commit([{ line: 2, value: row(ids.student) }], await ctxOf(two))), ['out_of_scope']);
      assert.deepEqual(await codes(type.commit([{ line: 2, value: row(dual) }], await ctxOf(dual))), ['own_request']);
      await db.createGrades([{ id: 'gr_fix_dup_0001', userId: ids.student2, termId: '2566-1', sectionId: null, courseCode: 'GR101', courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter: 'C', points: 2, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null }]);
      assert.deepEqual(await codes(type.commit([{ line: 2, value: row(ids.student2) }], await ctxOf('registrar'))), ['duplicate']);
      assert.equal(await count(), before, 'no import case started');
      const ok = await type.commit([{ line: 2, value: row(ids.student) }], await ctxOf('registrar'));
      assert.equal((await db.getCase(ok.caseId)).unitId, w.units.dept.id);
    });

    await check('grades fixes G4: with review and approval made parallel, a person who decided one step in an earlier round is not put on the other step', async () => {
      const steps = DEFS.find((d) => d[0] === 'grades.sheet')[2].map((x) => ({ ...x, parallel: true }));
      await db.saveWorkflowFlow({ type: 'grades.sheet', steps, updatedBy: ids.admin });
      const both = await person('grfix-both', [at('department_head', w.units.dept.id), at('registrar', w.units.fac.id)]);
      try {
        const s = await section('GR107');
        await fill(s, { student: 'A', student2: 'B' });
        const first = await submit(s);
        await decide(both, first.caseId);
        const c1 = await db.getCase(first.caseId);
        assert.ok(c1.steps.find((x) => x.stepId === 'review').decisions.some((d) => d.by === both));
        await decide('registrar', first.caseId, 'return', 'Check the totals');
        assert.equal((await sheet(s)).status, 'open');
        await setRoles(both, [at('registrar', w.units.fac.id)]);
        const second = await submit(s);
        const c2 = await db.getCase(second.caseId);
        const approve = c2.steps.find((x) => x.stepId === 'approve');
        assert.equal(approve.status, 'active');
        assert.ok(approve.assignees.length > 0);
        assert.ok(!approve.assignees.includes(both), 'the reviewer of round 1 is not an approver in round 2');
        assert.equal(await g.sheetEligible(c2, await user(both), { stepId: 'approve' }), false);
        await g.withdraw(await user('teacher'), s.id);
      } finally {
        await db.saveWorkflowFlow({ type: 'grades.sheet', steps: null, updatedBy: ids.admin });
      }
    });

    await check('grades fixes G5: a returned sheet drops the old scale, digest and seals, so it can be submitted again after the scale changed', async () => {
      const s = await section('GR108');
      await fill(s, { student: 'A', student2: 'B' });
      const { caseId } = await submit(s);
      await decide('head', caseId, 'return', 'Check student two');
      const back = await sheet(s);
      assert.equal(back.status, 'open');
      assert.deepEqual([back.scale, back.digest, back.signatures.length, back.caseId], [null, '', 0, null]);
      assert.ok(back.returned && back.returned.note);
      const before = S.settingsOf(w.settings);
      S.saveSettings(w.settings, { ...before, scale: before.scale.map((e) => (e.letter === 'A' ? { ...e, name: { en: 'Excellent', th: 'ดีเยี่ยมมาก' } } : e)), scaleVersion: before.scaleVersion + 1 });
      try {
        const again = await submit(s);
        assert.ok(again.caseId);
        await g.withdraw(await user('teacher'), s.id);
      } finally {
        S.saveSettings(w.settings, before);
      }
    });

    await check('grades fixes G7 G8: the student sees canAppeal until the window closes, then the appeal; a teacher taken off the section cannot decide it', async () => {
      const s = await section('GR109', { teachers: ['teacher', 'teacher2'] });
      await publish(s, { student: 'C', student2: 'B' });
      const grade = (await db.listGrades({ sectionId: s.id })).find((x) => x.userId === ids.student);
      const rowOf = async (viewer, out) => (out || await g.me(viewer)).terms.flatMap((x) => x.rows).find((r) => r.gradeId === grade.id);
      const student = await user('student');
      const open = await rowOf(student);
      assert.equal(open.appeal && open.appeal.canAppeal, true);
      assert.equal(open.appeal.until, new Date(Date.parse(grade.publishedAt) + S.settingsOf(w.settings).appealDays * DAY).toISOString());
      const staff = (await g.studentFor(await user('registrar'), ids.student)).terms.flatMap((x) => x.rows).find((r) => r.gradeId === grade.id);
      assert.equal(staff.appeal, null, 'staff never see the button');
      const { appeal } = await g.appeal(student, { gradeId: grade.id, reason: 'Please check part two' });
      const after = await rowOf(student);
      assert.deepEqual([after.appeal.id, after.appeal.status, after.appeal.caseId], [appeal.id, 'pending', appeal.caseId]);
      const c = await db.getCase(appeal.caseId);
      assert.equal(await g.changeEligible(c, await user('teacher')), true);
      await db.saveSection({ ...s, teacherIds: [ids.teacher2] });
      try {
        assert.equal(await g.changeEligible(c, await user('teacher')), false, 'no longer teaching the section');
      } finally {
        await db.saveSection({ ...s, teacherIds: [ids.teacher, ids.teacher2] });
      }
      const other = (await db.listGrades({ sectionId: s.id })).find((x) => x.userId === ids.student2);
      L.useLock({ key: 'fix.g8', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === s.id)) });
      try {
        const lockedRow = (await g.me(await user('student2'))).terms.flatMap((x) => x.rows).find((r) => r.gradeId === other.id);
        assert.equal(lockedRow.locked, true);
        assert.equal(lockedRow.appeal, null, 'a locked row offers no appeal');
      } finally {
        L.dropLock('fix.g8');
      }
    });

    await check('grades fixes G10 G11 G12: the unofficial transcript is never issued with a code, /me carries the repeat rule, the distribution defaults to the current term', async () => {
      const docgen = require('../../server/lib/docgen');
      const dg = docgen.createDocgen({ db, access: w.access, settings: w.settings, features: w.features });
      assert.ok(!(await dg.listTemplates({ issuable: true })).some((t) => t.key === 'transcript_unofficial'), 'not offered for issue');
      assert.ok((await dg.listTemplates()).some((t) => t.key === 'transcript_unofficial'), 'still listed for the template editor');
      await refused(dg.issue({ templateKey: 'transcript_unofficial', subjectUserId: ids.student, lang: 'en', fields: {}, issuedBy: await user('registrar'), source: 'staff' }), 'not_found', 404);
      assert.equal((await g.me(await user('student'))).repeat, 'latest');
      const dist = await g.distribution(await user('registrar'), new URLSearchParams(''));
      assert.ok(Array.isArray(dist.sections));
      assert.equal(dist.termId, await g.academics.currentTermId());
    });

    await check('grades fixes C4 C5: the tracker and the change list read one page in the query, scoped to the units, with true totals', async () => {
      const calls = [];
      const undo = [spy('listSectionEnrollments', calls), spy('listSections', calls), spy('listGradeChanges', calls)];
      try {
        const reg = await user('registrar');
        const out = await g.tracker(reg, new URLSearchParams({ termId: '2567-1', limit: '5' }));
        assert.ok(out.items.length <= 5);
        assert.equal(Object.values(out.counts).reduce((a, b) => a + b, 0), out.total);
        const row = out.items.find((x) => x.sectionId === '2567-1|GR101|01') || (await g.tracker(reg, new URLSearchParams({ termId: '2567-1', limit: '200' }))).items.find((x) => x.sectionId === '2567-1|GR101|01');
        assert.equal(row.students, 2);
        assert.equal(row.status, 'published');
        const published = await g.tracker(reg, new URLSearchParams({ termId: '2567-1', status: 'published', limit: '200' }));
        assert.equal(published.total, out.counts.published);
        assert.ok(published.items.every((x) => x.status === 'published'));
        assert.ok(!calls.some(([n, f]) => n === 'listSectionEnrollments' && !f.sectionId && !f.userId), 'never every enrolment of the term');
        assert.ok(!calls.some(([n, f]) => n === 'listSections' && Number(f.limit) > 200), 'never every section');
        const far = await section('GR114', { termId: '2567-2', teachers: ['teacherFar'], students: ['student3'], unitId: w.units.dept2.id });
        await db.createGradeChange({ id: 'gc_fixfar00001', kind: 'change', sectionId: far.id, createdBy: ids.teacherFar, items: [], status: 'pending', caseId: null, digest: '', createdAt: new Date().toISOString() });
        calls.length = 0;
        const head = await user('head');
        const list = await g.listChanges(head, new URLSearchParams({ limit: '2' }));
        assert.ok(!calls.some(([n, f]) => n === 'listGradeChanges' && Number(f.limit) > 200), 'one page only');
        const all = await g.listChanges(head, new URLSearchParams({ limit: '200' }));
        assert.equal(list.total, all.items.length);
        assert.ok(!all.items.some((x) => x.id === 'gc_fixfar00001'), 'never a change outside the units');
      } finally {
        undo.forEach((f) => f());
      }
    });

    await check('grades fixes C6: a locked row counts in C.Register by the enrolment, never by its letter', async () => {
      const s = await section('GR110', { termId: '2567-2', students: ['student2'] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'audit', source: 'staff', by: 'check' });
      await publish(s, { student2: 'B' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      const termOf = (out) => out.terms.find((x) => x.termId === '2567-2');
      const student = await user('student');
      const open = termOf(await g.me(student));
      L.useLock({ key: 'fix.c6', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === s.id)) });
      try {
        const locked = termOf(await g.me(student));
        assert.equal(locked.term.register, open.term.register + 3);
      } finally {
        L.dropLock('fix.c6');
      }
    });

    await check('grades fixes C7: a grade sheet is published only with both a review and an approval seal, and a grades flow without those steps is neither saved nor used', async () => {
      const only = DEFS.find((d) => d[0] === 'grades.sheet')[2].filter((x) => x.id === 'approve');
      await refused(engine.saveFlow('grades.sheet', only, await user('admin')), null, 400);
      await db.saveWorkflowFlow({ type: 'grades.sheet', steps: only, updatedBy: ids.admin });
      try {
        const s = await section('GR111');
        await fill(s, { student: 'A', student2: 'B' });
        const { caseId } = await submit(s);
        assert.deepEqual((await db.getCase(caseId)).steps.map((x) => x.stepId), ['review', 'approve']);
        await g.withdraw(await user('teacher'), s.id);
      } finally {
        await db.saveWorkflowFlow({ type: 'grades.sheet', steps: null, updatedBy: ids.admin });
      }
      await db.saveCalendarEvent({ id: 'grfix-release', termId: '2567-3', kind: 'grade_release', name: { en: 'Release', th: 'ประกาศผล' }, startsOn: isoDay(10), endsOn: isoDay(12), unitId: null });
      try {
        const s = await section('GR111', { termId: '2567-3' });
        await fill(s, { student: 'A', student2: 'B' });
        const { caseId } = await submit(s);
        await decide('head', caseId);
        await decide('registrar', caseId);
        const sh = await sheet(s);
        assert.equal(sh.status, 'approved');
        await db.saveGradeSheet({ ...sh, signatures: sh.signatures.filter((x) => x.step !== 'review') }, { expectedVersion: sh.version });
        const r = await g.release(s.id);
        assert.equal(r.published, false);
        assert.notEqual((await sheet(s)).status, 'published');
      } finally {
        await db.deleteCalendarEvent('grfix-release');
      }
    });

    await check('grades fixes C8: a co-teacher who withdraws a sheet is the one recorded', async () => {
      const s = await section('GR112', { teachers: ['teacher', 'teacher2'] });
      await fill(s, { student: 'A', student2: 'B' });
      await submit(s);
      await g.withdraw(await user('teacher2'), s.id);
      const row = (await db.listGradeAudit({ sectionId: s.id })).find((x) => x.what === 'sheet' && x.from === 'submitted' && x.to === 'open');
      assert.equal(row.by, ids.teacher2);
    });

    await check('grades fixes C9 U3: the published grades export logs a view per student, leaves out the exporter and refuses to cut a long list silently', async () => {
      const type = I.getType('grades-published');
      const me = await user(await person('grfix-dual2', [at('student', w.units.dept.id), at('registrar', w.units.fac.id)]));
      const studentNo = (await user('student')).studentId;
      await db.createGrades([{ id: 'gr_fix_own_0001', userId: me.id, termId: '2567-1', sectionId: null, courseCode: 'GR113', courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter: 'A', points: 4, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null }]);
      const views = async () => (await db.listGradeViews({ studentId: ids.student, limit: 1000 })).length;
      const before = await views();
      const ctx = { db, user: me, access: w.access, settings: w.settings, state: {} };
      const rows = await type.exportRows(ctx, new URLSearchParams());
      assert.ok(rows.some((r) => r.student_id === studentNo));
      assert.ok(!rows.some((r) => r.student_id === me.studentId), 'never the exporter\'s own grades');
      assert.ok((await views()) > before, 'the student sees the export as a view');
      const real = db.listGrades;
      db.listGrades = async ({ limit = 200 } = {}) => Array.from({ length: limit }, (_, i) => ({ id: `gr_fake_${i}`, userId: ids.student, termId: '2567-1', courseCode: 'GR101', sectionId: null, credits: 3, letter: 'A', status: 'current' }));
      try {
        await refused(type.exportRows(ctx, new URLSearchParams()), 'export_too_large', 409);
      } finally {
        db.listGrades = real;
      }
    });

    await check('grades fixes U1: while grades are on, the student record export carries the computed GPAX and credits', async () => {
      await require('../../server/lib/records/migrate').grantRoles({ db, access: w.access, settings: w.settings });
      await confirm();
      const records = require('../../server/lib/approvals').attach(w.ctx).records;
      const reg = await user('registrar');
      const st = await user('student');
      const want = await g.resultsFor(reg, st);
      assert.ok(want && want.gpax !== null);
      const got = await records.exportValues(reg, st);
      assert.ok(got && got.keys.has('gpax'), 'the registrar sees the field');
      assert.deepEqual([got.values.gpax, got.values.creditsCounted, got.values.creditsEarned, got.resultsAsOf], [want.gpax, want.creditsCounted, want.creditsEarned, want.resultsAsOf]);
    });

    await check('grades fixes U2: the reminder goes once when the days left are at most the setting, even after a skipped day; 0 means on the due date', async () => {
      await db.saveTerm({ id: '2569-1', year: 2569, code: '1', name: { en: 'Semester 1/2569', th: 'ภาค 1/2569' }, kind: 'regular', startsOn: isoDay(-60), endsOn: isoDay(60), status: 'teaching' });
      const s = await section('GR113', { termId: '2569-1' });
      await db.saveCalendarEvent({ id: 'grfix-submit', termId: '2569-1', kind: 'grade_submission', name: { en: 'Grades due', th: 'ส่งเกรด' }, startsOn: isoDay(-5), endsOn: isoDay(2), unitId: null });
      const before = S.settingsOf(w.settings);
      const about = (from) => mails.slice(from).filter((m) => m.to === ids.teacher && m.text.includes('GR113'));
      try {
        S.saveSettings(w.settings, { ...before, remindDaysBefore: 3 });
        const first = mails.length;
        await g.remindDue();
        assert.equal(about(first).length, 1, 'two days left, the third day was skipped');
        const second = mails.length;
        await g.remindDue();
        assert.equal(about(second).length, 0, 'once');
        await db.saveCalendarEvent({ id: 'grfix-submit', termId: '2569-1', kind: 'grade_submission', name: { en: 'Grades due', th: 'ส่งเกรด' }, startsOn: isoDay(-5), endsOn: isoDay(0), unitId: null });
        S.saveSettings(w.settings, { ...before, remindDaysBefore: 0 });
        const third = mails.length;
        await g.remindDue();
        assert.equal(about(third).length, 1, '0 reminds on the due date');
        assert.ok(s.id);
      } finally {
        S.saveSettings(w.settings, before);
        await db.deleteCalendarEvent('grfix-submit');
      }
    });
    await check('grades fixes S12: the I to F days count from the local day the grade was published, not the UTC day', async () => {
      const AR = require('../../server/lib/academics/rules');
      const zone = AR.settingsOf(w.settings).timezone;
      const today = AR.today(zone);
      const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
      const localOne = (d) => {
        const guess = Date.parse(`${d}T01:00:00Z`);
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
        const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
        return new Date(guess - (shown - guess)).toISOString();
      };
      const s = await section('GR107', { termId: '2567-2', students: ['student'] });
      const [gr] = await publish(s, { student: 'I' });
      const published = localOne(day(-7));
      await db.updateGrade(gr.id, { publishedAt: published }, { expectedVersion: (await db.getGrade(gr.id)).version });
      const before = S.settingsOf(w.settings);
      try {
        S.saveSettings(w.settings, { ...before, incomplete: { toF: true, deadline: 'days', days: 7 } });
        await g.incompleteJob();
        assert.equal((await db.getGrade(gr.id)).letter, 'I', `published ${published} (${day(-7)} local), the seventh day is today (${today}), so it is not late yet`);
      } finally {
        S.saveSettings(w.settings, before);
      }
      const sid = await db.createUser({ studentId: 'grfix-asof', email: 'grfix-asof@example.org', name: 'As Of', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.units.dept.id, roles: [{ roleId: 'student', scopeUnitId: null }] });
      await db.createGrades([{ id: 'gr_asof_seed_0001', userId: sid.id, termId: '2567-2', sectionId: null, courseCode: 'GR113', courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter: 'B', points: 3, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: published, publishedBy: 'check', caseId: null }]);
      const asOf = await g.resultsFor(await user('registrar'), await db.findUserById(sid.id));
      assert.equal(asOf.resultsAsOf, day(-7), 'the record "results as of" date is the local day of publishing');
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeFixChecks };
