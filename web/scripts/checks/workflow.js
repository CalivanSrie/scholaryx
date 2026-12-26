'use strict';

/**
 * The request workflow added for everyday use:
 *   cancel a request · messages between student and staff · "I'll handle it" · the staff list in pages ·
 *   spreadsheets (CSV) · online forms (questions, checked answers) · checking an issued document (/verify) ·
 *   notifications · signed-in devices · the admin overview and history search · start pages per role.
 */

const assert = require('node:assert/strict');
const { toCsv, cell } = require('../../server/lib/csv');
const { cleanFields, checkAnswers } = require('../../server/lib/form-fields');
const { maskName, maskNumber } = require('../../server/api/verify');
const { deviceLabel } = require('../../server/lib/device');

async function workflowChecks({ check, call, upload, signIn, files }) {
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const asTeacher = () => signIn('teacher-001', 'scholaryx-teacher');
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const ctx = {};

  /** A staff-made online form, so the student never already has an open request for it. */
  async function newOnlineForm(fields) {
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `แบบฟอร์มทดสอบ ${Date.now()}`, titleEn: `Check form ${Date.now()}`, fields } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.item;
  }

  await check('forms: questions are cleaned; answers are checked (required, number, date, list)', async () => {
    assert.throws(() => cleanFields([{ type: 'text', label: {} }]), (e) => e.fields && e.fields['fields.0.label'] === 'required');
    assert.throws(() => cleanFields([{ type: 'select', label: { th: 'x' }, options: [] }]), (e) => e.fields['fields.0.options'] === 'required');
    const fields = cleanFields([
      { type: 'text', label: { th: 'เหตุผล' }, required: true },
      { type: 'number', label: { th: 'หน่วยกิต' } },
      { type: 'date', label: { th: 'วันที่' } },
      { type: 'select', label: { th: 'ภาค' }, options: [{ th: '1' }, { th: '2' }], required: true },
      { type: 'checkbox', label: { th: 'ยืนยัน' } },
      { type: 'nonsense', label: { en: '<script>' } },
    ]);
    assert.deepEqual(fields.map((f) => f.type), ['text', 'number', 'date', 'select', 'checkbox', 'text'], 'unknown types become text');
    assert.throws(() => checkAnswers(fields, { q2: 'abc', q3: '2026-13-45', q4: 9 }), (e) => e.fields.q1 === 'required' && e.fields.q2 === 'number' && e.fields.q3 === 'date' && e.fields.q4 === 'option');
    const ok = checkAnswers(fields, { q1: '  ลาป่วย ', q2: '3', q3: '2026-11-15', q4: 1, q5: true, extra: 'ignored' });
    assert.deepEqual(ok.answers, { q1: 'ลาป่วย', q2: '3', q3: '2026-11-15', q4: 1, q5: true });
    assert.deepEqual(checkAnswers(fields, { q1: 'x', q2: 3, q4: '1' }).answers, { q1: 'x', q2: '3', q4: 1 }, 'numbers and number text both count');
    // A list or an object where text is expected ({ toString: 1 } makes String() throw) is a wrong answer, not a crash.
    const poison = { toString: 1, valueOf: 1 };
    for (const wrong of [poison, [poison], ['a'], { th: 'a' }, true]) {
      assert.throws(() => checkAnswers(fields, { q1: wrong, q2: wrong, q3: wrong, q4: wrong }), (e) => e.status === 400
        && e.fields.q1 === 'invalid' && e.fields.q2 === 'number' && e.fields.q3 === 'date' && e.fields.q4 === 'option');
    }
  });

  await check('forms: a student fills in an online form; staff see the answers with the questions', async () => {
    const bad = await newOnlineForm([{ type: 'text', label: {} }]).catch((e) => e);
    assert.ok(bad instanceof Error, 'a question without words is refused');
    const item = await newOnlineForm([
      { type: 'text', label: { th: 'เหตุผลที่ขอ', en: 'Reason' }, required: true },
      { type: 'select', label: { th: 'ภาคเรียน', en: 'Term' }, options: [{ th: 'ภาค 1', en: 'Term 1' }, { th: 'ภาค 2', en: 'Term 2' }] },
    ]);
    ctx.formItem = item;
    assert.equal(item.fields.length, 2);
    await asStudent();
    const listed = (await call('GET', '/api/items?kind=form&sort=name&limit=100')).data.items.find((i) => i.id === item.id);
    assert.ok(listed && listed.fields && listed.fields.length === 2, 'students see the questions');
    const missing = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: {} } });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.fields[item.fields[0].id], 'required');
    const wrong = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: { [item.fields[0].id]: { toString: 1, valueOf: 1 }, [item.fields[1].id]: [{ toString: 1 }] } } });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.data));
    assert.deepEqual(wrong.data.fields, { [item.fields[0].id]: 'invalid', [item.fields[1].id]: 'option' });
    const sent = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: { [item.fields[0].id]: 'ขอเพิ่มวิชา', [item.fields[1].id]: 1 } } });
    assert.equal(sent.status, 201);
    assert.equal(sent.data.request.form.answers[item.fields[0].id], 'ขอเพิ่มวิชา');
    ctx.formRequest = sent.data.request.id;
    await asStaff();
    const seen = (await call('GET', `/api/staff/requests/${ctx.formRequest}`)).data.request;
    assert.equal(seen.form.fields[1].options[1].th, 'ภาค 2', 'the questions as they were asked');
    assert.ok(!seen.history.some((e) => e.answers), 'answers are not repeated in the history');
  });

  await check('messages: student and staff write to each other on a request; empty messages are refused', async () => {
    await asStudent();
    const id = ctx.formRequest;
    assert.equal((await call('POST', `/api/requests/${id}/messages`, { body: { text: '   ' } })).status, 400);
    assert.equal((await call('POST', `/api/requests/${id}/messages`, { body: { text: 'ส่งเมื่อไหร่ครับ' } })).status, 200);
    await asStaff();
    const r = await call('POST', `/api/staff/requests/${id}/messages`, { body: { text: 'พรุ่งนี้ครับ' } });
    assert.equal(r.status, 200);
    const msgs = r.data.request.history.filter((e) => e.type === 'message');
    assert.deepEqual(msgs.map((m) => m.from), ['student', 'staff']);
    assert.equal(r.data.request.status, 'submitted', 'a message does not change the status');
    await asStudent();
    assert.equal((await call('POST', '/api/requests/not-mine/messages', { body: { text: 'x' } })).status, 404);
  });

  await check('staff: "I\'ll handle it", only mine, pages, oldest first', async () => {
    await asStaff();
    const taken = await call('POST', `/api/staff/requests/${ctx.formRequest}/assign`, { body: { to: 'me' } });
    assert.equal(taken.data.request.assignee.name.length > 0, true);
    const mine = (await call('GET', '/api/staff/requests?status=&mine=1')).data;
    assert.ok(mine.requests.some((r) => r.id === ctx.formRequest));
    assert.ok(mine.requests.every((r) => r.assignee && r.assignee.id === taken.data.request.assignee.id));
    const page = (await call('GET', '/api/staff/requests?status=')).data;
    assert.equal(typeof page.hasMore, 'boolean');
    assert.ok(page.requests.length <= 30);
    assert.ok(page.overdueDays >= 1);
    const oldest = (await call('GET', '/api/staff/requests?status=&sort=oldest')).data.requests;
    for (let i = 1; i < oldest.length; i++) assert.ok(oldest[i - 1].updatedAt <= oldest[i].updatedAt, 'oldest first');
    const later = (await call('GET', '/api/staff/requests?status=&offset=1')).data.requests;
    if (page.requests.length > 1) assert.equal(later[0].id, page.requests[1].id, 'the next page starts where the last ended');
    await call('POST', `/api/staff/requests/${ctx.formRequest}/assign`, { body: { to: '' } });
    assert.ok(!(await call('GET', '/api/staff/requests?status=&mine=1')).data.requests.some((r) => r.id === ctx.formRequest), 'released');
  });

  await check('spreadsheets: CSV with Thai (BOM), quoted cells, formulas kept as text; staff only', async () => {
    assert.equal(cell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
    assert.ok(toCsv(['a'], [['ไทย']]).startsWith('﻿"a"\r\n"ไทย"'));
    await asStaff();
    const csv = await call('GET', '/api/staff/requests.csv?status=');
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    assert.match(csv.headers.get('content-disposition'), /attachment; filename="requests-\d{4}-\d{2}-\d{2}\.csv"/);
    assert.ok(csv.data.includes('เลขที่คำร้อง'));
    await asStudent();
    assert.equal((await call('GET', '/api/staff/requests.csv')).status, 403);
    assert.equal((await call('GET', '/api/admin/users.csv')).status, 403);
  });

  await check('cancel: a student cancels while it waits; then nothing more happens to it', async () => {
    await asStudent();
    const item = ctx.formItem;
    // The form request above: cancel it.
    const done = await call('POST', `/api/requests/${ctx.formRequest}/cancel`, { body: { reason: 'ยื่นผิด' } });
    assert.equal(done.status, 200);
    assert.equal(done.data.request.status, 'cancelled');
    assert.equal((await call('POST', `/api/requests/${ctx.formRequest}/cancel`, { body: {} })).data.error, 'not_cancellable');
    assert.equal((await call('POST', `/api/requests/${ctx.formRequest}/messages`, { body: { text: 'x' } })).status, 409);
    assert.ok((await call('GET', '/api/requests?status=cancelled')).data.requests.some((r) => r.id === ctx.formRequest));
    // Cancelled is not open: the same form can be sent again.
    const again = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: { [item.fields[0].id]: 'ใหม่' } } });
    assert.equal(again.status, 201);
    ctx.second = again.data.request.id;
    await asStaff();
    assert.equal((await call('POST', `/api/staff/requests/${ctx.formRequest}/status`, { body: { status: 'processing' } })).data.error, 'not_allowed_now');
    assert.ok((await call('GET', '/api/staff/summary')).data.counts.cancelled >= 1);
    // Staff cannot cancel for the student, and the student cannot cancel once staff are working on it.
    await call('POST', `/api/staff/requests/${ctx.second}/status`, { body: { status: 'processing' } });
    await asStudent();
    assert.equal((await call('POST', `/api/requests/${ctx.second}/cancel`, { body: {} })).data.error, 'not_cancellable');
  });

  // Two clicks at once, or "send again" and "cancel" at once: each change applies only to the status it was
  // checked against, so a cancelled request is never sent again and a fix is never sent twice.
  await check('requests: two changes at the same moment cannot undo each other (cancel vs send again, double send)', async () => {
    const waitingRequest = async () => {
      const item = await newOnlineForm([{ type: 'text', label: { th: 'เหตุผล', en: 'Reason' }, required: true }]);
      const q = item.fields[0].id;
      await asStudent();
      const made = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: { [q]: 'ก' } } });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      await asStaff();
      const back = await call('POST', `/api/staff/requests/${made.data.request.id}/status`, { body: { status: 'attention', note: 'แก้ไข' } });
      assert.equal(back.status, 200);
      await asStudent();
      return { id: made.data.request.id, q };
    };
    const decisions = (r) => r.history.filter((e) => !e.type).map((e) => e.status).join('>');

    const one = await waitingRequest();
    const [sent, cancelled] = await Promise.all([
      call('POST', `/api/requests/${one.id}/resubmit`, { body: { answers: { [one.q]: 'ข' } } }),
      call('POST', `/api/requests/${one.id}/cancel`, { body: {} }),
    ]);
    const after = (await call('GET', `/api/requests/${one.id}`)).data.request;
    // Both may succeed one after the other (sent again, then cancelled while still "sent"), never the other way round.
    assert.ok(!/cancelled>submitted/.test(decisions(after)), `a cancelled request was sent again: ${decisions(after)}`);
    assert.equal(after.status, cancelled.status === 200 ? 'cancelled' : 'submitted', `${sent.status}/${cancelled.status}: ${decisions(after)}`);
    assert.ok(sent.status === 200 || cancelled.status === 200);

    const two = await waitingRequest();
    const both = await Promise.all([1, 2].map((n) => call('POST', `/api/requests/${two.id}/resubmit`, { body: { answers: { [two.q]: `ค${n}` } } })));
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], 'the second click is told it no longer waits');
    assert.equal(both.find((x) => x.status === 409).data.error, 'not_waiting_for_you');
    const again = (await call('GET', `/api/requests/${two.id}`)).data.request;
    assert.equal(again.history.filter((e) => e.resubmitted).length, 1, 'sent again once');
  });

  await check('staff: walking the list page by page shows every request once (ties in time included)', async () => {
    await asStaff();
    const seen = [];
    let offset = 0;
    for (let guard = 0; guard < 50; guard++) {
      const page = (await call('GET', `/api/staff/requests?status=&offset=${offset}`)).data;
      seen.push(...page.requests.map((r) => r.id));
      if (!page.hasMore) break;
      offset = page.nextOffset;
    }
    assert.equal(new Set(seen).size, seen.length, 'no request on two pages');
    const csv = await call('GET', '/api/staff/requests.csv?status=');
    assert.equal(seen.length, csv.data.trim().split('\r\n').length - 1, 'as many as in the spreadsheet');
  });

  await check('staff: no document can be issued on a request the student cancelled', async () => {
    await asStudent();
    const items = (await call('GET', '/api/items?kind=issued&limit=100')).data.items;
    let made = null;
    for (const it of items) {
      const x = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: it.id } });
      if (x.status === 201) { made = x.data.request; break; }
    }
    assert.ok(made, 'a document the student has no open request for');
    assert.equal((await call('POST', `/api/requests/${made.id}/cancel`, { body: {} })).status, 200);
    await asStaff();
    const up = await upload(`/api/staff/requests/${made.id}/files`, files.PDF.ok, 'หนังสือรับรอง.pdf');
    assert.equal(up.status, 409);
    assert.equal(up.data.error, 'request_closed');
    assert.equal((await call('GET', `/api/staff/requests/${made.id}`)).data.request.files.length, 0);
  });

  await check('verify: an issued document can be checked by anyone once approved, with the name partly hidden', async () => {
    assert.equal(maskName('จิรายุ ใจดี'), 'จิรายุ ใ***');
    assert.equal(maskNumber('64000001'), '6400****');
    await asStaff();
    const up = await upload(`/api/staff/requests/${ctx.second}/files`, files.PDF.ok, 'หนังสือรับรอง.pdf');
    assert.equal(up.status, 201);
    const issued = up.data.request.files.find((f) => f.kind === 'issued');
    assert.match(issued.sha256, /^[0-9a-f]{64}$/);
    ctx.issued = issued.id;
    // Not approved yet: not a document the university issued.
    const early = await call('GET', `/api/verify/${issued.id}`);
    assert.equal(early.status, 404);
    assert.equal((await call('POST', `/api/staff/requests/${ctx.second}/status`, { body: { status: 'approved' } })).status, 200);
    await signIn('nobody', 'x'); // signed out
    const ok = await call('GET', `/api/verify/${issued.id}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.valid, true);
    assert.equal(ok.data.sha256, issued.sha256);
    assert.equal(ok.data.student.name, 'จิรายุ ใ***');
    assert.ok(!JSON.stringify(ok.data).includes('64000001'), 'the full student number is not shown');
    assert.equal((await call('GET', '/api/verify/00000000-0000-0000-0000-000000000000')).status, 404);
    assert.equal((await call('GET', '/api/verify/..%2F..%2Fetc')).status, 404);
    const page = await call('GET', '/verify');
    assert.equal(page.status, 200, 'the page opens without signing in');
  });

  await check('verify: the approval time stays the time staff approved, after later messages', async () => {
    const before = (await call('GET', `/api/verify/${ctx.issued}`)).data.approvedAt;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    await asStudent();
    assert.equal((await call('POST', `/api/requests/${ctx.second}/messages`, { body: { text: 'ขอบคุณครับ' } })).status, 200);
    const r = (await call('GET', `/api/requests/${ctx.second}`)).data.request;
    const approval = r.history.filter((e) => !e.type && e.status === 'approved').pop();
    const after = (await call('GET', `/api/verify/${ctx.issued}`)).data.approvedAt;
    assert.equal(after, approval.at);
    assert.equal(after, before);
    assert.notEqual(r.updatedAt, approval.at, 'the request itself changed later');
  });

  await check('notifications: the student hears about staff changes and messages; "seen" clears the count', async () => {
    await asStudent();
    const n = (await call('GET', '/api/notifications')).data;
    const kinds = new Set(n.items.map((x) => x.kind));
    assert.ok(kinds.has('status') && kinds.has('message'), [...kinds].join(','));
    assert.ok(n.unread > 0);
    assert.equal((await call('POST', '/api/notifications/seen', { body: {} })).status, 200);
    assert.equal((await call('GET', '/api/notifications')).data.unread, 0);
    await asStaff();
    const staffKinds = new Set((await call('GET', '/api/notifications')).data.items.map((x) => x.kind));
    assert.ok(staffKinds.has('new_request') && staffKinds.has('student_message'), [...staffKinds].join(','));
  });

  await check('devices: each sign-in shows with a short label; one can be signed out, not this one', async () => {
    assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'), 'Chrome · Windows');
    assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari · iPhone');
    await asTeacher();
    const first = (await call('GET', '/api/me/sessions')).data.sessions;
    const here = first.find((s) => s.current);
    assert.ok(here, 'this browser is marked');
    assert.equal((await call('POST', `/api/me/sessions/${here.id}/end`, { body: {} })).data.error, 'current_session');
    assert.equal((await call('POST', '/api/me/sessions/nope/end', { body: {} })).status, 404);
  });

  await check('admin: overview, history search and the accounts spreadsheet; staff cannot see them', async () => {
    await asAdmin();
    const o = (await call('GET', '/api/admin/overview')).data;
    assert.ok(o.users.total > 0 && o.requests.approved >= 1);
    assert.equal(typeof o.checks.historyIntact, 'boolean');
    const found = (await call('GET', '/api/admin/audit/search?action=request_status')).data;
    assert.ok(found.entries.length > 0 && found.entries.every((e) => e.action === 'request_status'));
    assert.ok(found.actions.includes('request_assigned'));
    const csv = await call('GET', '/api/admin/users.csv?role=teacher');
    assert.equal(csv.status, 200);
    assert.ok(!/passwordHash|scrypt|\$/.test(csv.data), 'no password hashes');
    assert.equal((await call('GET', '/api/admin/audit.csv')).status, 200);
    await asStaff();
    assert.equal((await call('GET', '/api/admin/overview')).status, 403);
  });

  await check('start pages: /home sends other roles to their own page', async () => {
    await asTeacher();
    assert.equal((await call('GET', '/home')).headers.get('location'), '/teacher');
    await asStaff();
    assert.equal((await call('GET', '/home')).headers.get('location'), '/staff');
    await asStudent();
    assert.equal((await call('GET', '/home')).status, 200);
  });
}

module.exports = { workflowChecks };
