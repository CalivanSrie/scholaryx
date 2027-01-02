'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { examWorld, room } = require('./exams');

async function examsWorkflowMediumFixChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, ids, user, section, decide, refused, prove, audits } = w;
  const files = require('../lib/test-files');
  const q = (o) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
  try {
    await check('absence fixes: evidence can be downloaded by the student, the office and the live approvers; the head and dean can open the request they decide; others get 404', async () => {
      const abs = flows.absences;
      const ev = await abs.saveEvidence(await user('student'), files.PDF.ok);
      const out = await abs.create(await user('student'), { kind: 'term_leave', termId: '2569-2', reasonCode: 'sick', evidenceIds: [ev.evidence.id] });
      const id = out.request.id;
      const caseId = out.request.caseIds[0].caseId;
      const get = (who, f = ev.evidence.id) => abs.evidence(who, id, f);
      assert.ok((await get(await user('student'))).buffer.length > 0);
      assert.ok((await get(await user('officer'))).buffer.length > 0);
      await refused(get(await user('head')), 'not_found', 404);
      await refused(abs.view(await user('head'), id), 'not_found', 404);
      await decide('teacher', caseId);
      const head = await abs.view(await user('head'), id);
      assert.equal(head.role, 'approver');
      assert.deepEqual(head.request.evidenceIds, [ev.evidence.id]);
      assert.ok((await get(await user('head'))).buffer.length > 0);
      await refused(get(await user('head'), 'ef_00000000000000000000000000000000'), 'not_found', 404);
      await refused(get(await user('teacher2')), 'not_found', 404);
      await refused(get(await user('officerFar')), 'not_found', 404);
      await refused(get(await user('student2')), 'not_found', 404);
      await decide('head', caseId);
      await refused(get(await user('head')), 'not_found', 404);
      assert.equal((await abs.view(await user('dean'), id)).role, 'approver');
      assert.ok(audits.some((a) => a.action === 'absence_evidence_viewed'));
      await abs.withdraw(await user('student'), id);
    });

    await check('assistance fixes: the expiry job reaches expired requests behind 500 newer active ones and never audits or counts a request whose save failed', async () => {
      const x = flows.assistance;
      const mk = (userId, validTo, extra = {}) => db.saveAssistRequest({ userId, termId: null, needs: ['large_print'], extraMinutes: 0, sealed: null, evidenceIds: [], consentShare: true, validFrom: w.isoDay(-60), validTo, status: 'approved', caseId: null, ...extra }, { expectedVersion: 0 });
      const olds = [await mk(ids.student, w.isoDay(-3)), await mk(ids.student2, w.isoDay(-2)), await mk(ids.student3, w.isoDay(-1))];
      for (let i = 0; i < 501; i += 1) await mk(`filler${i}`, w.isoDay(100));
      const real = db.saveAssistRequest;
      db.saveAssistRequest = async (r, o) => {
        if (r.id === olds[1].id) throw new Error('disk full');
        return real(r, o);
      };
      const before = audits.filter((a) => a.action === 'assist_request_ended').length;
      let out;
      try {
        out = await x.expireDue();
      } finally {
        db.saveAssistRequest = real;
      }
      assert.equal(out.ended, 2);
      assert.equal((await db.getAssistRequest(olds[0].id)).status, 'ended');
      assert.equal((await db.getAssistRequest(olds[1].id)).status, 'approved');
      assert.equal((await db.getAssistRequest(olds[2].id)).status, 'ended');
      assert.equal(audits.filter((a) => a.action === 'assist_request_ended').length - before, 2);
      assert.equal((await x.expireDue()).ended, 1);
      assert.equal((await db.getAssistRequest(olds[1].id)).status, 'ended');
    });

    await check('absence fixes: the record-status list never proposes a status change for a graduated student and asking works without the list', async () => {
      const abs = flows.absences;
      const leave = (userId) => db.saveAbsenceRequest({
        userId, kind: 'term_leave', termId: '2569-2', from: w.isoDay(100), to: w.isoDay(220), sectionIds: [], examSlotId: null, reasonCode: 'family', shareNote: false, evidenceIds: [], sealed: null,
        status: 'approved', caseIds: [], makeupSlotId: null, decidedAt: new Date().toISOString(),
      }, { expectedVersion: 0 });
      const record = (userId, status) => db.saveStudentRecord({ userId, open: { status }, sealed: '' }, { expectedVersion: 0 });
      await record(ids.student2, 'graduated');
      await record(ids.student3, 'studying');
      const gone = await leave(ids.student2);
      const live = await leave(ids.student3);
      const office = await abs.office(await user('officer'), q({}));
      assert.ok(!office.recordStatus.some((r) => r.absenceId === gone.id), 'graduated student not listed');
      const row = office.recordStatus.find((r) => r.absenceId === live.id);
      assert.deepEqual([row.current, row.target], ['studying', 'leave']);
      await refused(abs.askRecordStatus(await user('officer'), gone.id), 'nothing_to_update', 409);
      const asked = await abs.askRecordStatus(await user('officer'), live.id).catch((e) => e);
      assert.ok(!(asked instanceof Error) || asked.code !== 'nothing_to_update', String(asked && asked.code));
    });

    await check('absence fixes: pending term leaves count against the limit and an approval is refused when the approved ones already reach it', async () => {
      const abs = flows.absences;
      const far = await user('far');
      await db.updateUser(ids.far, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      await db.saveTerm({ id: '2569-3', year: 2569, code: '3', name: { en: 'Summer 2569', th: 'ภาคฤดูร้อน 2569' }, kind: 'summer', startsOn: w.isoDay(230), endsOn: w.isoDay(300), status: 'planning' });
      w.settings.saveOverrides({ absences: { termLeaveMaxTerms: 2 } });
      const old = (termId) => db.saveAbsenceRequest({
        userId: ids.far, kind: 'term_leave', termId, from: null, to: null, sectionIds: [], examSlotId: null, reasonCode: 'family', shareNote: false, evidenceIds: [], sealed: null,
        status: 'approved', caseIds: [], makeupSlotId: null, decidedAt: new Date().toISOString(),
      }, { expectedVersion: 0 });
      await old('2568-1');
      const first = await abs.create(far, { kind: 'term_leave', termId: '2569-2', reasonCode: 'family' });
      await refused(abs.create(far, { kind: 'term_leave', termId: '2569-3', reasonCode: 'family' }), 'term_leave_limit', 409);
      await old('2568-2');
      await refused(decide('teacher', first.request.caseIds[0].caseId), 'term_leave_limit', 409);
      assert.equal((await db.getAbsenceRequest(first.request.id)).status, 'pending');
      w.settings.saveOverrides({});
      await abs.withdraw(far, first.request.id);
    });

    await check('exam fixes: one slot cannot hold two rooms with the same name, so a seat always points to one room', async () => {
      const officer = await user('officer');
      const sec = await section('EX101', { students: ['student'] });
      const two = [{ room: '101', building: 'A', capacity: 40, assist: false }, { room: '101', building: 'B', capacity: 40, assist: false }];
      const err = await flows.exams.createSlot(officer, { sectionId: sec.id, kind: 'final', date: w.isoDay(40), start: '09:00', end: '11:00', rooms: two }).catch((e) => e);
      assert.equal(err.code, 'invalid_fields');
      assert.equal(err.fields['rooms.1.room'], 'duplicate');
      const ok = await flows.exams.createSlot(officer, { sectionId: sec.id, kind: 'final', date: w.isoDay(40), start: '09:00', end: '11:00', rooms: [two[0], { ...two[1], room: '102' }] });
      assert.equal(ok.slot.rooms.length, 2);
    });

    await check('page fixes: the ?case= banner on the exam, assistance and absence pages stays shown when the tabs open', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-tabs-'));
      fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      fs.mkdirSync(path.join(dir, 'core'));
      fs.mkdirSync(path.join(dir, 'pages'));
      fs.writeFileSync(path.join(dir, 'core', 'dom.js'), 'export const $ = (s) => globalThis.__tabs.$(s); export const h = () => ({});');
      fs.writeFileSync(path.join(dir, 'core', 'i18n.js'), 'export const t = (k) => k;');
      fs.writeFileSync(path.join(dir, 'core', 'errors.js'), 'export const errorText = (e) => String(e);');
      fs.writeFileSync(path.join(dir, 'core', 'page-message.js'), 'export const tell = () => {};');
      fs.writeFileSync(path.join(dir, 'core', 'page-load.js'), 'export const startWaiting = () => () => {}; export const problemBox = () => ({});');
      fs.copyFileSync(path.join(root, 'public', 'js', 'pages', 'office-tabs.js'), path.join(dir, 'pages', 'office-tabs.js'));
      fs.mkdirSync(path.join(dir, 'components'));
      fs.copyFileSync(path.join(root, 'public', 'js', 'components', 'table-cards.js'), path.join(dir, 'components', 'table-cards.js'));
      try {
        const { setUpTabs } = await import(pathToFileURL(path.join(dir, 'pages', 'office-tabs.js')).href);
        for (const [prefix, tabs] of [['xo', ['slots']], ['as', ['mine']], ['ab', ['mine']]]) {
          const el = (id, hidden) => ({ id, hidden, textContent: '', dataset: {}, setAttribute() {} });
          const views = [el(`${prefix}-view-${tabs[0]}`, true), el(`${prefix}-view-case`, false)];
          const msg = el(`${prefix}-message`, true);
          globalThis.__tabs = { $: (sel) => [...views, msg].find((x) => `#${x.id}` === sel) || el('none', true) };
          globalThis.location = { hash: '' };
          globalThis.document = { querySelectorAll: (sel) => (sel === `.${prefix}-view` ? views : []) };
          await setUpTabs(prefix, 'page', tabs, { [tabs[0]]: async () => {} })();
          assert.equal(views[1].hidden, false, `${prefix} case banner stays shown`);
          assert.equal(views[0].hidden, false, `${prefix} tab view is shown`);
        }
      } finally {
        delete globalThis.document;
        delete globalThis.location;
        delete globalThis.__tabs;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    await check('exam import fixes: a held account cannot probe sections, an old slot behind five cancelled ones is updated, and a slot in a pending batch or a repeated room is refused before anything is written', async () => {
      const I = require('../../server/lib/imports');
      require('../../server/lib/exams/imports');
      const type = I.getType('exam-slots');
      const officer = await user('officer');
      const ctxFor = (u) => ({ db, user: u, access: w.access, settings: w.settings, state: {} });
      const typed = (sec, extra = {}) => ({ term_id: '2569-1', section_id: sec.id, kind: 'final', date: w.isoDay(33), start: '09:00', end: '11:00', room: '301', building: 'A', campus_code: '', capacity: 30, ...extra });
      const item = (line, sec, extra = {}) => ({ line, value: { sectionId: sec.id, kind: 'final', date: w.isoDay(33), start: '09:00', end: '11:00', room: { room: '301', building: 'A', campusId: '', capacity: 30, assist: false }, ...extra } });
      const secA = await section('EX102', { students: ['student'] });
      assert.ok((await type.parseRow(typed(secA), ctxFor(officer))).value);
      const elsewhere = { ...secA, id: '2569-1|EX102|09', section: '09', unitId: w.units.fac2.id };
      await db.saveSection(elsewhere);
      for (const term of ['2569-1', '2569-2']) assert.equal((await type.parseRow(typed(elsewhere, { term_id: term }), ctxFor(officer))).errors[0].code, 'out_of_scope', `another faculty's section gets one answer whatever the term (${term})`);
      assert.equal((await type.parseRow(typed(secA, { term_id: '2569-2' }), ctxFor(officer))).errors[0].code, 'unknown_reference');
      w.access.useHolds((u) => (u && u.id === ids.officer ? Date.now() + 864e5 : 0));
      try {
        assert.equal((await type.parseRow(typed(secA), ctxFor(officer))).errors[0].code, 'out_of_scope');
      } finally {
        w.access.useHolds(null);
      }
      let last = null;
      for (let i = 0; i < 6; i += 1) {
        last = (await flows.exams.createSlot(officer, { sectionId: secA.id, kind: 'final', date: w.isoDay(33), start: '09:00', end: '11:00', rooms: [room('301', 30)] })).slot;
        if (i < 5) await flows.exams.cancelSlot(officer, last.id);
      }
      const done = await type.commit([item(2, secA)], ctxFor(officer));
      assert.deepEqual(done, { created: 0, updated: 1 });
      assert.equal((await db.getExamSlot(last.id)).status, 'draft');
      const repeated = await type.checkAll([item(2, secA), item(3, secA)], ctxFor(officer));
      assert.deepEqual(repeated.map((e) => [e.line, e.code]), [[3, 'duplicate']]);
      const many = Array.from({ length: 11 }, (_, i) => item(i + 2, secA, { room: { room: `R${i}`, building: 'A', campusId: '', capacity: 30, assist: false } }));
      assert.deepEqual((await type.checkAll(many, ctxFor(officer))).map((e) => [e.line, e.code]), [[12, 'invalid']]);
      const sent = await flows.exams.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [last.id] }, { prove });
      const blocked = await type.checkAll([item(2, secA)], ctxFor(officer));
      assert.deepEqual(blocked.map((e) => [e.line, e.code]), [[2, 'slot_in_batch']]);
      await decide('approver', sent.caseId, 'return', 'not yet');
    });

    await check('scale fixes: the teacher flag on /me, the conflict check and the batch approver check use a few queries however many sections and slots there are', async () => {
      const counts = {};
      const real = {};
      const watch = (name) => {
        real[name] = db[name];
        db[name] = (...a) => {
          counts[name] = (counts[name] || 0) + 1;
          return real[name].apply(db, a);
        };
      };
      const officer = await user('officer');
      const slotIds = [];
      for (let i = 0; i < 25; i += 1) {
        const code = `NP${String(i).padStart(2, '0')}`;
        await db.saveCourse({ code, name: { en: code, th: code }, credits: 3, creditPattern: '3(3-0-6)', unitId: w.units.dept.id, prerequisites: [], description: {}, active: true });
        const sec = await section(code, { students: i === 0 ? ['student'] : [], teachers: ['teacher2'] });
        const made = await flows.exams.createSlot(officer, { sectionId: sec.id, kind: 'final', date: w.isoDay(50 + (i % 5)), start: '09:00', end: '10:00', rooms: [room(`NP${i}`, 10)] });
        slotIds.push(made.slot.id);
      }
      ['getSection', 'listSectionEnrollments', 'listCalendarEvents', 'getExamSlot', 'listAssistRequests'].forEach(watch);
      try {
        const teacher2 = await user('teacher2');
        assert.equal((await flows.assistance.session(teacher2)).teacher, false);
        assert.ok((counts.listSectionEnrollments || 0) <= 40, `session enrolment queries ${counts.listSectionEnrollments}`);
        assert.ok((counts.listAssistRequests || 0) <= 2, `session assist queries ${counts.listAssistRequests}`);
        await db.saveAssistRequest({ userId: ids.student, termId: null, needs: ['large_print'], extraMinutes: 0, sealed: null, evidenceIds: [], consentShare: true, validFrom: w.isoDay(-5), validTo: w.isoDay(100), status: 'approved', caseId: null }, { expectedVersion: 0 });
        assert.equal((await flows.assistance.session(teacher2)).teacher, true);
        assert.equal((await flows.assistance.session(await user('teacher'))).teacher, true);
        for (const k of Object.keys(counts)) counts[k] = 0;
        const out = await flows.exams.conflicts(officer, q({ termId: '2569-1' }));
        assert.ok(out);
        assert.ok((counts.listSectionEnrollments || 0) <= 2, `conflict enrolment queries ${counts.listSectionEnrollments}`);
        assert.ok((counts.listCalendarEvents || 0) <= 3, `calendar queries ${counts.listCalendarEvents}`);
        for (const k of Object.keys(counts)) counts[k] = 0;
        const sent = await flows.exams.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds }, { prove }).catch((e) => e);
        if (sent instanceof Error) throw sent;
        for (const k of Object.keys(counts)) counts[k] = 0;
        assert.equal(await w.eligible('approver', sent.caseId), true);
        assert.equal(await w.eligible('officer', sent.caseId), false);
        assert.ok((counts.getExamSlot || 0) === 0, `approver check slot queries ${counts.getExamSlot}`);
        await decide('approver', sent.caseId, 'return', 'not now');
      } finally {
        for (const [name, fn] of Object.entries(real)) db[name] = fn;
      }
    });

    await check('page fixes: editing an exam slot in the office sends each room back with its campus', async () => {
      const source = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'exam-office-slots.js'), 'utf8');
      assert.match(source, /row\.read = \(\) => \(\{[^}]*campusId: r\.campusId \|\| ''/);
      const officer = await user('officer');
      const sec = await section('EX101', { students: [] });
      const campusId = w.units.campus.id;
      const made = await flows.exams.createSlot(officer, { sectionId: sec.id, kind: 'midterm', date: w.isoDay(60), start: '09:00', end: '10:00', rooms: [{ ...room('C1', 10), campusId }] });
      assert.equal(made.slot.rooms[0].campusId, campusId);
      const kept = await flows.exams.updateSlot(officer, made.slot.id, { rooms: made.slot.rooms.map((r) => ({ room: r.room, building: r.building, campusId: r.campusId || '', capacity: r.capacity, assist: r.assist })), version: made.slot.version });
      assert.equal(kept.slot.rooms[0].campusId, campusId);
    });

    await check('exam fixes: writes on a slot or section outside the unit look the same as a missing one (404 or unknown_reference), never 403', async () => {
      const officer = await user('officer');
      const far = await user('officerFar');
      const sec = await section('EX103', { students: [] });
      const made = await flows.exams.createSlot(officer, { sectionId: sec.id, kind: 'midterm', date: w.isoDay(61), start: '09:00', end: '10:00', rooms: [room('F1', 10)] });
      const body = { sectionId: sec.id, kind: 'final', date: w.isoDay(61), start: '09:00', end: '10:00', rooms: [room('F2', 10)] };
      const gone = await flows.exams.createSlot(far, { ...body, sectionId: '2569-1|NOPE|01' }).catch((e) => e);
      const out = await flows.exams.createSlot(far, body).catch((e) => e);
      assert.deepEqual([out.status, out.code, out.fields], [gone.status, gone.code, gone.fields]);
      await refused(flows.exams.updateSlot(far, made.slot.id, { date: w.isoDay(62), version: made.slot.version }), 'not_found', 404);
      await refused(flows.exams.cancelSlot(far, made.slot.id), 'not_found', 404);
      await refused(flows.exams.createSlot(await user('teacher'), body), 'not_found', 404);
      assert.equal((await db.getExamSlot(made.slot.id)).status, 'draft');
    });

    await check('exam fixes: the JSON adapter lists undated slots last, like Postgres, so both return the same pages', async () => {
      const sec = await section('EX104', { students: [] });
      const mk = (id, date, start) => db.saveExamSlot({
        id, termId: '2569-1', sectionId: sec.id, unitId: w.units.dept.id, kind: 'makeup', date, start, end: start ? '23:00' : null, rooms: [], invigilatorIds: [], forUserIds: ['x'], note: { en: '', th: '' },
        status: 'draft', round: 0, editors: [], batchId: null, published: null, cancel: false, publishedAt: null,
      }, { expectedVersion: 0 });
      const a = '00000000-0000-0000-0000-0000000000';
      await mk(`exs_${a}01`, null, null);
      await mk(`exs_${a}02`, w.isoDay(90), '13:00');
      await mk(`exs_${a}03`, w.isoDay(90), '09:30');
      await mk(`exs_${a}04`, w.isoDay(89), '10:00');
      const list = (await db.listExamSlots({ sectionIds: [sec.id], limit: 10 })).map((s) => s.id.slice(-2));
      assert.deepEqual(list, ['04', '03', '02', '01']);
    });

    await check('workflow fixes: a custom role that only approves a step-7 flow (assist.manage) can give and receive delegations, a plain student cannot', async () => {
      const day = 864e5;
      const a = await user('assist');
      const b = await user('assistFar');
      assert.equal(w.engine.canDelegate(a), true);
      assert.equal(w.engine.canDelegate(await user('student')), false);
      assert.equal(w.engine.canDelegate(await user('far')), false);
      const made = await w.engine.delegate(a, { toUserId: b.id, endsAt: new Date(Date.now() + day).toISOString() });
      assert.equal(made.toUserId, b.id);
      await refused(w.engine.delegate(a, { toUserId: ids.student, endsAt: new Date(Date.now() + day).toISOString() }), 'invalid_fields', 400);
      await w.engine.revoke(a, made.id);
    });

    await check('workflow fixes: a step with nobody to ask still escalates after twice its time, and an escalation with nobody to ask is tried again until someone can be asked', async () => {
      const { createEngine } = require('../../server/lib/workflow/engine');
      const { defineType } = require('../../server/lib/workflow/types');
      const hour = 36e5;
      let clock = Date.now();
      const map = new Map();
      defineType(map, 'checks.stuckesc', {
        feature: 'workflow',
        name: { en: 'Stuck check', th: 'ตรวจค้าง' },
        defaultSteps: [{ id: 'advisor', name: { en: 'Advisor', th: 'ที่ปรึกษา' }, approvers: [{ kind: 'advisor' }], mode: 'any', slaHours: 1, escalateTo: { kind: 'role', roleId: 'dean', scope: 'case' } }],
      });
      const eng = createEngine({ db, access: w.access, settings: w.settings, now: () => clock, types: map, features: w.features });
      const begin = (unitId) => eng.start({ type: 'checks.stuckesc', subjectUserId: ids.student3, createdBy: ids.student3, unitId, title: { en: 'x', th: 'x' }, payload: {}, context: {} });
      const stuck = await begin(w.units.dept.id);
      assert.deepEqual([stuck.steps[0].assignees.length, Boolean(stuck.steps[0].stuck)], [0, true]);
      const alone = await begin(w.units.dept2.id);
      assert.equal(alone.steps[0].assignees.length, 0);
      clock += 3 * hour;
      await eng.runSla();
      const first = (await db.getCase(stuck.id)).steps[0];
      assert.ok(first.escalated.includes(ids.dean), 'the dean was asked');
      assert.equal(first.stuck, false);
      assert.ok(first.assignees.includes(ids.dean));
      const none = (await db.getCase(alone.id)).steps[0];
      assert.equal(none.escalatedAt || null, null, 'no dean there yet, so nothing was recorded as escalated');
      const dean2 = (await db.createUser({ studentId: 'dean-two-fac2', email: 'dean2@example.org', name: 'Dean Two', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: w.units.fac2.id, roles: [{ roleId: 'dean', scopeUnitId: w.units.fac2.id }] })).id;
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      clock += hour;
      await eng.runSla();
      const later = (await db.getCase(alone.id)).steps[0];
      assert.ok(later.escalated.includes(dean2), 'asked once a dean exists');
      assert.equal(Boolean(later.stuck), false);
    });

    await check('grade fixes: with grades switched off the grade rows are empty and the grades table is not read at all', async () => {
      const { rowsFor } = require('../../server/lib/grades/summary');
      const ctx = { db, settings: w.settings, features: w.features, log: { warn() {}, log() {} } };
      const student = await user('student');
      const real = db.listGrades;
      let reads = 0;
      db.listGrades = (...a) => {
        reads += 1;
        return real.apply(db, a);
      };
      try {
        w.off.add('grades');
        const off = await rowsFor(ctx, null, student);
        assert.deepEqual([off.rows, off.per, reads], [[], [], 0]);
        w.off.delete('grades');
        await rowsFor(ctx, null, student);
        assert.ok(reads > 0, 'read once the feature is on');
      } finally {
        w.off.delete('grades');
        db.listGrades = real;
      }
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { examsWorkflowMediumFixChecks };
