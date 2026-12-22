'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { t4World } = require('./class-lists');

const from = (code, letter = 'B') => ({ code, name: `Old ${code}`, credits: 3, letter, term: '1/2023' });
const draftBody = (items, version = 0) => ({ version, institution: { name: 'Old University', country: 'TH' }, items });

async function thesisToRegistrar(w, { committee = null } = {}) {
  const { db, user, ids, prove, decide } = w;
  const t = w.flows.thesis;
  const out = await t.propose(await user('student'), { kind: 'thesis', title: { en: 'Rivers', th: 'แม่น้ำ' }, advisorId: ids.teacher });
  await decide('teacher', out.caseId);
  await decide('head', out.caseId);
  let cur = await db.getThesis(out.thesis.id);
  await t.update(await user('office'), cur.id, { version: cur.version, committee: committee || [{ userId: ids.teacher2, role: 'chair' }] });
  const ev = (await t.addEvent(await user('office'), cur.id, { kind: 'defence', date: '2025-01-15', start: '09:00', end: '11:00', place: 'Room 1' })).event;
  return { thesisId: cur.id, eventId: ev.id, eventVersion: ev.version, prove };
}

async function thesisUnitChecks({ check, root }) {
  const w = await t4World(root, 'mu');
  const { db, user, ids, prove, decide, engine, units } = w;
  try {
    await check('thesis M4: an open thesis case follows the student to their new unit, so the office of the new unit decides it and the old one no longer does', async () => {
      const { eventId, eventVersion } = await thesisToRegistrar(w);
      const res = await w.flows.thesis.recordResult(await user('teacher2'), eventId, { version: eventVersion, result: 'pass' }, { prove });
      await decide('head', res.caseId);
      await db.updateUser(ids.student, { orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] });
      await w.access.reload(db);
      const c = await engine.refresh(res.caseId);
      assert.equal(c.unitId, units.dept2.id, 'the case moves with the student');
      const reg = c.steps.find((s) => s.stepId === 'registrar');
      assert.ok(reg.assignees.includes(ids.officeFar), 'the office of the new faculty is assigned');
      assert.ok(!reg.assignees.includes(ids.office), 'the office of the old faculty is not');
      assert.equal(await w.flows.thesis.eligible(c, await user('office'), { stepId: 'registrar' }), false);
      assert.equal(await w.flows.thesis.eligible(c, await user('officeFar'), { stepId: 'registrar' }), true);
    });
  } finally {
    w.close();
  }
}

async function smallRuleChecks({ check, root }) {
  const w = await t4World(root, 'mr');
  const { db, user, ids, refused, prove } = w;
  const t = w.flows.transfer;
  try {
    await check('transfer M4-21: two-decimal shares such as 0.58 and 0.29 are accepted and stored as given', async () => {
      const { readSettings } = require('../../server/lib/transfer');
      for (const n of [0.58, 0.29, 0.57, 0.07, 0.75, 1, 0]) assert.equal(readSettings({ maxShare: n }).maxShare, n);
      for (const n of [0.585, 1.01, -0.01]) assert.throws(() => readSettings({ maxShare: n }));
    });

    await check('transfer M4-10: a known grade that earns no credit (U, W, I, AU) fails the grade rule like a low grade does', async () => {
      const me = await user('student2');
      for (const letter of ['U', 'W', 'I', 'AU', 'F']) {
        const cur = (await db.listTransferRequests({ userId: me.id, status: 'draft', limit: 1 }))[0];
        const out = await t.saveDraft(me, draftBody([{ from: from('G1', letter), to: 'TC101' }], cur ? cur.version : 0));
        assert.ok(out.checks.some((c) => c.code === 'points_too_low'), `${letter} is refused`);
      }
      const cur = (await db.listTransferRequests({ userId: me.id, status: 'draft', limit: 1 }))[0];
      const ok = await t.saveDraft(me, draftBody([{ from: from('G1', 'S'), to: 'TC101' }], cur.version));
      assert.ok(!ok.checks.some((c) => c.code === 'points_too_low'), 'S earns credit');
    });

    await check('transfer M4-16: with the grades system switched off, credit transfer neither reads grades nor logs a grade view', async () => {
      const me = await user('student');
      const draft = await t.saveDraft(me, draftBody([{ from: from('V1'), to: 'TC103' }]));
      const { request } = await t.submit(me, { version: draft.draft.version }, { prove });
      const before = (await db.listGradeViews({ studentId: ids.student })).length;
      await t.view(await user('office'), request.id);
      assert.equal((await db.listGradeViews({ studentId: ids.student })).length, before + 1, 'with grades on the read is logged');
      w.off.add('grades');
      try {
        await t.view(await user('office'), request.id);
        assert.equal((await db.listGradeViews({ studentId: ids.student })).length, before + 1, 'with grades off nothing is read or logged');
      } finally {
        w.off.delete('grades');
      }
    });

    await check('class lists M4-20: the major filter takes the free text that records store, including spaces and Thai, and still refuses control-only or too-long values', async () => {
      const { createClassLists } = require('../../server/lib/class-lists');
      const lists = createClassLists({ db, settings: w.settings, access: w.access, features: w.features });
      const rec = await db.getStudentRecord(ids.student);
      await db.saveStudentRecord({ ...rec, open: { ...rec.open, majorId: 'วิทยาการ คอมพิวเตอร์' } }, { expectedVersion: rec.version });
      const q = (o) => new URLSearchParams(Object.entries(o));
      const out = await lists.list(await user('office'), q({ majorId: '  วิทยาการ   คอมพิวเตอร์ ' }));
      assert.deepEqual(out.items.map((r) => r.userId), [ids.student]);
      assert.equal((await lists.list(await user('office'), q({ majorId: 'Computer Science' }))).total, 0);
      await refused(lists.list(await user('office'), q({ majorId: 'x'.repeat(61) })), 'invalid_fields', 400);
      await refused(lists.list(await user('office'), q({ majorId: '\u0001' })), 'invalid_fields', 400);
      await refused(lists.list(await user('office'), q({ level: 'bad level' })), 'invalid_fields', 400);
    });

    await check('thesis M4-17: an examination held today in the university time zone can be recorded even while the UTC date is still yesterday', async () => {
      const RealDate = global.Date;
      const fixed = RealDate.parse('2026-05-09T23:30:00Z');
      class FakeDate extends RealDate {
        constructor(...a) {
          if (a.length) super(...a);
          else super(fixed);
        }
        static now() {
          return fixed;
        }
      }
      w.settings.saveOverrides({ ...w.settings.getOverrides(), academics: { timezone: 'Asia/Bangkok' } });
      const { thesisId } = await thesisToRegistrar(w);
      const ev = (await w.flows.thesis.addEvent(await user('office'), thesisId, { kind: 'proposal', date: '2026-05-10', start: '06:00', end: '06:20', place: 'Room 2' })).event;
      global.Date = FakeDate;
      try {
        const out = await w.flows.thesis.recordResult(await user('teacher2'), ev.id, { version: ev.version, result: 'pass' }, { prove });
        assert.ok(out.caseId);
      } finally {
        global.Date = RealDate;
      }
    });
  } finally {
    w.close();
  }
}

async function readRightChecks({ check, root }) {
  const w = await t4World(root, 'mv');
  const { db, user, ids, refused, prove, units } = w;
  const t = w.flows.transfer;
  const PDF = require('../lib/test-files').PDF.ok;
  try {
    await check('transfer M4-9: an unsaved draft and its evidence stay with the student; the office cannot list drafts and neither the office nor the advisor opens one', async () => {
      const me = await user('student');
      const file = await t.saveEvidence(me, PDF);
      const draft = (await t.saveDraft(me, { ...draftBody([{ from: from('D1'), to: 'TC101' }]), evidenceIds: [file.id] })).draft;
      assert.equal((await t.view(me, draft.id)).level, 'own');
      for (const who of ['office', 'teacher']) {
        await refused(t.view(await user(who), draft.id), 'not_found', 404);
        await refused(t.evidence(await user(who), draft.id, file.id), 'not_found', 404);
      }
      await refused(t.office(await user('office'), new URLSearchParams({ status: 'draft' })), 'invalid_fields', 400);
      assert.ok(!(await t.office(await user('office'), new URLSearchParams())).items.some((x) => x.id === draft.id));
      const { request } = await t.submit(me, { version: draft.version }, { prove });
      assert.equal((await t.view(await user('office'), request.id)).level, 'staff');
      assert.equal((await t.view(await user('teacher'), request.id)).level, 'advisor');
    });

    await check('transfer and thesis M4-11: an advisor who no longer holds a teacher role cannot decide the advisor step or open the request as advisor', async () => {
      const tr = (await db.listTransferRequests({ userId: ids.student, status: 'pending', limit: 1 }))[0];
      const th = await w.flows.thesis.propose(await user('student2'), { kind: 'thesis', title: { en: 'Bridges' }, advisorId: ids.teacher });
      const tc = await db.getCase(tr.caseId);
      const hc = await db.getCase(th.caseId);
      assert.equal(await t.eligible(tc, await user('teacher'), { stepId: 'advisor' }), true);
      assert.equal(await w.flows.thesis.eligible(hc, await user('teacher'), { stepId: 'advisor' }), true);
      await db.updateUser(ids.teacher, { roles: [{ roleId: 't4_report', scopeUnitId: units.dept.id }] });
      await w.access.reload(db);
      try {
        assert.equal(await t.eligible(tc, await user('teacher'), { stepId: 'advisor' }), false);
        assert.equal(await w.flows.thesis.eligible(hc, await user('teacher'), { stepId: 'advisor' }), false);
        await refused(t.view(await user('teacher'), tr.id), 'not_found', 404);
      } finally {
        await db.updateUser(ids.teacher, { roles: [{ roleId: 'teacher', scopeUnitId: units.dept.id }, { roleId: 't4_report', scopeUnitId: units.dept.id }] });
        await w.access.reload(db);
      }
    });

    await check('integrity M4-8: an office holder never opens a case about themselves or one they reported, nor its files, and such cases stay off their office list', async () => {
      const made = await db.createUser({ studentId: 'mvself01', email: 'mvself01@example.org', name: 'Office Student', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }, { roleId: 't4_office', scopeUnitId: units.fac.id }] });
      ids.selfOffice = made.id;
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const it = w.flows.integrity;
      const about = await it.report(await user('office'), { studentId: ids.selfOffice, kind: 'other', description: 'about an office holder' }, { prove });
      await refused(it.view(await user('selfOffice'), about.integrity.id), 'not_found', 404);
      assert.ok(!(await it.office(await user('selfOffice'), new URLSearchParams())).items.some((x) => x.id === about.integrity.id));
      assert.equal((await it.view(await user('office2'), about.integrity.id)).integrity.id, about.integrity.id);
      const file = await it.saveFile(await user('officeTeacher'), PDF);
      const mine = await it.report(await user('officeTeacher'), { studentId: ids.student2, kind: 'plagiarism', description: 'copied', evidenceIds: [file.id] }, { prove });
      await refused(it.view(await user('officeTeacher'), mine.integrity.id), 'not_found', 404);
      await refused(it.evidence(await user('officeTeacher'), mine.integrity.id, file.id), 'not_found', 404);
      assert.ok(!(await it.office(await user('officeTeacher'), new URLSearchParams())).items.some((x) => x.id === mine.integrity.id));
      assert.ok((await it.evidence(await user('office'), mine.integrity.id, file.id)));
    });
  } finally {
    w.close();
  }
}

async function thesisFlowChecks({ check, root }) {
  const w = await t4World(root, 'mt');
  const { db, user, ids, refused, prove, decide } = w;
  const th = w.flows.thesis;
  const PDF = require('../lib/test-files').PDF.ok;
  try {
    let result;
    let thesisId;
    await check('thesis M4-12: a committee chair who is also the advisor may record the examination result, and the page is told so', async () => {
      const made = await thesisToRegistrar(w, { committee: [{ userId: ids.teacher, role: 'chair' }, { userId: ids.teacher2, role: 'member' }] });
      thesisId = made.thesisId;
      const v = (await th.view(await user('teacher'), thesisId)).thesis;
      assert.equal(v.level, 'advisor');
      assert.equal(v.can.record, true);
      assert.equal((await th.view(await user('teacher2'), thesisId)).thesis.can.record, false);
      await refused(th.recordResult(await user('teacher2'), made.eventId, { version: made.eventVersion, result: 'pass' }, { prove }), 'forbidden', 403);
      result = await th.recordResult(await user('teacher'), made.eventId, { version: made.eventVersion, result: 'pass', note: 'Chapter 3 needs work' }, { prove });
      assert.ok(result.caseId);
    });

    await check('thesis M4-13: the head who must decide the result may open the thesis and read the sealed note while the step is theirs; the student never sees the note', async () => {
      const head = await user('head');
      const v = (await th.view(head, thesisId)).thesis;
      assert.equal(v.level, 'reviewer');
      assert.equal(v.can.record, false);
      assert.equal(v.can.manage, false);
      assert.equal(v.events[0].note, 'Chapter 3 needs work');
      assert.equal((await th.view(await user('office'), thesisId)).thesis.events[0].note, 'Chapter 3 needs work');
      assert.equal((await th.view(await user('teacher2'), thesisId)).thesis.events[0].note, 'Chapter 3 needs work', 'a committee member reads it');
      assert.ok(!('note' in (await th.view(await user('student'), thesisId)).thesis.events[0]));
      assert.ok(!('note' in (await th.me(await user('student'))).items[0].events[0]));
      await refused(th.update(head, thesisId, { version: v.version, committee: [] }), 'forbidden', 403);
      await decide('head', result.caseId);
      await refused(th.view(head, thesisId), 'not_found', 404);
    });

    await check('thesis M4-18: a submission made while the office edits the thesis still links its case and marks the thesis submitted instead of losing it', async () => {
      await decide('office', result.caseId);
      assert.equal((await db.getThesis(thesisId)).status, 'defended');
      const me = await user('student');
      const file = await th.saveFile(me, PDF);
      const real = db.createThesisSubmission;
      db.createThesisSubmission = async (sub) => {
        const out = await real.call(db, sub);
        const cur = await db.getThesis(thesisId);
        await db.saveThesis({ ...cur }, { expectedVersion: cur.version });
        return out;
      };
      let out;
      try {
        out = await th.submit(me, thesisId, { fileId: file.id });
      } finally {
        db.createThesisSubmission = real;
      }
      const now = await db.getThesis(thesisId);
      assert.equal(now.status, 'submitted');
      assert.ok(now.caseIds.includes(out.caseId));
    });

    await check('thesis M4-18: withdrawing a thesis cancels its scheduled examinations, and no result is recorded on a closed thesis', async () => {
      const out = await th.propose(await user('student2'), { kind: 'project', title: { en: 'Lamps' }, advisorId: ids.teacher2 });
      await decide('teacher2', out.caseId);
      await decide('head', out.caseId);
      const office = await user('office');
      let cur = await db.getThesis(out.thesis.id);
      const ev = (await th.addEvent(office, cur.id, { kind: 'proposal', date: '2025-01-10', start: '09:00', end: '10:00', place: 'Room 3' })).event;
      const ev2 = (await th.addEvent(office, cur.id, { kind: 'progress', date: '2025-01-11', start: '09:00', end: '10:00', place: 'Room 3' })).event;
      await db.saveThesis({ ...cur, status: 'completed' }, { expectedVersion: cur.version });
      await refused(th.recordResult(office, ev2.id, { version: ev2.version, result: 'pass' }, { prove }), 'thesis_closed', 409);
      cur = await db.getThesis(out.thesis.id);
      await db.saveThesis({ ...cur, status: 'topic_approved' }, { expectedVersion: cur.version });
      cur = await db.getThesis(out.thesis.id);
      await th.update(office, cur.id, { version: cur.version, status: 'withdrawn' });
      assert.equal((await db.getThesisEvent(ev.id)).status, 'cancelled');
      assert.equal((await db.getThesisEvent(ev2.id)).status, 'cancelled');
      await refused(th.recordResult(office, ev.id, { version: (await db.getThesisEvent(ev.id)).version, result: 'pass' }, { prove }), 'event_closed', 409);
    });
  } finally {
    w.close();
  }
}

async function deepLinkChecks({ check, root }) {
  const w = await t4World(root, 'md');
  const { user, ids, refused, prove, decide } = w;
  try {
    await check('transfer, thesis and integrity M4-15: an approval link opens its record for whoever may decide it, and for nobody else', async () => {
      const me = await user('student');
      const draft = await w.flows.transfer.saveDraft(me, draftBody([{ from: from('L1'), to: 'TC104' }]));
      const { request, caseId } = await w.flows.transfer.submit(me, { version: draft.draft.version }, { prove });
      assert.deepEqual(await w.flows.transfer.byCase(await user('teacher'), caseId), { id: request.id });
      await refused(w.flows.transfer.byCase(await user('head'), caseId), 'not_found', 404);
      await decide('teacher', caseId);
      assert.deepEqual(await w.flows.transfer.byCase(await user('head'), caseId), { id: request.id });
      assert.equal((await w.flows.transfer.view(await user('head'), request.id)).level, 'staff');
      for (const who of ['student2', 'teacher2', 'officeFar']) await refused(w.flows.transfer.byCase(await user(who), caseId), 'not_found', 404);
      await refused(w.flows.transfer.byCase(await user('office'), 'wf_nothing_here_at_all'), 'not_found', 404);

      const topic = await w.flows.thesis.propose(await user('student2'), { kind: 'thesis', title: { en: 'Clouds' }, advisorId: ids.teacher2 });
      await refused(w.flows.thesis.byCase(await user('head'), topic.caseId), 'not_found', 404);
      await refused(w.flows.thesis.byCase(await user('student2'), caseId), 'not_found', 404);
      assert.deepEqual(await w.flows.thesis.byCase(await user('teacher2'), topic.caseId), { id: topic.thesis.id });
      await decide('teacher2', topic.caseId);
      assert.deepEqual(await w.flows.thesis.byCase(await user('head'), topic.caseId), { id: topic.thesis.id });
      assert.equal((await w.flows.thesis.view(await user('head'), topic.thesis.id)).thesis.level, 'reviewer');
      await refused(w.flows.thesis.byCase(await user('teacher'), topic.caseId), 'not_found', 404);

      const many = [];
      for (const kind of ['plagiarism', 'fabrication', 'other']) many.push(await w.flows.integrity.report(await user('teacher'), { studentId: ids.student, sectionId: w.section.id, kind, description: 'seen' }, { prove }));
      const list = await w.flows.integrity.office(await user('office'), new URLSearchParams({ caseId: many[1].caseId }));
      assert.deepEqual(list.items.map((x) => x.id), [many[1].integrity.id]);
      assert.equal(list.total, 1);
    });
  } finally {
    w.close();
  }
}

async function scaleChecks({ check, root }) {
  const w = await t4World(root, 'ms');
  const { db, user, ids, prove, decide } = w;
  try {
    await check('transfer and integrity M4-19: the office list, status follow-up and credit export look people up in batches, the follow-up asks only for suspension and dismissal cases, and postgres indexes credits by request', async () => {
      const sql = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
      assert.ok(/CREATE INDEX IF NOT EXISTS \w+ ON scx_transfer_credits \(request_id\)/.test(sql));
      const it = w.flows.integrity;
      const made = [];
      for (const [who, code] of [['student', 'warning'], ['student2', 'suspension']]) {
        const out = await it.report(await user('teacher'), { studentId: ids[who], sectionId: w.section.id, kind: 'other', description: 'seen' }, { prove });
        const v = await it.view(await user('office'), out.integrity.id);
        await it.propose(await user('office'), out.integrity.id, { version: v.integrity.version, code });
        await decide('office', out.caseId);
        await decide('decider', out.caseId);
        made.push(out.integrity.id);
      }
      assert.deepEqual((await db.listIntegrityCases({ status: 'decided', outcomeCodes: ['suspension', 'dismissal'] })).map((k) => k.id), [made[1]]);
      const draft = await w.flows.transfer.saveDraft(await user('student'), draftBody([{ from: from('E1'), to: 'TC105' }]));
      const tr = await w.flows.transfer.submit(await user('student'), { version: draft.draft.version }, { prove });
      await decide('teacher', tr.caseId);
      await decide('head', tr.caseId);
      const r = await db.getTransferRequest(tr.request.id);
      await w.flows.transfer.decideItems(await user('office'), r.id, { version: r.version, items: [{ itemId: r.items[0].itemId, decision: 'accepted' }] });
      await decide('office', tr.caseId);
      const real = db.findUserById;
      let calls = 0;
      db.findUserById = async (...a) => {
        calls += 1;
        return real.apply(db, a);
      };
      try {
        const office = await it.office(await user('office'), new URLSearchParams());
        assert.deepEqual(office.statusToUpdate.map((x) => x.integrityId), [made[1]]);
        assert.equal(office.items.length, 2);
        const before = calls;
        require('../../server/lib/transfer/imports');
        const type = require('../../server/lib/imports').getType('transfer-credits');
        const rows = await type.exportRows({ db, access: w.access, user: await user('office'), settings: w.settings, features: w.features });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].student_id, (await real.call(db, ids.student)).studentId);
        assert.ok(calls - before <= 1, 'the export does not look up each student one by one');
        const n = calls;
        await it.office(await user('office'), new URLSearchParams());
        assert.ok(calls - n <= 2, 'the office list does not look up each student one by one');
      } finally {
        db.findUserById = real;
      }
    });
  } finally {
    w.close();
  }
}

async function pageChecks({ check, root }) {
  await check('thesis M4-14: the final thesis file is checked in the browser against the same 50 MB PDF rule the server uses', async () => {
    const rules = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'upload-rules.js'), 'utf8');
    const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'thesis.js'), 'utf8');
    const { POLICIES } = require('../../server/lib/uploads');
    assert.equal(POLICIES.thesisFile.maxBytes, 50 * 1024 * 1024);
    assert.ok(/thesisFile: \{[^\n]*maxBytes: 50 \* MB[^\n]*rulesKey: 'thesis.finalFile'/.test(rules));
    assert.ok(page.includes("uploadFile('/thesis/me/files', file, 'thesisFile')"));
  });

  await check('transfer, thesis and integrity M4-15: each page opens the record of an approval link through a route that exists', async () => {
    const read = (n) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', n), 'utf8');
    const api = (n) => fs.readFileSync(path.join(root, 'server', 'api', n), 'utf8');
    assert.ok(read('credit-transfer.js').includes('/transfer/cases/') && api('transfer.js').includes("'/api/transfer/cases/:caseId'"));
    assert.ok(read('thesis.js').includes('/thesis/cases/') && api('thesis.js').includes("'/api/thesis/cases/:caseId'"));
    assert.ok(read('integrity.js').includes('/integrity/office?limit=200${caseId ?'));
  });
}

async function transferThesisMediumFixChecks({ check, root }) {
  await thesisUnitChecks({ check, root });
  await smallRuleChecks({ check, root });
  await readRightChecks({ check, root });
  await thesisFlowChecks({ check, root });
  await deepLinkChecks({ check, root });
  await scaleChecks({ check, root });
  await pageChecks({ check, root });
}

module.exports = { transferThesisMediumFixChecks, thesisToRegistrar, from, draftBody };
