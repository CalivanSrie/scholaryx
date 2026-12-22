'use strict';

const assert = require('node:assert/strict');
const { examWorld, room } = require('./exams');

async function absenceChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, ids, user, section, decide, refused, eligible, prove, audits, mails } = w;
  const x = flows.absences;
  const ex = flows.exams;
  const NOTE = 'Hospital visit for a private matter';
  try {
    const s1 = await section('EX101', { students: ['student', 'student2'], teachers: ['teacher'] });
    const s2 = await section('EX102', { students: ['student'], teachers: ['teacher2'] });

    await check('absences: class leave makes one case per section for its teachers; a teacher sees the reason code and the note only when shared', async () => {
      const out = await x.create(await user('student'), { kind: 'class', termId: '2569-1', from: w.isoDay(-1), to: w.isoDay(0), sectionIds: [s1.id, s2.id], reasonCode: 'sick', note: NOTE, shareNote: false });
      const r = await db.getAbsenceRequest(out.request.id);
      assert.equal(r.caseIds.length, 2);
      assert.ok(!JSON.stringify(r).includes(NOTE), 'note sealed');
      for (const e of r.caseIds) {
        const c = await db.getCase(e.caseId);
        assert.equal(c.type, 'absences.class');
        assert.ok(!JSON.stringify(c.payload).includes('sick') && !JSON.stringify(c).includes(NOTE));
      }
      const c1 = r.caseIds.find((e) => e.sectionId === s1.id).caseId;
      assert.equal(await eligible('teacher', c1), true);
      assert.equal(await eligible('teacher2', c1), false);
      assert.equal(await eligible('admin', c1), false);
      const seen = await x.teaching(await user('teacher'), { get: (k) => (k === 'termId' ? '2569-1' : '') });
      assert.equal(seen.items.length, 1);
      assert.equal(seen.items[0].reasonCode, 'sick');
      assert.equal(seen.items[0].note, undefined);
      assert.equal(seen.items[0].caseIds.length, 1, 'only the case of their own section');
      await decide('teacher', c1);
      assert.equal((await db.getAbsenceRequest(r.id)).status, 'pending');
      await decide('teacher2', r.caseIds.find((e) => e.sectionId === s2.id).caseId, 'reject', 'not allowed');
      assert.equal((await db.getAbsenceRequest(r.id)).status, 'partly_approved');
      assert.ok(audits.filter((a) => a.action === 'absence_decided').every((a) => !a.name.includes('sick')));
    });

    await check('absences: class leave outside the filing window is refused; a teacher who stops teaching the section cannot acknowledge', async () => {
      await refused(x.create(await user('student'), { kind: 'class', termId: '2569-1', from: w.isoDay(-10), to: w.isoDay(-9), sectionIds: [s1.id], reasonCode: 'personal' }), 'leave_window_closed', 409);
      await refused(x.create(await user('student'), { kind: 'class', termId: '2569-1', from: w.isoDay(2), to: w.isoDay(2), sectionIds: [s1.id], reasonCode: 'personal' }), 'leave_window_closed', 409);
      const out = await x.create(await user('student2'), { kind: 'class', termId: '2569-1', from: w.isoDay(0), to: w.isoDay(0), sectionIds: [s1.id], reasonCode: 'personal', note: NOTE, shareNote: true });
      const seen = await x.teaching(await user('teacher'), { get: (k) => (k === 'termId' ? '2569-1' : '') });
      assert.equal(seen.items.find((i) => i.id === out.request.id).note, NOTE);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher2] });
      assert.equal(await eligible('teacher', out.request.caseIds[0].caseId), false);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher] });
      await x.withdraw(await user('student2'), out.request.id);
      assert.equal((await db.getAbsenceRequest(out.request.id)).status, 'withdrawn');
    });

    await check('absences: a missed exam within the window makes an absences.makeup case (teacher, head, registrar) and approval creates a make-up draft slot', async () => {
      const officer = await user('officer');
      const slot = (await ex.createSlot(officer, { sectionId: s1.id, kind: 'midterm', date: w.isoDay(-2), start: '09:00', end: '10:00', rooms: [room('101', 10)] })).slot;
      const b = await ex.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [slot.id] }, { prove }).catch((e) => e);
      assert.ok(!(b instanceof Error) || b.code === 'exam_conflicts', String(b && b.code));
      if (b instanceof Error) throw b;
      await decide('approver', b.caseId);
      await refused(x.create(await user('student3'), { kind: 'missed_exam', examSlotId: slot.id, reasonCode: 'sick' }), 'invalid_fields', 400);
      const out = await x.create(await user('student'), { kind: 'missed_exam', examSlotId: slot.id, reasonCode: 'sick' });
      await refused(x.create(await user('student'), { kind: 'missed_exam', examSlotId: slot.id, reasonCode: 'sick' }), 'request_exists', 409);
      const caseId = out.request.caseIds[0].caseId;
      assert.equal((await db.getCase(caseId)).type, 'absences.makeup');
      await decide('teacher', caseId);
      assert.equal(await eligible('teacher', caseId), false, 'one person never does two steps');
      await decide('head', caseId);
      assert.equal(await eligible('admin', caseId), false);
      await decide('officer', caseId);
      const r = await db.getAbsenceRequest(out.request.id);
      assert.equal(r.status, 'approved');
      const mk = await db.getExamSlot(r.makeupSlotId);
      assert.deepEqual([mk.kind, mk.status, mk.forUserIds], ['makeup', 'draft', [ids.student]]);
    });

    await check('absences: a missed exam after missedExamDays is refused', async () => {
      const officer = await user('officer');
      const slot = (await ex.createSlot(officer, { sectionId: s2.id, kind: 'midterm', date: w.isoDay(-20), start: '09:00', end: '10:00', rooms: [room('102', 10)] })).slot;
      const b = await ex.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [slot.id] }, { prove });
      await decide('approver', b.caseId);
      await refused(x.create(await user('student'), { kind: 'missed_exam', examSlotId: slot.id, reasonCode: 'sick' }), 'missed_exam_window_closed', 409);
    });

    await check('absences: term leave goes advisor, head, dean, registrar; only for a term not yet teaching; on approval registration is blocked (term_leave) and the office lists the record status to update', async () => {
      await refused(x.create(await user('student'), { kind: 'term_leave', termId: '2569-1', reasonCode: 'family' }), 'term_started', 409);
      const out = await x.create(await user('student'), { kind: 'term_leave', termId: '2569-2', reasonCode: 'family', note: NOTE });
      const caseId = out.request.caseIds[0].caseId;
      assert.equal(await eligible('teacher2', caseId), false);
      assert.equal(await eligible('teacher', caseId), true, 'the advisor');
      await decide('teacher', caseId);
      await decide('head', caseId);
      await decide('dean', caseId);
      assert.equal(await x.termLeaveBlock({ db, studentId: ids.student, termId: '2569-2' }), null);
      await decide('officer', caseId);
      assert.equal((await db.getAbsenceRequest(out.request.id)).status, 'approved');
      const block = await x.termLeaveBlock({ db, studentId: ids.student, termId: '2569-2' });
      assert.equal(block.code, 'term_leave');
      assert.equal(await x.termLeaveBlock({ db, studentId: ids.student, termId: '2569-1' }), null);
      const office = await x.office(await user('officer'), { get: () => '' });
      const row = office.recordStatus.find((r2) => r2.absenceId === out.request.id);
      assert.ok(row && row.target === 'leave');
      assert.ok(!JSON.stringify(office).includes(NOTE));
      await refused(x.create(await user('student'), { kind: 'term_leave', termId: '2569-2', reasonCode: 'family' }), 'request_exists', 409);
      assert.ok(mails.every((m) => !m.text.includes(NOTE) && !m.text.includes('family')));
    });

    await check('absences: who sees a request — the student, the office in unit, teachers of its sections and the advisor; others 404', async () => {
      const r = (await db.listAbsenceRequests({ userId: ids.student, kind: 'term_leave' }))[0];
      assert.equal((await x.view(await user('student'), r.id)).request.note, NOTE);
      assert.equal((await x.view(await user('officer'), r.id)).request.note, NOTE);
      assert.equal((await x.view(await user('teacher'), r.id)).role, 'advisor');
      assert.equal((await x.view(await user('teacher'), r.id)).request.note, undefined);
      await refused(x.view(await user('officerFar'), r.id), 'not_found', 404);
      await refused(x.view(await user('admin'), r.id), 'not_found', 404);
      await refused(x.office(await user('teacher'), { get: () => '' }), 'forbidden', 403);
    });

    await check('absences: settings validated; off = gone keeps the data', async () => {
      assert.deepEqual(x.config(), { missedExamDays: 7, classLeaveDaysBefore: 0, classLeaveDaysAfter: 7, termLeaveMaxTerms: 4 });
      await refused(Promise.resolve().then(() => x.readSettings({ termLeaveMaxTerms: 0 })), 'invalid_fields', 400);
      w.off.add('absences');
      assert.equal(x.on(), false);
      w.off.delete('absences');
      assert.ok((await db.listAbsenceRequests({ userId: ids.student })).length >= 3);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { absenceChecks };
