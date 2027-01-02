'use strict';

/**
 * Roles and permissions: admin is not staff, staff see only their faculties and never handle their
 * own requests, account management with its guards, turned-off accounts, temporary passwords.
 */

const assert = require('node:assert/strict');

async function roleChecks({ check, call, upload, signIn, files, currentCookie }) {
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const asStaffAll = () => signIn('staff-001', 'scholaryx-staff');
  const asStaffEng = () => signIn('staff-002', 'scholaryx-staff2');
  const ctx = {};

  await check('roles: each role gets only its own permissions', async () => {
    await signIn('64000001', 'scholaryx-demo');
    assert.deepEqual((await call('GET', '/api/me')).data.permissions, ['requests.own']);
    await asStaffEng();
    const eng = (await call('GET', '/api/me')).data;
    assert.deepEqual(eng.permissions.sort(), ['activities.checkin', 'activities.manage', 'announcements.post', 'bookings.manage', 'docgen.issue', 'faculty.site', 'feedback.manage', 'internships.manage', 'issues.handle', 'issues.manage', 'quality.view', 'requests.own', 'scholarships.manage', 'staff.requests'], 'their own faculty page, nothing that reaches everyone');
    assert.deepEqual(eng.staffFaculties, ['คณะวิศวกรรมศาสตร์']);
    await asStaffAll();
    assert.ok((await call('GET', '/api/me')).data.permissions.includes('staff.content'));
    await asAdmin();
    const admin = (await call('GET', '/api/me')).data.permissions;
    assert.ok(admin.includes('admin.users') && !admin.includes('staff.requests'));
  });

  await check('roles: each role starts on its own page (/home, /teacher, /staff, /console)', async () => {
    const accounts = [
      ['64000001', 'scholaryx-demo', '/home'],
      ['teacher-001', 'scholaryx-teacher', '/teacher'],
      ['staff-001', 'scholaryx-staff', '/staff'],
      ['admin', 'scholaryx-admin', '/console'],
    ];
    for (const [identifier, password, home] of accounts) {
      await signIn(identifier, password);
      const login = await call('POST', '/api/auth/login', { body: { identifier, password } });
      assert.equal(login.data.home, home, `${identifier} signs in to ${home}`);
      assert.equal((await call('GET', '/api/me')).data.home, home);
      assert.equal((await call('GET', '/login')).headers.get('location'), home, 'already signed in: the sign-in page sends them home');
    }
    await signIn('teacher-001', 'scholaryx-teacher');
    assert.equal((await call('GET', '/teacher')).status, 200);
    await signIn('64000001', 'scholaryx-demo');
    assert.equal((await call('GET', '/teacher')).headers.get('location'), '/home', 'students have no teacher page');
    await asStaffAll();
    assert.equal((await call('GET', '/teacher')).headers.get('location'), '/staff');
  });

  await check('accounts: the README try-out passwords never work on a live site', async () => {
    const { isLive, isPublicPassword } = require('../../server/lib/demo-accounts');
    const at = (publicUrl) => ({ get: () => ({ site: { publicUrl } }) });
    assert.equal(isLive(at('')), false, 'trying it out on a computer');
    assert.equal(isLive(at('http://localhost:3000')), false);
    assert.equal(isLive(at('https://scholaryx.example.ac.th')), true, 'a real https address');
    assert.equal(isPublicPassword('scholaryx-admin'), true);
    assert.equal(isPublicPassword('a long password of my own'), false);
    // On this test server (not live) the demo password still signs in, as it should while trying it out.
    assert.equal((await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } })).status, 200);
  });

  await check('roles: admins do not do staff work (separate duties)', async () => {
    await asAdmin();
    assert.equal((await call('GET', '/api/staff/requests')).data.error, 'staff_only');
    assert.equal((await call('POST', '/api/staff/announcements', { body: { titleTh: 'x' } })).status, 403);
    assert.equal((await call('GET', '/staff')).headers.get('location'), '/console', 'back to their own start page');
  });

  await check('roles: students and staff cannot reach the admin back office', async () => {
    for (const [who, home] of [[() => signIn('64000001', 'scholaryx-demo'), '/home'], [asStaffAll, '/staff']]) {
      await who();
      assert.equal((await call('GET', '/api/admin/users')).data.error, 'admin_only');
      assert.equal((await call('POST', '/api/admin/users', { body: { studentId: 'x123', role: 'admin' } })).status, 403);
      assert.equal((await call('GET', '/api/admin/settings')).status, 403);
      assert.equal((await call('GET', '/console')).headers.get('location'), home);
    }
  });

  await check('accounts: admin adds a student in another faculty; temporary password must be changed first', async () => {
    await asAdmin();
    const bad = await call('POST', '/api/admin/users', { body: { studentId: '!', email: 'no', name: '', role: 'boss' } });
    assert.equal(bad.status, 400);
    assert.deepEqual(Object.keys(bad.data.fields).sort(), ['email', 'name', 'role', 'studentId']);
    const made = await call('POST', '/api/admin/users', {
      body: { studentId: '66001234', email: 'nida.b@example.org', name: 'นิดา บริหาร', faculty: 'คณะบริหารธุรกิจ', role: 'student' },
    });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal(made.data.user.mustChangePassword, true);
    assert.ok(made.data.temporaryPassword.length >= 12);
    ctx.studentId = made.data.user.id;
    ctx.temp = made.data.temporaryPassword;
    assert.equal((await call('POST', '/api/admin/users', { body: { studentId: '66001235', email: 'NIDA.B@example.org', name: 'x', role: 'student' } })).data.error, 'email_taken');
    assert.equal((await call('POST', '/api/admin/users', { body: { studentId: '66001234', email: 'n2@example.org', name: 'x', role: 'student' } })).data.error, 'student_id_taken');

    await signIn('66001234', ctx.temp);
    assert.equal((await call('GET', '/api/home')).data.error, 'password_change_required');
    assert.equal((await call('GET', '/home')).headers.get('location'), '/profile');
    assert.equal((await call('GET', '/api/me')).data.user.mustChangePassword, true);
    const weak = await call('POST', '/api/me/password', { body: { current: ctx.temp, next: 'my66001234x' } });
    assert.equal(weak.data.detail, 'looks_like_account');
    assert.equal((await call('POST', '/api/me/password', { body: { current: 'wrong-password', next: 'Strong-Pass-2026' } })).data.error, 'wrong_password');
    assert.equal((await call('POST', '/api/me/password', { body: { current: ctx.temp, next: 'Strong-Pass-2026' } })).status, 200);
    assert.equal((await call('GET', '/api/home')).status, 200);
    const created = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: 'transcript-th' } });
    const items = created.status === 201 ? null : (await call('GET', '/api/items?kind=issued')).data.items;
    ctx.otherRequest = created.status === 201 ? created.data.request.id
      : (await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: items[0].id } })).data.request.id;
    assert.ok(ctx.otherRequest);
    const up = await upload(`/api/requests/${ctx.otherRequest}/files`, files.PDF.ok, 'บัตร.pdf');
    assert.equal(up.status, 201);
    ctx.otherFile = up.data.file.id;
  });

  await check('scope: staff only see, open and handle students of their own faculties', async () => {
    await asStaffEng();
    const list = (await call('GET', '/api/staff/requests?status=')).data.requests;
    assert.ok(list.length > 0, 'sees engineering requests');
    assert.ok(list.every((r) => r.student.faculty === 'คณะวิศวกรรมศาสตร์'));
    assert.ok(!list.some((r) => r.id === ctx.otherRequest));
    assert.equal((await call('GET', `/api/staff/requests/${ctx.otherRequest}`)).status, 404);
    assert.equal((await call('POST', `/api/staff/requests/${ctx.otherRequest}/status`, { body: { status: 'processing' } })).status, 404);
    assert.equal((await upload(`/api/staff/requests/${ctx.otherRequest}/files`, files.PDF.ok, 'x.pdf')).status, 404);
    assert.equal((await call('GET', `/api/files/${ctx.otherFile}`)).status, 404);
    const counts = (await call('GET', '/api/staff/summary')).data.counts;
    await asStaffAll();
    const all = (await call('GET', '/api/staff/requests?status=')).data.requests;
    assert.ok(all.some((r) => r.id === ctx.otherRequest), 'all-faculty staff see it');
    assert.equal((await call('GET', `/api/files/${ctx.otherFile}`, { raw: true })).status, 200);
    const allCounts = (await call('GET', '/api/staff/summary')).data.counts;
    assert.ok(allCounts.submitted > counts.submitted, 'counts follow the faculties too');
  });

  await check('scope: announcements to everyone and the document list need an all-faculty staff account', async () => {
    await asStaffEng();
    assert.equal((await call('POST', '/api/staff/announcements', { body: { titleTh: 'ประกาศ', titleEn: 'Notice' } })).data.error, 'everyone_not_allowed');
    assert.equal((await call('GET', '/api/staff/items')).status, 403);
  });

  await check('own requests: staff see their own request but cannot handle it', async () => {
    await asStaffAll();
    const items = (await call('GET', '/api/items?kind=form')).data.items;
    let own;
    for (const item of items) {
      const r = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } });
      if (r.status === 201) {
        own = r.data.request;
        break;
      }
    }
    const listed = (await call('GET', '/api/staff/requests?status=')).data.requests.find((r) => r.id === own.id);
    assert.equal(listed.own, true);
    assert.equal((await call('POST', `/api/staff/requests/${own.id}/status`, { body: { status: 'approved' } })).data.error, 'own_request');
    assert.equal((await upload(`/api/staff/requests/${own.id}/files`, files.PDF.ok, 'self.pdf')).data.error, 'own_request');
  });

  await check('accounts: nobody changes their own role or turns themselves off', async () => {
    await asAdmin();
    const me = (await call('GET', '/api/me')).data.user;
    assert.equal((await call('POST', `/api/admin/users/${me.id}`, { body: { role: 'student' } })).data.error, 'cannot_change_self');
    assert.equal((await call('POST', `/api/admin/users/${me.id}`, { body: { active: false } })).data.error, 'cannot_change_self');
    assert.equal((await call('POST', `/api/admin/users/${me.id}/password`, { body: {} })).data.error, 'cannot_change_self');
    assert.equal((await call('POST', `/api/admin/users/${me.id}`, { body: { name: 'วิชัย ดูแลระบบ' } })).status, 200, 'own name is fine');
  });

  await check('accounts: a staff account needs faculties; a new role applies at once and signs them out', async () => {
    await asAdmin();
    const noScope = await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { role: 'staff', staffFaculties: [] } });
    assert.equal(noScope.data.fields.staffFaculties, 'required');
    await signIn('66001234', 'Strong-Pass-2026');
    const studentCookie = await call('GET', '/api/me');
    assert.equal(studentCookie.status, 200);
    await asAdmin();
    const unproven = await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { role: 'staff', staffFaculties: ['คณะบริหารธุรกิจ'] } });
    assert.equal(unproven.data.error, 'proof_needed', 'a new role needs the admin password again');
    const promoted = await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { role: 'staff', staffFaculties: ['คณะบริหารธุรกิจ'], password: 'scholaryx-admin' } });
    assert.equal(promoted.data.user.role, 'staff');
    await signIn('66001234', 'Strong-Pass-2026');
    const list = (await call('GET', '/api/staff/requests?status=')).data.requests;
    assert.ok(list.every((r) => r.student.faculty === 'คณะบริหารธุรกิจ'));
    assert.ok(list.some((r) => r.id === ctx.otherRequest && r.own === true), 'sees own request, marked as own');
    await asAdmin();
    await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { role: 'student', password: 'scholaryx-admin' } });
  });

  await check('accounts: turning an account off signs it out at once and blocks sign-in', async () => {
    await signIn('66001234', 'Strong-Pass-2026');
    const theirSession = currentCookie();
    assert.equal((await call('GET', '/api/me')).status, 200);
    await asAdmin();
    assert.equal((await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { active: false, password: 'scholaryx-admin' } })).data.user.active, false);
    assert.equal((await call('GET', '/api/me', { headers: { Cookie: theirSession } })).status, 401, 'old session no longer works');
    const login = await call('POST', '/api/auth/login', { body: { identifier: '66001234', password: 'Strong-Pass-2026' } });
    assert.equal(login.data.error, 'account_disabled');
    await asAdmin();
    assert.equal((await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { active: true } })).data.error, 'proof_needed');
    assert.equal((await call('POST', `/api/admin/users/${ctx.studentId}`, { body: { active: true, password: 'scholaryx-admin' } })).data.user.active, true);
    await signIn('66001234', 'Strong-Pass-2026');
    assert.equal((await call('GET', '/api/me')).status, 200);
  });

  await check('accounts: a password reset makes a new temporary password and ends the old one', async () => {
    await asAdmin();
    assert.equal((await call('POST', `/api/admin/users/${ctx.studentId}/password`, { body: {} })).data.error, 'proof_needed', 'a reset needs the admin password');
    const reset = await call('POST', `/api/admin/users/${ctx.studentId}/password`, { body: { password: 'scholaryx-admin' } });
    assert.ok(reset.data.temporaryPassword);
    assert.equal((await call('POST', '/api/auth/login', { body: { identifier: '66001234', password: 'Strong-Pass-2026' } })).status, 401);
    await signIn('66001234', reset.data.temporaryPassword);
    assert.equal((await call('GET', '/api/me')).data.user.mustChangePassword, true);
  });

  await check('accounts: every change and every refusal is in the change history', async () => {
    await asAdmin();
    const entries = (await call('GET', '/api/admin/audit')).data.entries;
    const actions = new Set(entries.map((e) => e.action));
    for (const a of ['user_created', 'user_updated', 'user_password_reset', 'password_changed', 'access_denied']) assert.ok(actions.has(a), `${a} not in: ${JSON.stringify(entries.map((e) => e.action).reduce((m, x) => ({ ...m, [x]: (m[x] || 0) + 1 }), {}))}`);
    assert.ok(entries.some((e) => e.action === 'user_updated' && /role: student → staff/.test(e.name)));
  });

  await check('passwords: short, common or account-like passwords are refused', async () => {
    const { passwordProblem } = require('../../server/lib/password');
    assert.equal(passwordProblem('short'), 'too_short');
    assert.equal(passwordProblem('password123'), 'too_common');
    assert.equal(passwordProblem('aaaaaaaaaaaa'), 'too_common');
    assert.equal(passwordProblem('x64000001yz', { studentId: '64000001' }), 'looks_like_account');
    assert.equal(passwordProblem('Strong-Pass-2026', { studentId: '64000001', email: 'jirayu.j@x.org' }), null);
  });

  await check('passwords: a demo password from the README cannot be chosen (a live site refuses it at sign-in)', async () => {
    const { passwordProblem } = require('../../server/lib/password');
    assert.equal(passwordProblem('scholaryx-admin'), 'too_common');
    assert.equal(passwordProblem('scholaryx-teacher2', { studentId: 'teacher-002' }), 'too_common');
  });
}

module.exports = { roleChecks };
