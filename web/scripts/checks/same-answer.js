// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { examWorld, room } = require('./exams');

const RIGHTS = ['exams.manage', 'registration.manage', 'grades.manage', 'transfer.approve', 'competency.manage', 'records.manage', 'academics.manage'];

async function sameAnswerChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, ids, user, section, prove } = w;
  const I = require('../../server/lib/imports');
  const { toCsv } = require('../../server/lib/csv');
  for (const name of ['exams', 'registration', 'grades', 'transfer', 'competency', 'records', 'academics']) require(`../../server/lib/${name}/imports`);
  try {
    await db.createRole({ id: 'same_office', name: { en: 'Office', th: 'สำนักงาน' }, permissions: RIGHTS, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    const office = async (id, unitId) => (await db.createUser({ studentId: id, email: `${id}@example.org`, name: id, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: unitId, roles: [{ roleId: 'same_office', scopeUnitId: unitId }] })).id;
    ids.near = await office('sa-near', w.units.fac.id);
    ids.whole = await office('sa-whole', w.units.top.id);
    await w.access.reload(db);
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    await flows.competency.seed();
    await section('EX101');
    await section('EX102', { students: ['far'], unitId: w.units.fac2.id });
    const FAR = { section: '2569-1|EX102|01', student: 's0009' };
    const NONE = { section: '2569-1|EX102|77', student: 's7777' };
    const day = w.isoDay(20);
    const cases = {
      'exam-slots': (x) => ({ term_id: '2569-1', section_id: x.section, kind: 'final', date: day, start: '09:00', end: '11:00', room: '301', building: 'A', capacity: '30' }),
      'section-class-codes': (x) => ({ section_id: x.section, class_code: 'abc123x' }),
      'registration-requests': (x) => ({ student_id: x.student, term_id: '2569-2', section_id: '2569-2|EX101|01', action: 'add' }),
      'grades-history': (x) => ({ student_id: x.student, term_id: '2566-1', course_code: 'EX101', credits: '3', letter: 'A' }),
      'transfer-credits': (x) => ({ student_id: x.student, curriculum_id: 'cur-none', course_code: 'EX101', credits: '3', institution: 'Elsewhere', country: 'TH' }),
      'competency-results': (x) => ({ student_id: x.student, type_key: 'english_exit', taken_on: '2026-01-10', part1: '10', part2: '10', part3: '10' }),
      'student-records': (x) => ({ student_id: x.student, admission_year: '2567' }),
      enrollments: (x) => ({ term_id: '2569-1', course_code: 'EX102', section: x.section.split('|')[2], student_id: 's0001' }),
      'grade-scores': (x) => ({ section_id: x.section, student_id: 's0009', component: 'midterm', score: '5' }),
      'grade-letters': (x) => ({ section_id: x.section, student_id: 's0009', letter: 'A' }),
    };
    const answers = async (as, key, rows) => {
      const type = I.getType(key);
      const head = Object.keys(rows[0]);
      const ctx = { db, user: await user(as), access: w.access, settings: w.settings, features: w.features };
      const out = await I.analyse(type, Buffer.from(toCsv(head, rows.map((r) => head.map((k) => r[k])))), ctx);
      assert.deepEqual(out.header.errors, [], key);
      return out.entries.map((e) => e.errors.map((x) => `${x.column}:${x.code}`).join() || 'ok');
    };

    await check('same answer: an import row that names something of another faculty and one that names nothing get the same answer', async () => {
      const told = [];
      for (const [key, rowOf] of Object.entries(cases)) {
        const as = key.startsWith('grade-') ? 'teacher' : 'near';
        const [far, none] = await answers(as, key, [rowOf(FAR), rowOf(NONE)]);
        if (far !== none || !far.endsWith(':out_of_scope')) told.push(`${key}: ${far} / ${none}`);
      }
      assert.deepEqual(told, []);
    });

    await check('same answer: a person who looks after the whole university still learns that something is not there', async () => {
      const unclear = [];
      for (const [key, rowOf] of Object.entries(cases)) {
        if (key.startsWith('grade-')) continue;
        const [none] = await answers('whole', key, [rowOf(NONE)]);
        if (!/:unknown_[a-z]+$/.test(none)) unclear.push(`${key}: ${none}`);
      }
      assert.deepEqual(unclear, []);
    });

    await check('same answer: an exam batch and a batch of test results do not tell a slot or a student of another faculty from none', async () => {
      const theirs = (await flows.exams.createSlot(await user('officerFar'), { sectionId: FAR.section, kind: 'final', date: day, start: '09:00', end: '11:00', rooms: [room('301', 30)] })).slot.id;
      const nothing = `${theirs.slice(0, -4)}${theirs.endsWith('0000') ? '1111' : '0000'}`;
      const refusal = async (p) => p.then(() => assert.fail('it is refused'), (e) => e);
      const sent = await refusal(flows.exams.submitBatch(await user('near'), { termId: '2569-1', unitId: w.units.fac.id, slotIds: [theirs, nothing] }, { prove }));
      assert.equal(sent.code, 'exam_rows_refused', sent.stack);
      assert.deepEqual(sent.extra ? sent.extra.rows : sent.rows, [{ slotId: theirs, code: 'out_of_scope' }, { slotId: nothing, code: 'out_of_scope' }]);
      const near = await user('near');
      const { batch } = await flows.competency.createBatch(near, { typeKey: 'english_exit', unitId: w.units.fac.id });
      const items = [FAR.student, NONE.student].map((studentId) => ({ studentId, takenOn: '2026-01-10', parts: { part1: 10 } }));
      const kept = await refusal(flows.competency.saveResults(near, batch.id, { version: batch.version, items }));
      assert.deepEqual(kept.fields, { 'items.0.studentId': 'out_of_scope', 'items.1.studentId': 'out_of_scope' });
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { sameAnswerChecks };
