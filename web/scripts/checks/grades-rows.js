'use strict';

const assert = require('node:assert/strict');

async function gradeRowsChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, user } = w;
  const L = require('../../server/lib/grades/lock');
  const { rowsFor } = require('../../server/lib/grades/summary');
  const now = new Date().toISOString();
  const row = (id, termId, sectionId, courseCode, letter, points) => ({
    id, userId: w.ids.student, termId, sectionId, courseCode, courseName: { en: courseCode, th: courseCode }, credits: 3, creditPattern: '',
    letter, points, gpa: true, earn: points > 0, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: now, publishedBy: 'check', caseId: null,
  });

  try {
    await check('grades rowsFor: one row per grade with term, credits, letter and repeat; a lock hides the row only from the student, never from staff or the system', async () => {
      const section = await w.section('GR114', { termId: '2567-2' });
      await db.createGrades([
        row('gr_rows_0001', '2567-1', null, 'GR112', 'F', 0),
        row('gr_rows_0002', '2567-2', null, 'GR112', 'B', 3),
        row('gr_rows_0003', section.termId, section.id, 'GR114', 'A', 4),
      ]);
      const student = await user('student');
      const staff = await user('registrar');
      const KEYS = ['gradeId', 'termId', 'sectionId', 'courseCode', 'credits', 'letter', 'points', 'gpa', 'earn', 'register', 'locked', 'repeat'].sort();

      const open = await rowsFor(w.ctx, student, student);
      assert.ok(Array.isArray(open.rows) && Array.isArray(open.terms) && Array.isArray(open.per) && open.cfg, 'rows, terms, per and cfg are returned');
      const mine = open.rows.filter((r) => r.gradeId.startsWith('gr_rows_'));
      assert.equal(mine.length, 3);
      for (const r of mine) {
        assert.deepEqual(Object.keys(r).sort(), KEYS, 'each row has exactly the contract fields');
        assert.ok(['counted', 'superseded'].includes(r.repeat));
      }
      assert.equal(mine.find((r) => r.gradeId === 'gr_rows_0003').letter, 'A');

      const sectionId = section.id;
      L.useLock({ key: 'rows.check', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === sectionId)) });
      try {
        const own = (await rowsFor(w.ctx, student, student)).rows.find((r) => r.gradeId === 'gr_rows_0003');
        assert.deepEqual({ letter: own.letter, points: own.points, gpa: own.gpa, earn: own.earn, locked: own.locked }, { letter: null, points: null, gpa: false, earn: false, locked: true }, 'the student sees a locked row as pending');
        const byStaff = (await rowsFor(w.ctx, staff, student)).rows.find((r) => r.gradeId === 'gr_rows_0003');
        assert.equal(byStaff.locked, false, 'staff are never shown the lock');
        assert.equal(byStaff.letter, 'A');
        const bySystem = (await rowsFor(w.ctx, null, student)).rows.find((r) => r.gradeId === 'gr_rows_0003');
        assert.equal(bySystem.locked, false, 'the system (no viewer) is never shown the lock');
        assert.equal(bySystem.letter, 'A');
      } finally {
        L.dropLock('rows.check');
      }
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

module.exports = { gradeRowsChecks };
