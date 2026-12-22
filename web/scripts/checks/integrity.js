'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { t4World, adapters } = require('./class-lists');

const SECRET = 'copied the answers from a phone under the desk';

async function integrityChecks({ check, root }) {
  const w = await t4World(root, 'ic');
  const { db, user, ids, refused, prove, decide, engine } = w;
  const t = w.flows.integrity;
  const report = (who, extra = {}) => user(who).then((u) => t.report(u, { studentId: ids.student, sectionId: w.section.id, kind: 'cheating_exam', description: SECRET, ...extra }, { prove }));
  let k;

  try {
    await check('integrity: only a teacher of the section (or integrity.manage) reports, about a student enrolled in it; the description is sealed and nothing of it reaches the case, mails or lists', async () => {
      await refused(report('teacher2'), 'not_found', 404);
      await refused(report('admin'), 'forbidden', 403);
      await refused(report('teacher', { studentId: ids.student3 }), 'not_found', 404);
      await refused(report('teacher', { description: '' }), 'invalid_fields', 400);
      const before = w.mails.length;
      const out = await report('teacher');
      k = await db.getIntegrityCase(out.integrity.id);
      assert.equal(k.status, 'awaiting_statement');
      assert.ok(k.sealed && !JSON.stringify(k).includes('phone'), 'stored sealed');
      const c = await db.getCase(out.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['digest', 'integrityId']);
      assert.ok(!JSON.stringify(c).includes('phone') && !JSON.stringify(c).includes('cheating') && !JSON.stringify(c).includes(ids.teacher), 'the case has no description, kind or reporter');
      const sent = w.mails.slice(before);
      assert.ok(sent.some((m) => m.to === ids.student));
      assert.ok(!sent.some((m) => m.text.includes('phone') || m.text.includes('cheating') || m.text.includes('Somchai')));
      assert.ok(w.audits.some((a) => a.action === 'integrity_reported' && !a.name.includes('phone')));
    });

    await check('integrity: the student sees their case without the reporter; the reporter sees the status only; teachers of the section can neither investigate nor decide', async () => {
      const mine = await t.me(await user('student'));
      assert.equal(mine.items.length, 1);
      assert.ok(!JSON.stringify(mine).includes('Somchai') && !JSON.stringify(mine).includes(ids.teacher) && !JSON.stringify(mine).includes('phone'));
      assert.equal(mine.items[0].canState, true);
      const rep = await t.myReports(await user('teacher'));
      assert.deepEqual(Object.keys(rep.items[0]).sort(), ['courseCode', 'gradeChange', 'id', 'kind', 'reportedAt', 'sectionId', 'status', 'student']);
      await refused(t.view(await user('teacher'), k.id), 'not_found', 404);
      await refused(t.office(await user('teacher'), new URLSearchParams()), 'forbidden', 403);
      const c = await db.getCase(k.caseId);
      assert.equal(await t.eligible(c, await user('officeTeacher'), { stepId: 'investigate' }), false, 'a teacher of the section never investigates');
      assert.equal(await t.eligible(c, await user('teacher'), { stepId: 'investigate' }), false);
      assert.equal(await t.eligible(c, await user('officeFar'), { stepId: 'investigate' }), false);
      assert.equal(await t.eligible(c, await user('office'), { stepId: 'investigate' }), true);
      assert.equal(await t.eligible(c, await user('decider'), { stepId: 'decide' }), true);
      assert.equal(await t.eligible(c, await user('office'), { stepId: 'decide' }), false);
      await refused(engine.cancel(c.id, await user('student')), 'case_not_cancellable', 409);
    });

    await check('integrity: the statement window — the student states once before the due date; the investigation then starts again on the new version', async () => {
      const c0 = await db.getCase(k.caseId);
      await refused(t.statement(await user('student2'), k.id, { statement: 'x' }), 'not_found', 404);
      await t.statement(await user('student'), k.id, { statement: 'I did not have a phone' });
      const after = await db.getIntegrityCase(k.id);
      assert.equal(after.status, 'investigating');
      assert.ok(!JSON.stringify(after).includes('did not have'));
      assert.notEqual((await db.getCase(k.caseId)).version, c0.version);
      await refused(t.statement(await user('student'), k.id, { statement: 'again' }), 'statement_closed', 409);
      const other = await report('teacher', { kind: 'plagiarism' });
      const late = await db.getIntegrityCase(other.integrity.id);
      await db.saveIntegrityCase({ ...late, statementDue: new Date(Date.now() - 1000).toISOString() }, { expectedVersion: late.version });
      await refused(t.statement(await user('student'), late.id, { statement: 'late' }), 'statement_closed', 409);
    });

    await check('integrity: the investigator proposes an outcome before approving, the decider confirms it; views are logged; outcomes never change grades or records by themselves', async () => {
      const office = await user('office');
      await refused(decide('office', k.caseId), 'outcome_required', 409);
      const v = await t.view(office, k.id);
      assert.equal(v.integrity.description, SECRET);
      assert.equal(v.integrity.reporter.name, 'Somchai Teacher');
      assert.equal(v.canPropose, true);
      await refused(t.propose(await user('decider'), k.id, { version: v.integrity.version, code: 'suspension' }), 'forbidden', 403);
      await t.propose(office, k.id, { version: v.integrity.version, code: 'suspension', note: 'second time' });
      const views = await db.listIntegrityViews({ integrityId: k.id });
      assert.ok(views.length >= 1 && views.every((x) => x.viewerId === ids.office));
      const recordBefore = await db.getStudentRecord(ids.student);
      await decide('office', k.caseId);
      await decide('decider', k.caseId);
      const done = await db.getIntegrityCase(k.id);
      assert.equal(done.status, 'decided');
      assert.deepEqual((await db.getStudentRecord(ids.student)).open, recordBefore.open, 'the record is not changed');
      assert.deepEqual(await db.listGrades({ userId: ids.student }), []);
      const office2 = await t.office(office, new URLSearchParams());
      assert.ok(office2.statusToUpdate.some((x) => x.integrityId === k.id && x.wanted === 'suspended'));
      assert.ok(!JSON.stringify(office2).includes('phone') && !JSON.stringify(office2).includes('second time'));
      assert.deepEqual((await t.me(await user('student'))).items.find((x) => x.id === k.id).outcome, { code: 'suspension' });
      const rep = (await t.myReports(await user('teacher'))).items.find((x) => x.id === k.id);
      assert.ok(!('outcome' in rep) && rep.gradeChange === false);
      assert.ok(w.audits.some((a) => a.action === 'integrity_decided' && a.name === k.id));
    });

    await check('integrity: a dismissed case ends dismissed; settings are checked (1–30 days) and need the root unit; the reminder job mails before the due date', async () => {
      const out = await report('teacher', { kind: 'other' });
      await decide('office', out.caseId, 'reject', 'no evidence');
      assert.equal((await db.getIntegrityCase(out.integrity.id)).status, 'dismissed');
      const { readSettings } = require('../../server/lib/integrity');
      assert.deepEqual(readSettings({ statementDays: 10 }), { statementDays: 10 });
      assert.throws(() => readSettings({ statementDays: 31 }));
      await refused(t.saveSettings(await user('office'), { statementDays: 5 }, { prove }), 'forbidden', 403);
      const soon = await report('teacher', { kind: 'fabrication' });
      const s = await db.getIntegrityCase(soon.integrity.id);
      await db.saveIntegrityCase({ ...s, statementDue: new Date(Date.now() + 3600e3).toISOString() }, { expectedVersion: s.version });
      const before = w.mails.length;
      const r = await t.remindDue();
      assert.ok(r.sent >= 1 && w.mails.length > before);
      assert.equal((await t.remindDue()).sent, 0, 'once only');
    });

    await check('integrity data: both adapters keep versions, filter by student, reporter, status and due date, and log views', async () => {
      for (const { name, db: d, cleanup } of await adapters(root)) {
        try {
          const tag = crypto.randomBytes(4).toString('hex');
          const c = { id: `ic_${tag}aaaaaaaa`, studentId: `s${tag}`, reportedBy: `r${tag}`, reportedAt: new Date().toISOString(), kind: 'other', sealed: 'xx', status: 'awaiting_statement', statementDue: '2020-01-01T00:00:00.000Z', caseId: `wf_${tag}` };
          const a = await d.saveIntegrityCase(c, { expectedVersion: 0 });
          assert.equal(a.version, 1, name);
          await assert.rejects(d.saveIntegrityCase(c, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT');
          assert.equal((await d.listIntegrityCases({ reportedBy: `r${tag}` })).length, 1);
          assert.equal((await d.listIntegrityCases({ studentId: `s${tag}`, dueBefore: '2021-01-01T00:00:00.000Z' })).length, 1);
          assert.equal(await d.countIntegrityCases({ studentId: `s${tag}`, status: 'decided' }), 0);
          assert.equal((await d.getIntegrityCase(c.id)).sealed, 'xx');
          await d.addIntegrityView({ integrityId: c.id, studentId: c.studentId, viewerId: 'v', what: 'case' });
          assert.equal((await d.listIntegrityViews({ integrityId: c.id })).length, 1);
        } finally {
          await cleanup();
        }
      }
    });
  } finally {
    w.close();
  }
}

module.exports = { integrityChecks };
