'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { evaluationWorld } = require('./evaluation');

const HOUR = 3600e3;
const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d/;

function rowsOf(value, out = []) {
  if (Array.isArray(value)) {
    for (const v of value) {
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
      rowsOf(v, out);
    }
  } else if (value && typeof value === 'object') for (const v of Object.values(value)) rowsOf(v, out);
  return out;
}

async function evaluationAnonymityChecks({ check, root }) {
  const w = await evaluationWorld(root);
  const { x, db, ids, user, refused, section, audits, mails, clock, call, draft, submit, approveAs, openRound, answers, q, units } = w;
  const students = ['student', 'student2', 'student3', 'student4', 'student5', 'student6'];
  const marker = (k) => `zq${k}marker`;
  const said = [];
  const quiet = {};
  for (const level of ['log', 'warn', 'error', 'info']) {
    quiet[level] = console[level];
    console[level] = (...a) => { said.push(a.map(String).join(' ')); };
  }
  const restore = () => { for (const [k, fn] of Object.entries(quiet)) console[k] = fn; };
  try {
    const s1 = await section('EX101', { students: [...students, 'student7'], teachers: ['teacher'] });
    const s2 = await section('EX102', { students: ['student', 'student2'], teachers: ['teacher2'] });
    const round = await draft('officer');
    const { caseId } = await submit('officer', round.id);
    await approveAs('approver', caseId);
    await openRound(round);
    const answered = [];
    for (const [i, k] of students.entries()) {
      const out = await call('POST', `/api/evaluation/me/${encodeURIComponent(s1.id)}`, { user: await user(k), body: { roundId: round.id, answers: answers((i % 5) + 1), comment: marker(k) } });
      answered.push(out);
    }
    await x.answer(await user('student'), s2.id, { roundId: round.id, answers: answers(2), comment: marker('s2') });
    restore();

    await check('evaluation anonymity: every answer comes back as done only; the stored rows never link a person to an answer or a comment; tallies carry no time', async () => {
      for (const r of answered) {
        assert.equal(r.status, 201);
        assert.deepEqual(r.out, { done: true, counted: true });
      }
      const file = JSON.parse(fs.readFileSync(path.join(w.tmp, 'db.json'), 'utf8'));
      const people = students.map((k) => ids[k]);
      for (const row of rowsOf(file)) {
        const text = JSON.stringify(row);
        if (!people.some((id) => text.includes(id))) continue;
        if (Object.keys(row).some((k) => ['answers', 'comments', 'comment'].includes(k))) assert.fail(`a row with a person holds answers: ${Object.keys(row)}`);
        for (const k of students) assert.ok(!text.includes(marker(k)), 'no comment next to a person');
      }
      for (const d of file.evaluationDone) assert.deepEqual(Object.keys(d).sort(), ['counted', 'roundId', 'sectionId', 'userId']);
      for (const t of file.evaluationTallies) {
        assert.deepEqual(Object.keys(t).sort(), ['answers', 'closed', 'comments', 'courseCode', 'enrolled', 'n', 'roundId', 'sectionId', 'teacherIds', 'termId', 'unitId']);
        assert.doesNotMatch(JSON.stringify(t), ISO_TIME, 'no time on a tally');
      }
      const tally = file.evaluationTallies.find((t) => t.sectionId === s1.id);
      assert.equal(tally.n, 6);
      assert.deepEqual(tally.comments.slice().sort(), students.map(marker).sort());
      if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL });
        await client.connect();
        try {
          const cols = async (t) => (await client.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1 ORDER BY column_name', [t])).rows.map((r) => r.column_name);
          assert.deepEqual(await cols('scx_evaluation_done'), ['counted', 'round_id', 'section_id', 'user_id']);
          assert.deepEqual(await cols('scx_evaluation_tallies'), ['answers', 'closed', 'comments', 'course_code', 'enrolled', 'n', 'round_id', 'section_id', 'teacher_ids', 'term_id', 'unit_id']);
        } finally {
          await client.end();
        }
      }
    });

    await check('evaluation anonymity: no log line, audit row, mail or notice holds an answer or a comment; answering writes no audit row at all', async () => {
      const everything = JSON.stringify({ said, audits, mails });
      for (const k of [...students, 's2']) assert.ok(!everything.includes(marker(k)), k);
      assert.ok(!audits.some((a) => /answer|evaluation_done|evaluation_answer/.test(a.action)));
      const notices = [];
      for (const k of [...students, 'teacher', 'teacher2', 'head']) notices.push(...await x.noticesFor(await user(k), Date.now() - 30 * 864e5));
      assert.ok(!JSON.stringify(notices).match(/zq\w+marker/));
    });

    await check('evaluation anonymity: done flags are never listed — the teacher list, the office progress, the results and the round view hold no student id', async () => {
      const seen = [];
      seen.push(await x.teaching(await user('teacher'), q({ termId: '2569-1' })));
      seen.push(await x.progress(await user('officer'), round.id, q()));
      seen.push(await x.listRounds(await user('officer'), q()));
      seen.push(await x.roundView(await user('officer'), round.id));
      seen.push(await x.me(await user('student7'), q()));
      const text = JSON.stringify(seen);
      for (const k of students) assert.ok(!text.includes(ids[k]), k);
      const own = await x.me(await user('student'), q());
      assert.ok(own.items.find((i) => i.sectionId === s1.id).done);
      assert.ok(!JSON.stringify(own).includes(marker('student')), 'not echoed even to the student');
      await refused(x.formFor(await user('student'), s1.id, q({ roundId: round.id })), 'already_done', 409);
      await refused(x.answer(await user('student'), s1.id, { roundId: round.id, answers: answers() }), 'already_done', 409);
    });

    await check('evaluation anonymity: during the window counts per section are hidden; results stay hidden before close, before the sheet is published and below the minimum; combined figures add released sections only', async () => {
      const p = await x.progress(await user('officer'), round.id, q());
      assert.equal(p.by, 'unit');
      assert.ok(p.items.every((i) => !('sectionId' in i)));
      assert.ok((await x.teaching(await user('teacher'), q({ termId: '2569-1' }))).items.every((i) => i.n === null));
      const head = await user('head');
      assert.equal((await refused(x.resultFor(head, round.id, s1.id), 'not_released', 404)).extra.reason, 'open');
      const r = await db.getEvaluationRound(round.id);
      clock.set(Date.parse(r.closesAt) + HOUR);
      const before = await db.getEvaluationTally(round.id, s1.id);
      assert.deepEqual(await x.answer(await user('student7'), s1.id, { roundId: round.id, answers: answers(1), comment: marker('late') }), { done: true, counted: false });
      const after = await db.getEvaluationTally(round.id, s1.id);
      assert.deepEqual([after.n, after.answers, after.comments], [before.n, before.answers, before.comments], 'a late answer never changes a tally');
      assert.equal((await refused(x.resultFor(head, round.id, s1.id), 'not_released', 404)).extra.reason, 'grades_not_published');
      for (const s of [s1, s2]) await db.saveGradeSheet({ sectionId: s.id, termId: '2569-1', courseCode: s.courseCode, unitId: units.dept.id, status: 'published', publishedAt: new Date().toISOString(), components: [], cutoffs: [] }, { expectedVersion: 0 });
      const few = await refused(x.resultFor(head, round.id, s2.id), 'not_released', 404);
      assert.deepEqual(few.extra, { reason: 'too_few' });
      assert.ok(!JSON.stringify(few).includes('counts'));
      const shown = (await x.resultFor(head, round.id, s1.id)).result;
      assert.equal(shown.n, 6);
      const list = await x.results(head, q({ termId: '2569-1' }));
      assert.deepEqual(list.items.map((i) => i.sectionId), [s1.id]);
      assert.deepEqual([list.combined.sections, list.combined.n], [1, 6], 'the section below the minimum is left out');
      assert.equal(list.combined.questions.find((qq) => qq.key === 'overall').counts.reduce((a, b) => a + b, 0), 6);
    });

    await check('evaluation anonymity: comments are stored at a random place — 50 inserts never keep their order and two runs differ', async () => {
      const orders = [];
      for (let run = 0; run < 2; run += 1) {
        const made = await db.saveEvaluationRound({
          termId: '2569-1', unitId: units.dept.id, unitIds: [], form: { key: 'x', version: 1, questions: [{ key: 'overall', kind: 'scale', text: { en: 'x' }, required: true }, { key: 'c', kind: 'comment', text: { en: 'c' }, required: false }] },
          opensOn: '2099-01-01', closesOn: '2099-01-02', opensAt: '2099-01-01T00:00:00.000Z', closesAt: '2099-01-02T00:00:00.000Z', minResponses: 5, exemptSectionIds: [], sectionIds: [], sectionCount: 0,
          status: 'pending', caseId: null, digest: '', note: '', editors: [], createdBy: 'check',
        }, { expectedVersion: 0 });
        const sid = (await section(`EX10${run + 3}`, { students: [], teachers: ['teacher'] })).id;
        await db.publishEvaluationRound({ roundId: made.id, expectedVersion: made.version, unitIds: [], sectionIds: [sid], at: new Date().toISOString() });
        for (let i = 0; i < 50; i += 1) await db.recordEvaluation({ roundId: made.id, sectionId: sid, userId: `u${i}`, counted: true, answers: { overall: 3 }, comment: `c${i}` });
        const t = await db.getEvaluationTally(made.id, sid);
        assert.equal(t.comments.length, 50);
        orders.push(t.comments.join(','));
      }
      const inserted = Array.from({ length: 50 }, (_, i) => `c${i}`).join(',');
      assert.notEqual(orders[0], inserted);
      assert.notEqual(orders[1], inserted);
      assert.notEqual(orders[0], orders[1]);
    });
  } finally {
    restore();
    clock.reset();
    w.cleanup();
  }
}

module.exports = { evaluationAnonymityChecks };
