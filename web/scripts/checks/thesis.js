'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { t4World, adapters } = require('./class-lists');

async function thesisChecks({ check, root }) {
  const w = await t4World(root, 'th');
  const { db, user, ids, refused, prove, decide } = w;
  const t = w.flows.thesis;
  const PDF = require('../lib/test-files').PDF.ok;
  let thesis;

  try {
    await check('thesis: a student proposes a topic to a main advisor; the advisor and then the head of department approve; nobody else is eligible', async () => {
      const me = await user('student');
      await refused(t.propose(me, { kind: 'thesis', title: { en: '' }, advisorId: ids.teacher }), 'invalid_fields', 400);
      await refused(t.propose(me, { kind: 'thesis', title: { en: 'Trees' }, advisorId: ids.student2 }), 'invalid_fields', 400);
      const out = await t.propose(me, { kind: 'thesis', title: { en: 'Trees in the city', th: 'ต้นไม้ในเมือง' }, advisorId: ids.teacher });
      thesis = out.thesis;
      const c = await db.getCase(out.caseId);
      assert.deepEqual(c.steps.map((s) => s.stepId), ['advisor', 'head']);
      assert.deepEqual(Object.keys(c.payload).sort(), ['digest', 'thesisId']);
      assert.equal(await t.eligible(c, await user('teacher2'), { stepId: 'advisor' }), false);
      assert.equal(await t.eligible(c, await user('teacher'), { stepId: 'advisor' }), true);
      const def = require('../../server/lib/workflow/types').REGISTRY.get('thesis.topic');
      assert.deepEqual(c.steps.map((s) => def.personal(s)), [true, false]);
      await refused(t.propose(me, { kind: 'thesis', title: { en: 'Another' }, advisorId: ids.teacher }), 'thesis_open', 409);
      await decide('teacher', c.id);
      await decide('head', c.id);
      assert.equal((await db.getThesis(thesis.id)).status, 'topic_approved');
    });

    await check('thesis: only the student, advisors, internal committee members of that thesis and thesis.manage in the unit see it; external members need no account', async () => {
      const office = await user('office');
      const cur = await db.getThesis(thesis.id);
      await refused(t.update(await user('teacher'), thesis.id, { version: cur.version, committee: [] }), 'forbidden', 403);
      const out = await t.update(office, thesis.id, { version: cur.version, committee: [{ userId: ids.teacher2, role: 'chair' }, { role: 'external', externalName: 'Dr Outside', externalAffiliation: 'Other University' }] });
      assert.equal(out.thesis.committee[1].id, null);
      assert.equal((await t.view(await user('teacher2'), thesis.id)).thesis.level, 'committee');
      assert.equal((await t.view(await user('teacher'), thesis.id)).thesis.level, 'advisor');
      for (const who of ['student2', 'officeFar', 'head', 'admin']) await refused(t.view(await user(who), thesis.id), 'not_found', 404);
      assert.deepEqual((await t.supervising(await user('teacher2'))).items.map((x) => x.id), [thesis.id]);
      assert.deepEqual((await t.supervising(await user('student2'))).items, []);
      assert.equal((await t.office(office, new URLSearchParams())).total, 1);
      assert.equal((await t.office(await user('officeFar'), new URLSearchParams())).total, 0);
    });

    let event;
    await check('thesis: scheduled examinations feed the student timetable (kind, date, time, place, status only) and the people get a mail', async () => {
      const before = w.mails.length;
      const out = await t.addEvent(await user('office'), thesis.id, { kind: 'defence', date: '2025-01-15', start: '09:00', end: '11:00', place: 'Room 501' });
      event = out.event;
      assert.ok(w.mails.length - before >= 3, 'student, advisor and chair are mailed');
      assert.ok(!w.mails.slice(before).some((m) => m.text.includes('Dr Outside')));
      const feed = await t.myEvents(await user('student'));
      assert.deepEqual(feed.items, [{ kind: 'defence', date: '2025-01-15', start: '09:00', end: '11:00', place: 'Room 501', status: 'scheduled' }]);
      await refused(t.myEvents(await user('teacher')), 'forbidden', 403);
      await refused(t.addEvent(await user('office'), thesis.id, { kind: 'defence', date: '2025-02-30', start: '09:00', end: '11:00', place: 'R' }), 'invalid_fields', 400);
    });

    await check('thesis: the chair records the result (proof, sealed note); the head and the office approve; the student cannot cancel it; the thesis is then defended', async () => {
      await refused(t.recordResult(await user('teacher'), event.id, { version: event.version, result: 'pass' }, { prove }), 'forbidden', 403);
      const out = await t.recordResult(await user('teacher2'), event.id, { version: event.version, result: 'pass', note: 'Fix chapter 2' }, { prove });
      const stored = await db.getThesisEvent(event.id);
      assert.ok(stored.sealed && !JSON.stringify(stored).includes('Fix chapter 2'), 'the note is sealed');
      const c = await db.getCase(out.caseId);
      assert.ok(!JSON.stringify(c).includes('pass_with') && !JSON.stringify(c.payload).includes('pass'));
      await refused(w.engine.cancel(c.id, await user('student')), 'case_not_cancellable', 409);
      await decide('head', c.id);
      await decide('office', c.id);
      assert.equal((await db.getThesis(thesis.id)).status, 'defended');
    });

    await check('thesis: the final file goes to the advisor and the office; on approval the thesis is completed', async () => {
      const me = await user('student');
      const file = await t.saveFile(me, PDF);
      await refused(t.submit(await user('student2'), thesis.id, { fileId: file.id }), 'not_found', 404);
      const out = await t.submit(me, thesis.id, { fileId: file.id });
      await refused(t.submit(me, thesis.id, { fileId: file.id }), 'thesis_not_defended', 409);
      const got = await t.file(await user('teacher'), thesis.id, out.submission.id);
      assert.ok(got.buffer.equals(PDF));
      await decide('teacher', out.caseId);
      await decide('office', out.caseId);
      assert.equal((await db.getThesis(thesis.id)).status, 'completed');
      assert.deepEqual((await t.myEvents(me)).items, []);
    });

    await check('thesis: withdrawing a thesis closes its open approval cases, so a final file approved later never makes a withdrawn thesis completed', async () => {
      const me = await user('student2');
      const office = await user('office');
      const out = await t.propose(me, { kind: 'project', title: { en: 'Bridges' }, advisorId: ids.teacher });
      await decide('teacher', out.caseId);
      await decide('head', out.caseId);
      let cur = await db.getThesis(out.thesis.id);
      await t.update(office, cur.id, { version: cur.version, committee: [{ userId: ids.teacher2, role: 'chair' }] });
      const ev = (await t.addEvent(office, cur.id, { kind: 'defence', date: '2025-01-16', start: '09:00', end: '11:00', place: 'Room 502' })).event;
      const res = await t.recordResult(await user('teacher2'), ev.id, { version: ev.version, result: 'pass' }, { prove });
      await decide('head', res.caseId);
      await decide('office', res.caseId);
      const sub = await t.submit(me, cur.id, { fileId: (await t.saveFile(me, PDF)).id });
      cur = await db.getThesis(cur.id);
      assert.equal(cur.status, 'submitted');
      await t.update(office, cur.id, { version: cur.version, status: 'withdrawn' });
      const closed = (await db.getCase(sub.caseId)).status;
      await decide('teacher', sub.caseId).then(() => decide('office', sub.caseId)).catch(() => {});
      assert.equal((await db.getThesis(cur.id)).status, 'withdrawn');
      assert.notEqual(closed, 'pending', 'the final-file case is closed with the thesis');
    });

    await check('thesis data: both adapters keep versions, people, events by date and one pending submission', async () => {
      for (const { name, db: d, cleanup } of await adapters(root)) {
        try {
          const tag = crypto.randomBytes(4).toString('hex');
          const th = { id: `th_${tag}aaaaaaaa`, userId: `u${tag}`, kind: 'project', title: { en: 'P' }, advisors: [{ userId: `a${tag}`, role: 'main' }], committee: [{ userId: null, externalName: 'X', role: 'external' }], status: 'proposed', unitId: null, caseIds: [`wf_${tag}`] };
          const a = await d.saveThesis(th, { expectedVersion: 0 });
          assert.equal(a.version, 1, name);
          await assert.rejects(d.saveThesis(th, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT');
          assert.equal((await d.listTheses({ personId: `a${tag}` }))[0].id, th.id);
          assert.equal((await d.listTheses({ caseId: `wf_${tag}` })).length, 1);
          assert.equal(await d.countTheses({ userId: `u${tag}` }), 1);
          for (const [i, date] of ['2025-03-02', '2025-03-01'].entries()) await d.saveThesisEvent({ id: `te_${tag}${i}aaaaaaa`, thesisId: th.id, kind: 'progress', date, start: '09:00', end: '10:00', place: 'R', status: 'scheduled' }, { expectedVersion: 0 });
          assert.deepEqual((await d.listThesisEvents({ thesisIds: [th.id] })).map((e) => e.date), ['2025-03-01', '2025-03-02']);
          await d.createThesisSubmission({ id: `ts_${tag}1`, thesisId: th.id, fileId: 'f', round: 1, status: 'pending', caseId: null });
          await assert.rejects(d.createThesisSubmission({ id: `ts_${tag}2`, thesisId: th.id, fileId: 'f', round: 2, status: 'pending' }), (e) => e.code === 'SCX_CONFLICT');
          assert.equal((await d.updateThesisSubmission(`ts_${tag}1`, { status: 'accepted' }, { from: 'pending' })).status, 'accepted');
          assert.equal(await d.updateThesisSubmission(`ts_${tag}1`, { status: 'returned' }, { from: 'pending' }), null);
        } finally {
          await cleanup();
        }
      }
    });
  } finally {
    w.close();
  }
}

module.exports = { thesisChecks };
