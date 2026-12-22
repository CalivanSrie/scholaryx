'use strict';

const assert = require('node:assert/strict');

async function gradeImportFixChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, ids, user } = w;
  const I = require('../../server/lib/imports');
  require('../../server/lib/grades/imports');
  const GRADE_TYPES = ['grade-scores', 'grade-letters', 'grades-history', 'grades-published'];
  const ctxOf = async (who) => ({ db, user: await user(who), access: w.access, settings: w.settings, state: {} });

  try {
    await check('grades imports Y1: with the grades system off the grade import types are hidden and answer not found, and other types stay', async () => {
      const routes = new Map();
      require('../../server/api/imports').register((m, p, fn) => routes.set(`${m} ${p}`, fn), { db, settings: w.settings, access: w.access, auth: {}, features: w.features });
      const reg = await user('registrar');
      const list = async () => (await routes.get('GET /api/imports/types')({ user: reg, req: {}, query: new URLSearchParams() })).types.map((t) => t.key);
      const exportOf = (type) => routes.get('GET /api/imports/:type/export')({ user: reg, req: {}, res: { writeHead() {}, end() {} }, params: { type }, query: new URLSearchParams({ termId: '2565-3' }) });
      const withGrades = await list();
      for (const k of GRADE_TYPES.filter((t) => w.access.can(reg, I.getType(t).permission))) assert.ok(withGrades.includes(k), `${k} listed while on`);
      assert.ok(withGrades.includes('grades-history'), 'the registrar sees earlier results while on');

      const tracker = db.gradeTracker;
      const views = db.addGradeViews;
      db.gradeTracker = undefined;
      db.addGradeViews = undefined;
      try {
        const off = await list();
        for (const k of GRADE_TYPES) assert.ok(!off.includes(k), `${k} hidden while off`);
        assert.deepEqual(off, withGrades.filter((k) => !GRADE_TYPES.includes(k)), 'other types stay');
        for (const k of GRADE_TYPES) {
          let err = null;
          try {
            await exportOf(k);
          } catch (e) {
            err = e;
          }
          assert.ok(err && err.status === 404, `${k} export is 404 while off`);
        }
      } finally {
        db.gradeTracker = tracker;
        db.addGradeViews = views;
      }
    });

    await check('grades imports Y2: the earlier results preview reads each student\'s grades once and still flags a duplicate', async () => {
      await db.createGrades([{ id: 'gr_imp_y2', userId: ids.student2, termId: '2563-1', sectionId: null, courseCode: 'GR150', courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter: 'B', points: 3, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null }]);
      const type = I.getType('grades-history');
      const ctx = await ctxOf('registrar');
      const orig = db.listGrades;
      let calls = 0;
      db.listGrades = async (...a) => {
        calls += 1;
        return orig.apply(db, a);
      };
      const out = [];
      const sidOf = (await db.findUserById(ids.student2)).studentId;
      try {
        await type.prepare(ctx);
        for (const code of ['GR151', 'GR152', 'GR153', 'GR150']) {
          out.push(await type.parseRow({ student_id: sidOf, term_id: '2563-1', course_code: code, credits: 3, letter: 'B' }, ctx));
        }
      } finally {
        db.listGrades = orig;
      }
      assert.ok(calls <= 1, `one read for the student, got ${calls}`);
      assert.ok(out.slice(0, 3).every((r) => r.value), 'new courses pass');
      assert.deepEqual(out[3].errors.map((e) => e.code), ['duplicate']);
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeImportFixChecks };
