'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld, room } = require('./exams');
const { addDays } = require('../../server/lib/exams/common');

async function examFixChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, user, section, decide, refused, prove } = w;
  const x = flows.exams;
  try {
    const officer = await user('officer');
    const a = await section('EX101', { students: ['student'] });
    const b = await section('EX102', { students: ['student2'] });
    const c = await section('EX103', { students: ['student3'] });
    const d = await section('EX104', { students: ['student3'] });
    const day = w.isoDay(30);
    const make = (s, rooms) => x.createSlot(officer, { sectionId: s.id, kind: 'final', date: day, start: '09:00', end: '11:00', rooms }).then((r) => r.slot);
    const send = (slots) => x.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: slots.map((s) => s.id) }, { prove });

    await check('exam fixes: a batch sent while another pending batch books the same room is refused at approval (409 exam_conflicts) once the other is published', async () => {
      const sa = await make(a, [room('R-dup', 10)]);
      const sb = await make(b, [room('R-dup', 10)]);
      const one = await send([sa]);
      const two = await send([sb]);
      await decide('approver', one.caseId);
      assert.equal((await db.getExamSlot(sa.id)).status, 'published');
      await refused(decide('approver', two.caseId), 'exam_conflicts', 409);
      assert.equal((await db.getExamSlot(sb.id)).status, 'draft');
      await decide('approver', two.caseId, 'return', 'room taken');
    });

    await check('exam fixes: publishing re-checks clashes, so an approved batch that clashes with one published first is closed as stale and not published', async () => {
      const sc = await make(c, [room('R-two', 10)]);
      const sd = await make(d, [room('R-two', 10)]);
      const one = await send([sc]);
      const two = await send([sd]);
      await decide('approver', one.caseId);
      const cs = await db.getCase(two.caseId);
      await x.onDecided({ ...cs, status: 'approved' });
      const batch = await db.getExamBatch(cs.payload.batchId);
      assert.equal(batch.status, 'stale');
      const now = await db.getExamSlot(sd.id);
      assert.equal(now.status, 'draft');
      assert.equal(now.published, null);
      assert.equal(now.batchId, null);
    });

    await check('exam fixes: hundreds of clashes elsewhere in the term no longer hide a real student or room clash in the batch being sent', async () => {
      const later = w.isoDay(31);
      const far = await section('EX105', { students: [], unitId: w.units.dept2.id });
      for (let i = 0; i < 40; i += 1) {
        await db.saveExamSlot({
          id: `exs_00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, termId: '2569-1', sectionId: far.id, unitId: w.units.dept2.id, kind: 'makeup', date: later, start: '09:00', end: '11:00',
          rooms: [room('R-fill', 5)], invigilatorIds: [], forUserIds: ['fillerstudent'], note: { en: '', th: '' }, status: 'draft', round: 0, editors: [], batchId: null, published: null, cancel: false, publishedAt: null,
        }, { expectedVersion: 0 });
      }
      await db.setEnrollment({ sectionId: b.id, userId: w.ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      const ma = (await x.createSlot(officer, { sectionId: a.id, kind: 'midterm', date: later, start: '09:00', end: '11:00', rooms: [room('R-real', 10)] })).slot;
      const mb = (await x.createSlot(officer, { sectionId: b.id, kind: 'midterm', date: later, start: '10:00', end: '12:00', rooms: [room('R-real', 10)] })).slot;
      const err = await refused(send([ma, mb]), 'exam_conflicts', 409);
      const found = err.extra.blocking;
      assert.ok(found.some((k) => k.code === 'student_clash' && k.userId === w.ids.student && k.slotIds.includes(ma.id) && k.slotIds.includes(mb.id)), JSON.stringify(found));
      assert.ok(found.some((k) => k.code === 'room_clash' && k.room === 'R-real'), JSON.stringify(found));
      assert.ok(!found.some((k) => k.slotIds.some((id) => id.startsWith('exs_00000000'))));
    });

    await check('exam fixes: a published exam with an unapproved change or cancellation stays live — reminders, clash checks, missed-exam requests and the student view keep the published one', async () => {
      const soon = addDays(x.today(), 1);
      const p = (await x.createSlot(officer, { sectionId: c.id, kind: 'midterm', date: soon, start: '09:00', end: '10:00', rooms: [room('R-live', 10)] })).slot;
      await decide('approver', (await send([p])).caseId);
      const pub = await db.getExamSlot(p.id);
      await x.updateSlot(officer, p.id, { version: pub.version, date: w.isoDay(40) });
      assert.equal((await db.getExamSlot(p.id)).status, 'draft');
      const notes = await x.noticesFor(await user('student3'), 0);
      assert.ok(notes.some((n) => n.kind === 'exam_soon' && n.title.en.includes('EX103')), JSON.stringify(notes));
      assert.equal((await x.remindDue()).slots >= 1, true);
      assert.ok((await db.listExamSlots({ termId: '2569-1', live: true, date: soon })).some((s) => s.id === p.id));
      const q = (await x.createSlot(officer, { sectionId: d.id, kind: 'midterm', date: soon, start: '09:30', end: '10:30', rooms: [room('R-live', 10)] })).slot;
      let err = await refused(send([q]), 'exam_conflicts', 409);
      assert.ok(err.extra.blocking.some((k) => k.code === 'room_clash' && k.slotIds.includes(p.id)));
      assert.ok(err.extra.blocking.some((k) => k.code === 'student_clash' && k.slotIds.includes(p.id)));
      await x.cancelSlot(officer, p.id);
      err = await refused(send([q]), 'exam_conflicts', 409);
      assert.ok(err.extra.blocking.some((k) => k.code === 'room_clash' && k.slotIds.includes(p.id)));

      const mk = await x.createMakeup({ sectionId: b.id, userId: w.ids.student, by: null });
      const ready = await x.updateSlot(officer, mk.id, { version: mk.version, date: w.isoDay(-1), start: '13:00', end: '14:00', rooms: [room('R-mk', 5)] });
      await decide('approver', (await send([ready.slot])).caseId);
      const live = await db.getExamSlot(mk.id);
      assert.equal(live.status, 'published');
      await x.updateSlot(officer, mk.id, { version: live.version, date: w.isoDay(5), forUserIds: [w.ids.student2] });
      const student = await user('student');
      const mine = (await x.me(student, { get: (k) => (k === 'termId' ? '2569-1' : '') })).rows.find((r) => r.sectionId === b.id);
      assert.equal(mine.makeup.length, 1);
      assert.equal(mine.makeup[0].date, w.isoDay(-1));
      const other = (await x.me(await user('student2'), { get: (k) => (k === 'termId' ? '2569-1' : '') })).rows.find((r) => r.sectionId === b.id);
      assert.equal(other ? other.makeup.length : 0, 0);
      assert.ok((await flows.absences.me(student)).missable.some((s) => s.id === mk.id));
      const filed = await flows.absences.create(student, { kind: 'missed_exam', examSlotId: mk.id, reasonCode: 'sick' });
      assert.ok(filed.request && filed.request.id);
    });
  } finally {
    w.cleanup();
  }
}

async function adapters(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-f3-db-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), cleanup: async () => fs.rmSync(tmp, { recursive: true, force: true }) }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    list.push({
      name: 'postgres',
      db: await createDb(config, { root }),
      cleanup: async (tag) => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        await client.query('DELETE FROM scx_exam_slots WHERE term_id LIKE $1', [`%${tag}%`]);
        await client.end();
      },
    });
  }
  return list;
}

async function liveAdapterChecks({ check, root }) {
  for (const { name, db, cleanup } of await adapters(root)) {
    const tag = `f3${crypto.randomBytes(4).toString('hex')}`;
    const termId = `2999-${tag}`;
    const base = {
      termId, unitId: 'ou_a', start: '09:00', end: '11:00', rooms: [], invigilatorIds: [], note: { en: '', th: '' }, round: 1, editors: [], batchId: null, cancel: false, publishedAt: null,
    };
    try {
      await check(`exam fixes (${name}): listing with live: true returns the published view — published date, published make-up students, edits and pending cancels kept, never-published drafts and cancelled slots left out`, async () => {
        const shown = { date: '2999-02-01', start: '09:00', end: '11:00', rooms: [], invigilatorIds: [], forUserIds: [`${tag}u1`], note: { en: '', th: '' } };
        const edited = await db.saveExamSlot({ ...base, sectionId: `${tag}|A`, kind: 'makeup', date: '2999-03-01', forUserIds: [`${tag}u2`], status: 'draft', published: shown }, { expectedVersion: 0 });
        const cancelling = await db.saveExamSlot({ ...base, sectionId: `${tag}|B`, kind: 'makeup', date: '2999-02-01', forUserIds: [`${tag}u1`], status: 'draft', cancel: true, published: shown }, { expectedVersion: 0 });
        await db.saveExamSlot({ ...base, sectionId: `${tag}|C`, kind: 'makeup', date: '2999-02-01', forUserIds: [`${tag}u1`], status: 'draft', published: null }, { expectedVersion: 0 });
        await db.saveExamSlot({ ...base, sectionId: `${tag}|D`, kind: 'makeup', date: '2999-02-01', forUserIds: [`${tag}u1`], status: 'cancelled', published: null }, { expectedVersion: 0 });
        const ids = (list) => list.map((s) => s.id).sort();
        assert.deepEqual(ids(await db.listExamSlots({ termId, live: true })), [edited.id, cancelling.id].sort());
        assert.deepEqual(ids(await db.listExamSlots({ termId, live: true, date: '2999-02-01' })), [edited.id, cancelling.id].sort());
        assert.deepEqual(ids(await db.listExamSlots({ termId, live: true, date: '2999-03-01' })), []);
        assert.deepEqual(ids(await db.listExamSlots({ termId, live: true, userId: `${tag}u1` })), [edited.id, cancelling.id].sort());
        assert.deepEqual(ids(await db.listExamSlots({ termId, live: true, userId: `${tag}u2` })), []);
        assert.deepEqual(ids(await db.listExamSlots({ termId, userId: `${tag}u2` })), [edited.id]);
        assert.equal(await db.countExamSlots({ termId, live: true }), 2);
      });
    } finally {
      await cleanup(tag);
    }
  }
}

async function standingFixChecks({ check, root }) {
  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, standing: s } = w;
  const L = require('../../server/lib/grades/lock');
  try {
    await check('standing fixes: a locked grade in an earlier term hides the published GPAX and status of every later term from the student', async () => {
      const early = await w.section('GR111', { termId: '2567-1', students: ['student2'] });
      await db.createGrades([{ ...w.grade('student2', '2567-1', 'GR111', 'B'), sectionId: early.id }, w.grade('student2', '2567-2', 'GR112', 'A')]);
      await s.computeTerm('2567-2');
      const batch = (await s.submit(await user('registrar'), { termId: '2567-2', unitId: w.units.fac.id }, { prove: w.prove })).batch;
      await w.decide('registrar2', batch.caseId);
      await w.decide('dean', batch.caseId);
      assert.equal((await db.getStanding(ids.student2, '2567-2')).published, true);
      const shown = (await s.me(await user('student2'))).items.find((x) => x.termId === '2567-2');
      assert.ok(shown.gpax !== undefined && shown.status !== 'pending');
      L.useLock({ key: 'f3.standing', locked: async ({ sectionIds }) => new Set(sectionIds.filter((id) => id === early.id)) });
      try {
        const mine = (await s.me(await user('student2'))).items.find((x) => x.termId === '2567-2');
        assert.equal(mine.status, 'pending');
        assert.equal(mine.gpax, undefined);
        assert.equal((await s.latestFor(await user('student2'), await user('student2'))).status, 'pending');
        assert.notEqual((await s.latestFor(await user('registrar'), await user('student2'))).status, 'pending', 'staff never see the lock');
      } finally {
        L.dropLock('f3.standing');
      }
    });

    await check('standing fixes: approving a standing batch re-checks it against the live grades, so a grade change after sending refuses the approval (409 standing_changed) and marks the batch stale', async () => {
      await db.createGrades([w.grade('student', '2567-1', 'GR113', 'D'), w.grade('student', '2567-2', 'GR114', 'F')]);
      await s.computeTerm('2567-2');
      const before = await db.getStanding(ids.student, '2567-2');
      const batch = (await s.submit(await user('registrar'), { termId: '2567-2', unitId: w.units.fac.id }, { prove: w.prove })).batch;
      await db.createGrades([w.grade('student', '2567-2', 'GR105', 'A')]);
      await w.refused(w.decide('registrar2', batch.caseId), 'standing_changed');
      assert.equal((await db.getStandingBatch(batch.id)).status, 'stale');
      const after = await db.getStanding(ids.student, '2567-2');
      assert.equal(after.published, false);
      assert.equal(after.batchId, null);
      assert.notEqual(Number(after.gpax), Number(before.gpax));
    });

    await check('standing fixes: academic standing needs the graduation check, so switching graduation off switches standing off instead of leaving its dean step with no possible approver', async () => {
      const F = require('../../server/lib/features');
      assert.ok(F.byKey.get('academicStanding').requires.includes('graduation'));
      assert.ok(F.dependentsOf('graduation').includes('academicStanding'));
      const f = F.createFeatures({ settings: { get: () => ({ features: { graduation: false } }) }, env: {} });
      assert.equal(f.on('graduation'), false);
      assert.equal(f.on('academicStanding'), false);
      const on = F.createFeatures({ settings: { get: () => ({}) }, env: {} });
      assert.equal(on.on('academicStanding'), true);
    });

    await check('graduation fixes: a locked grade in a course outside the curriculum keeps the check from passing and counts as waiting credits, so the student cannot apply on a GPAX that hides it', async () => {
      const { compute } = require('../../server/lib/graduation/check');
      const { defaultsFor } = require('../../server/lib/graduation/rules');
      const math = await require('../../server/lib/grades/scale').loadMath();
      const curriculum = { id: 'cur-f3', code: 'F3', name: { en: 'F3', th: 'F3' }, totalCredits: 6, categories: [{ key: 'core', name: { en: 'Core', th: 'แกน' }, minCredits: 6 }], courses: [{ courseCode: 'GR111', categoryKey: 'core' }, { courseCode: 'GR112', categoryKey: 'core' }] };
      const rules = { ...defaultsFor(curriculum), version: 1, minGpax: 2 };
      const r = (courseCode, letter, locked = false) => (locked
        ? { gradeId: `f3${courseCode}`, termId: '2567-2', sectionId: `2567-2|${courseCode}|01`, courseCode, credits: 3, letter: null, points: null, gpa: false, earn: false, register: true, locked: true, repeat: 'counted' }
        : { gradeId: `f3${courseCode}`, termId: '2567-1', sectionId: null, courseCode, credits: 3, letter, points: { A: 4, B: 3 }[letter], gpa: true, earn: true, register: true, locked: false, repeat: 'counted' });
      const run = (rows) => compute({ curriculum, rules, rows, termOrder: new Map([['2567-1', 0], ['2567-2', 1]]), math, repeat: 'latest', decimals: 2, gpax: 3.5 });
      assert.equal(run([r('GR111', 'B'), r('GR112', 'A')]).summary.passed, true);
      const out = run([r('GR111', 'B'), r('GR112', 'A'), r('XX999', null, true)]);
      assert.ok(out.notCounted.some((c) => c.courseCode === 'XX999'));
      assert.equal(out.summary.passed, false);
      assert.equal(out.summary.credits.waiting, 3);

      await db.saveCurriculum({ ...curriculum, unitId: w.units.dept.id, degree: { en: 'B.Sc.', th: 'วท.บ.' }, year: 2024, active: true });
      const late = await w.section('GR113', { termId: '2567-2', students: ['student2'] });
      await db.createGrades([{ ...w.grade('student2', '2567-2', 'GR113', 'F'), sectionId: late.id }]);
      const me = await user('student2');
      assert.equal((await w.graduation.build(me, me, { curriculumId: 'cur-f3' })).result.summary.passed, true, 'the F outside the curriculum is shown and not counted');
      L.useLock({ key: 'f3.graduation', locked: async ({ sectionIds }) => new Set(sectionIds.filter((id) => id === late.id)) });
      try {
        const built = await w.graduation.build(me, me, { curriculumId: 'cur-f3' });
        assert.equal(built.result.summary.passed, false);
        assert.equal(built.result.summary.credits.waiting, 3);
        const staff = await w.graduation.build(await user('registrar'), me, { curriculumId: 'cur-f3' });
        assert.equal(staff.result.summary.passed, true, 'staff see the real grade');
      } finally {
        L.dropLock('f3.graduation');
      }
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

async function examsGradesFixChecks({ check, root }) {
  await examFixChecks({ check, root });
  await liveAdapterChecks({ check, root });
  await standingFixChecks({ check, root });
}

module.exports = { examsGradesFixChecks };
