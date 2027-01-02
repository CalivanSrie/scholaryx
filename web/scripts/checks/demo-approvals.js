// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { testPort } = require('../lib/ports');
const { startServer } = require('./fuzz-server');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { positionOf } = require('../../server/lib/demo-accounts');

const PASSWORDS = { student: 'scholaryx-demo', teacher: 'scholaryx-teacher', staff: 'scholaryx-staff', approver: 'scholaryx-approver' };
const LOGINS = { student: '64000001', teacher: 'teacher-001', staff: 'staff-001', approver: 'approver-001' };
const DECIDERS = ['teacher', 'staff', 'approver'];
const NEVER = ['academics.manage', 'fees.manage', 'stats.manage', 'workflow.manage', 'staff.content', 'site.edit', 'faculty.site', 'announcements.post', 'privacy.manage', 'access.audit', 'system.mode'];
const dayFrom = (offset) => new Date(Date.now() + 7 * 36e5 + offset * 864e5).toISOString().slice(0, 10);

async function visitor(base, who) {
  const jar = new Map();
  const call = async (method, url, body) => {
    const r = await fetch(`${base}${url}`, {
      method, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
      headers: { origin: base, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    });
    for (const line of r.headers.getSetCookie()) {
      const pair = line.split(';')[0];
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const text = await r.text();
    try {
      return { status: r.status, data: JSON.parse(text) };
    } catch {
      return { status: r.status, data: {} };
    }
  };
  const first = await call('POST', `/api/auth/demo/${who}`, {});
  assert.equal(first.status, 200, `${who}: ${JSON.stringify(first.data)}`);
  if (first.data.demoPass) assert.equal((await call('POST', '/api/auth/2fa/demo-pass', {})).status, 200, who);
  const must = async (method, url, body) => {
    let r = await call(method, url, body);
    if (r.data.error === 'proof_needed') r = await call(method, url, { ...body, password: PASSWORDS[who] });
    assert.ok(r.status < 300, `${who} ${method} ${url}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
    return r.data;
  };
  return { call, must };
}

async function peopleOfPlainSite(root) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demo-plain-'));
  try {
    const file = path.join(data, 'db.json');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_')));
    const r = spawnSync(process.execPath, [path.join('scripts', 'demo-people.js')], {
      cwd: root, encoding: 'utf8', timeout: 120000,
      env: { ...env, SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: file, SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: path.join(data, 'private'), SCX_SITE_DIR: path.join(data, 'site') },
    });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    return JSON.parse(fs.readFileSync(file, 'utf8')).users;
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
  }
}

async function demoApprovalChecks({ check, root }) {
  await check('demo approvals: outside a demo site the sample people script makes no approver and gives nobody more roles', async () => {
    const users = await peopleOfPlainSite(root);
    assert.ok(users.length > 40, 'the sample people were made');
    assert.equal(users.find((u) => u.studentId === LOGINS.approver), undefined);
    assert.ok(users.every((u) => !(u.roles || []).some((a) => ['registrar', 'finance', 'dean', 'department_head', 'integrity_panel', 'special_care'].includes(a.roleId))));
  });

  const port = await testPort(undefined);
  const base = `http://127.0.0.1:${port}`;
  const server = await startServer({ root, port, env: { SCX_SITE_MODE_LOCK: 'demo', SCX_JOBS: '0', SCX_SMTP_URL: '' } });
  const read = () => JSON.parse(fs.readFileSync(path.join(path.dirname(server.dirs.db), 'demo', 'db.json'), 'utf8'));
  const people = {};
  const caseOf = async (who, id) => (await people[who].call('GET', `/api/workflow/cases/${id}`)).data.case;
  const decide = async (who, id) => {
    const c = await caseOf(who, id);
    assert.ok(c && c.can.decide, `${who} can decide ${c ? c.type : id}`);
    return (await people[who].must('POST', `/api/workflow/cases/${id}/decide`, { action: 'approve', version: c.version, note: '' })).case;
  };
  const walk = async (id, order) => {
    let c = null;
    for (const who of order) c = await decide(who, id);
    assert.equal(c.status, 'approved', `${c.type}: ${order.join(' → ')}`);
  };
  const waiting = async (who, type) => {
    const list = (await people[who].must('GET', '/api/workflow/inbox?limit=100'));
    const found = (list.items || list.cases).find((c) => c.type === type);
    assert.ok(found, `${type} waits for the ${who}`);
    return found.id;
  };
  try {
    const prepared = read();
    for (const who of Object.keys(LOGINS)) people[who] = await visitor(base, who);

    await check('demo approvals: the approver button signs in the sample approver, who holds approval rights for the whole university and no admin, content or catalogue right', async () => {
      const me = await people.approver.must('GET', '/api/me');
      assert.equal(me.user.studentId, LOGINS.approver);
      assert.equal(me.home, '/staff');
      assert.equal(me.demoAccount, true);
      assert.equal(me.demoReadOnly, undefined);
      assert.equal(me.hold, undefined);
      for (const key of ['registration.approve', 'grades.review', 'grades.approve', 'records.approve', 'records.sensitive', 'fees.confirm', 'scholarships.award', 'assist.manage', 'integrity.decide', 'transfer.approve']) {
        assert.ok(me.permissions.includes(key), key);
      }
      for (const who of ['approver', 'staff', 'teacher']) {
        const { permissions } = await people[who].must('GET', '/api/me');
        assert.deepEqual(permissions.filter((p) => p.startsWith('admin.') || NEVER.includes(p)), [], who);
      }
      const user = prepared.users.find((u) => u.studentId === LOGINS.approver);
      const top = prepared.orgUnits.find((u) => !u.parentId).id;
      assert.ok(user.roles.length && user.roles.every((a) => a.scopeUnitId === top && a.roleId !== 'admin'));
      assert.match(user.email, /@example\.edu$/);
      for (const file of ['th', 'en']) assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${file}.json`), 'utf8'))['sitemode.try.approver'], file);
    });

    await check('demo approvals: the approver account cannot be changed, the back office and locked parts stay closed to it, and it cannot edit terms, classes or enrolments', async () => {
      const id = prepared.users.find((u) => u.studentId === LOGINS.approver).id;
      const { call } = people.approver;
      for (const url of ['/api/me/password', '/api/me/2fa/setup', '/api/passkeys/register/options', '/api/me/sessions/end-others', '/api/me/delegations', '/api/admin/users', `/api/admin/users/${id}`, `/api/admin/users/${id}/roles`,
        '/api/admin/roles', '/api/site/pages', '/api/staff/announcements', '/api/admin/grades/settings', '/api/fees/settings', '/api/registration/settings', '/api/imports/grades/preview']) {
        const r = await call('POST', url, {});
        assert.deepEqual([r.status, r.data.error], [403, 'demo_locked'], url);
      }
      const section = encodeURIComponent('2569-2|CPE231|001');
      for (const url of [`/api/academics/sections/${section}/delete`, `/api/academics/sections/${section}/enrollments/u-demo-student/delete`]) {
        assert.deepEqual([(await call('POST', url, {})).status, (await call('POST', url, {})).data.error], [403, 'staff_only'], url);
      }
      assert.equal((await call('GET', '/api/admin/users')).status, 403);
      const after = read().users.find((u) => u.id === id);
      assert.equal(after.passwordHash, prepared.users.find((u) => u.id === id).passwordHash);
      assert.deepEqual(after.roles, prepared.users.find((u) => u.id === id).roles);
    });

    await check('demo approvals: no waiting case of the prepared demo waits only for people without a try button, and each of the three inboxes holds several kinds of work', async () => {
      const ids = new Map(DECIDERS.map((who) => [prepared.users.find((u) => u.studentId === LOGINS[who]).id, who]));
      const drawnByTeacherButton = new Set(prepared.users.filter((u) => positionOf(u) === 'teacher').map((u) => u.id));
      const db = read();
      const open = db.cases.filter((c) => c.status === 'pending');
      assert.ok(open.length >= 30, `${open.length} waiting cases`);
      const kinds = Object.fromEntries(DECIDERS.map((who) => [who, new Set()]));
      for (const c of open) {
        const active = c.steps.filter((s) => s.status === 'active');
        assert.ok(active.length, c.type);
        for (const step of active) {
          const able = step.assignees.filter((id) => (ids.has(id) || drawnByTeacherButton.has(id)) && id !== c.subjectUserId && id !== c.createdBy);
          assert.ok(able.length, `${c.type} ${c.reference} at ${step.stepId} waits for ${step.assignees.map((id) => db.users.find((u) => u.id === id).studentId).join(', ') || 'nobody'}`);
          able.filter((id) => ids.has(id)).forEach((id) => kinds[ids.get(id)].add(c.type));
        }
      }
      for (const who of DECIDERS) {
        assert.ok(kinds[who].size >= 5, `${who}: ${[...kinds[who]].join(', ')}`);
        for (const type of kinds[who]) assert.ok(await waiting(who, type));
      }
    });

    await check('demo approvals: an add/drop request is refused to the staff member until the course teacher signs, then approved', async () => {
      const { requests } = await people.teacher.must('GET', '/api/teacher/requests');
      const list = requests.filter((r) => r.item.id === 'add-drop' && r.status === 'submitted');
      assert.ok(list.length >= 2, `${list.length} add/drop requests to sign`);
      for (const r of list.slice(0, 2)) {
        const early = await people.staff.call('POST', `/api/staff/requests/${r.id}/status`, { status: 'approved', note: '', version: r.version });
        assert.deepEqual([early.status, early.data.error], [409, 'waiting_for_signature']);
        const seen = (await people.teacher.must('GET', `/api/teacher/requests/${r.id}`)).request;
        await people.teacher.must('POST', `/api/teacher/requests/${r.id}/sign`, { decision: 'signed', note: '', version: seen.version });
        const ready = (await people.staff.must('GET', `/api/staff/requests/${r.id}`)).request;
        assert.equal((await people.staff.must('POST', `/api/staff/requests/${r.id}/status`, { status: 'approved', note: '', version: ready.version })).request.status, 'approved');
      }
    });

    await check('demo approvals: steps that ask for a password tell the visitor the published password of the sample account and still refuse a missing or wrong one', async () => {
      for (const [who, password] of Object.entries(PASSWORDS)) assert.equal((await people[who].must('GET', '/api/me')).demoPassword, password, who);
      const id = await waiting('approver', 'fees.payment');
      const { version } = await caseOf('approver', id);
      const send = (extra) => people.approver.call('POST', `/api/workflow/cases/${id}/decide`, { action: 'approve', version, note: '', ...extra });
      assert.equal((await send({})).data.error, 'proof_needed');
      assert.equal((await send({ password: 'not the password' })).data.error, 'wrong_password');
      assert.equal((await caseOf('approver', id)).status, 'pending');
      const dialog = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'proof-dialog.js'), 'utf8');
      assert.match(dialog, /siteMode !== 'demo'\) return;/);
      const auth = fs.readFileSync(path.join(root, 'server', 'api', 'auth.js'), 'utf8');
      assert.equal(auth.split('demoPassword').length, 2);
      assert.match(auth, /demoGuard && demoGuard\.isProtected\(user\) \? \{ demoAccount: true, demoPassword:/);
    });

    await check('demo approvals: as head of department, dean, registrar and finance officer the approver carries sample work on, and work with two steps ends with the staff member', async () => {
      await walk(await waiting('approver', 'fees.payment'), ['approver']);
      await walk(await waiting('approver', 'thesis.topic'), ['approver']);
      await walk(await waiting('approver', 'grades.sheet'), ['approver', 'staff']);
      await walk(await waiting('approver', 'scholarships.application'), ['approver']);
      await walk(await waiting('approver', 'record.change'), ['approver']);
    });

    await check('demo approvals: a new leave of absence goes from the advisor to the head and the registrar, and nobody decides two steps of it', async () => {
      const sent = await people.student.must('POST', '/api/absences/me/requests', { kind: 'term_leave', termId: '2570-1', reasonCode: 'personal', note: 'x' });
      const { caseId } = (sent.request.cases || sent.request.caseIds)[0];
      await decide('teacher', caseId);
      await decide('approver', caseId);
      const c = await caseOf('approver', caseId);
      assert.ok(!c.can.decide);
      const again = await people.approver.call('POST', `/api/workflow/cases/${caseId}/decide`, { action: 'approve', version: c.version, note: '', password: PASSWORDS.approver });
      assert.deepEqual([again.status, again.data.error], [403, 'not_your_step']);
      await walk(caseId, ['staff']);
    });

    await check('demo approvals: new special assistance, blood group and integrity work a visitor sends reaches its end with the approver', async () => {
      const help = await people.student.must('POST', '/api/assistance/me/requests', { needs: ['extra_time'], extraMinutes: 30, description: 'x', validTo: dayFrom(100), consentShare: true });
      await walk(help.caseId, ['approver']);
      const blood = await people.student.must('POST', '/api/records/me/changes', { group: 'sensitive', values: { bloodGroup: 'O+' }, consent: true });
      await walk(blood.change.caseId, ['approver']);
      const report = await people.teacher.must('POST', '/api/integrity/reports', { studentId: LOGINS.student, sectionId: '2569-2|CS2101|01', kind: 'plagiarism', description: 'x' });
      const url = `/api/integrity/cases/${report.integrity.id}`;
      const { integrity } = await people.staff.must('GET', url);
      await people.staff.must('POST', `${url}/outcome`, { version: integrity.version, code: 'warning', note: 'x' });
      await walk(report.caseId, ['staff', 'approver']);
    });

    await check('demo approvals: the approver cannot approve what they sent themselves; the staff member can', async () => {
      const student = prepared.users.find((u) => u.role === 'student' && u.studentId !== LOGINS.student && u.advisorId === 'u-demo-teacher-eng'
        && !prepared.regRequests.some((r) => r.userId === u.id) && !prepared.absenceRequests.some((r) => r.userId === u.id && r.kind === 'term_leave'));
      const sent = await people.approver.must('POST', '/api/registration/office/requests', { studentId: student.studentId, termId: '2570-1', items: [{ action: 'add', sectionId: '2570-1|ACC101|01' }] });
      await decide('teacher', sent.caseId);
      const c = read().cases.find((x) => x.id === sent.caseId);
      const own = await people.approver.call('POST', `/api/workflow/cases/${sent.caseId}/decide`, { action: 'approve', version: c.version, note: '', password: PASSWORDS.approver });
      assert.deepEqual([own.status, own.data.error], [403, 'own_case']);
      assert.equal(read().cases.find((x) => x.id === sent.caseId).status, 'pending');
      await walk(sent.caseId, ['staff']);
    });
  } finally {
    await server.stop();
  }
}

module.exports = { demoApprovalChecks };
