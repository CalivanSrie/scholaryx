'use strict';

const assert = require('node:assert/strict');

async function standingGradMediumFixChecks({ check, root }) {
  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, graduation: g } = w;
  const query = (o = {}) => new URLSearchParams(o);

  try {
    await check('standing/graduation medium fix 9: grades of terms missing from the term list keep their real order, so the later pass replaces the earlier fail even when the grade ids sort the other way', async () => {
      await db.createGrades([
        { ...w.grade('student3', '2560-1', 'GR101', 'F'), id: 'gr_zzz_old_fail' },
        { ...w.grade('student3', '2561-1', 'GR101', 'A'), id: 'gr_aaa_new_pass' },
      ]);
      const me = await g.me(await user('student3'), query());
      const course = me.courses.find((c) => c.courseCode === 'GR101');
      assert.equal(course.cs, 3, JSON.stringify(course));
      assert.equal(course.max, 4);
    });

    await check('standing/graduation medium fix 10: a category with a minimum GPA does not pass when no counted credit gives it a GPA', async () => {
      const { compute } = require('../../server/lib/graduation/check');
      const { defaultsFor } = require('../../server/lib/graduation/rules');
      const S = require('../../server/lib/grades/scale');
      const curriculum = { id: 'cur-mg', totalCredits: 3, categories: [{ key: 'core', name: { en: 'Core', th: 'แกน' }, minCredits: 3 }], courses: [{ courseCode: 'MG101', categoryKey: 'core' }] };
      const rules = { ...defaultsFor(curriculum), minGpax: 0, version: 1 };
      rules.categories.core.minGpa = 2.5;
      const run = (extra) => compute({ curriculum, rules, math: null, decimals: 2, repeat: 'latest', gpax: 3, ...extra });
      const math = await S.loadMath();
      const viaTransfer = run({ math, transfers: [{ courseCode: 'MG101', credits: 3 }] });
      assert.equal(viaTransfer.categories[0].gpa, null);
      assert.equal(viaTransfer.categories[0].passed, false);
      const graded = run({ math, rows: [{ gradeId: 'g1', courseCode: 'MG101', termId: '2567-1', credits: 3, letter: 'A', points: 4, gpa: true, earn: true, register: true, locked: false }] });
      assert.equal(graded.categories[0].passed, true);
    });

    await check('standing/graduation medium fix 11: two submissions of the same term at once make one batch, and a row of a pending batch is never moved to another batch', async () => {
      const s = w.standing;
      await db.createGrades([w.grade('student', '2567-1', 'GR103', 'C'), w.grade('student2', '2567-1', 'GR103', 'A')]);
      assert.ok((await s.computeTerm('2567-1')).computed >= 2);
      const body = { termId: '2567-1', unitId: w.units.fac.id };
      const settled = await Promise.allSettled([
        s.submit(await user('registrar'), body, { prove: w.prove }),
        s.submit(await user('registrar2'), body, { prove: w.prove }),
      ]);
      assert.deepEqual(settled.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
      assert.equal(settled.find((x) => x.status === 'rejected').reason.code, 'nothing_to_submit');
      const won = settled.find((x) => x.status === 'fulfilled').value.batch;
      const rows = await db.listStanding({ termId: '2567-1', published: false });
      assert.ok(rows.length >= 2);
      assert.ok(rows.every((r) => r.batchId === won.id), 'every row stays with the only batch');
      assert.equal(await db.countStandingBatches({ termId: '2567-1' }), 1);
      const other = await db.createStandingBatch({ id: 'sb_check_other_batch', termId: '2567-1', unitId: w.units.fac.id, counts: {}, digest: '', status: 'pending', caseId: null, createdBy: 'check' });
      assert.equal(await db.setStandingBatch({ termId: '2567-1', userIds: rows.map((r) => r.userId), batchId: other.id }), 0);
      assert.ok((await db.listStanding({ termId: '2567-1', published: false })).every((r) => r.batchId === won.id));
      await db.updateStandingBatch(won.id, { status: 'draft' });
      assert.equal(await db.setStandingBatch({ termId: '2567-1', userIds: rows.map((r) => r.userId), batchId: other.id }), rows.length, 'rows of an open batch can move');
    });

    await check('standing/graduation medium fix 12: a student without a unit gets the root unit on the standing row, so a root unit filter finds it', async () => {
      const s = w.standing;
      await db.updateUser(ids.student3, { orgUnitId: null });
      await db.createGrades([w.grade('student3', '2567-2', 'GR103', 'B')]);
      await s.computeTerm('2567-2');
      const tree = w.access.tree();
      const row = await db.getStanding(ids.student3, '2567-2');
      assert.equal(row.unitId, tree.rootId);
      const found = await db.listStanding({ termId: '2567-2', unitIds: [...tree.descendants(tree.rootId)] });
      assert.ok(found.some((r) => r.userId === ids.student3));
    });

    await check('standing/graduation medium fix 13: a teacher who advises students gets the advisor flag and can look up only their own advisees; other teachers are refused', async () => {
      const student = await db.findUserById(ids.student);
      const q = query({ q: student.studentId || student.name });
      assert.equal((await g.session(await user('teacher'))).advisor, false);
      await w.refused(g.findStudents(await user('teacher'), q), 'forbidden');
      await db.updateUser(ids.student, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      const adv = await g.session(await user('teacher2'));
      assert.deepEqual([adv.own, adv.office, adv.advisor], [false, false, true]);
      assert.deepEqual((await g.findStudents(await user('teacher2'), q)).students.map((x) => x.id), [ids.student]);
      assert.deepEqual((await g.findStudents(await user('teacher2'), query({ q: (await db.findUserById(ids.student2)).studentId }))).students, [], 'not an advisee');
      assert.equal((await g.session(await user('registrar'))).advisor, false);
      assert.ok((await g.findStudents(await user('registrar'), q)).students.some((x) => x.id === ids.student));
      await db.updateUser(ids.student, { advisorId: null });
    });

    await check('standing/graduation medium fix 14: the standing and competency scope lists answer from their own rights with the terms and only the units in the staff scope, and refuse others', async () => {
      const reg = await user('registrar');
      const st = await w.standing.scope(reg);
      assert.ok(st.terms.length && st.currentTermId);
      const stUnits = st.units.map((u) => u.id);
      assert.ok(stUnits.includes(w.units.fac.id) && stUnits.includes(w.units.dept.id));
      assert.ok(!stUnits.includes(w.units.dept2.id), 'a unit outside the scope is not offered');
      const cp = await w.competency.scope(reg);
      assert.deepEqual(cp.units.map((u) => u.id).sort(), stUnits.sort());
      for (const who of ['student', 'teacher', 'admin']) {
        await w.refused(w.standing.scope(await user(who)), 'forbidden');
        await w.refused(w.competency.scope(await user(who)), 'forbidden');
      }
    });

    const c = w.competency;
    const AR = require('../../server/lib/academics/rules');
    require('../../server/lib/competency/imports');
    const studentNo = async (key) => (await user(key)).studentId;
    await c.seed();
    const typeNow = () => db.getCompetencyType('english_exit');
    const changeType = async (edit) => {
      const cur = await typeNow();
      return db.saveCompetencyType({ ...cur, ...edit(cur), updatedBy: 'check' }, { expectedVersion: cur.version });
    };

    await check('standing/graduation medium fix 15: an open competency batch follows the latest test type, and a type change that leaves a stored score out of range stops the submission', async () => {
      const reg = await user('registrar');
      const batch = (await c.createBatch(reg, { typeKey: 'english_exit', unitId: w.units.fac.id })).batch;
      await changeType((cur) => ({ parts: [...cur.parts, { key: 'part4', name: { en: 'Part 4', th: 'ส่วนที่ 4' }, max: 100 }] }));
      let out = await c.saveResults(reg, batch.id, { version: batch.version, items: [{ studentId: await studentNo('student'), takenOn: '2026-01-10', parts: { part1: 50, part4: 20 } }] });
      assert.equal(out.batch.items[0].parts.part4, 20);
      await changeType((cur) => ({ parts: cur.parts.map((p) => (p.key === 'part1' ? { ...p, max: 40 } : p)), pass: { mode: 'total', total: 100, each: {} } }));
      const now = (await c.batch(reg, batch.id)).batch;
      await w.refused(c.submit(reg, batch.id, { version: now.version, digest: now.currentDigest }, { prove: w.prove }), 'results_changed');
      out = await c.saveResults(reg, batch.id, { version: now.version, items: [{ studentId: await studentNo('student'), takenOn: '2026-01-10', parts: { part1: 30, part4: 20 } }] });
      const fixed = out.batch;
      const sent = await c.submit(reg, batch.id, { version: fixed.version, digest: fixed.currentDigest }, { prove: w.prove });
      assert.ok(sent.caseId);
      await c.withdraw(reg, batch.id);
    });

    await check('standing/graduation medium fix 16: the date of a test is checked in the academics time zone, and an import refuses future dates and repeated rows and writes each covering unit in one batch', async () => {
      const reg = await user('registrar');
      const zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => AR.today(z) !== new Date().toISOString().slice(0, 10));
      w.settings.saveOverrides({ academics: { timezone: zone } });
      const here = AR.today(zone);
      const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
      const batch = (await c.createBatch(reg, { typeKey: 'english_entry', unitId: w.units.fac.id })).batch;
      const studentId = await studentNo('student');
      const first = await c.saveResults(reg, batch.id, { version: batch.version, items: [{ studentId, takenOn: here, parts: { part1: 10 } }] });
      await assert.rejects(c.saveResults(reg, batch.id, { version: first.batch.version, items: [{ studentId, takenOn: nextDay(here), parts: { part1: 10 } }] }), (e) => Boolean(e.fields && e.fields['items.0.takenOn']));
      await c.withdraw(reg, batch.id);

      const I = require('../../server/lib/imports');
      const type = I.getType('competency-results');
      const two = await user('registrar2');
      await db.updateUser(ids.student3, { orgUnitId: w.units.dept2.id });
      await db.updateUser(two.id, { roles: [{ roleId: 'registrar', scopeUnitId: w.units.fac.id }, { roleId: 'registrar', scopeUnitId: w.units.fac2.id }] });
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const ctx = { db, user: await user('registrar2'), access: w.access, settings: w.settings, features: w.features, state: {} };
      await type.prepare(ctx);
      const parse = async (key, day) => type.parseRow({ student_id: await studentNo(key), type_key: 'english_entry', taken_on: day, part1: 60, part2: 60, part3: 60 }, ctx);
      assert.deepEqual((await parse('student', '2099-01-01')).errors.map((e) => e.code), ['invalid']);
      const a = await parse('student', '2025-02-01');
      const b = await parse('student3', '2025-02-01');
      assert.ok(a.value && b.value, JSON.stringify([a, b]));
      assert.deepEqual(type.checkAll([{ line: 2, value: a.value }, { line: 3, value: b.value }, { line: 4, value: a.value }], ctx).map((x) => [x.line, x.code]), [[4, 'duplicate_in_file']]);
      const made = await type.commit([{ line: 2, value: a.value }, { line: 3, value: b.value }], ctx);
      assert.equal(made.created, 2);
      const batches = (await db.listCompetencyBatches({ typeKey: 'english_entry', status: 'open', limit: 50 })).filter((x) => x.createdBy === two.id);
      assert.deepEqual(batches.map((x) => x.unitId).sort(), [w.units.fac.id, w.units.fac2.id].sort());
      for (const x of batches) assert.equal((await db.listCompetencyResults({ batchId: x.id, limit: 10 })).length, 1);
      w.settings.saveOverrides({});
    });

    await check('standing/graduation medium fix 17: an import writes the rows of a batch with one replace instead of one per 200 rows', async () => {
      const I = require('../../server/lib/imports');
      const type = I.getType('competency-results');
      const ctx = { db, user: await user('registrar'), access: w.access, settings: w.settings, features: w.features, state: {} };
      await type.prepare(ctx);
      const sid = await studentNo('student');
      const items = [];
      for (let i = 0; i < 450; i += 1) {
        const day = new Date(Date.parse('2000-01-01T00:00:00Z') + i * 864e5).toISOString().slice(0, 10);
        const parsed = await type.parseRow({ student_id: sid, type_key: 'it_exit', taken_on: day, part1: 50, part2: 50, part3: 50 }, ctx);
        items.push({ line: i + 2, value: parsed.value });
      }
      const orig = db.replaceCompetencyResults;
      let calls = 0;
      db.replaceCompetencyResults = (...a) => {
        calls += 1;
        return orig.apply(db, a);
      };
      try {
        assert.equal((await type.commit(items, ctx)).created, 450);
      } finally {
        db.replaceCompetencyResults = orig;
      }
      assert.equal(calls, 1);
    });

    await check('standing/graduation medium fix 19: when saving the batch fails after an approval, the effect fails and is tried again until the batch is approved', async () => {
      const reg = await user('registrar');
      const batch = (await c.createBatch(reg, { typeKey: 'english_entry', unitId: w.units.fac.id })).batch;
      const put = await c.saveResults(reg, batch.id, { version: batch.version, items: [{ studentId: await studentNo('student2'), takenOn: '2026-01-10', parts: { part1: 60, part2: 60, part3: 60 } }] });
      const sent = await c.submit(reg, batch.id, { version: put.batch.version, digest: put.batch.currentDigest }, { prove: w.prove });
      const orig = db.saveCompetencyBatch;
      let broken = true;
      db.saveCompetencyBatch = (...a) => {
        if (broken && a[0] && a[0].status === 'approved') return Promise.reject(new Error('transient'));
        return orig.apply(db, a);
      };
      try {
        await w.decide('registrar2', sent.caseId);
        assert.equal((await db.getCompetencyBatch(batch.id)).status, 'pending');
        broken = false;
        await w.engine.runEffects();
        assert.equal((await db.getCompetencyBatch(batch.id)).status, 'approved');
      } finally {
        db.saveCompetencyBatch = orig;
      }
    });

    await check('standing/graduation medium fix 20: the honours list answers not found, before any rights check, while graduation is off', async () => {
      const staff = await user('registrar');
      const plain = await user('student');
      assert.ok(Array.isArray((await w.standing.honours(staff, query())).items));
      await w.refused(w.standing.honours(plain, query()), 'forbidden');
      w.off.add('graduation');
      try {
        await w.refused(w.standing.honours(staff, query()), 'not_found');
        await w.refused(w.standing.honours(plain, query()), 'not_found');
      } finally {
        w.off.delete('graduation');
      }
    });

    await check('standing/graduation medium fix 18: record status lists read only retired students and their records in batches, the honours list pages with a total, and the student lookup asks the database for students of the staff scope only', async () => {
      const unit = w.units.dept.id;
      for (const [id, start] of [['2570-1', '2027-06-10'], ['2570-2', '2027-11-10']]) {
        await db.saveTerm({ id, year: 2570, code: id.slice(-1), name: { en: id, th: id }, kind: 'regular', startsOn: start, endsOn: new Date(Date.parse(start) + 100 * 864e5).toISOString().slice(0, 10), status: 'closed' });
      }
      const row = (key, termId, status) => ({ userId: ids[key], termId, unitId: unit, status, gpax: 1.2, ca: 12, reasonCodes: [], batchId: null });
      for (const [termId, rows] of [['2570-1', [row('student', '2570-1', 'retire'), row('student3', '2570-1', 'retire')]], ['2570-2', [row('student', '2570-2', 'normal'), row('student2', '2570-2', 'retire')]]]) {
        await db.saveStandingRows(rows);
        const b = await db.createStandingBatch({ id: `sb_check_18_${termId}`, termId, unitId: unit, counts: {}, digest: '', status: 'published', caseId: null, createdBy: 'check' });
        await db.setStandingBatch({ termId, userIds: rows.map((r) => r.userId), batchId: b.id });
        await db.publishStanding(b.id);
      }
      const rec = await db.getStudentRecord(ids.student3);
      await db.saveStudentRecord({ ...rec, open: { ...rec.open, status: 'dismissed' } }, { expectedVersion: rec.version });
      const single = db.getStudentRecord;
      const batched = db.listStudentRecords;
      let singles = 0;
      let batches = 0;
      db.getStudentRecord = (...a) => {
        singles += 1;
        return single.apply(db, a);
      };
      db.listStudentRecords = (...a) => {
        batches += 1;
        return batched.apply(db, a);
      };
      try {
        const out = await w.standing.recordStatus(await user('registrar'), query());
        assert.deepEqual(out.items.map((x) => x.userId), [ids.student2]);
        assert.equal(out.total, 1);
        assert.equal(singles, 0, 'no record is read one by one');
        assert.ok(batches >= 1);
      } finally {
        db.getStudentRecord = single;
        db.listStudentRecords = batched;
      }
      const withUserIds = await db.listStanding({ published: true, userIds: [ids.student, ids.student2] });
      assert.deepEqual([...new Set(withUserIds.map((r) => r.userId))].sort(), [ids.student, ids.student2].sort());

      const app = (key, honours) => ({ id: `ga_check_18_${key}`, userId: ids[key], curriculumId: 'cur-gd', termId: '2570-2', unitId: unit, digest: 'd', honours, status: 'approved', caseId: `wf_check_18_${key}` });
      for (const key of ['student', 'student2', 'student3']) await db.saveGraduationApplication(app(key, 'first'), { expectedVersion: 0 });
      const reg = await user('registrar');
      const first = await w.standing.honours(reg, query({ limit: '2' }));
      assert.equal(first.items.length, 2);
      assert.equal(first.total, 3);
      assert.equal((await w.standing.honours(reg, query({ limit: '2', offset: '2' }))).items.length, 1);
      const grad = await g.recordStatus(reg, query({ limit: '1' }));
      assert.equal(grad.items.length, 1);
      assert.equal(grad.total, 3);

      const list = db.listUsers;
      const seen = [];
      db.listUsers = (...a) => {
        seen.push(a[0] || {});
        return list.apply(db, a);
      };
      try {
        const found = await g.findStudents(reg, query({ q: (await db.findUserById(ids.student)).studentId }));
        assert.deepEqual(found.students.map((x) => x.id), [ids.student]);
      } finally {
        db.listUsers = list;
      }
      assert.ok(seen.length && seen.every((x) => x.roleId === 'student' && Array.isArray(x.orgUnitIds) && x.limit <= 50), JSON.stringify(seen));
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { standingGradMediumFixChecks };
