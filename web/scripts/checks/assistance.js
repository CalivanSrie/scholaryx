'use strict';

const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

async function assistanceChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, ids, user, section, decide, refused, eligible, prove, mails, audits } = w;
  const x = flows.assistance;
  const { adjustmentsFor } = require('../../server/lib/assistance/adjust');
  const files = require('../lib/test-files');
  const SECRET = 'Diagnosed condition needs quiet room';
  const ask = async (who = 'student', extra = {}) => x.create(await user(who), {
    needs: ['extra_time', 'separate_room'], extraMinutes: 30, description: SECRET, validFrom: w.isoDay(0), validTo: w.isoDay(200), consentShare: true, ...extra,
  }, { prove });
  try {
    const s1 = await section('EX101', { students: ['student', 'student2'] });

    await check('assistance: a student asks with evidence; the request is sealed, needs consent to approve and is decided by assist.manage over the student only', async () => {
      const ev = await x.saveEvidence(await user('student'), files.PDF.ok);
      assert.match(ev.evidence.id, /^ef_/);
      const out = await ask('student', { evidenceIds: [ev.evidence.id] });
      const stored = await db.getAssistRequest(out.request.id);
      assert.ok(!JSON.stringify(stored).includes(SECRET), 'description is sealed');
      const c = await db.getCase(out.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'digest', 'requestId']);
      assert.ok(!JSON.stringify(c).includes(SECRET) && !JSON.stringify(c).includes('extra_time'));
      assert.equal(await eligible('assist', c.id), true);
      assert.equal(await eligible('assistFar', c.id), false);
      assert.equal(await eligible('admin', c.id), false);
      assert.equal(await eligible('officer', c.id), false);
      await refused(ask('student'), 'request_pending', 409);
      await decide('assist', out.caseId);
      assert.equal((await db.getAssistRequest(out.request.id)).status, 'approved');
      assert.ok(audits.some((a) => a.action === 'assist_request_decided' && !a.name.includes('extra')));
      assert.ok(mails.every((m) => !m.text.includes(SECRET)));
    });

    await check('assistance: a request without consent to share cannot be approved (409 consent_required)', async () => {
      const out = await ask('student2', { consentShare: false });
      await refused(decide('assist', out.caseId), 'consent_required', 409);
      await decide('assist', out.caseId, 'reject', 'no consent');
      assert.equal((await db.getAssistRequest(out.request.id)).status, 'rejected');
    });

    await check('assistance: teachers of the section get codes only — never the description or files; others get nothing', async () => {
      const view = await x.sectionView(await user('teacher'), s1.id);
      assert.equal(view.items.length, 1);
      assert.deepEqual(view.items[0].needs, ['extra_time', 'separate_room']);
      assert.equal(view.items[0].extraMinutes, 30);
      assert.ok(!JSON.stringify(view).includes(SECRET) && !JSON.stringify(view).includes('ef_'));
      await refused(x.sectionView(await user('teacher2'), s1.id), 'not_found', 404);
      const none = await adjustmentsFor(w.ctx, await user('teacher2'), [ids.student], { sectionId: s1.id });
      assert.equal(none.size, 0);
      const exams = await adjustmentsFor(w.ctx, await user('officer'), [ids.student], { sectionId: s1.id });
      assert.equal(exams.get(ids.student).separateRoom, true);
      const noSection = await adjustmentsFor(w.ctx, await user('teacher'), [ids.student], {});
      assert.equal(noSection.size, 0);
    });

    await check('assistance: the office opens a request and its evidence, each open is logged and listed to the student; out-of-unit staff get 404', async () => {
      const r = (await db.listAssistRequests({ userId: ids.student }))[0];
      const seen = await x.view(await user('assist'), r.id);
      assert.equal(seen.request.description, SECRET);
      const file = await x.evidence(await user('assist'), r.id, r.evidenceIds[0]);
      assert.ok(file.buffer.equals(files.PDF.ok));
      await refused(x.view(await user('assistFar'), r.id), 'not_found', 404);
      await refused(x.view(await user('teacher'), r.id), 'not_found', 404);
      const views = await x.myViews(await user('student'));
      assert.deepEqual(views.items.map((v) => v.what).sort(), ['evidence', 'request']);
      assert.equal(views.items[0].viewer.name, 'Assist Office');
      const own = await x.view(await user('student'), r.id);
      assert.equal(own.request.description, SECRET);
      assert.equal((await x.myViews(await user('student'))).items.length, 2, 'the student opening their own request is not logged');
      const list = await x.office(await user('assist'), { get: () => '' });
      assert.ok(list.items.length >= 1 && !JSON.stringify(list).includes(SECRET) && !JSON.stringify(list).includes('extra_time'));
    });

    await check('assistance: the expiry job ends approved requests past their end date; ending by hand needs a reason and is audited with ids only', async () => {
      const r = (await db.listAssistRequests({ userId: ids.student, status: 'approved' }))[0];
      await refused(x.end(await user('assist'), r.id, {}, { prove }), 'invalid_fields', 400);
      const old = await db.saveAssistRequest({ userId: ids.student3, termId: null, needs: ['large_print'], extraMinutes: 0, sealed: null, evidenceIds: [], consentShare: true, validFrom: w.isoDay(-30), validTo: w.isoDay(-1), status: 'approved', caseId: null }, { expectedVersion: 0 });
      const out = await x.expireDue();
      assert.equal(out.ended, 1);
      assert.equal((await db.getAssistRequest(old.id)).status, 'ended');
      await x.end(await user('assist'), r.id, { reason: 'Student asked to stop' }, { prove });
      assert.equal((await db.getAssistRequest(r.id)).status, 'ended');
      assert.ok(audits.filter((a) => a.action === 'assist_request_ended').every((a) => !a.name.includes('Student asked')));
      assert.equal((await adjustmentsFor(w.ctx, null, [ids.student])).size, 0);
    });

    await check('assistance: assist.manage is a protected right; a paused holder is not eligible and off = gone', async () => {
      const P = require('../../server/lib/permissions');
      assert.ok(P.PROTECTED.has('assist.manage'));
      assert.ok(!P.PROTECTED.has('exams.manage') && !P.PROTECTED.has('absences.manage'));
      w.off.add('assistance');
      assert.equal(x.on(), false);
      assert.equal((await adjustmentsFor(w.ctx, null, [ids.student2])).size, 0);
      w.off.delete('assistance');
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { assistanceChecks };
