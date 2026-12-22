'use strict';

const assert = require('node:assert/strict');
const { examWorld, room } = require('./exams');

async function examConflictChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, ids, user, section, refused, prove } = w;
  const x = flows.exams;
  const q = (o) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
  const codes = (list) => list.map((c) => c.code).sort();
  try {
    const a = await section('EX101', { students: ['student', 'student2'] });
    const b = await section('EX102', { students: ['student'] });
    const c = await section('EX103', { students: ['student3'], schedule: [] });
    const d = await section('EX104', { students: ['student2'], teachers: ['teacher2'] });
    const day = w.isoDay(30);
    const weekday = ((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    await db.saveSection({ ...(await db.getSection(d.id)), schedule: [{ day: weekday, start: '08:00', end: '10:15', room: 'L1' }] });
    const officer = await user('officer');
    const make = (s, kind, start, end, rooms, extra = {}) => x.createSlot(officer, { sectionId: s.id, kind, date: day, start, end, rooms, ...extra }).then((r) => r.slot);

    const sa = await make(a, 'final', '09:00', '11:00', [room('101', 10)]);
    const sb = await make(b, 'final', '10:30', '12:00', [room('102', 10)]);

    await check('exam conflicts: a student with two exams at overlapping times blocks publishing (409 exam_conflicts with the list)', async () => {
      const out = await x.conflicts(officer, q({ termId: '2569-1' }));
      assert.ok(out.blocking.some((k) => k.code === 'student_clash' && k.userId === ids.student && k.slotIds.includes(sa.id) && k.slotIds.includes(sb.id)));
      const err = await refused(x.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [sa.id, sb.id] }, { prove }), 'exam_conflicts', 409);
      assert.ok(err.extra.blocking.length >= 1);
    });

    await check('exam conflicts: extra minutes of an approved arrangement extend the end, so exams back to back clash for that student only', async () => {
      await db.saveExamSlot({ ...(await db.getExamSlot(sb.id)), start: '11:00', end: '12:00' }, { expectedVersion: (await db.getExamSlot(sb.id)).version });
      let out = await x.conflicts(officer, q({ termId: '2569-1' }));
      assert.ok(!out.blocking.some((k) => k.code === 'student_clash'), 'no clash without extra time');
      await db.saveAssistRequest({ userId: ids.student, termId: null, needs: ['extra_time'], extraMinutes: 30, sealed: null, evidenceIds: [], consentShare: true, validFrom: w.isoDay(-1), validTo: w.isoDay(60), status: 'approved', caseId: null }, { expectedVersion: 0 });
      out = await x.conflicts(officer, q({ termId: '2569-1' }));
      const clash = out.blocking.filter((k) => k.code === 'student_clash');
      assert.equal(clash.length, 1);
      assert.equal(clash[0].userId, ids.student);
    });

    await check('exam conflicts: a room booked twice at the same time and seats short both block; invigilator double-booked blocks', async () => {
      const sc = await make(c, 'final', '09:30', '10:30', [room('101', 10)], { invigilatorIds: [ids.teacher2] });
      const sd = await make(d, 'final', '10:00', '11:00', [room('201', 0 + 1)], { invigilatorIds: [ids.teacher2] });
      const out = await x.conflicts(officer, q({ termId: '2569-1' }));
      assert.ok(out.blocking.some((k) => k.code === 'room_clash' && k.slotIds.includes(sa.id) && k.slotIds.includes(sc.id)));
      assert.ok(out.blocking.some((k) => k.code === 'invigilator_clash' && k.userId === ids.teacher2));
      await db.setEnrollment({ sectionId: d.id, userId: ids.student3, status: 'enrolled', source: 'staff', by: 'check' });
      const again = await x.conflicts(officer, q({ termId: '2569-1' }));
      assert.ok(again.blocking.some((k) => k.code === 'seats_short' && k.slotIds[0] === sd.id && k.students === 2 && k.capacity === 1));
    });

    await check('exam conflicts: warnings only — more than maxPerDay exams, a short gap, outside the calendar window, an invigilator who teaches then', async () => {
      await db.saveCalendarEvent({ id: 'ev-final-check', termId: '2569-1', kind: 'final', startsOn: w.isoDay(40), endsOn: w.isoDay(45), unitId: null, name: { en: 'Finals', th: 'สอบปลายภาค' } }).catch(() => null);
      const e = await section('EX105', { students: ['student'] });
      await make(e, 'final', '12:10', '12:40', [room('501', 10)]);
      const out = await x.conflicts(officer, q({ termId: '2569-1' }));
      const warn = codes(out.warnings);
      assert.ok(warn.includes('max_per_day'), warn.join());
      assert.ok(warn.includes('short_gap'), warn.join());
      assert.ok(warn.includes('invigilator_teaching'), warn.join());
      if ((await db.listCalendarEvents({ termId: '2569-1' })).some((ev) => ev.kind === 'final')) assert.ok(warn.includes('outside_window'), warn.join());
      assert.ok(!codes(out.blocking).includes('max_per_day'));
    });

    await check('exam conflicts: a slot outside the term dates blocks; the adapter self-join finds clashes through make-up slots too', async () => {
      const late = await x.createSlot(officer, { sectionId: a.id, kind: 'midterm', date: w.isoDay(200), start: '09:00', end: '10:00', rooms: [room('900', 10)] });
      const out = await x.conflicts(officer, q({ termId: '2569-1' }));
      assert.ok(out.blocking.some((k) => k.code === 'outside_term' && k.slotIds[0] === late.slot.id));
      const mk = await x.createMakeup({ sectionId: b.id, userId: ids.student, by: null });
      await db.saveExamSlot({ ...mk, date: day, start: '09:30', end: '10:00', rooms: [room('701', 2)] }, { expectedVersion: mk.version });
      const rows = await db.examClashes({ termId: '2569-1' });
      assert.ok(rows.some((r) => r.userId === ids.student && [r.slotA, r.slotB].includes(mk.id)));
      assert.ok((await db.roomClashes({ termId: '2569-1' })).length >= 1);
    });

    await check('exam conflicts: out-of-unit staff get 404 for a unit outside their scope; people without exam rights get 403', async () => {
      await refused(x.conflicts(await user('officerFar'), q({ termId: '2569-1', unitId: w.units.fac.id })), 'not_found', 404);
      await refused(x.conflicts(await user('teacher'), q({ termId: '2569-1' })), 'forbidden', 403);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { examConflictChecks };
