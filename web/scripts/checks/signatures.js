'use strict';

/**
 * Teacher signatures: only related teachers can be asked (advisor, or a teacher of a section the
 * student is enrolled in); staff may ask others with a reason. Only the tagged teacher sees the
 * request; staff cannot approve before every teacher signed the current files and form answers, as they were
 * shown; answers are sealed; changed answers ask the teacher again; notes stay out of the change history.
 *
 * Demo timetable (data/seed.json, term 2569/2): student 64000001 has advisor teacher-001 and is in
 * CPE101/001 (teacher-001 + teacher-003) and CPE231/001 (teacher-001). teacher-002 is unrelated.
 */

const assert = require('node:assert/strict');

async function signatureChecks({ check, call, upload, signIn, files, currentCookie }) {
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const asT1 = () => signIn('teacher-001', 'scholaryx-teacher');
  const asT2 = () => signIn('teacher-002', 'scholaryx-teacher2');
  const asT3 = () => signIn('teacher-003', 'scholaryx-teacher3');
  const asOther = () => signIn('test@example.org', 'long-enough-pw');
  const ctx = {};
  const status = (s) => call('POST', `/api/staff/requests/${ctx.id}/status`, { body: { status: s, note: s === 'attention' ? 'แนบไฟล์ใหม่' : '' } });
  const teacherSign = async (decision, note = '', id = ctx.id) => {
    const shown = await call('GET', `/api/teacher/requests/${id}`);
    const version = shown.data.request ? shown.data.request.version : '';
    return call('POST', `/api/teacher/requests/${id}/sign`, { body: { decision, note, version } });
  };
  const staffView = async (id) => (await call('GET', `/api/staff/requests/${id}`)).data.request;
  const approve = async (id, version) => call('POST', `/api/staff/requests/${id}/status`, { body: { status: 'approved', note: '', ...(version ? { version } : {}) } });

  async function newItem(fields = null) {
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `ทดสอบลงนาม ${Date.now()}-${Math.random()}`, titleEn: 'Signing check', ...(fields ? { fields } : {}) } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.item;
  }

  async function tagByStaff(id) {
    await asStaff();
    const tagged = await call('POST', `/api/staff/requests/${id}/signers`, { body: { userId: ctx.t3, relation: 'staff', reason: 'อาจารย์ผู้ดูแลโครงการ' } });
    assert.equal(tagged.status, 200, JSON.stringify(tagged.data));
  }

  /** A new request (as the signed-in student) for a form that needs no particular signature. */
  async function freshRequest() {
    const items = (await call('GET', '/api/items?kind=form&sort=name')).data.items.filter((i) => !i.signing);
    for (const item of items) {
      const r = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } });
      if (r.status === 201) return r.data.request.id;
    }
    throw new Error('no free form');
  }

  await check('signing: teachers can only sign and enter grades; the signing page is theirs alone', async () => {
    await asT1();
    assert.deepEqual((await call('GET', '/api/me')).data.permissions.sort(), ['advisors.advise', 'assignments.teach', 'attendance.take', 'grades.enter', 'integrity.report', 'internships.supervise', 'requests.own', 'scholarships.review', 'sign.requests']);
    assert.equal((await call('GET', '/api/staff/requests')).status, 403);
    assert.equal((await call('GET', '/api/admin/users')).status, 403);
    assert.equal((await call('GET', '/sign')).status, 200);
    await asStudent();
    assert.equal((await call('GET', '/sign')).headers.get('location'), '/home');
    assert.equal((await call('GET', '/api/teacher/requests')).status, 403);
  });

  await check('signing: a student can only pick their advisor or teachers of their own classes', async () => {
    await asStudent();
    const o = (await call('GET', '/api/me/signer-options')).data;
    assert.equal(o.term, '2569/2');
    assert.equal(o.advisor.name, 'อ.ประเสริฐ วิศวกุล');
    assert.deepEqual(o.courses.map((c) => `${c.code}/${c.section}`), ['CPE101/001', 'CPE231/001']);
    const cpe101 = o.courses[0];
    assert.deepEqual(cpe101.teachers.map((x) => x.name).sort(), ['ผศ.ดร.ประเสริฐ ใจงาม', 'อ.ประเสริฐ วิศวกุล'].sort());
    ctx.t1 = o.advisor.id;
    ctx.t3 = cpe101.teachers.find((x) => x.name === 'ผศ.ดร.ประเสริฐ ใจงาม').id;
    ctx.cpe101 = cpe101.sectionId;
    ctx.cpe231 = o.courses[1].sectionId;
    assert.equal((await call('GET', '/api/teachers')).status, 403, 'students cannot browse all teachers');
  });

  await check('signing: staff can search every teacher by name, department or course taught', async () => {
    await asStaff();
    const byCourse = (await call('GET', '/api/teachers?q=cpe101')).data.teachers;
    assert.deepEqual(byCourse.map((x) => x.id).sort(), [ctx.t1, ctx.t3].sort());
    assert.ok(byCourse.every((x) => x.matchedCourses.some((c) => c.code === 'CPE101')));
    const byDept = (await call('GET', `/api/teachers?q=${encodeURIComponent('การบัญชี')}`)).data.teachers;
    assert.equal(byDept.length, 1);
    ctx.t2 = byDept[0].id;
    const ordered = (await call('GET', `/api/teachers?faculty=${encodeURIComponent('คณะบริหารธุรกิจ')}`)).data.teachers;
    assert.equal(ordered[0].id, ctx.t2, 'teachers of the student\'s faculty come first');
  });

  await check('signing: tags need a real link; unrelated teachers and made-up links are refused', async () => {
    await asStudent();
    ctx.id = await freshRequest();
    assert.equal((await upload(`/api/requests/${ctx.id}/files`, files.PDF.ok, 'คำร้อง.pdf')).status, 201);
    const tag = (body) => call('POST', `/api/requests/${ctx.id}/signers`, { body });
    assert.equal((await tag({ userId: ctx.t2, relation: 'advisor' })).data.error, 'not_related');
    assert.equal((await tag({ userId: ctx.t2, relation: 'course', sectionId: ctx.cpe101 })).data.error, 'not_related');
    assert.equal((await tag({ userId: ctx.t3, relation: 'advisor' })).data.error, 'not_related', 'teacher-003 is not the advisor');
    assert.equal((await tag({ userId: ctx.t3, relation: 'course', sectionId: ctx.cpe231 })).data.error, 'not_related', 'does not teach that section');
    assert.equal((await tag({ userId: ctx.t3 })).data.error, 'not_related', 'a reason is needed');
    assert.equal((await tag({ userId: ctx.t2, relation: 'staff', reason: 'อยากให้เซ็น' })).data.error, 'staff_only');
    const ok = await tag({ userId: ctx.t3, relation: 'course', sectionId: ctx.cpe101 });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const s = ok.data.request.signers[0];
    assert.equal(s.relation, 'course');
    assert.equal(s.course.code, 'CPE101');
    assert.equal(s.course.section, '001');
    assert.equal((await tag({ userId: ctx.t3, relation: 'course', sectionId: ctx.cpe101 })).data.error, 'already_tagged');
    await signIn('test@example.org', 'long-enough-pw');
    assert.equal((await tag({ userId: ctx.t1, relation: 'advisor' })).status, 404, "not on someone else's request");
  });

  await check('signing: only the tagged teacher sees the request and its files', async () => {
    await asStudent();
    const fileId = (await call('GET', `/api/requests/${ctx.id}`)).data.request.files[0].id;
    await asT3();
    const mine = (await call('GET', '/api/teacher/requests')).data;
    const listed = mine.requests.find((r) => r.id === ctx.id);
    assert.ok(listed);
    assert.equal(listed.mine.course.code, 'CPE101', 'the teacher sees why they were asked');
    assert.equal((await call('GET', `/api/files/${fileId}`, { raw: true })).status, 200);
    assert.ok((await call('GET', '/api/home')).data.toSign >= 1);
    for (const other of [asT1, asT2]) {
      await other();
      assert.ok(!(await call('GET', '/api/teacher/requests?state=all')).data.requests.some((r) => r.id === ctx.id));
      assert.equal((await call('GET', `/api/teacher/requests/${ctx.id}`)).status, 404);
      assert.equal((await teacherSign('signed')).status, 404);
      assert.equal((await call('GET', `/api/files/${fileId}`)).status, 404);
    }
  });

  await check('signing: staff cannot approve while a teacher has not signed', async () => {
    await asStaff();
    assert.equal((await status('processing')).status, 200);
    assert.equal((await status('approved')).data.error, 'waiting_for_signature');
  });

  await check('signing: declining needs a reason; a declined request cannot be approved', async () => {
    await asT3();
    assert.equal((await teacherSign('declined')).data.fields.note, 'required');
    const d = await teacherSign('declined', 'ยังไม่ได้แนบใบรับรองแพทย์');
    assert.equal(d.data.request.mine.status, 'declined');
    assert.equal((await teacherSign('signed')).data.error, 'nothing_to_sign', 'one answer per ask');
    await asStaff();
    assert.equal((await status('approved')).data.error, 'signature_declined');
  });

  await check('signing: answers stay on record; asking again works; the signature covers the files', async () => {
    await asStaff();
    const again = await call('POST', `/api/staff/requests/${ctx.id}/signers`, { body: { userId: ctx.t3, relation: 'course', sectionId: ctx.cpe101 } });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    const declined = again.data.request.signers.find((s) => s.status === 'declined');
    assert.equal((await call('POST', `/api/staff/requests/${ctx.id}/signers/${declined.id}/delete`, { body: {} })).data.error, 'already_answered');
    await asT3();
    assert.equal((await teacherSign('signed', 'เห็นชอบ')).data.request.mine.status, 'signed');
    await asStudent();
    const view = (await call('GET', `/api/requests/${ctx.id}`)).data.request.signers;
    const latest = view[view.length - 1];
    assert.equal(latest.sealOk, true);
    assert.equal(latest.filesChanged, false);

    // Files change after signing: the signature no longer counts.
    await asStaff();
    assert.equal((await status('attention')).status, 200);
    await asStudent();
    assert.equal((await upload(`/api/requests/${ctx.id}/files`, files.WEBP.lossy, 'ใบรับรองแพทย์.webp')).status, 201);
    const after = (await call('GET', `/api/requests/${ctx.id}`)).data.request.signers;
    assert.equal(after[after.length - 1].filesChanged, true);
    const sentAgain = await call('POST', `/api/requests/${ctx.id}/resubmit`, { body: {} });
    assert.equal(sentAgain.status, 200);
    const asked = sentAgain.data.request.signers[sentAgain.data.request.signers.length - 1];
    assert.deepEqual([asked.userId, asked.status, asked.relation], [ctx.t3, 'waiting', 'course'], 'sending it again asks the teacher again');
    await asStaff();
    assert.equal((await status('processing')).status, 200);
    assert.equal((await status('approved')).data.error, 'waiting_for_signature');
    await asT3();
    assert.equal((await teacherSign('signed')).status, 200);
    await asStaff();
    assert.equal((await status('approved')).status, 200, 'approved once the current files are signed');
    assert.equal((await call('POST', `/api/staff/requests/${ctx.id}/signers`, { body: { userId: ctx.t1, relation: 'advisor' } })).data.error, 'request_closed');
  });

  await check('signing: staff may ask any teacher only with a written reason; students cancel only their own asks', async () => {
    await asStudent();
    const id = await freshRequest();
    const mine = (await call('POST', `/api/requests/${id}/signers`, { body: { userId: ctx.t1, relation: 'advisor' } })).data.request.signers[0];
    await asStaff();
    const noReason = await call('POST', `/api/staff/requests/${id}/signers`, { body: { userId: ctx.t2, relation: 'staff' } });
    assert.equal(noReason.data.fields.reason, 'required');
    const withReason = await call('POST', `/api/staff/requests/${id}/signers`, { body: { userId: ctx.t2, relation: 'staff', reason: 'อาจารย์ผู้รับผิดชอบโครงการทุน' } });
    const byStaff = withReason.data.request.signers.find((s) => s.userId === ctx.t2);
    assert.equal(byStaff.reason, 'อาจารย์ผู้รับผิดชอบโครงการทุน');
    await asStudent();
    assert.equal((await call('POST', `/api/requests/${id}/signers/${byStaff.id}/delete`, { body: {} })).data.error, 'not_your_tag');
    assert.equal((await call('POST', `/api/requests/${id}/signers/${mine.id}/delete`, { body: {} })).status, 200);
  });

  await check('signing: the teacher sees the form answers; the signature covers them; changed answers ask again', async () => {
    const item = await newItem([{ type: 'number', label: { th: 'จำนวนวันลา', en: 'Days of leave' }, required: true }]);
    const days = item.fields[0].id;
    await asStudent();
    const made = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id, answers: { [days]: '3' } } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const id = made.data.request.id;
    assert.equal((await call('POST', `/api/requests/${id}/signers`, { body: { userId: ctx.t3, relation: 'course', sectionId: ctx.cpe101 } })).status, 200);
    await asT3();
    const shown = (await call('GET', `/api/teacher/requests/${id}`)).data.request;
    assert.equal(shown.form.answers[days], '3', 'the teacher is shown the answers');
    assert.equal(shown.form.fields[0].label.th, 'จำนวนวันลา');
    assert.equal((await teacherSign('signed', '', id)).status, 200);
    await asStaff();
    assert.equal((await call('POST', `/api/staff/requests/${id}/status`, { body: { status: 'attention', note: 'แก้ไขวันที่' } })).status, 200);
    await asStudent();
    const changed = await call('POST', `/api/requests/${id}/resubmit`, { body: { answers: { [days]: '300' } } });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    const list = changed.data.request.signers;
    assert.equal(list[0].status, 'signed');
    assert.equal(list[0].answersChanged, true, 'the old signature no longer matches the answers');
    assert.equal(list[list.length - 1].status, 'waiting', 'the teacher is asked again');
    await asStaff();
    assert.equal((await approve(id)).data.error, 'waiting_for_signature');
    await asT3();
    assert.equal((await call('GET', `/api/teacher/requests/${id}`)).data.request.form.answers[days], '300');
    assert.equal((await teacherSign('signed', '', id)).status, 200);
    await asStaff();
    const ok = await approve(id, (await staffView(id)).version);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
  });

  await check('signing: the teacher signs only what they were shown; a file added meanwhile stops the signature', async () => {
    const item = await newItem();
    await asOther();
    const id = (await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } })).data.request.id;
    assert.equal((await upload(`/api/requests/${id}/files`, files.PDF.ok, 'คำร้อง.pdf')).status, 201);
    await tagByStaff(id);
    await asT3();
    const before = (await call('GET', `/api/teacher/requests/${id}`)).data.request;
    await asOther();
    assert.equal((await upload(`/api/requests/${id}/files`, files.WEBP.lossy, 'เพิ่มภายหลัง.webp')).status, 201);
    await asT3();
    const sign = (version) => call('POST', `/api/teacher/requests/${id}/sign`, { body: { decision: 'signed', note: '', ...(version !== undefined ? { version } : {}) } });
    assert.equal((await sign(before.version)).data.error, 'request_changed', 'what was shown changed');
    assert.equal((await sign()).data.error, 'request_changed', 'signing needs the version that was shown');
    const now = (await call('GET', `/api/teacher/requests/${id}`)).data.request;
    assert.notEqual(now.version, before.version);
    assert.equal(now.files.length, 2);
    assert.equal(now.mine.status, 'waiting');
    assert.equal((await sign(now.version)).status, 200);
    await asOther();
    assert.equal((await upload(`/api/requests/${id}/files`, files.PDF.ok, 'อีกไฟล์.pdf')).status, 201);
    await asStaff();
    assert.equal((await approve(id, (await staffView(id)).version)).data.error, 'files_changed_after_signing');
    assert.equal((await staffView(id)).status, 'submitted', 'a refused approval leaves the request as it was');
  });

  await check('approval: staff approve only what they saw; no student file can arrive during an approval', async () => {
    const item = await newItem();
    await asOther();
    const id = (await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } })).data.request.id;
    assert.equal((await upload(`/api/requests/${id}/files`, files.PDF.ok, 'คำร้อง.pdf')).status, 201);
    await asStaff();
    const seen = await staffView(id);
    await asOther();
    assert.equal((await upload(`/api/requests/${id}/files`, files.WEBP.lossy, 'แทรก.webp')).status, 201);
    await asStaff();
    assert.equal((await approve(id, seen.version)).data.error, 'request_changed');
    assert.equal((await staffView(id)).status, 'submitted');
    const ok = await approve(id, (await staffView(id)).version);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.deepEqual(ok.data.request.history.slice(-2).map((e) => e.status), ['processing', 'approved'], 'closed to uploads before the final check');
    await asOther();
    assert.equal((await upload(`/api/requests/${id}/files`, files.PDF.ok, 'หลังอนุมัติ.pdf')).data.error, 'request_locked');

    for (let round = 0; round < 3; round++) {
      const fresh = await newItem();
      await asOther();
      const rid = (await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: fresh.id } })).data.request.id;
      const student = currentCookie();
      assert.equal((await upload(`/api/requests/${rid}/files`, files.PDF.ok, 'คำร้อง.pdf')).status, 201);
      await tagByStaff(rid);
      await asT3();
      assert.equal((await teacherSign('signed', '', rid)).status, 200);
      await asStaff();
      const staff = currentCookie();
      const { version } = await staffView(rid);
      const [sent, approved] = await Promise.all([
        upload(`/api/requests/${rid}/files`, files.WEBP.lossy, 'ชนกัน.webp', { headers: { Cookie: student } }),
        call('POST', `/api/staff/requests/${rid}/status`, { body: { status: 'approved', note: '', version }, headers: { Cookie: staff } }),
      ]);
      await asStaff();
      const final = await staffView(rid);
      const signed = final.signers[final.signers.length - 1];
      if (final.status === 'approved') {
        assert.equal(signed.filesChanged, false, `round ${round}: an approved request holds only the files the teacher signed (upload ${sent.status})`);
      } else {
        assert.equal(sent.status, 201);
        assert.ok(['files_changed_after_signing', 'request_changed'].includes(approved.data.error), `round ${round}: ${approved.data.error}`);
      }
    }
  });

  await check('signing: notes the teachers write are not copied into the change history', async () => {
    const item = await newItem();
    await asStudent();
    const made = (await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } })).data.request;
    assert.equal((await call('POST', `/api/requests/${made.id}/signers`, { body: { userId: ctx.t3, relation: 'course', sectionId: ctx.cpe101 } })).status, 200);
    await asT3();
    const note = 'นักศึกษามีปัญหาสุขภาพส่วนตัว';
    assert.equal((await teacherSign('declined', note, made.id)).status, 200);
    await signIn('admin', 'scholaryx-admin');
    const entries = (await call('GET', '/api/admin/audit')).data.entries.filter((e) => e.action === 'request_signed' || e.action === 'request_declined');
    const mine = entries.filter((e) => e.name === made.reference);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].noteLength, note.length, 'only that a note was written, and how long');
    assert.ok(entries.every((e) => !JSON.stringify(e).includes(note) && !/ยังไม่ได้แนบใบรับรองแพทย์|เห็นชอบ/.test(JSON.stringify(e))), 'no note text');
  });

  await check('signing: a record changed after signing is caught (seal)', async () => {
    const signing = require('../../server/lib/signing');
    signing.initSigning({ secret: () => 'test-key', setSecret: () => {} });
    const asked = { ...signing.newSigner({ id: 't', name: 'T' }, { id: 's', name: 'S' }, 'student'), relation: 'advisor' };
    const fileSet = [{ id: 'f1', kind: 'student', sha256: 'aa', requestId: 'r' }];
    const done = signing.answer('r', asked, { decision: 'declined', note: 'no', files: fileSet });
    assert.equal(signing.describe('r', [done], fileSet)[0].sealOk, true);
    assert.equal(signing.describe('r', [{ ...done, status: 'signed' }], fileSet)[0].sealOk, false);
    assert.equal(signing.describe('r', [{ ...done, relation: 'course' }], fileSet)[0].sealOk, false, 'the reason is sealed too');
    assert.equal(signing.approvalBlocker('r', [{ ...done, status: 'signed' }], fileSet), 'signature_broken');
    assert.equal(signing.describe('other-request', [done], fileSet)[0].sealOk, false, 'cannot be moved to another request');
    const form = { type: 'form', fields: [{ id: 'days', type: 'number', label: { th: 'วัน' } }], answers: { days: '3' } };
    const signed = signing.answer('r', asked, { decision: 'signed', note: '', files: fileSet, form });
    assert.equal(signing.approvalBlocker('r', [signed], fileSet, null, form), null);
    assert.equal(signing.approvalBlocker('r', [signed], fileSet, null, { ...form, answers: { days: '300' } }), 'answers_changed_after_signing');
    assert.equal(signing.approvalBlocker('r', [signed], fileSet, null, { ...form, fields: [{ ...form.fields[0], label: { th: 'สัปดาห์' } }] }), 'answers_changed_after_signing', 'the questions count too');
    assert.equal(signing.approvalBlocker('r', [signed], fileSet, null, { ...form, at: 'later' }), null, 'the same answers given again still match');
    assert.equal(signing.approvalBlocker('r', [signed], fileSet, null, null), 'answers_changed_after_signing');
    const forged = { ...signed, answers: signing.answersFingerprint({ ...form, answers: { days: '300' } }) };
    assert.equal(signing.approvalBlocker('r', [forged], fileSet, null, { ...form, answers: { days: '300' } }), 'signature_broken', 'the answers are sealed');
    assert.notEqual(signing.contentVersion(fileSet, form), signing.contentVersion([...fileSet, { id: 'f2', kind: 'student', sha256: 'bb' }], form));
    assert.notEqual(signing.contentVersion(fileSet, form), signing.contentVersion(fileSet, { ...form, answers: { days: '4' } }));
  });

  await check('signing: tagging and answers are in the change history', async () => {
    await signIn('admin', 'scholaryx-admin');
    const actions = new Set((await call('GET', '/api/admin/audit')).data.entries.map((e) => e.action));
    for (const a of ['signer_added', 'signer_removed', 'request_signed', 'request_declined']) assert.ok(actions.has(a), a);
  });
}

module.exports = { signatureChecks };
