'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { evaluationWorld } = require('./evaluation');

const HOUR = 3600e3;
const HREF = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%]{0,200}$/;

async function evaluationFixChecks({ check, root }) {
  const w = await evaluationWorld(root);
  const { x, db, ids, user, refused, section, clock, draft, submit, approveAs, openRound, answers, q, units, engine, prove } = w;
  const type = 'evaluation.round';
  const R = require('../../server/lib/evaluation/rules');
  try {
    const s1 = await section('EX101', { students: ['student', 'student2', 'student3', 'student4', 'student5', 'student6'], teachers: ['teacher'] });
    const s2 = await section('EX102', { students: ['student', 'student7'], teachers: ['teacher2'] });

    await check('evaluation fixes E8-1: an added step in the evaluation.round flow is decided only by a live evaluation.manage holder of the round unit who did not make or edit the round', async () => {
      const admin = await user('admin');
      const base = (await engine.typeList()).find((t) => t.type === type).defaultSteps;
      const extra = { ...base[0], id: 'review', name: { en: 'Review', th: 'ทบทวน' }, approvers: [{ kind: 'permission', permission: 'evaluation.view' }] };
      await engine.saveFlow(type, [extra, base[0]], admin);
      try {
        const round = await draft('officer');
        const { caseId } = await submit('officer', round.id);
        const c = await db.getCase(caseId);
        assert.equal(c.steps.find((s) => s.status === 'active').stepId, 'review');
        assert.equal(await w.eligible('head', caseId), false, 'evaluation.view alone');
        assert.equal(await w.eligible('admin', caseId), false);
        const r = await db.getEvaluationRound(round.id);
        await db.saveEvaluationRound({ ...r, editors: [...r.editors, ids.approver] }, { expectedVersion: r.version });
        assert.equal(await w.eligible('approver', caseId), false, 'an editor on the added step');
        await x.withdrawRound(await user('officer'), round.id);
      } finally {
        await engine.saveFlow(type, null, admin);
      }
    });

    let round;
    let caseId;
    await check('evaluation fixes E8-11: the officer who sent another officer\'s draft can withdraw it; the round maker can too; another manager gets 403', async () => {
      round = await draft('officer');
      ({ caseId } = await submit('approver', round.id));
      assert.equal((await db.getCase(caseId)).createdBy, ids.approver);
      const shown = async (k) => (await x.listRounds(await user(k), q())).items.find((r) => r.id === round.id).canWithdraw;
      assert.deepEqual([await shown('approver'), await shown('officer'), await shown('rootOfficer')], [true, true, false]);
      await refused(x.withdrawRound(await user('rootOfficer'), round.id), 'forbidden', 403);
      assert.equal((await x.withdrawRound(await user('approver'), round.id)).round.status, 'withdrawn');
      ({ caseId } = await submit('approver', round.id));
      assert.equal((await x.withdrawRound(await user('officer'), round.id)).round.status, 'withdrawn');
    });

    await check('evaluation fixes E8-5: a round maker or sender who is paused or lost evaluation.manage cannot withdraw or cancel the pending round', async () => {
      ({ caseId } = await submit('approver', round.id));
      const officer = await user('approver');
      w.access.useHolds((u) => (u && u.id === ids.approver ? Date.now() + HOUR : 0));
      try {
        await refused(x.withdrawRound(officer, round.id), 'not_found', 404);
        await refused(engine.cancel(caseId, officer), 'forbidden', 403);
      } finally {
        w.access.useHolds(() => 0);
      }
      const roles = officer.roles;
      await db.updateUser(ids.approver, { roles: [{ roleId: 'teacher', scopeUnitId: units.dept.id }] });
      await w.access.reload(db);
      try {
        await refused(x.withdrawRound(await user('approver'), round.id), 'not_found', 404);
        await refused(engine.cancel(caseId, await user('approver')), 'forbidden', 403);
        assert.equal((await db.getCase(caseId)).status, 'pending');
      } finally {
        await db.updateUser(ids.approver, { roles });
        await w.access.reload(db);
      }
      assert.equal((await engine.cancel(caseId, await user('approver'))).status, 'cancelled');
      assert.equal((await db.getEvaluationRound(round.id)).status, 'withdrawn');
    });

    await check('evaluation fixes E8-8: the evaluation.round case link passes the engine link rule and keeps the case id', async () => {
      const def = require('../../server/lib/workflow').types.get(type);
      const href = def.href({ id: 'wf_abc-123' });
      assert.match(href, HREF);
      assert.equal(href, '/evaluation-office?case=wf_abc-123');
    });

    await check('evaluation fixes E8-9: means are truncated to two decimals without floating point slips', async () => {
      assert.equal(R.meanOf([0, 7, 3, 0, 0]), 2.3);
      assert.equal(R.meanOf([17, 3, 0, 0, 0]), 1.15);
      assert.equal(R.meanOf([2, 1, 0, 0, 0]), 1.33);
      assert.equal(R.meanOf([0, 0, 1, 0, 2]), 4.33);
      assert.equal(R.meanOf([0, 0, 0, 0, 0]), null);
      assert.equal(R.meanOf([0, 0, 0, 0, 3]), 5);
    });

    let live;
    await check('evaluation fixes E8-2: a paused student gets 404 for the form and the answer and nothing is stored', async () => {
      live = await draft('officer');
      ({ caseId } = await submit('officer', live.id));
      await approveAs('approver', caseId);
      await openRound(live);
      const student = await user('student');
      w.access.useHolds((u) => (u && u.id === ids.student ? Date.now() + HOUR : 0));
      try {
        await refused(x.formFor(student, s1.id, q({ roundId: live.id })), 'not_found', 404);
        await refused(x.answer(student, s1.id, { roundId: live.id, answers: answers() }), 'not_found', 404);
        assert.equal((await w.call('POST', `/api/evaluation/me/${encodeURIComponent(s1.id)}`, { user: student, body: { roundId: live.id, answers: answers() } })).status, 404);
      } finally {
        w.access.useHolds(() => 0);
      }
      assert.equal((await db.getEvaluationTally(live.id, s1.id)).n, 0);
      assert.deepEqual(await db.evaluationPending({ userId: ids.student, sectionIds: [s1.id], now: new Date(clock.now()).toISOString() }), [s1.id]);
    });

    await check('evaluation fixes E8-4: a done flag keeps no time and the stored list is in a fixed order, not in answer order', async () => {
      const order = ['student6', 'student2', 'student5', 'student', 'student4', 'student3'];
      for (const k of order) assert.deepEqual(await x.answer(await user(k), s1.id, { roundId: live.id, answers: answers(3) }), { done: true, counted: true });
      const file = JSON.parse(fs.readFileSync(path.join(w.tmp, 'db.json'), 'utf8'));
      const rows = file.evaluationDone.filter((d) => d.roundId === live.id);
      assert.equal(rows.length, 6);
      for (const d of file.evaluationDone) assert.deepEqual(Object.keys(d).sort(), ['counted', 'roundId', 'sectionId', 'userId']);
      const key = (d) => `${d.roundId}\u0000${d.sectionId}\u0000${d.userId}`;
      assert.deepEqual(file.evaluationDone.map(key), file.evaluationDone.map(key).sort());
      const p = await x.progress(await user('officer'), live.id, q());
      assert.equal(p.items.reduce((a, i) => a + i.done, 0), 6, 'progress still counts done flags');
      const me = await x.me(await user('student'), q());
      assert.equal(me.items.find((i) => i.sectionId === s1.id).done, true);
    });

    await check('evaluation fixes E8-6: an answer that reaches a tally after the round closed only writes the done flag and says it was not counted', async () => {
      const r = await db.getEvaluationRound(live.id);
      clock.set(Date.parse(r.closesAt) - HOUR);
      const before = await db.getEvaluationTally(live.id, s2.id);
      await db.closeEvaluationRound({ roundId: live.id, at: new Date(clock.now()).toISOString() });
      const out = await x.answer(await user('student7'), s2.id, { roundId: live.id, answers: answers(1), comment: 'late note' });
      assert.deepEqual(out, { done: true, counted: false });
      const after = await db.getEvaluationTally(live.id, s2.id);
      assert.deepEqual([after.n, after.answers, after.comments], [before.n, before.answers, before.comments]);
      assert.deepEqual(await db.recordEvaluation({ roundId: live.id, sectionId: s2.id, userId: 'someone-else', counted: true, answers: { overall: 5 }, comment: 'x' }), { done: true, counted: false });
      assert.equal((await db.getEvaluationTally(live.id, s2.id)).n, before.n);
      assert.deepEqual(await db.evaluationPending({ userId: ids.student7, sectionIds: [s2.id], now: new Date(clock.now()).toISOString() }), []);
      clock.set(Date.parse(r.closesAt) + HOUR);
    });

    await check('evaluation fixes E8-7: progress pages on the server with a total, and per-section rows carry course and section; results combine released tallies in the database', async () => {
      const officer = await user('officer');
      const all = await x.progress(officer, live.id, q());
      assert.equal(all.by, 'section');
      assert.equal(all.total, 2);
      assert.deepEqual(all.items.map((i) => [i.courseCode, i.section]).sort(), [['EX101', '01'], ['EX102', '01']]);
      const one = await x.progress(officer, live.id, q({ limit: 1, offset: 1 }));
      assert.deepEqual([one.items.length, one.total, one.limit, one.offset], [1, 2, 1, 1]);
      assert.equal(one.items[0].sectionId, all.items[1].sectionId);
      for (const s of [s1, s2]) await db.saveGradeSheet({ sectionId: s.id, termId: '2569-1', courseCode: s.courseCode, unitId: units.dept.id, status: 'published', publishedAt: new Date().toISOString(), components: [], cutoffs: [] }, { expectedVersion: 0 });
      const head = await user('head');
      const list = await x.results(head, q({ termId: '2569-1' }));
      assert.deepEqual(list.items.map((i) => [i.sectionId, i.section]), [[s1.id, '01']]);
      assert.deepEqual([list.combined.sections, list.combined.n], [1, 6]);
      const overall = list.combined.questions.find((qq) => qq.key === 'overall');
      assert.deepEqual(overall.counts, [0, 0, 6, 0, 0]);
      assert.equal(overall.mean, 3);
      assert.equal(overall.text.en.length > 0, true);
      const totals = await db.evaluationTotals({ termId: '2569-1', released: true, sheets: true });
      assert.deepEqual([totals.sections, totals.n, totals.answers.overall], [1, 6, [0, 0, 6, 0, 0]]);
      assert.deepEqual(totals.roundIds, [live.id]);
    });

    await check('evaluation fixes E8-10: a teacher sees earlier terms in a term list and lands on the latest term with results when the current term has none', async () => {
      const teacher = await user('teacher');
      const realCurrent = x.academics.currentTermId;
      x.academics.currentTermId = async () => '2569-2';
      try {
        const out = await x.teaching(teacher, q());
        assert.equal(out.termId, '2569-1');
        assert.ok(out.items.some((i) => i.sectionId === s1.id && i.released));
        assert.deepEqual(out.terms.map((t) => t.id), ['2569-2', '2569-1']);
        assert.equal(out.terms[1].name.en, 'Semester 1/2569');
        const asked = await x.teaching(teacher, q({ termId: '2569-2' }));
        assert.deepEqual([asked.termId, asked.items.length], ['2569-2', 0]);
      } finally {
        x.academics.currentTermId = realCurrent;
      }
      assert.deepEqual((await x.teaching(await user('teacher2'), q())).terms.map((t) => t.id), ['2569-1']);
    });

    await check('evaluation fixes E8-10: a teacher with more than 200 closed tallies still gets the results notice for the newest released section', async () => {
      const many = [];
      for (let i = 0; i < 201; i += 1) {
        const no = String(i + 1).padStart(3, '0');
        const s = { id: `2569-1|EX105|${no}`, termId: '2569-1', courseCode: 'EX105', section: no, teacherIds: [ids.teacher2], seats: 40, schedule: [], unitId: units.dept.id };
        await db.saveSection(s);
        many.push(s.id);
      }
      const made = await db.saveEvaluationRound({
        termId: '2569-1', unitId: units.dept.id, unitIds: [], form: (await db.getEvaluationRound(live.id)).form, opensOn: '2020-01-01', closesOn: '2020-01-02', opensAt: '2020-01-01T00:00:00.000Z', closesAt: '2020-01-02T00:00:00.000Z',
        minResponses: 1, exemptSectionIds: [], sectionIds: many, sectionCount: 0, status: 'pending', caseId: null, digest: '', note: '', editors: [], createdBy: 'check',
      }, { expectedVersion: 0 });
      const pub = await db.publishEvaluationRound({ roundId: made.id, expectedVersion: made.version, unitIds: [], sectionIds: many, at: new Date().toISOString() });
      const last = many[many.length - 1];
      await db.recordEvaluation({ roundId: made.id, sectionId: last, userId: 'zz-student', counted: true, answers: { overall: 4 }, comment: '' });
      await db.closeEvaluationRound({ roundId: pub.id, at: '2020-01-02T00:00:00.000Z' });
      const since = Date.now() - HOUR;
      await db.saveGradeSheet({ sectionId: last, termId: '2569-1', courseCode: 'EX105', unitId: units.dept.id, status: 'published', publishedAt: new Date(clock.now()).toISOString(), components: [], cutoffs: [] }, { expectedVersion: 0 });
      const notices = await x.noticesFor(await user('teacher2'), since);
      assert.ok(notices.some((n) => n.kind === 'evaluation_results' && n.href.includes(encodeURIComponent(last))), JSON.stringify(notices.map((n) => n.href)));
    });
  } finally {
    clock.reset();
    w.cleanup();
  }
}

module.exports = { evaluationFixChecks };
