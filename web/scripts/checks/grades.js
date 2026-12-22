'use strict';

const assert = require('node:assert/strict');

async function gradeChecks({ check }) {
  const S = require('../../server/lib/grades/scale');
  const P = require('../../server/lib/permissions');
  const KEYS = ['grades.enter', 'grades.review', 'grades.approve', 'grades.view', 'grades.manage'];

  await check('grades math: GPA is truncated (3.456 → 3.45, never 3.46), 3 decimals allowed, no graded credits → null', async () => {
    const M = await S.loadMath();
    assert.equal(M.truncate(3.456, 2), 3.45);
    assert.equal(M.truncate(3.4569, 3), 3.456);
    assert.equal(M.truncate(2.675, 2), 2.67);
    const row = (courseCode, credits, points, extra = {}) => ({ courseCode, termId: 't1', credits, points, gpa: true, earn: points > 0, register: true, ...extra });
    const s = M.summarize([row('A1', 3, 4), row('A2', 3, 3.5), row('A3', 3, 3)], { decimals: 2 });
    assert.equal(s.gpa, 3.5);
    const odd = M.summarize([row('B1', 3, 4), row('B2', 3, 3.5), row('B3', 3, 2.87)], { decimals: 2 });
    assert.equal(odd.gpa, 3.45, 'Σ = 31.11 / 9 = 3.4566… truncated');
    assert.equal(M.summarize([row('B1', 3, 4), row('B2', 3, 3.5), row('B3', 3, 2.87)], { decimals: 3 }).gpa, 3.456);
    const none = M.summarize([{ courseCode: 'S1', termId: 't1', credits: 3, points: null, gpa: false, earn: true, register: true }], {});
    assert.equal(none.gpa, null);
    assert.equal(none.ca, 0);
    assert.equal(none.earn, 3);
  });

  await check('grades math: S, U, I, W and AU count only where their flags say; credits 1.5 work', async () => {
    const M = await S.loadMath();
    const flags = (letter) => S.entryOf(S.DEFAULT_SCALE, letter);
    const rows = ['A', 'S', 'U', 'I', 'W', 'AU'].map((letter, i) => ({ courseCode: `C${i}`, termId: 't1', credits: 1.5, letter, ...S.flagsOf(S.DEFAULT_SCALE, letter) }));
    const s = M.summarize(rows, {});
    assert.equal(s.register, 7.5, 'every letter but AU registers');
    assert.equal(s.earn, 3, 'A and S earn');
    assert.equal(s.ca, 1.5, 'only A counts in GPA');
    assert.equal(s.gp, 6);
    assert.equal(s.gpa, 4);
    assert.equal(flags('AU').register, false);
    assert.equal(flags('F').earn, false);
  });

  await check('grades math: repeat latest, best and all; C.Earn counts a course once; C.Register counts every attempt', async () => {
    const M = await S.loadMath();
    const rows = [
      { courseCode: 'X1', termId: 't1', credits: 3, points: 0, gpa: true, earn: false, register: true },
      { courseCode: 'X1', termId: 't2', credits: 3, points: 2, gpa: true, earn: true, register: true },
      { courseCode: 'X1', termId: 't3', credits: 3, points: 1, gpa: true, earn: true, register: true },
    ];
    const latest = M.cumulative(['t1', 't2', 't3'], rows, { repeat: 'latest' });
    assert.deepEqual(latest[2].cumulative, { register: 9, earn: 3, ca: 3, gp: 3, gpa: 1 });
    assert.equal(latest[2].rows.length, 1);
    const marked = M.markRepeats(rows.map((r, i) => ({ ...r, order: i })), 'latest');
    assert.deepEqual(marked.map((r) => r.repeat), ['superseded', 'superseded', 'counted']);
    const best = M.cumulative(['t1', 't2', 't3'], rows, { repeat: 'best' });
    assert.deepEqual(best[2].cumulative, { register: 9, earn: 3, ca: 3, gp: 6, gpa: 2 });
    const all = M.cumulative(['t1', 't2', 't3'], rows, { repeat: 'all' });
    assert.deepEqual(all[2].cumulative, { register: 9, earn: 3, ca: 9, gp: 9, gpa: 1 });
    assert.deepEqual(latest[1].cumulative, { register: 6, earn: 3, ca: 3, gp: 6, gpa: 2 }, 'cumulative up to term 2 only');
  });

  await check('grades math: course total, proposed letter, S/U, needed average rounds up and an impossible target gives the best possible', async () => {
    const M = await S.loadMath();
    const comps = [{ id: 'mid', weight: 40, max: 50 }, { id: 'fin', weight: 60, max: 100 }];
    assert.equal(M.courseTotal(comps, { mid: 45, fin: 77 }), 82.2);
    assert.equal(M.courseTotal(comps, { mid: 45 }), null);
    assert.equal(M.proposeLetter(82.2, {}, S.DEFAULT_SCALE, 'letter'), 'A');
    assert.equal(M.proposeLetter(79.99, {}, S.DEFAULT_SCALE, 'letter'), 'B+');
    assert.equal(M.proposeLetter(49, {}, S.DEFAULT_SCALE, 'letter'), 'F');
    assert.equal(M.proposeLetter(79, { A: 78 }, S.DEFAULT_SCALE, 'letter'), 'A');
    assert.equal(M.proposeLetter(55, { S: 60 }, S.DEFAULT_SCALE, 'su'), 'U');
    assert.equal(M.proposeLetter(55, {}, S.DEFAULT_SCALE, 'su'), 'S');
    const need = M.neededAverage({ ca: 60, gp: 180, remaining: 30, target: 3.25, scale: S.DEFAULT_SCALE, decimals: 2 });
    assert.equal(need.needed, 3.75);
    assert.equal(need.state, 'possible');
    const up = M.neededAverage({ ca: 9, gp: 27, remaining: 9, target: 3.111, scale: S.DEFAULT_SCALE, decimals: 2 });
    assert.equal(up.needed, 3.23, '3.222 rounds up');
    const no = M.neededAverage({ ca: 60, gp: 120, remaining: 30, target: 3.5, scale: S.DEFAULT_SCALE, decimals: 2 });
    assert.equal(no.state, 'impossible');
    assert.equal(no.maxPossible, 2.66);
    assert.equal(M.neededAverage({ ca: 60, gp: 240, remaining: 30, target: 2, scale: S.DEFAULT_SCALE }).state, 'already');
  });

  await check('grades settings: every bad scale is refused, unknown keys too, and each save bumps the scale version', async () => {
    const base = JSON.parse(JSON.stringify(S.DEFAULTS));
    const refuse = (patch, field) => {
      const body = { ...JSON.parse(JSON.stringify(base)), ...patch };
      let err = null;
      try {
        S.readSettings(body, { current: base });
      } catch (e) {
        err = e;
      }
      assert.ok(err && err.code === 'invalid_fields', `refused: ${JSON.stringify(patch).slice(0, 80)}`);
      if (field) assert.ok(Object.keys(err.fields).some((k) => k.startsWith(field)), `${field} in ${JSON.stringify(err.fields)}`);
    };
    const scale = () => JSON.parse(JSON.stringify(base.scale));
    refuse({ scale: scale().map((e) => (e.letter === 'B' ? { ...e, letter: 'b' } : e)) }, 'scale');
    refuse({ scale: [...scale(), { ...scale()[0] }] }, 'scale');
    refuse({ scale: scale().filter((e) => e.letter !== 'W') }, 'scale');
    refuse({ scale: scale().map((e) => (e.letter === 'S' ? { ...e, earn: false } : e)) }, 'scale');
    refuse({ scale: scale().map((e) => (e.letter === 'B' ? { ...e, min: 76 } : e)) }, 'scale');
    refuse({ scale: scale().map((e) => (e.letter === 'F' ? { ...e, min: 10 } : e)) }, 'scale');
    refuse({ scale: scale().map((e) => (e.letter === 'F' ? { ...e, earn: true } : e)) }, 'scale');
    refuse({ scale: scale().map((e) => (e.letter === 'A' ? { ...e, points: 4.005 } : e)) }, 'scale');
    refuse({ scale: scale().map((e) => (e.letter === 'A' ? { ...e, points: 11 } : e)) }, 'scale');
    refuse({ scale: [...scale(), ...Array.from({ length: 10 }, (_, i) => ({ letter: `Z${'ABCDEFGHIJ'[i]}`, name: { en: 'x', th: 'x' }, points: null, min: null, gpa: false, earn: false, register: true }))] }, 'scale');
    refuse({ decimals: 4 }, 'decimals');
    refuse({ repeat: 'first' }, 'repeat');
    refuse({ appealDays: 61 }, 'appealDays');
    refuse({ remindDaysBefore: 15 }, 'remindDaysBefore');
    refuse({ incomplete: { toF: true, deadline: 'days', days: 3 } }, 'incomplete');
    refuse({ extra: 1 }, 'extra');
    refuse({ scale: scale().map((e) => ({ ...e, colour: 'red' })) }, 'scale');
    const ok = S.readSettings({ ...base, appealDays: 0, decimals: 3 }, { current: { ...base, scaleVersion: 4 } });
    assert.equal(ok.scaleVersion, 5);
    assert.equal(ok.appealDays, 0);
    const renamed = S.readSettings({ ...base, scale: scale().map((e) => (e.letter === 'AU' ? { ...e, name: { en: 'Sit-in', th: 'ร่วมฟัง' } } : e)) }, { current: base });
    assert.equal(S.entryOf(renamed.scale, 'AU').name.en, 'Sit-in');
  });

  await check('grades rights: review, approve, view and manage are protected and privileged, enter is privileged but needs no confirmation, the admin role holds none, built-in role lists stay unchanged', async () => {
    for (const k of KEYS) {
      const kept = k !== 'grades.enter';
      assert.equal(P.PROTECTED.has(k), kept, `${k} protected`);
      assert.equal(P.PRIVILEGED.has(k), true, `${k} privileged`);
      assert.equal(P.byKey.get(k).feature, 'grades');
      assert.equal(P.byKey.get(k).rootOnly, false);
    }
    for (const r of P.BUILT_IN_ROLES) assert.ok(!r.permissions.some((k) => k.startsWith('grades.')), `${r.id} has no grade right built in`);
    const { FEATURES } = require('../../server/lib/features');
    const f = FEATURES.find((x) => x.key === 'grades');
    assert.deepEqual([f.group, f.requires, f.defaultOn], ['registry', ['academics', 'workflow'], true]);
  });
}

async function gradeAdapters(root) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grade-db-'));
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
        const like = `%${tag}%`;
        await client.query('DELETE FROM scx_grades WHERE term_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_grade_entries WHERE section_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_grade_sheets WHERE section_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_grade_changes WHERE id LIKE $1', [like]);
        await client.query('DELETE FROM scx_grade_audit WHERE section_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_grade_views WHERE student_id LIKE $1', [like]);
        await client.end();
      },
    });
  }
  return list;
}

async function gradeAdapterChecks({ check, root }) {
  const crypto = require('node:crypto');
  const adapters = await gradeAdapters(root);
  for (const { name, db, cleanup } of adapters) {
    const tag = `chk${crypto.randomBytes(4).toString('hex')}`;
    const termId = `2999-${tag}`;
    const sid = (n) => `${termId}|GR${n}|01`;
    const blank = (n, extra = {}) => ({ sectionId: sid(n), termId, courseCode: `GR${n}`, unitId: 'ou_a', mode: 'letter', components: [], cutoffs: {}, showScores: false, status: 'open', round: 0, digest: '', scale: null, caseId: null, returned: null, signatures: [], editors: [], deciders: {}, releaseOn: null, publishedAt: null, publishedBy: null, ...extra });
    const conflict = (field) => (e) => e.code === 'SCX_CONFLICT' && (!field || e.field === field);
    const grade = (userId, n, letter, extra = {}) => ({ id: `gr_${tag}_${userId}_${n}`, userId, termId, sectionId: sid(n), courseCode: `GR${n}`, courseName: { en: 'C', th: 'ว' }, credits: 3, creditPattern: '', letter, points: letter === 'A' ? 4 : 2, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'sheet', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null, unitId: 'ou_a', ...extra });
    try {
      await check(`grades data (${name}): sheets insert at version 0, refuse a stale version and list by term, unit, status and section`, async () => {
        const a = await db.saveGradeSheet(blank(1), { expectedVersion: 0 });
        assert.equal(a.version, 1);
        await assert.rejects(db.saveGradeSheet(blank(1), { expectedVersion: 0 }), conflict('version'));
        const b = await db.saveGradeSheet({ ...a, showScores: true, components: [{ id: 'mid', name: { en: 'Mid', th: 'กลาง' }, weight: 100, max: 50 }] }, { expectedVersion: 1 });
        assert.deepEqual([b.version, b.showScores, b.components[0].id], [2, true, 'mid']);
        await db.saveGradeSheet(blank(2, { unitId: 'ou_b', status: 'submitted' }), { expectedVersion: 0 });
        assert.equal((await db.getGradeSheet(sid(1))).version, 2);
        assert.equal(await db.getGradeSheet(`${termId}|none|01`), null);
        assert.deepEqual((await db.listGradeSheets({ termId })).map((s) => s.sectionId), [sid(1), sid(2)]);
        assert.deepEqual((await db.listGradeSheets({ termId, unitIds: ['ou_b'] })).map((s) => s.sectionId), [sid(2)]);
        assert.deepEqual((await db.listGradeSheets({ termId, status: 'open' })).map((s) => s.sectionId), [sid(1)]);
        assert.deepEqual((await db.listGradeSheets({ sectionIds: [sid(2)] })).map((s) => s.sectionId), [sid(2)]);
        assert.equal((await db.listGradeSheets({ termId, limit: 1, offset: 1 }))[0].sectionId, sid(2));
      });

      await check(`grades data (${name}): entries save per item version, refuse all when the sheet version moved, and list by student`, async () => {
        const sheet = await db.getGradeSheet(sid(1));
        const out = await db.saveGradeEntries(sid(1), { sheetVersion: sheet.version, editor: 'u_t', items: [{ entry: { userId: `${tag}b`, scores: { mid: 40 }, total: 80, proposed: 'A', letter: 'A', override: false, reason: '' }, expectedVersion: 0 }, { entry: { userId: `${tag}a`, scores: {}, total: null, proposed: null, letter: 'B', override: false, reason: '' }, expectedVersion: 0 }] });
        assert.deepEqual(out.map((r) => [r.ok, r.version]), [[true, 1], [true, 1]]);
        const again = await db.saveGradeEntries(sid(1), { sheetVersion: sheet.version, items: [{ entry: { userId: `${tag}a`, letter: 'C' }, expectedVersion: 0 }] });
        assert.deepEqual([again[0].ok, again[0].error, again[0].current.letter], [false, 'entry_changed', 'B']);
        await assert.rejects(db.saveGradeEntries(sid(1), { sheetVersion: sheet.version - 1, items: [{ entry: { userId: `${tag}a`, letter: 'D' }, expectedVersion: 1 }] }), conflict('sheet'));
        const list = await db.listGradeEntries(sid(1));
        assert.deepEqual(list.map((e) => [e.userId, e.letter, e.version]), [[`${tag}a`, 'B', 1], [`${tag}b`, 'A', 1]]);
        assert.equal(list[1].total, 80);
        assert.ok((await db.getGradeSheet(sid(1))).editors.includes('u_t'));
      });

      await check(`grades data (${name}): publishing is atomic and needs the approved sheet version; one current grade per student, term and course`, async () => {
        const s = await db.getGradeSheet(sid(1));
        await assert.rejects(db.publishGrades(sid(1), { sheetVersion: s.version, grades: [grade(`${tag}a`, 1, 'B')], at: new Date().toISOString(), by: 'check' }), conflict(), 'an open sheet');
        const ok = await db.saveGradeSheet({ ...s, status: 'approved' }, { expectedVersion: s.version });
        await assert.rejects(db.publishGrades(sid(1), { sheetVersion: ok.version, grades: [grade(`${tag}a`, 1, 'B'), grade(`${tag}a`, 1, 'C', { id: `gr_${tag}_dup` })] }), conflict('duplicate'));
        assert.equal((await db.listGrades({ sectionId: sid(1) })).length, 0, 'nothing written');
        await assert.rejects(db.publishGrades(sid(1), { sheetVersion: ok.version - 1, grades: [grade(`${tag}a`, 1, 'B')] }), conflict('version'));
        await db.publishGrades(sid(1), { sheetVersion: ok.version, grades: [grade(`${tag}a`, 1, 'B'), grade(`${tag}b`, 1, 'A')], at: new Date().toISOString(), by: 'check' });
        const after = await db.getGradeSheet(sid(1));
        assert.deepEqual([after.status, after.version, after.publishedBy], ['published', ok.version + 1, 'check']);
        const made = await db.createGrades([grade(`${tag}a`, 1, 'A', { id: `gr_${tag}_x1`, source: 'import', sectionId: null }), grade(`${tag}c`, 3, 'A', { sectionId: null, source: 'import' })]);
        assert.deepEqual([made.created.length, made.duplicates], [1, [0]]);
      });

      await check(`grades data (${name}): grades list by student, term, section, course, unit, letter and status, update with a version, count by section and letter`, async () => {
        assert.deepEqual((await db.listGrades({ termId })).map((g) => [g.userId, g.courseCode]), [[`${tag}a`, 'GR1'], [`${tag}b`, 'GR1'], [`${tag}c`, 'GR3']]);
        assert.equal((await db.listGrades({ userId: `${tag}b` })).length, 1);
        assert.equal((await db.listGrades({ termId, courseCode: 'GR3' })).length, 1);
        assert.equal((await db.listGrades({ termId, letter: 'A' })).length, 2);
        assert.equal((await db.listGrades({ termId, unitIds: ['ou_b'] })).length, 0);
        assert.equal((await db.listGrades({ termId, limit: 1, offset: 2 }))[0].userId, `${tag}c`);
        const g = await db.getGrade(`gr_${tag}_${tag}a_1`);
        assert.deepEqual([g.letter, g.points, g.gpa, g.credits, g.courseName.th], ['B', 2, true, 3, 'ว']);
        await assert.rejects(db.updateGrade(g.id, { letter: 'A' }, { expectedVersion: 7 }), conflict('version'));
        const u = await db.updateGrade(g.id, { letter: 'A', points: 4 }, { expectedVersion: 1 });
        assert.deepEqual([u.letter, u.version], ['A', 2]);
        const v = await db.updateGrade(g.id, { status: 'void' }, { expectedVersion: 2 });
        assert.equal(v.status, 'void');
        assert.equal((await db.listGrades({ termId, userId: `${tag}a` })).length, 0, 'void is not current');
        assert.equal((await db.listGrades({ termId, userId: `${tag}a`, status: 'void' })).length, 1);
        await assert.rejects(db.updateGrades([{ id: `gr_${tag}_${tag}b_1`, patch: { letter: 'B' }, expectedVersion: 1 }, { id: g.id, patch: { letter: 'B' }, expectedVersion: 1 }]), conflict('version'));
        assert.equal((await db.getGrade(`gr_${tag}_${tag}b_1`)).letter, 'A', 'all or none');
        const counts = await db.countGrades({ termId });
        assert.deepEqual(counts.map((c) => [c.sectionId, c.letter, c.count]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [[null, 'A', 1], [sid(1), 'A', 1]].sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
        assert.deepEqual(counts.map((c) => [c.gpaCount, c.gpaPoints]), [[1, 400], [1, 400]], 'each A carries its stored 4.00 points');
        assert.deepEqual(await db.countGrades({ termId, courseCode: 'GR9' }), []);
        await assert.rejects(db.updateGrades([{ id: `gr_${tag}_${tag}b_1`, patch: { letter: 'B' }, expectedVersion: 1 }, { id: `gr_${tag}_${tag}b_1`, patch: { letter: 'C' }, expectedVersion: 1 }]), conflict('version'));
        assert.deepEqual([(await db.getGrade(`gr_${tag}_${tag}b_1`)).letter, (await db.getGrade(`gr_${tag}_${tag}b_1`)).version], ['A', 1], 'the same id twice with one version is refused, all or none');
      });

      await check(`grades data (${name}): changes list by kind, section, student, status and creator and update only from the given status; audit and views are newest first`, async () => {
        const at = (s) => new Date(Date.now() - s * 1000).toISOString();
        await db.createGradeChange({ id: `gc_${tag}_1`, kind: 'change', sectionId: sid(1), createdBy: 'u_t', items: [{ gradeId: 'g1', userId: `${tag}a`, baseVersion: 1, from: 'B', to: 'A', reason: 'r' }], reason: '', status: 'pending', caseId: `wf_${tag}`, digest: 'd', createdAt: at(30) });
        await db.createGradeChange({ id: `gc_${tag}_2`, kind: 'appeal', sectionId: sid(1), createdBy: `${tag}b`, items: [{ gradeId: 'g2', userId: `${tag}b` }], reason: 'why', status: 'pending', caseId: null, digest: 'e', createdAt: at(10) });
        await assert.rejects(db.createGradeChange({ id: `gc_${tag}_1`, kind: 'change', createdBy: 'x', items: [] }), conflict());
        assert.deepEqual((await db.listGradeChanges({ sectionId: sid(1) })).map((c) => c.id), [`gc_${tag}_2`, `gc_${tag}_1`]);
        assert.deepEqual((await db.listGradeChanges({ sectionId: sid(1), kind: 'change' })).map((c) => c.id), [`gc_${tag}_1`]);
        assert.deepEqual((await db.listGradeChanges({ userId: `${tag}b` })).map((c) => c.id), [`gc_${tag}_2`]);
        assert.deepEqual((await db.listGradeChanges({ createdBy: 'u_t', sectionId: sid(1) })).map((c) => c.id), [`gc_${tag}_1`]);
        assert.equal(await db.countGradeChanges({ sectionId: sid(1), status: 'pending' }), 2);
        assert.equal(await db.updateGradeChange(`gc_${tag}_1`, { status: 'applied' }, { from: 'withdrawn' }), null);
        const done = await db.updateGradeChange(`gc_${tag}_1`, { status: 'applied', decidedAt: at(0) }, { from: 'pending' });
        assert.equal(done.status, 'applied');
        assert.equal((await db.getGradeChange(`gc_${tag}_1`)).items[0].to, 'A');
        assert.equal(await db.countGradeChanges({ sectionId: sid(1), status: 'pending' }), 1);
        await db.addGradeAudit([{ at: at(20), by: 'u_t', sectionId: sid(1), userId: `${tag}a`, what: 'letter', from: 'B', to: 'A', reason: 'r' }, { at: at(5), by: 'system', sectionId: sid(1), what: 'sheet', from: 'open', to: 'submitted' }]);
        const audit = await db.listGradeAudit({ sectionId: sid(1) });
        assert.deepEqual(audit.map((a) => a.what), ['sheet', 'letter']);
        assert.equal(await db.countGradeAudit({ sectionId: sid(1), userId: `${tag}a` }), 1);
        assert.equal(typeof db.deleteGradeAudit, 'undefined', 'the audit is append only');
        assert.equal(typeof db.updateGradeAudit, 'undefined');
        await db.addGradeView({ studentId: `${tag}a`, viewerId: 'u_r', what: 'grades', at: at(9) });
        await db.addGradeView({ studentId: `${tag}a`, viewerId: 'u_s', what: 'transcript', at: at(1) });
        assert.deepEqual((await db.listGradeViews({ studentId: `${tag}a`, limit: 5 })).map((v) => v.what), ['transcript', 'grades']);
      });

      if (name === 'postgres') {
        await check('grades data (postgres): 10,000 students in 100 sections publish, page and count in time', async () => {
          const started = Date.now();
          for (let s = 0; s < 100; s += 1) {
            const n = 100 + s;
            const saved = await db.saveGradeSheet(blank(n, { status: 'approved' }), { expectedVersion: 0 });
            const rows = Array.from({ length: 100 }, (_, i) => grade(`${tag}u${s * 100 + i}`, n, i % 3 ? 'B' : 'A'));
            await db.publishGrades(sid(n), { sheetVersion: saved.version, grades: rows, at: new Date().toISOString(), by: 'check' });
          }
          const loaded = Date.now() - started;
          const t0 = Date.now();
          const counts = await db.countGrades({ termId });
          const t1 = Date.now();
          assert.equal(counts.filter((c) => c.sectionId && c.sectionId !== sid(1)).reduce((a, c) => a + c.count, 0), 10000);
          const sheets = await db.listGradeSheets({ termId, status: 'published', limit: 200 });
          assert.equal(sheets.length, 101);
          const t2 = Date.now();
          const tail = await db.listGrades({ termId, limit: 200, offset: 9800 });
          const one = await db.listGrades({ userId: `${tag}u5555` });
          const t3 = Date.now();
          assert.equal(tail.length, 200);
          assert.equal(one.length, 1);
          assert.ok(t1 - t0 < 3000, `count ${t1 - t0} ms`);
          assert.ok(t3 - t2 < 3000, `pages ${t3 - t2} ms`);
          assert.ok(loaded < 120000, `load ${loaded} ms`);
        });
      }
    } finally {
      await cleanup(tag);
    }
  }
}

module.exports = { gradeChecks, gradeAdapterChecks };
