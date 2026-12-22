'use strict';

/**
 * Class timetable import (strict: any wrong line imports nothing), the student's and teacher's view,
 * documents that need a particular signature, and the link being checked again when signing.
 */

const assert = require('node:assert/strict');
const tt = require('../../server/lib/timetable');

const csv = (lines) => Buffer.from(`${lines.join('\n')}\n`, 'utf8');

async function timetableChecks({ check, call, upload, signIn, files }) {
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const tokenFor = async (password) => {
    const r = await call('POST', '/api/proof/token', { body: { purpose: 'timetable_import', password } });
    return r.status === 200 ? r.data.token : '';
  };
  const imp = async (kind, term, bytes, proof = 'scholaryx-admin') => {
    const token = proof ? await tokenFor(proof) : '';
    return upload(`/api/admin/timetable/import/${kind}${term ? `?term=${encodeURIComponent(term)}` : ''}`, bytes, `${kind}.csv`, { headers: token ? { 'X-Scholaryx-Proof-Token': token } : {} });
  };
  const ctx = {};

  await check('timetable: only admins import; the file must be a real CSV', async () => {
    await asStaff();
    assert.equal((await imp('sections', '2570/1', csv(['course_code,course_name']))).status, 403);
    await asAdmin();
    assert.equal((await imp('sections', '2570/1', files.PDF.ok)).data.error, 'file_type_not_allowed');
    assert.equal((await imp('sections', 'ปีหน้า', csv(['a,b']))).data.error, 'bad_term');
    assert.equal((await imp('nonsense', '2570/1', csv(['a,b']))).status, 404);
    assert.equal((await imp('advisors', '', csv(['student_id,advisor_id']), '')).data.error, 'proof_needed', 'an import replaces a whole list, so it needs the password');
  });

  await check('timetable: a sections file with mistakes imports nothing and lists each line', async () => {
    await asAdmin();
    const before = (await call('GET', '/api/admin/timetable')).data.terms;
    const r = await imp('sections', '2570/1', csv([
      'course_code,course_name,faculty,section,teacher_ids,day,start,end,room',
      'CPE101,การเขียนโปรแกรม,คณะวิศวกรรมศาสตร์,001,teacher-001,จ,09:00,12:00,EN-301',
      'CPE101,การเขียนโปรแกรม,คณะวิศวกรรมศาสตร์,001,teacher-003,พ,09:00,12:00,EN-301',
      'CPE999,วิชาลับ,คณะวิศวกรรมศาสตร์,001,nobody-99,จ,09:00,12:00,',
      'CPE102,วิชาเวลาผิด,คณะวิศวกรรมศาสตร์,001,teacher-001,จ,12:00,09:00,',
      'CPE103,วิชาวันผิด,คณะวิศวกรรมศาสตร์,001,teacher-001,วันเกิด,09:00,10:00,',
      'CPE104,วิชาผู้สอนผิด,คณะวิศวกรรมศาสตร์,001,staff-001,จ,09:00,10:00,',
    ]));
    assert.equal(r.status, 422);
    const errors = JSON.parse(r.data.detail);
    assert.deepEqual(errors.map((e) => `${e.line}:${e.code}`), ['3:conflicting_teachers', '4:unknown_teacher', '5:bad_time', '6:bad_day', '7:unknown_teacher']);
    assert.deepEqual((await call('GET', '/api/admin/timetable')).data.terms, before, 'nothing imported');
    assert.equal((await imp('sections', '2570/1', csv(['course_code,section']))).data.detail.includes('missing_columns'), true);
  });

  await check('timetable: errors name the file line (blank lines, line breaks in quotes); a stray quote or a huge file is a clear error', async () => {
    await asAdmin();
    const header = 'course_code,course_name,faculty,section,teacher_ids,day,start,end,room';
    const r = await imp('sections', '2570/1', Buffer.from([
      header,
      '',
      'CPE101,"การเขียนโปรแกรม',
      'ภาคปฏิบัติ",คณะวิศวกรรมศาสตร์,001,teacher-001,จ,09:00,12:00,EN-301',
      'CPE102,วิชาเวลาผิด,คณะวิศวกรรมศาสตร์,001,teacher-001,จ,12:00,09:00,',
    ].join('\r\n'), 'utf8'));
    assert.deepEqual(JSON.parse(r.data.detail).map((e) => `${e.line}:${e.code}`), ['5:bad_time'], 'line 5 as the editor shows it');
    const stray = await imp('sections', '2570/1', csv([header, 'CPE101,ok,คณะ,001,teacher-001,จ,09:00,10:00,', 'CPE102,"no end,คณะ,001,teacher-001,จ,09:00,10:00,', 'CPE103,x,คณะ,001,teacher-001,จ,09:00,10:00,']));
    assert.deepEqual(JSON.parse(stray.data.detail).map((e) => `${e.line}:${e.code}`), ['3:unclosed_quote']);
    const huge = await imp('enrollments', '2569/2', Buffer.from(`student_id,course_code,section\n${'64000001,CPE101,001\n'.repeat(200001)}`, 'utf8'));
    assert.equal(huge.status, 422, 'refused with a reason, not a server error');
    assert.equal(JSON.parse(huge.data.detail)[0].code, 'too_many_rows');
  });

  await check('timetable: times as Excel or Thai writing gives them (8:00, 08:00:00, 08.00) are read as HH:MM', async () => {
    const teacher = new Map([['t1', { id: 'u1', role: 'teacher' }]]);
    const header = 'course_code,course_name,faculty,section,teacher_ids,day,start,end,room';
    const ok = tt.readSections(csv([header, 'CPE101,A,F,001,t1,1,8:00,9:30:00,', 'CPE101,A,F,001,t1,2,08.00,09.30,']).toString(), '2570/1', teacher);
    assert.deepEqual(ok.errors, []);
    assert.deepEqual(ok.sections[0].schedule.map((m) => `${m.start}-${m.end}`), ['08:00-09:30', '08:00-09:30']);
    const bad = tt.readSections(csv([header, 'CPE101,A,F,001,t1,3,8:0,9:30,', 'CPE102,A,F,001,t1,3,24:00,25:00,']).toString(), '2570/1', teacher);
    assert.deepEqual(bad.errors.map((e) => `${e.line}:${e.code}`), ['2:bad_time', '3:bad_time']);
  });

  await check('timetable: import sections, enrollments and advisors for a new term', async () => {
    await asAdmin();
    assert.equal((await imp('enrollments', '2570/1', csv(['student_id,course_code,section', '64000001,CPE101,001']))).data.error, 'import_sections_first');
    const s = await imp('sections', '2570/1', csv([
      'course_code,course_name,faculty,section,teacher_ids,day,start,end,room',
      'cpe101,การเขียนโปรแกรมคอมพิวเตอร์,คณะวิศวกรรมศาสตร์,001,teacher-001;teacher-003,1,9:00,12:00:00,EN-301', // times as Excel saves them
      'CPE101,การเขียนโปรแกรมคอมพิวเตอร์,คณะวิศวกรรมศาสตร์,001,teacher-003;teacher-001,Wed,09:00,10:00,EN-301',
      '"ACC101","หลักการบัญชี, เบื้องต้น",คณะบริหารธุรกิจ,001,teacher-002,จันทร์,10.00,11.00,BA-101', // and as Thai writing does
    ]));
    assert.equal(s.status, 200, JSON.stringify(s.data));
    assert.deepEqual(s.data.counts, { courses: 2, sections: 2 });
    const bad = await imp('enrollments', '2570/1', csv([
      'student_id,course_code,section',
      'ghost-1,CPE101,001',
      'staff-001,CPE101,001',
      '64000001,CPE101,009',
    ]));
    assert.deepEqual(JSON.parse(bad.data.detail).map((e) => e.code), ['unknown_student', 'not_a_student', 'unknown_section']);
    const e = await imp('enrollments', '2570/1', csv([
      'student_id,course_code,section',
      '64000001,CPE101,001',
      '64000001,CPE101,001',
      '64000001,ACC101,001',
    ]));
    assert.equal(e.status, 200, JSON.stringify(e.data));
    assert.deepEqual(e.data.counts, { enrollments: 2, duplicates: 1 });
    assert.equal(e.data.warnings[0].code, 'time_clash', 'CPE101 09-12 and ACC101 10-11 on Monday overlap');
    const twice = await imp('enrollments', '2570/1', csv(['student_id,course_code,section', '64000001,CPE101,001', '64000001,CPE101,002']));
    assert.equal(twice.status, 422);
  });

  await check('timetable: the latest term is current unless the admin picks one', async () => {
    await asAdmin();
    const t = (await call('GET', '/api/admin/timetable')).data;
    assert.equal(t.currentTerm, '2570/1');
    assert.equal((await call('POST', '/api/admin/timetable/current', { body: { term: '2599/1' } })).data.error, 'unknown_term');
    assert.equal((await call('POST', '/api/admin/timetable/current', { body: { term: '2569/2' } })).data.currentTerm, '2569/2');
  });

  await check('timetable: students see their classes and advisor; teachers see what they teach', async () => {
    await asStudent();
    const me = (await call('GET', '/api/me/timetable')).data;
    assert.equal(me.term, '2569/2');
    assert.deepEqual(me.classes.map((c) => c.code), ['CPE101', 'CPE231']);
    assert.equal(me.advisor.name, 'อ.ประเสริฐ วิศวกุล');
    assert.equal(me.classes[0].schedule[0].room, 'EN-301');
    assert.equal(me.available, true);
    assert.equal((await call('GET', '/api/me')).data.canAskTeacher, true, '"ask a teacher to sign" is offered');
    await signIn('teacher-003', 'scholaryx-teacher3');
    const teacher = (await call('GET', '/api/me/timetable')).data;
    assert.deepEqual(teacher.teaching.map((c) => `${c.code}/${c.section}`).sort(), ['CPE101/001', 'CPE101/002', 'EE201/001']);
    assert.equal(teacher.available, true);
    assert.equal((await call('GET', '/api/me')).data.teaches, true, '"teaching" is offered');
  });

  await check('documents: one that needs the advisor cannot be approved with only a course teacher', async () => {
    await asStaff();
    const items = (await call('GET', '/api/staff/items')).data.items;
    const leave = items.find((i) => i.signing && i.signing.advisor);
    assert.ok(leave, 'a document needing the advisor');
    await asStudent();
    const made = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: leave.id } });
    ctx.id = made.status === 201 ? made.data.request.id
      : (await call('GET', '/api/requests')).data.requests.find((r) => r.item && r.item.id === leave.id && r.status !== 'approved').id;
    const o = (await call('GET', '/api/me/signer-options')).data;
    const t3 = o.courses[0].teachers.find((x) => x.name.includes('ใจงาม'));
    await call('POST', `/api/requests/${ctx.id}/signers`, { body: { userId: t3.id, relation: 'course', sectionId: o.courses[0].sectionId } });
    await signIn('teacher-003', 'scholaryx-teacher3');
    const { version } = (await call('GET', `/api/teacher/requests/${ctx.id}`)).data.request;
    assert.equal((await call('POST', `/api/teacher/requests/${ctx.id}/sign`, { body: { decision: 'signed', version } })).status, 200);
    await asStaff();
    await call('POST', `/api/staff/requests/${ctx.id}/status`, { body: { status: 'processing' } });
    assert.equal((await call('POST', `/api/staff/requests/${ctx.id}/status`, { body: { status: 'approved' } })).data.error, 'needs_advisor_signature');
    ctx.advisorId = o.advisor.id;
  });

  await check('timetable: when the link ends (new advisor), the old one can no longer sign', async () => {
    await asStaff();
    assert.equal((await call('POST', `/api/staff/requests/${ctx.id}/signers`, { body: { userId: ctx.advisorId, relation: 'advisor' } })).status, 200);
    await asAdmin();
    assert.equal((await imp('advisors', '', csv(['student_id,advisor_id', '64000001,teacher-003']))).status, 200);
    await signIn('teacher-001', 'scholaryx-teacher');
    assert.equal((await call('POST', `/api/teacher/requests/${ctx.id}/sign`, { body: { decision: 'signed' } })).data.error, 'no_longer_related');
    assert.equal((await call('POST', `/api/teacher/requests/${ctx.id}/sign`, { body: { decision: 'declined', note: 'ไม่ได้เป็นที่ปรึกษาแล้ว' } })).status, 200, 'can still decline');
    await asAdmin();
    assert.equal((await imp('advisors', '', csv(['student_id,advisor_id', '64000001,teacher-001']))).status, 200);
    const actions = new Set((await call('GET', '/api/admin/audit')).data.entries.map((x) => x.action));
    assert.ok(actions.has('timetable_import') && actions.has('timetable_term'));
  });

  await check('timetable: a dean who signs is a teacher too, in the staff picker and as an advisor', async () => {
    await asAdmin();
    const eng = (await call('GET', '/api/admin/org-units')).data.units.find((u) => u.kind === 'faculty' && u.name.th === 'คณะวิศวกรรมศาสตร์').id;
    const made = await call('POST', '/api/admin/users', { body: { studentId: 'tt-dean', email: 'tt-dean@example.org', name: 'คณบดี ทดสอบตาราง', faculty: 'คณะวิศวกรรมศาสตร์', role: 'student' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const dean = made.data.user.id;
    const set = await call('POST', `/api/admin/users/${dean}/roles`, { body: { orgUnitId: eng, roles: [{ roleId: 'dean', scopeUnitId: eng }], password: 'scholaryx-admin' } });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    assert.equal((await imp('advisors', '', csv(['student_id,advisor_id', '64000001,tt-dean']))).status, 200);
    await asStudent();
    assert.deepEqual((await call('GET', '/api/me/timetable')).data.advisor, { id: dean, name: 'คณบดี ทดสอบตาราง' });
    await asStaff();
    assert.ok((await call('GET', `/api/teachers?q=${encodeURIComponent('ทดสอบตาราง')}`)).data.teachers.some((t) => t.id === dean), 'listed for staff to pick');
    await asAdmin();
    assert.equal((await imp('advisors', '', csv(['student_id,advisor_id', '64000001,teacher-001']))).status, 200);
    await call('POST', `/api/admin/users/${dean}`, { body: { active: false, password: 'scholaryx-admin' } });
    await asStaff();
    assert.ok(!(await call('GET', `/api/teachers?q=${encodeURIComponent('ทดสอบตาราง')}`)).data.teachers.some((t) => t.id === dean), 'not once turned off');
  });
}

module.exports = { timetableChecks };
