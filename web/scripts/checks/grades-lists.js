'use strict';

const assert = require('node:assert/strict');

async function gradeListChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
  const I = require('../../server/lib/imports');
  require('../../server/lib/grades/imports');
  const prove = async () => {};
  const fill = async (s, letters, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    const items = Object.entries(letters).map(([k, letter]) => ({ userId: ids[k] || k, version: (v.entries.find((e) => e.userId === (ids[k] || k)) || { version: 0 }).version, letter }));
    return g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items });
  };
  const decide = async (who, caseId) => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action: 'approve', version: c.version, note: '' }, { prove });
  };
  const publish = async (s, letters) => {
    await fill(s, letters);
    const v = await g.view(await user('teacher'), s.id);
    const { caseId } = await g.submit(await user('teacher'), s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
    await decide('head', caseId);
    await decide('registrar', caseId);
    return db.listGrades({ sectionId: s.id });
  };
  const confirm = async () => {
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
  };
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  const person = async (sid, roles, home = w.units.dept.id) => {
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: sid, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    await confirm();
    return id;
  };
  const counting = (names) => {
    const calls = [];
    const undo = names.map((name) => {
      const orig = db[name];
      db[name] = async (...args) => {
        const out = await orig.apply(db, args);
        calls.push({ name, arg: args[0], out });
        return out;
      };
      return () => { db[name] = orig; };
    });
    return { calls, undo: () => undo.forEach((f) => f()), of: (name) => calls.filter((c) => c.name === name) };
  };
  const ctxOf = async (who) => ({ db, user: await user(who), access: w.access, settings: w.settings, state: {} });
  const all = (who, query = {}) => user(who).then((u) => g.listChanges(u, new URLSearchParams({ limit: '200', ...query })));
  const grade = (id, userId, termId, courseCode, letter = 'B') => ({ id, userId, termId, sectionId: null, courseCode, courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter, points: 3, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null });

  try {
    await check('grades lists F5: the change list and its total count only the changes the caller may see, and imports made before the unit column show to approvers by their case unit', async () => {
      const s = await section('GR107');
      await publish(s, { student: 'C', student2: 'C' });
      const far = await section('GR108', { termId: '2567-2', teachers: ['teacherFar'], students: ['student3'], unitId: w.units.dept2.id });
      const history = I.getType('grades-history');
      const out = await history.commit([{ line: 2, value: { userId: ids.student, termId: '2565-1', courseCode: 'GR101', credits: 3, letter: 'B', unitId: w.units.dept.id } }], await ctxOf('registrar'));
      const fresh = (await db.listGradeChanges({ caseId: out.caseId }))[0];
      assert.ok(fresh && fresh.kind === 'import');
      const made = new Date().toISOString();
      for (let i = 0; i < 4; i += 1) {
        await db.createGradeChange({ id: `gc_grlistimp0${i}`, kind: 'import', sectionId: null, unitId: w.units.dept.id, createdBy: ids.registrar, items: [], reason: '', status: 'pending', caseId: out.caseId, digest: '', createdAt: made });
      }
      await db.createGradeChange({ id: 'gc_grlistold01', kind: 'import', sectionId: null, unitId: null, createdBy: ids.registrar2, items: [], reason: '', status: 'pending', caseId: out.caseId, digest: '', createdAt: made });
      await db.createGradeChange({ id: 'gc_grlistmine1', kind: 'change', sectionId: far.id, unitId: w.units.dept2.id, createdBy: ids.head, items: [], reason: '', status: 'pending', caseId: null, digest: '', createdAt: made });

      const head = await all('head');
      assert.equal(head.total, head.items.length, 'the total is what the reviewer can open');
      assert.ok(!head.items.some((x) => x.kind === 'import'), 'a reviewer never gets imports');
      assert.ok(!head.items.some((x) => x.id === 'gc_grlistmine1'), 'an own change outside the units without a live right');
      const imports = await all('head', { kind: 'import' });
      assert.deepEqual([imports.items.length, imports.total], [0, 0]);
      const page = await user('head').then((u) => g.listChanges(u, new URLSearchParams({ limit: '1' })));
      assert.ok(page.items.length === 1 || page.total === 0, 'a first page is never empty while the total says more');

      const reg = await all('registrar', { kind: 'import' });
      assert.equal(reg.total, reg.items.length);
      assert.ok(reg.items.some((x) => x.id === 'gc_grlistold01'), 'an import without a unit shows by its case unit');
      assert.ok(reg.items.some((x) => x.id === fresh.id));
      const regOut = await all('registrarOut', { kind: 'import' });
      assert.ok(!regOut.items.some((x) => x.id === 'gc_grlistold01'), 'never to an approver of other units');
      assert.equal(regOut.total, regOut.items.length);

      const t = await user('teacher');
      const { change } = await g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'B', reason: 'Re-marked' }] }, { prove });
      assert.ok((await all('teacher')).items.some((x) => x.id === change.id));
      await db.saveSection({ ...s, teacherIds: [ids.teacher2] });
      try {
        const gone = await all('teacher');
        assert.equal(gone.total, gone.items.length, 'a teacher taken off the section has a true total');
        assert.ok(!gone.items.some((x) => x.id === change.id));
      } finally {
        await db.saveSection({ ...s, teacherIds: [ids.teacher] });
      }
      const viewer = await person('grlist-viewer', [at('department_head', w.units.dept.id)]);
      const bySection = await g.listChanges(await user(viewer), new URLSearchParams({ sectionId: s.id, limit: '200' }));
      assert.equal(bySection.total, bySection.items.length);
      await g.withdrawChange(t, change.id);
    });

    await check('grades lists F6: the published grades export reads only the grades of students in the viewer\'s units', async () => {
      await db.createGrades([grade('gr_grlist_far1', ids.student3, '2565-2', 'GR101'), grade('gr_grlist_far2', ids.student3, '2565-2', 'GR102'), grade('gr_grlist_near', ids.student2, '2565-2', 'GR101')]);
      const spy = counting(['listGrades']);
      let rows;
      try {
        rows = await I.getType('grades-published').exportRows(await ctxOf('head'), new URLSearchParams({ termId: '2565-2' }));
      } finally {
        spy.undo();
      }
      const read = spy.of('listGrades').reduce((n, c) => n + c.out.length, 0);
      assert.deepEqual(rows.map((r) => r.course_code), ['GR101']);
      assert.equal(read, rows.length, 'no grade of a student outside the units is read');
    });

    await check('grades lists F7: the published grades export records every student view in one write, and the export route has a rate limit', async () => {
      await db.createGrades([grade('gr_grlist_v1', ids.student, '2565-3', 'GR101'), grade('gr_grlist_v2', ids.student2, '2565-3', 'GR101')]);
      const before = async (k) => (await db.listGradeViews({ studentId: ids[k], limit: 1000 })).length;
      const counts = { student: await before('student'), student2: await before('student2') };
      const spy = counting(['addGradeView', 'addGradeViews'].filter((n) => typeof db[n] === 'function'));
      try {
        await I.getType('grades-published').exportRows(await ctxOf('registrar'), new URLSearchParams({ termId: '2565-3' }));
      } finally {
        spy.undo();
      }
      assert.equal(spy.calls.length, 1, 'one write for the whole export');
      assert.equal(await before('student'), counts.student + 1);
      assert.equal(await before('student2'), counts.student2 + 1);

      const routes = new Map();
      require('../../server/api/imports').register((m, p, fn) => routes.set(`${m} ${p}`, fn), { db, settings: w.settings, access: w.access, auth: {}, features: w.features });
      const exportRoute = routes.get('GET /api/imports/:type/export');
      const reg = await user('registrar');
      const res = { writeHead() {}, end() {} };
      let limited = null;
      for (let i = 0; i < 100 && !limited; i += 1) {
        try {
          await exportRoute({ user: reg, req: {}, res, params: { type: 'grades-published' }, query: new URLSearchParams({ termId: '2565-3' }) });
        } catch (err) {
          limited = err;
        }
      }
      assert.ok(limited, 'the export route stops a burst');
      assert.equal(limited.status, 429);
    });

    await check('grades lists F8: the student record export computes results only when the viewer sees them, reads the terms once and never reads appeals', async () => {
      await require('../../server/lib/records/migrate').grantRoles({ db, access: w.access, settings: w.settings });
      await confirm();
      const records = require('../../server/lib/approvals').attach(w.ctx).records;
      const reg = await user('registrar');
      const st = await user('student');
      const want = await g.resultsFor(reg, st);
      const terms = await db.listTerms();
      let spy = counting(['listTerms', 'listGradeChanges', 'listGrades']);
      let got;
      try {
        got = await records.exportValues(reg, st, { terms });
      } finally {
        spy.undo();
      }
      assert.equal(got.values.gpax, want.gpax);
      assert.equal(spy.of('listTerms').length, 0, 'the preloaded terms are used');
      assert.equal(spy.of('listGradeChanges').length, 0, 'appeals are not read for an export');

      await db.createRole({ id: 'grlist_income', name: { en: 'Income', th: '' }, permissions: ['records.income'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
      const clerk = await user(await person('grlist-income', [at('grlist_income', w.units.fac.id)], w.units.fac.id));
      spy = counting(['listTerms', 'listGradeChanges', 'listGrades']);
      try {
        const seen = await records.exportValues(clerk, st, { terms });
        assert.ok(seen && !seen.keys.has('gpax'));
      } finally {
        spy.undo();
      }
      assert.equal(spy.calls.length, 0, 'no results are computed for a viewer who does not see them');

      const tracker = db.gradeTracker;
      db.gradeTracker = undefined;
      spy = counting(['listGrades']);
      try {
        const off = await records.exportValues(reg, st, { terms });
        assert.notEqual(off.values.gpax, want.gpax, 'with the grades system off the stored value stays');
      } finally {
        spy.undo();
        db.gradeTracker = tracker;
      }
      assert.equal(spy.calls.length, 0);
    });

    await check('grades lists F9: an earlier results import commit reads each student and their grades once', async () => {
      const type = I.getType('grades-history');
      const items = [];
      let line = 2;
      for (const k of ['student', 'student2']) {
        for (const code of ['GR109', 'GR110', 'GR111']) items.push({ line: line++, value: { userId: ids[k], termId: '2564-1', courseCode: code, credits: 3, letter: 'B', unitId: w.units.dept.id } });
      }
      const spy = counting(['findUserById', 'listGrades']);
      try {
        await type.commit(items, await ctxOf('registrar'));
      } finally {
        spy.undo();
      }
      const students = new Set([ids.student, ids.student2]);
      assert.equal(spy.of('findUserById').filter((c) => students.has(c.arg)).length, 0, 'students are read together');
      assert.ok(spy.of('listGrades').filter((c) => c.arg && students.has(c.arg.userId)).length <= students.size, 'grades once per student');
      await db.createGrades([grade('gr_grlist_dup', ids.student2, '2564-2', 'GR109')]);
      let err = null;
      try {
        await type.commit([{ line: 2, value: { userId: ids.student2, termId: '2564-2', courseCode: 'GR109', credits: 3, letter: 'B', unitId: w.units.dept.id } }], await ctxOf('registrar'));
      } catch (e) {
        err = e;
      }
      assert.ok(err && err.code === 'import_has_errors');
      assert.deepEqual(JSON.parse(err.detail).map((e) => e.code), ['duplicate']);
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeListChecks };
