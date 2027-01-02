// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const DAY = 864e5;
const INTERNAL = /\b(?:rr|gc|pay|bk|exb|int|abs|ic|th|tr|fpl|fba|inv)_[A-Za-z0-9-]{6,}|\d{4}-\d\|[A-Z]+\d+\|/;
const prove = async () => {};
const ref = (prefix) => `${prefix}${crypto.randomUUID()}`;
const caseRef = () => `wf_${crypto.randomBytes(12).toString('base64url')}`;

function routesOf(module, ctx) {
  const list = [];
  module.register((method, url, handler) => list.push({ key: `${method} ${url}`, handler }), ctx);
  return async (key, user, { params = {}, body = {}, query = '' } = {}) => {
    const res = { statusCode: 200, setHeader() {} };
    const found = list.find((r) => r.key === key);
    try {
      return { status: 200, data: await found.handler({ req: { headers: {} }, res, user, params, body, query: new URLSearchParams(query) }) };
    } catch (err) {
      if (!err.status) throw err;
      return { status: err.status, error: err.code, fields: err.fields || null };
    }
  };
}

async function serverChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const { HttpError } = require('../../server/lib/http');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { defineType } = require('../../server/lib/workflow/types');
  const approvals = require('../../server/lib/approvals');
  const workflow = require('../../server/lib/workflow');
  const w = await gradeWorld(root);
  const { db, engine, ids, user, units } = w;
  const step = (id, who, extra = {}) => ({
    id, name: { en: id, th: id }, approvers: [{ kind: 'context', key: who }], mode: 'any', parallel: false, slaHours: 0, escalateTo: null, requireProof: false, ...extra,
  });
  const start = (type, payload, extra = {}) => engine.start({ type, subjectUserId: ids.student, createdBy: ids.student, unitId: units.dept.id, title: { en: 'x', th: 'x' }, payload, context: {}, ...extra });
  const shownTo = async (caseId, who) => {
    const v = await engine.view(caseId, await user(who), 'th');
    return { v, text: JSON.stringify(v.facts || v.details) };
  };
  const rowsOf = async (type, payload, records) => {
    const def = workflow.types.get(type);
    const c = { id: 'wf_check', type, status: 'pending', payload, context: {}, createdAt: '2026-12-20T03:00:00.000Z', history: [], steps: [] };
    const from = new Proxy({}, {
      get: (_, name) => async (arg) => {
        const got = records[name];
        return typeof got === 'function' ? got(arg) : got === undefined ? (String(name).startsWith('list') ? [] : null) : got;
      },
    });
    return JSON.stringify(def.facts ? await def.facts(c, { db: from, user: { id: 'approver' } }) : def.describe(c));
  };
  const has = (text, words, what) => {
    for (const x of words) assert.ok(text.includes(x), `${what} shows ${x}: ${text}`);
    assert.ok(!INTERNAL.test(text.replace(/"href":"[^"]*"/g, '')), `${what} shows no internal code: ${text}`);
  };

  try {
    await check('uiux1 b: the advisor who decides a course registration sees the courses, the action and why the head is asked, in words and without internal codes', async () => {
      const s = await w.section('GR101');
      await db.updateUser(ids.student, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      const caseId = caseRef();
      const id = ref('rr_');
      await db.saveRegRequest({ id, userId: ids.student, termId: '2567-1', status: 'pending', source: 'student', createdBy: ids.student, caseId, unitId: units.dept.id, exceptions: ['under_credit_minimum'],
        items: [{ itemId: 'ri_1', action: 'add', sectionId: s.id, courseCode: 'GR101', credits: 3, result: 'pending' }], digest: 'd' }, { expectedVersion: 0 });
      await start('registration.request', { requestId: id, termId: '2567-1', count: 1, digest: 'd' }, { id: caseId, context: { exceptions: ['under_credit_minimum'] } });
      const { v, text } = await shownTo(caseId, 'teacher2');
      assert.equal(v.can.decide, true, 'the advisor may decide');
      has(text, ['GR101 วิชา GR101', 'กลุ่ม 01', '3 หน่วยกิต', 'ภาค 1/2567', 'registration.action.add', 'registration.check.under_credit_minimum'], 'the case');
      assert.deepEqual((await engine.view(caseId, await user('admin'))).facts || [], [], 'someone who only manages approvals is not shown the content');
    });

    await check('uiux1 b: whoever approves a grade change sees who, from which grade to which and why; the teacher sees the grade and the reason of an appeal', async () => {
      const s = await w.section('GR102');
      const about = { sectionId: s.id, termId: s.termId, courseCode: 'GR102', courseName: { en: 'c', th: 'ค' }, credits: 3, points: 2, gpa: true, earn: true, register: true, source: 'sheet', status: 'current', version: 1, publishedAt: new Date().toISOString(), unitId: units.dept.id };
      await db.createGrades([{ ...about, userId: ids.student, letter: 'C' }, { ...about, userId: ids.student2, letter: 'B' }]);
      const grades = new Map((await db.listGrades({ sectionId: s.id })).map((g) => [g.userId, g]));
      const save = async (change, type, extra) => {
        await db.createGradeChange({ sectionId: s.id, status: 'pending', digest: 'd', createdAt: new Date().toISOString(), unitId: units.dept.id, ...change });
        await start(type, { changeId: change.id, count: change.items.length, digest: 'd' }, { id: change.caseId, ...extra });
      };
      const change = { id: `gc_${crypto.randomBytes(12).toString('base64url')}`, kind: 'change', caseId: caseRef(), createdBy: ids.teacher, reason: '', items: [{ gradeId: grades.get(ids.student2).id, userId: ids.student2, baseVersion: 1, from: 'B', to: 'A', reason: 'รวมคะแนนผิด' }] };
      await save(change, 'grades.change', { subjectUserId: ids.teacher, createdBy: ids.teacher });
      has((await shownTo(change.caseId, 'head')).text, ['Grade Student Two', 'B → A', 'รวมคะแนนผิด', 'GR102'], 'the change');
      const appeal = { id: `gc_${crypto.randomBytes(12).toString('base64url')}`, kind: 'appeal', caseId: caseRef(), createdBy: ids.student, reason: 'ขอให้ตรวจข้อ 4 อีกครั้ง', items: [{ gradeId: grades.get(ids.student).id, userId: ids.student }] };
      await save(appeal, 'grades.appeal', { context: { teachers: [ids.teacher] } });
      const seen = await shownTo(appeal.caseId, 'teacher');
      has(seen.text, ['ขอให้ตรวจข้อ 4 อีกครั้ง', '"C"', 'GR102'], 'the appeal');
      assert.equal(seen.v.href, '', 'no link that only leads back to this box');
      const list = async (who) => (await w.grades.listChanges(await user(who), new URLSearchParams('kind=appeal'))).items.map((x) => x.id);
      assert.deepEqual(await list('teacher'), [appeal.id], 'the appeal is in the list of the teacher of the section');
      assert.deepEqual(await list('teacher2'), [], 'not in the list of another teacher');
      assert.deepEqual(await list('student2'), [], 'nor of another student');
    });

    await check('uiux1 b: the money, room, exam, internship, thesis and transfer cases tell the approver what is asked, from the record itself', async () => {
      const waits = { id: 'x', caseId: 'wf_check' };
      const pay = { ...waits, id: 'pay_1a2b3c4d', studentId: 's', recordedBy: 's', amountSatang: 1250000, currency: 'THB', channel: 'slip', paidOn: '2026-12-26', slipFileId: 'f1' };
      const { TYPES: T } = require('../../server/lib/fees');
      has(await rowsOf(T.payment, { paymentId: 'pay_1a2b3c4d', number: 'IV-1', channel: 'slip', paidOn: '2026-12-26' }, { getFeePayment: pay }), ['1250000', 'fees.channel.slip', 'IV-1'], 'the payment');
      assert.match(await rowsOf(T.payment, { paymentId: 'pay_1a2b3c4d' }, { getFeePayment: pay }), /"href":"\/api\/fees\/office\/payments\/pay_1a2b3c4d\/slip"/, 'with the slip');
      has(await rowsOf(T.reversal, { kind: 'reverse_payment', targetId: 'pay_1a2b3c4d', number: 'IV-1', reason: 'bounced' }, { getFeePayment: { ...pay, channel: 'cash' } }),
        ['1250000', 'approvals.correction.reverse_payment', 'fees.correctionReason.bounced', 'fees.channel.cash'], 'the correction');
      has(await rowsOf(T.installment, { planId: 'fpl_1a2b3c4d', number: 'IV-1', parts: 2 }, { getFeePlan: { ...waits, parts: [{ n: 1, dueOn: '2027-01-31', amountSatang: 50000 }, { n: 2, dueOn: '2027-02-28', amountSatang: 60000 }] } }), ['110000', '2027-01-31', '60000'], 'the plan');
      has(await rowsOf('bookings.request', { bookingId: 'bk_1a2b3c4d', code: 'PROJ-01', when: '2026-12-29' }, {
        getBooking: { ...waits, resourceId: 'r', date: '2026-12-29', start: '09:00', end: '11:00', purpose: 'ประชุมโครงงาน', attendees: 12 }, getBookingResource: { code: 'PROJ-01', name: { en: 'Room', th: 'ห้องประชุมเล็ก' } },
      }), ['09:00–11:00', 'ประชุมโครงงาน', 'ห้องประชุมเล็ก', '12'], 'the booking');
      has(await rowsOf('exams.publish',{ batchId: 'exb_1a2b3c4d', termId: '2569-2', count: 1 }, {
        getExamBatch: { ...waits, termId: '2569-2', slotIds: ['s1'] }, getExamSlot: { sectionId: 'x', kind: 'final', date: '2027-03-01', start: '13:00', end: '16:00', rooms: [{ room: 'EN-301' }] },
        getSection: { courseCode: 'CS2102', section: '01' }, getCourse: { name: { en: 'Data', th: 'โครงสร้างข้อมูล' } }, listTerms: [{ id: '2569-2', name: { en: '2/2026', th: 'ภาค 2/2569' } }],
      }), ['CS2102 โครงสร้างข้อมูล', '13:00–16:00', 'EN-301', '2027-03-01', 'exams.kind.final'], 'the exam timetable');
      has(await rowsOf('internships.application', { internshipId: 'int_1a2b3c4d', termId: '2569-2', kind: 'internship', fromDate: '2027-06-04' }, {
        getInternship: { ...waits, companyId: 'c', role: 'ผู้ช่วยนักพัฒนา', kind: 'internship', termId: '2569-2', fromDate: '2027-06-04', toDate: '2027-08-04' }, getInternCompany: { name: { en: 'Acme', th: 'บริษัทเอซีเอ็มอี' }, address: { city: 'กรุงเทพ' } },
      }), ['บริษัทเอซีเอ็มอี', 'ผู้ช่วยนักพัฒนา', 'internships.kind.internship', '2027-08-04'], 'the internship');
      has(await rowsOf('thesis.topic', { thesisId: 'th_1a2b3c4d' }, { getThesis: { title: { en: 'On maps', th: 'ว่าด้วยแผนที่' }, kind: 'thesis', advisors: [] } }), ['ว่าด้วยแผนที่', 'thesis.kind.thesis'], 'the thesis');
      has(await rowsOf('transfer.request', { requestId: 'tr_1a2b3c4d', count: 1 }, {
        getTransferRequest: { ...waits, institution: { name: 'Old College', country: 'TH' }, items: [{ from: { code: 'M1', name: 'Calculus', credits: 3, letter: 'B' }, to: 'GE101', decision: 'pending' }] }, getCourse: { name: { en: 'Maths', th: 'คณิตศาสตร์' } },
      }), ['Old College', 'M1 Calculus', 'GE101 คณิตศาสตร์'], 'the transfer');
    });

    await check('uiux1 b: a scholarship case names the scholarship in both languages, never the English title of the case', async () => {
      const payload = { applicationId: 'sa_1a2b3c4d', callId: 'sc_1a2b3c4d', version: 1, submittedOn: '2026-12-26' };
      const text = await rowsOf('scholarships.application', payload, { getScholarshipCall: { code: 'SCH-MERIT', name: { en: 'Merit scholarship', th: 'ทุนเรียนดี' }, amountSatang: 1900000 } });
      has(text, ['ทุนเรียนดี', 'Merit scholarship', '2026-12-26'], 'the scholarship');
      assert.ok(!/Scholarship application|1900000/.test(text), text);
    });

    await check('uiux1 b: the advisor who decides a leave of absence sees the kind, the days and the reason in the box itself', async () => {
      const caseId = caseRef();
      const r = await db.saveAbsenceRequest({ userId: ids.student, kind: 'term_leave', termId: '2567-2', from: '2024-11-10', to: '2025-03-20', sectionIds: [], reasonCode: 'family', sealed: null, shareNote: false, evidenceIds: ['file1'], status: 'pending', caseIds: [{ sectionId: null, caseId, status: 'pending' }] }, { expectedVersion: 0 });
      await start('absences.termleave', { absenceId: r.id, count: 1, digest: 'd' }, { id: caseId });
      const { v, text } = await shownTo(caseId, 'teacher2');
      has(text, ['absences.kind.term_leave', '2024-11-10', 'absences.reason.family', 'ภาค 2/2567'], 'the leave');
      assert.ok(!text.includes('file1'), 'the evidence is for those who may open it');
      assert.equal(v.href, '', 'no link to a page that shows this person nothing');
    });

    const signedInCtx = (extra = {}) => ({
      ...w.ctx, settings: { ...w.settings, privateDir: w.settings.privateDir }, auth: { sessionOf: () => null, current: () => null }, jobs: { has: () => true, every() {} }, noticeSources: [], ...extra,
    });
    const bound = async (fn) => {
      let before = null;
      try {
        before = workflow.engine();
      } catch {
        before = null;
      }
      try {
        return await fn();
      } finally {
        if (before) workflow.bind(before);
      }
    };

    await check('uiux1 b: the link to the page of a record is left out when this person may not open that page', async () => bound(async () => {
      const def = { name: { en: 'Linked', th: 'ลิงก์' }, defaultSteps: [step('s1', 'x')], href: () => '/registration-office?case=1' };
      const type = `ub${crypto.randomBytes(3).toString('hex')}.link`;
      workflow.registerType(type, def);
      try {
        const asked = [];
        const call = routesOf(require('../../server/api/workflow'), signedInCtx({ mayOpen: (u, href) => { asked.push(href); return u.id === ids.registrar; } }));
        const c = await workflow.start({ type, subjectUserId: ids.student, createdBy: ids.student, title: { en: 'x', th: 'x' }, payload: {}, context: { x: [ids.teacher, ids.registrar] } });
        const hrefFor = async (who) => (await call('GET /api/workflow/cases/:id', await user(who), { params: { id: c.id } })).data.case.href;
        assert.equal(await hrefFor('registrar'), '/registration-office?case=1');
        assert.equal(await hrefFor('teacher'), '', 'the teacher would only be sent home');
        assert.ok(asked.length >= 2);
        const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
        assert.match(index, /apiCtx\.mayOpen = /, 'the site gives the rule of its own pages');
      } finally {
        workflow.types.delete(type);
      }
    }));

    await check('uiux1 b: approvals are handed over only to someone who can act: a colleague without the same duty is refused at once with the reason, one with it goes on to the password', async () => bound(async () => {
      const call = routesOf(require('../../server/api/workflow'), signedInCtx());
      const give = async (from, to) => {
        const out = await call('POST /api/me/delegations', await user(from), { body: { to: (await user(to)).studentId, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + DAY).toISOString() } });
        return out.fields ? out.fields.to : out.error;
      };
      assert.equal(await give('registrar', 'teacher'), 'no_shared_duty');
      assert.equal(await give('teacher', 'teacher2'), 'no_shared_duty', 'an advisor or a teacher of a section is a named person');
      assert.equal(await give('registrar', 'registrarOut'), 'no_shared_duty', 'the same job over other units');
      assert.equal(await give('registrar', 'registrar2'), 'proof_needed', 'still asks who it is');
      assert.equal(await give('registrar', 'registrar'), 'self');
      assert.equal(await give('registrar', 'student'), 'not_allowed');
      const offered = async (who) => (await call('GET /api/me/delegations', await user(who))).data.canDelegate;
      assert.deepEqual([await offered('registrar'), await offered('teacher')], [true, false], 'the form is there only for someone with something to hand over');
      assert.equal((await db.listDelegations({ fromUserId: ids.registrar })).length, 0, 'nothing was saved');
    }));

    await check('uiux1 b: a colleague who is handed approvals gets a notice with the dates; the person who gave them does not', async () => {
      const d = await engine.delegate(await user('registrar'), { toUserId: ids.registrar2, endsAt: new Date(Date.now() + 2 * DAY).toISOString() });
      const notices = async (who) => (await engine.notificationsFor(await user(who), Date.now() - DAY)).filter((n) => n.kind === 'case_delegated');
      const got = await notices('registrar2');
      await engine.revoke(await user('registrar'), d.id);
      assert.equal(got.length, 1);
      assert.match(got[0].title.th, /^Grade Registrar มอบให้ท่านพิจารณาเรื่องแทน \d+ .+ – \d+ /);
      assert.equal(got[0].href, '/inbox');
      assert.deepEqual([await notices('registrar'), await notices('registrar2')], [[], []], 'gone when it ended');
    });

    const types = new Map();
    const own = createEngine({ db, access: w.access, settings: w.settings, types, features: () => w.features });
    const open = (type, context, extra = {}) => own.start({ type, subjectUserId: ids.student, createdBy: ids.student, title: { en: 'Leave', th: 'ลาพัก' }, payload: { v: 1 }, context, ...extra });
    const approve = async (c, who) => own.decide(c.id, await user(who), { action: 'approve', version: c.version, note: '' }, { prove });

    await check('uiux1 b: someone who approves a moment after a colleague is told the case is closed, not that the record changed, and it is approved once', async () => {
      let hold = null;
      defineType(types, 'ub.race', {
        name: { en: 'Race', th: 'พร้อมกัน' }, defaultSteps: [step('s1', 'x')],
        guard: async (c, { user: by }) => {
          if (by.id !== ids.teacher2) return;
          if (hold) await hold();
          throw new HttpError(409, 'grade_sheet_changed');
        },
      });
      const c = await open('ub.race', { x: [ids.teacher, ids.teacher2] });
      await assert.rejects(approve(c, 'teacher2'), (e) => e.code === 'grade_sheet_changed', 'a real change is still said');
      assert.equal((await db.getCase(c.id)).status, 'pending');
      hold = async () => { hold = null; await approve(c, 'teacher'); };
      await assert.rejects(approve(c, 'teacher2'), (e) => e.status === 409 && e.code === 'case_closed');
      const after = await db.getCase(c.id);
      assert.equal(after.status, 'approved');
      assert.deepEqual(after.steps[0].decisions.map((d) => d.by), [ids.teacher], 'one approval');
      const more = await open('ub.race', { x: [ids.teacher, ids.teacher2] });
      const both = await Promise.allSettled(Array.from({ length: 6 }, () => approve(more, 'teacher')));
      assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1, 'pressed again and again: approved once');
      assert.equal((await db.getCase(more.id)).steps[0].decisions.length, 1);
    });

    await check('uiux1 b: the owner of a case with three steps is told which step passed and how many there are, and only at the end that it is approved', async () => {
      defineType(types, 'ub.three', { name: { en: 'Three', th: 'สาม' }, defaultSteps: [step('advisor', 'a', { name: { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' } }), step('head', 'b', { name: { en: 'Head', th: 'หัวหน้าสาขา' } }), step('dean', 'c', { name: { en: 'Dean', th: 'คณบดี' } })] });
      let c = await open('ub.three', { a: [ids.teacher], b: [ids.head], c: [ids.dean] });
      const told = async () => (await own.notificationsFor(await user('student'), Date.now() - DAY)).filter((n) => n.caseId === c.id).map((n) => [n.kind, n.decision || n.title.th]);
      c = await approve(c, 'teacher');
      assert.deepEqual(await told(), [['case_step', 'ลาพัก: ผ่านขั้นอาจารย์ที่ปรึกษาแล้ว (1 จาก 3) ยังอยู่ระหว่างพิจารณา']]);
      c = await approve(await approve(c, 'head'), 'dean');
      const all = await told();
      assert.equal(all.length, 3);
      assert.deepEqual(all.filter(([kind]) => kind === 'case_decided'), [['case_decided', 'approvedAll']]);
    });

    await check('uiux1 b: an internship that waits for its approver is in the notices of the approver, though the other quiet cases stay quiet', async () => {
      const real = workflow.types.get('internships.application');
      const plain = { defaultSteps: [step('s1', 'x')], quiet: real.quiet, noMail: real.noMail, name: real.name };
      defineType(types, 'ub.intern', { ...plain, tells: real.tells });
      defineType(types, 'ub.quiet', plain);
      const c = await open('ub.intern', { x: [ids.teacher] });
      const q = await open('ub.quiet', { x: [ids.teacher] });
      const got = (await own.notificationsFor(await user('teacher'), Date.now() - DAY)).filter((n) => n.kind === 'case_task').map((n) => n.caseId);
      assert.deepEqual([got.includes(c.id), got.includes(q.id)], [true, false]);
    });

    await check('uiux1 b: a document request shows the day it was sent and its own reference in the approvals inbox, and warns when nothing has been issued', async () => {
      const flow = approvals.attach(w.ctx).requests;
      const r = await db.createRequest({ userId: ids.student, itemId: 'transcript-th' });
      await new Promise((done) => setTimeout(done, 5));
      const c = await flow.sync(r.id);
      const staff = await db.createUser({ studentId: 'ub-staff', email: 'ub-staff@example.org', name: 'Staff', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.fac.id, roles: [{ roleId: 'staff', scopeUnitId: units.fac.id }] });
      await w.access.reload(db);
      const row = (await engine.inbox(await user(staff.id))).items.find((x) => x.id === (c ? c.id : ''));
      const v = await engine.view(flow.caseIdOf(r.id), await user(ids.student));
      assert.deepEqual([v.filedAs, v.filedAt], [r.reference, r.createdAt]);
      if (row) assert.deepEqual([row.filedAs, row.filedAt], [r.reference, r.createdAt]);
      const warnedIn = (facts) => (facts || []).filter((f) => f.warn).flatMap((f) => (f.values || []).map((x) => x.word));
      assert.ok(Array.isArray(v.facts), 'the student may open the details');
      assert.deepEqual(warnedIn(v.facts), [], 'a warning meant for the staff is not shown to the student');
      const { documentRequest } = require('../../server/lib/approvals/facts');
      const about = { payload: { requestId: r.id } };
      const plain = await db.getRequestById(r.id);
      const file = (name, kind) => ({ id: `f-${name}`, name, kind });
      const as = (id, files, signers = []) => documentRequest(about, {
        user: { id }, db: { getRequestById: async () => ({ ...plain, signers }), getItem: (x) => db.getItem(x), listFiles: async () => files },
      });
      const signer = [{ userId: 'the-teacher', name: 'T', status: 'waiting' }];
      const names = (facts) => facts.flatMap((f) => (f.values || []).filter(Boolean).map((x) => x.text));
      assert.deepEqual(warnedIn(await as(staff.id, [])), ['approvals.notIssued'], 'the staff member who decides is warned');
      assert.deepEqual(warnedIn(await as('the-teacher', [], signer)), [], 'nor to a teacher who is only asked to sign');
      assert.ok(names(await as(staff.id, [file('done.pdf', 'issued')])).includes('done.pdf'));
      assert.ok(names(await as(ids.student, [file('done.pdf', 'issued')])).includes('done.pdf'));
      const forSigner = names(await as('the-teacher', [file('done.pdf', 'issued'), file('mine.pdf', 'student')], signer));
      assert.deepEqual([forSigner.includes('done.pdf'), forSigner.includes('mine.pdf')], [false, true], 'a signer is not offered an issued file the server would refuse');
    });

    await check('uiux1 b: an approval that takes a new request is one line for the student, and the hold of someone who came second is not in the history', async () => {
      const { publicRequest } = require('../../server/api/requests');
      const flow = approvals.attach(w.ctx).requests;
      const r = await db.createRequest({ userId: ids.student2, itemId: 'transcript-th' });
      const seen = publicRequest(await db.getRequestById(r.id)).version;
      const locked = await flow.lockForApproval(await db.getRequestById(r.id), await user('teacher'), seen);
      assert.equal(locked.status, 'processing', 'closed to changes before the approval');
      const lines = async (options) => publicRequest(await db.getRequestById(r.id), [], options).history.map((e) => e.status);
      assert.deepEqual(await lines(), ['submitted', 'processing'], 'while it is held it says so');
      await db.updateRequest(r.id, { status: 'approved', from: 'processing', signers: [], entry: { status: 'approved', at: new Date().toISOString(), by: ids.head, byName: 'Head' } });
      assert.deepEqual(await lines(), ['submitted', 'approved']);
      assert.deepEqual(await lines({ staff: true }), ['submitted', 'approved'], 'the staff list does not show it either when someone else approved');
      assert.equal((await db.getRequestById(r.id)).history.length, 3, 'the record itself keeps it');
    });

    await check('uiux1 b: the list of forms says which one is already on its way and which has a page of its own in the system', async () => {
      const call = routesOf(require('../../server/api/documents'), { ...w.ctx, config: { root } });
      const mine = async () => new Map((await call('GET /api/items', await user('student3'))).data.items.map((i) => [i.id, i]));
      const before = await mine();
      assert.deepEqual([before.get('leave-of-absence').page, before.get('general-petition').page, before.get('general-petition').open], ['/absences', undefined, undefined]);
      const r = await db.createRequest({ userId: ids.student3, itemId: 'general-petition' });
      assert.equal((await mine()).get('general-petition').open, r.id);
      w.off.add('absences');
      const off = await mine();
      w.off.delete('absences');
      assert.equal(off.get('leave-of-absence').page, undefined, 'a system that is off has no page');
      assert.equal(new Map((await call('GET /api/items', await user('head'))).data.items.map((i) => [i.id, i])).get('leave-of-absence').page, undefined, 'only students');
    });

    await check('uiux1 b: a student who is asked for a statement finds it in the notices until it is sent', async () => {
      const k = { id: `ic_${crypto.randomBytes(12).toString('base64url')}`, studentId: ids.student, reportedBy: ids.teacher, reportedAt: new Date().toISOString(), kind: 'plagiarism', status: 'awaiting_statement', statement: '', statementFiles: [], evidence: [], outcome: null, sealed: '', statementDue: new Date(Date.now() + 7 * DAY).toISOString(), caseId: null };
      const saved = await db.saveIntegrityCase(k, { expectedVersion: 0 });
      const ctx = signedInCtx();
      routesOf(require('../../server/api/integrity'), ctx);
      const got = async (who) => (await Promise.all(ctx.noticeSources.map(async (fn) => fn(await user(who), Date.now() - DAY)))).flat().map((n) => [n.href, n.title.th]);
      assert.deepEqual(await got('student'), [['/integrity', `มีเรื่องที่ขอให้ท่านชี้แจงภายใน ${k.statementDue.slice(0, 10)}`]]);
      assert.deepEqual([await got('student2'), await got('teacher')], [[], []]);
      await db.saveIntegrityCase({ ...saved, statement: 'sent', status: 'investigating' }, { expectedVersion: saved.version });
      assert.deepEqual(await got('student'), []);
    });

    await check('uiux1 b: a grade sheet names the people who signed it instead of their account codes', async () => {
      const s = await w.section('GR104');
      const t = await user('teacher');
      const first = await w.grades.view(t, s.id);
      await w.grades.saveEntries(t, s.id, { sheetVersion: first.sheet.version, items: first.entries.map((e) => ({ userId: e.userId, version: e.version, letter: 'A' })) });
      const v = await w.grades.view(t, s.id);
      await w.grades.submit(t, s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
      assert.deepEqual((await w.grades.view(await user('head'), s.id)).sheet.signatures.map((x) => [x.step, x.byName]), [['submit', 'Grade Teacher']]);
    });
  } finally {
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-b-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(__dirname, 'uiux1-a1-dom.mjs'), path.join(dir, 'dom.mjs'));
  fs.cpSync(path.join(root, 'views'), path.join(dir, 'views'), { recursive: true });
  for (const lang of ['th', 'en']) fs.copyFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), path.join(dir, `${lang}.json`));
  return dir;
}

const PAGE = `import './dom.mjs';
import { readFileSync } from 'node:fs';
const js = (p) => import(new URL('./js/' + p, import.meta.url).href);
replies.push({ url: /^\\/i18n\\//, data: () => JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8')) });
document.documentElement.dataset.langs = 'th en';
await (await js('core/i18n.js')).initI18n('th', ['th', 'en']);
const { h } = await js('core/dom.js');
const features = Object.fromEntries(['requests', 'signatures', 'workflow', 'announcements', 'documents', 'integrity', 'absences', 'activities', 'grades'].map((k) => [k, true]));
replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const shown = (el) => Boolean(el) && el.isConnected && !el.closest('[hidden]');
const sent = (method, url) => calls.filter((c) => c.method === method && c.url === url);
const openPage = async (view, url, me = {}) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0, ...me } });
  await js('pages/' + view + '.js');
  await until(() => ready);
  await tick(30);
};
const all = (s, where = document) => where.querySelectorAll(s);
const named = (text, where = document) => all('button', where).filter((b) => shown(b) && b.textContent.trim() === text);
const dialogs = () => all('dialog').filter((d) => d.open);
const top = () => dialogs().pop();
const click = async (text, where = document) => { const b = named(text, where)[0]; if (!b) throw new Error('no button ' + text + ' in ' + where.textContent.slice(0, 300)); b.focus(); press(b); await tick(30); };
const answer = async (text) => { const box = top(); const b = box && named(text, box)[0]; if (!b) throw new Error('no answer ' + text + ' in ' + (box ? box.textContent : 'no box')); press(b); box.close(); await tick(40); };
const toasts = () => all('.toast__text').map((x) => x.textContent);
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${PAGE}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${(r.stderr || r.stdout).slice(0, 900)}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const INBOX = `
const TYPE = { a: { en: 'Payment', th: 'การชำระ' }, b: { en: 'Room', th: 'จองห้อง' } };
const made = (id, type, title) => ({ id, reference: 'WF-' + id, type, typeName: TYPE[type], title: { en: title, th: title }, status: 'pending', version: 'v', createdAt: '2026-12-26T03:00:00.000Z', subject: { name: 'นภา' }, step: { name: TYPE[type] } });
let cases = [made('1', 'a', 'การชำระ IV-1'), made('2', 'b', 'การจอง P 2026-12-29 – 2026-12-29'), made('3', 'b', 'การจอง Q')];
const mine = () => ({ waiting: cases.length, mineTotal: 0, demo: null });
replies.push({ url: '/api/workflow/summary', data: mine }, { url: /^\\/api\\/workflow\\/inbox/, data: (c) => {
  const type = new URL(c.url, 'http://x').searchParams.get('type');
  const list = cases.filter((x) => !type || x.type === type);
  return { items: list, total: list.length, types: ['a', 'b'].map((k) => ({ type: k, name: TYPE[k], count: cases.filter((x) => x.type === k).length })).filter((x) => x.count) };
} });
const can = { decide: true, actions: ['approve', 'return', 'reject'] };
let facts = null;
let details = [];
let decided = { status: 200, data: { case: {} } };
for (const x of cases) {
  replies.push({ url: '/api/workflow/cases/' + x.id + '?lang=th', data: () => ({ case: { ...x, can, facts, details, steps: [], history: [] } }) });
  replies.push({ method: 'POST', url: '/api/workflow/cases/' + x.id + '/decide', get status() { return decided.status; }, data: () => { cases = cases.filter((y) => y.id !== x.id); return decided.data; } });
}
const rowsShown = () => all('#inbox-list .job__title').map((x) => x.textContent);
const openRow = async (i) => { const b = all('#inbox-list button')[i]; b.focus(); press(b); await until(() => dialogs().length); await tick(20); };
const decisions = (id) => sent('POST', '/api/workflow/cases/' + id + '/decide').map((c) => c.body.action);
await openPage('inbox', '/inbox', { permissions: ['fees.confirm'] });
`;

async function pageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 b: the approvals box shows money, words, days and the slip as a person reads them, and never an internal code', async () => {
      const out = run(dir, `${INBOX}
        facts = [
          { label: { en: 'Amount', th: 'จำนวนเงิน' }, values: [{ satang: 1250000, currency: 'THB' }] },
          { label: { en: 'Channel', th: 'ช่องทาง' }, values: [{ word: 'fees.channel.slip' }] },
          { label: { en: 'Days', th: 'วันที่' }, values: [{ date: '2026-12-29', to: '2026-12-31' }] },
          { label: { en: 'Slip', th: 'หลักฐาน' }, values: [{ href: '/api/fees/office/payments/p1/slip', text: { en: 'Open', th: 'เปิดดูสลิป' } }] },
          { label: { en: 'Courses', th: 'รายวิชา' }, values: [{ word: 'registration.action.add', text: 'CS1' }, { word: 'registration.action.drop', text: 'CS2' }] }];
        await openRow(0);
        const rows = () => all('.case-facts__row', top()).map((r) => r.children.map((x) => x.textContent));
        const pick = (label) => (rows().find((r) => r[0] === label) || [])[1];
        const seen = [pick('จำนวนเงิน'), pick('ช่องทาง'), pick('วันที่'), all('a[target="_blank"]', top()).map((a) => a.getAttribute('href')), all('li', top()).map((x) => x.textContent).slice(0, 2)];
        top().close();
        facts = null;
        details = [{ label: { en: 'Payment', th: 'รหัส' }, value: 'pay_44c01f2e-af45-4bcd' }, { label: { en: 'Section', th: 'กลุ่ม' }, value: '2569-2|CS2101|01' }, { label: { en: 'On', th: 'เมื่อ' }, value: '2026-12-26' }];
        await openRow(0);
        return [...seen, pick('รหัส') || '', pick('กลุ่ม') || '', pick('เมื่อ') || '', rowsShown()[1]];`);
      assert.match(out[0], /12,500\.00/);
      assert.deepEqual(out.slice(1), ['หลักฐานจากนักศึกษา', '29 ธ.ค. 2569 – 31 ธ.ค. 2569', ['/api/fees/office/payments/p1/slip'], ['เพิ่ม · CS1', 'ลด · CS2'], '', '', '26 ธ.ค. 2569', 'การจอง P 29\u00a0ธ.ค.\u00a02569']);
    });

    await check('uiux1 b: "not approved" in the approvals box asks first, and sends nothing when the answer is no', async () => {
      const out = run(dir, `${INBOX}
        await openRow(0);
        all('textarea', top())[0].value = 'ไม่ครบ';
        await click('ไม่อนุมัติ', top());
        const asked = [dialogs().length, decisions('1').length];
        if (dialogs().length > 1) await answer('ยกเลิก');
        const afterNo = decisions('1').length;
        if (afterNo) return { asked, afterNo };
        await click('ไม่อนุมัติ', top());
        await answer('ไม่อนุมัติ');
        return { asked, afterNo, sent: decisions('1'), open: dialogs().length, left: rowsShown().length };`);
      assert.deepEqual(out, { asked: [2, 0], afterNo: 0, sent: ['reject'], open: 0, left: 2 });
    });

    await check('uiux1 b: someone who decides second is told a colleague already did, the box closes and the list is read again', async () => {
      for (const [status, error] of [[409, 'case_closed'], [404, 'not_found'], [403, 'not_your_step']]) {
        const out = run(dir, `${INBOX}
          decided = { status: ${status}, data: { error: '${error}' } };
          await openRow(0);
          await click('อนุมัติ', top());
          await answer('อนุมัติ');
          return { said: toasts(), open: dialogs().length, left: rowsShown().length };`);
        assert.deepEqual(out, { said: ['มีผู้อื่นพิจารณาเรื่องนี้แล้ว หรือเรื่องนี้ไม่ได้รอท่านแล้ว ท่านไม่ต้องทำอะไรเพิ่ม'], open: 0, left: 2 }, error);
      }
    });

    await check('uiux1 b: after the last case of a chosen kind the box shows the other kinds again, and the menu number follows', async () => {
      const out = run(dir, `${INBOX}
        document.getElementById('app-nav').append(h('span', { class: 'badge app-nav__count' }, '3'));
        await click('การชำระ (1)');
        const before = rowsShown();
        await openRow(0);
        await click('อนุมัติ', top());
        await answer('อนุมัติ');
        const badge = all('.app-nav__count').pop();
        return { before, after: rowsShown().length, chosen: all('#inbox-types [aria-pressed="true"]').map((x) => x.textContent), badge: badge ? badge.textContent : '' };`);
      assert.deepEqual(out, { before: ['การชำระ IV-1'], after: 2, chosen: ['ทั้งหมด (2)'], badge: '2' });
    });

    await check('uiux1 b: with the keyboard, ticking a case or choosing a kind keeps the place, and after a decision the next case has the focus', async () => {
      const out = run(dir, `${INBOX}
        const box = all('#inbox-list input[type="checkbox"]')[1];
        box.focus();
        box.checked = true;
        box.dispatchEvent(new Event('change', { bubbles: true }));
        const tick1 = all('#inbox-list input[type="checkbox"]').indexOf(document.activeElement);
        await click('จองห้อง (2)');
        const chip = document.activeElement.textContent;
        await click('ทั้งหมด (3)');
        await openRow(0);
        await click('อนุมัติ', top());
        await answer('อนุมัติ');
        return { tick1, chip, next: all('#inbox-list button').indexOf(document.activeElement) };`);
      assert.deepEqual(out, { tick1: 1, chip: 'จองห้อง (2)', next: 0 });
    });

    const STAFF = `
      const request = { id: 'r1', reference: 'SCX-1', status: 'submitted', version: 'v1', item: { id: 'i', kind: 'issued', title: { en: 'T', th: 'ใบแสดงผล' } }, student: { name: 'กานต์', studentId: '66', faculty: '' }, files: [], signers: [], history: [], createdAt: '2026-12-22T03:00:00.000Z', updatedAt: '2026-12-22T03:00:00.000Z', own: false };
      replies.push({ url: '/api/staff/summary', data: { counts: { submitted: 1 } } }, { url: /^\\/api\\/staff\\/requests\\?/, data: () => ({ requests: [request], hasMore: false, nextOffset: 30 }) });
      const post = { method: 'POST', url: '/api/staff/requests/r1/status', status: 403, data: (c) => (c.body.password ? { request } : { error: 'proof_needed', detail: 'password' }) };
      Object.defineProperty(post, 'status', { get: () => (calls[calls.length - 1].body.password ? 200 : 403) });
      replies.push(post);
      const bodies = () => sent('POST', '/api/staff/requests/r1/status').map((c) => c.body);
      const view = async () => { await openPage('staff', '/staff?open=r1', { permissions: ['staff.requests'] }); await until(() => all('.job').length); };
    `;
    await check('uiux1 b: staff are warned before approving a document request with no document, and an approval step that asks for the password gets it', async () => {
      const out = run(dir, `${STAFF}
        await view();
        await click('อนุมัติ');
        const warning = top() ? top().textContent : '';
        await answer(named('อนุมัติโดยไม่มีเอกสาร', top()).length ? 'อนุมัติโดยไม่มีเอกสาร' : 'อนุมัติ');
        const box = all('dialog input[type="password"]').pop();
        if (!box) return { warned: warning.includes('ไม่มีไฟล์ให้ดาวน์โหลด'), password: false, said: toasts() };
        box.value = 'secret';
        submit(box.closest('form'));
        await tick(60);
        return { warned: warning.includes('ไม่มีไฟล์ให้ดาวน์โหลด'), password: true, sent: bodies().map((b) => [b.status, b.password || '']), said: toasts() };`);
      assert.deepEqual(out, { warned: true, password: true, sent: [['approved', ''], ['approved', 'secret']], said: ['อนุมัติแล้ว'] });
      const ready = run(dir, `${STAFF}
        request.files = [{ id: 'f', kind: 'issued', name: 'a.pdf', size: 1 }];
        await view();
        await click('อนุมัติ');
        return top().textContent.includes('ไม่มีไฟล์ให้ดาวน์โหลด');`);
      assert.equal(ready, false, 'no warning when the document is there');
    });

    await check('uiux1 b: on the staff desk taking a new request stands out before approving it, sending back does not look like refusing, and the reason has its own name', async () => {
      const out = run(dir, `${STAFF}
        await view();
        const looks = (text) => ((named(text)[0] || { className: '' }).className.match(/btn--(?!sm)[\\w-]+/) || [''])[0];
        const fresh = { take: looks('รับเป็นผู้รับผิดชอบ'), approve: looks('อนุมัติ'), back: looks('ส่งกลับแก้ไข'), refuse: looks('ไม่อนุมัติ') };
        const reason = all('.job__decide textarea')[0];
        const label = reason ? reason.labels.map((x) => x.textContent) : [];
        request.assignee = { id: 'u1', name: 'x' };
        await click('ตรวจสอบ').catch(() => {});
        press(all('#req-filters button')[0]);
        await tick(60);
        return { fresh, label, taken: looks('อนุมัติ') };`);
      assert.deepEqual(out, { fresh: { take: 'btn--primary', approve: 'btn--outline', back: 'btn--soft', refuse: 'btn--danger-soft' }, label: ['เหตุผล (จำเป็นเมื่อส่งกลับแก้ไขหรือไม่อนุมัติ)'], taken: 'btn--primary' });
    });

    await check('uiux1 b: a teacher whose signature step asks for the password gets a box for it and signs', async () => {
      const out = run(dir, `
        const r = { id: 'r1', reference: 'SCX-1', status: 'submitted', version: 'v1', item: { title: { en: 'T', th: 'คำร้อง' } }, student: { name: 'กานต์', studentId: '66' }, files: [], signers: [], form: null, createdAt: '2026-12-22T03:00:00.000Z', mine: { status: 'waiting', userId: 'u1' } };
        replies.push({ url: /^\\/api\\/teacher\\/requests/, data: { requests: [r], counts: { waiting: 1, done: 0 } } });
        const post = { method: 'POST', url: '/api/teacher/requests/r1/sign', data: (c) => (c.body.password ? { request: r } : { error: 'proof_needed', detail: 'password' }) };
        Object.defineProperty(post, 'status', { get: () => (calls[calls.length - 1].body.password ? 200 : 403) });
        replies.push(post);
        await openPage('sign', '/sign', { user: { id: 'u1', name: 'อ.ก', role: 'teacher' }, permissions: ['sign.requests'] });
        await until(() => all('.job').length);
        press(all('.job button')[0]);
        await click('เห็นชอบและลงนาม');
        await answer('เห็นชอบและลงนาม');
        const box = all('dialog input[type="password"]').pop();
        if (!box) return { password: false, said: toasts() };
        box.value = 'secret';
        submit(box.closest('form'));
        await tick(60);
        return { password: true, sent: sent('POST', '/api/teacher/requests/r1/sign').map((c) => [c.body.decision, c.body.password || '']) };`);
      assert.deepEqual(out, { password: true, sent: [['signed', ''], ['signed', 'secret']] });
    });

    await check('uiux1 b: ending a hand-over names each answer, and a refused colleague is refused with the reason', async () => {
      const out = run(dir, `
        const { setUpDelegations } = await js('pages/profile-delegations.js');
        const panel = h('section', {});
        document.body.append(panel);
        replies.push({ url: '/api/me/delegations', data: { canDelegate: true, received: [], given: [{ id: 'd1', to: { name: 'สมหญิง' }, startsAt: '2026-12-26T00:00:00.000Z', endsAt: '2026-12-30T00:00:00.000Z', active: true }] } });
        let code = '';
        replies.push({ method: 'POST', url: '/api/me/delegations', status: 400, data: () => ({ error: 'invalid_fields', fields: { to: code } }) });
        await setUpDelegations(panel);
        press(all('.delegation button')[0]);
        await tick(20);
        const answers = all('.sheet__actions button', top()).map((b) => b.textContent);
        top().close();
        const words = {};
        for (code of ['self', 'not_allowed', 'no_shared_duty']) {
          document.getElementById('dg-to').value = 'someone';
          submit(all('form', panel)[0]);
          await tick(30);
          words[code] = document.getElementById('dg-to-error').textContent;
        }
        return { answers, words, focus: document.activeElement.id };`);
      assert.deepEqual(out.answers, ['มอบต่อไป', 'สิ้นสุดการมอบ']);
      assert.equal(new Set(Object.values(out.words)).size, 3, JSON.stringify(out.words));
      assert.match(out.words.no_shared_duty, /ไม่มีหน้าที่พิจารณาเรื่องชนิดเดียวกับท่าน/);
      assert.match(out.words.not_allowed, /ไม่พบบัญชีนี้/);
      assert.equal(out.focus, 'dg-to');
    });

    await check('uiux1 b: a request a teacher did not agree to says what to do next, until someone else is asked', async () => {
      const out = run(dir, `
        const signer = (userId, status) => ({ id: userId, userId, name: 'อ.' + userId, status, addedByRole: 'student' });
        const make = (id, signers) => ({ id, reference: id, status: 'submitted', item: { title: { en: 'T', th: 'คำร้อง' } }, files: [], signers, history: [], createdAt: '2026-12-22T03:00:00.000Z', updatedAt: '2026-12-22T03:00:00.000Z' });
        replies.push({ url: /^\\/api\\/requests/, data: { requests: [make('a', [signer('ก', 'declined')]), make('b', [signer('ก', 'declined'), signer('ข', 'waiting')]), make('c', [signer('ก', 'signed')])] } });
        await openPage('status', '/status', { canAskTeacher: true });
        await until(() => all('.status-card').length);
        return all('.status-card').map((c) => all('[role="note"].status-card__note', c).map((x) => x.textContent));`);
      assert.deepEqual(out, [['อ.ก ไม่เห็นชอบ คำร้องนี้ยังไปต่อไม่ได้ กรุณาขอให้อาจารย์ลงนามใหม่ หรือยกเลิกคำร้อง'], [], []]);
    });

    await check('uiux1 b: a form that is already on its way, or has a page of its own, leads there instead of asking for everything again', async () => {
      const out = run(dir, `
        const item = (id, more) => ({ id, kind: 'form', categoryId: 'c', title: { en: id, th: id }, uses: 0, hasFile: true, fields: null, signing: null, ...more });
        replies.push({ url: '/api/categories', data: { categories: [] } }, { url: /^\\/api\\/items/, data: { items: [item('free', {}), item('open', { open: 'r 9' }), item('system', { page: '/absences' })] } });
        await openPage('request', '/request');
        await until(() => all('.doc-card').length);
        return all('.doc-card').map((c) => [all('.doc-card__actions button', c).length, all('.doc-card__actions a', c).map((a) => a.getAttribute('href')).filter((x) => !x.includes('download'))]);`);
      assert.deepEqual(out, [[1, []], [0, ['/status?open=r%209']], [0, ['/absences']]]);
    });

    await check('uiux1 b: the home page of a student who is asked for a statement says so with the day', async () => {
      const out = run(dir, `
        const mine = { items: [{ id: 'x', canState: true, statementDue: '2026-12-30T10:00:00.000Z' }] };
        replies.push({ url: '/api/home', data: { user: { name: 'ก ข', role: 'student' }, counts: { pending: 0, approved: 0, attention: 0 }, announcements: [] } }, { url: '/api/integrity/me', data: () => mine });
        await openPage('home', '/home', { integrity: { own: true } });
        await tick(40);
        return all('a[href="/integrity"]').filter((a) => a.closest('.app-main')).map((a) => a.textContent);`);
      assert.deepEqual(out, ['มีเรื่องที่ขอให้ท่านชี้แจงภายใน 30 ธ.ค. 2569']);
    });

    await check('uiux1 b: after deciding a grade sheet the page says it was decided, not that this person had no right to see it', async () => {
      const out = run(dir, `
        const { showCase } = await js('pages/grade-office-case.js');
        const box = h('div', {});
        document.body.append(box);
        const c = { id: 'wf_1', type: 'grades.sheet', typeName: { en: 'Sheet', th: 'ใบเกรด' }, title: { en: 'x', th: 'x' }, reference: 'WF-1', status: 'approved', details: [{ key: 'sectionId', label: { en: 'Section', th: 'กลุ่มเรียน' }, value: '2569-2|CS2102|01' }], facts: [{ label: { en: 'Course', th: 'รายวิชา' }, values: [{ text: 'CS2102 กลุ่ม 01' }] }], can: {}, steps: [], history: [] };
        replies.push({ url: '/api/workflow/cases/wf_1', data: { case: c } });
        await showCase(box, 'wf_1', { back: () => h('a', {}) });
        return [box.textContent.includes('ท่านไม่มีสิทธิ์ดูใบเกรด'), box.textContent.includes('พิจารณาเรื่องนี้แล้ว'), box.textContent.includes('2569-2|CS2102|01'), box.textContent.includes('CS2102 กลุ่ม 01')];`);
      assert.deepEqual(out, [false, true, false, true]);
    });

    await check('uiux1 b: after a booking is cancelled with the keyboard the focus is on that booking, not lost', async () => {
      const out = run(dir, `
        const b = { id: 'bk1', status: 'approved', version: 1, resource: { code: 'R1', name: { en: 'Room', th: 'ห้อง' }, kind: 'room' }, kind: 'room', date: '2099-01-05', start: '09:00', end: '10:00', startsAt: '2099-01-05T02:00:00.000Z', cancelUntil: '2099-01-05T02:00:00.000Z', purpose: 'x' };
        replies.push({ url: /^\\/api\\/bookings\\/me/, data: () => ({ items: [{ ...b, id: 'bk0' }, b], total: 2 }) }, { url: /^\\/api\\/bookings\\/resources/, data: { items: [], total: 0 } }, { method: 'POST', url: '/api/bookings/bk1/cancel', data: () => { b.status = 'cancelled'; return { booking: b }; } });
        await openPage('bookings', '/bookings', { bookings: { book: true } });
        await until(() => all('.bk-card').length > 1);
        await click('ยกเลิกการจอง', all('.bk-card')[1]);
        await answer('ยกเลิกการจอง');
        return [all('.bk-card').indexOf(document.activeElement), sent('POST', '/api/bookings/bk1/cancel').length];`);
      assert.deepEqual(out, [1, 1]);
    });

    await check('uiux1 b: the days to sign up for an activity are written as days, not as a code', async () => {
      const out = run(dir, `
        const a = { id: 'a1', ref: 'ACT-1', name: { en: 'Run', th: 'วิ่ง' }, description: {}, category: 'sport', sessions: [], audience: 'all', capacity: 0, signUp: 'open', signUpFrom: '2026-12-05', signUpTo: '2026-12-12', status: 'open', firstStartsAt: '2027-01-01T00:00:00.000Z', lastEndsAt: '2027-01-02T00:00:00.000Z' };
        replies.push({ url: '/api/activities/a1', data: { activity: a, categories: [], mine: { signUp: null }, me: {}, sessions: [] } }, { url: /^\\/api\\/activities/, data: { items: [a], total: 1, categories: [], hours: {}, rights: {} } });
        await openPage('activities', '/activities?id=a1', { activities: { join: true, own: true } });
        await tick(60);
        const cell = all('#ac-detail-facts dd').map((x) => x.textContent).find((x) => x.includes('–')) || '';
        return cell;`);
      assert.equal(out, '5 ธ.ค. 2569 – 12 ธ.ค. 2569');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function uiux1BChecks({ check, root }) {
  await serverChecks({ check, root });
  await pageChecks({ check, root });
}

module.exports = { uiux1BChecks };
