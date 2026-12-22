'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { startServer, send } = require('./fuzz-server');
const { testPort } = require('../lib/ports');

const ENG = 'คณะวิศวกรรมศาสตร์';
const LOGINS = {
  student: ['64000001', 'scholaryx-demo'],
  teacher: ['teacher-001', 'scholaryx-teacher'],
  teacher3: ['teacher-003', 'scholaryx-teacher3'],
  teacherBus: ['teacher-002', 'scholaryx-teacher2'],
  staff: ['staff-001', 'scholaryx-staff'],
  staffEng: ['staff-002', 'scholaryx-staff2'],
  admin: ['admin', 'scholaryx-admin'],
};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
const DAY = 864e5;

function pagesOf(root) {
  const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
  const block = source.slice(source.indexOf('const PAGES = {'), source.indexOf('\n};', source.indexOf('const PAGES = {')));
  const out = [];
  for (const line of block.split('\n')) {
    const m = /^\s+'(\/[^']*)': \{(.*)\},?$/.exec(line);
    if (!m) continue;
    const needs = /needs: (\[[^\]]*\]|'[^']*'|\(on\))/.exec(m[2]);
    out.push({ path: m[1], auth: /auth: true/.test(m[2]), open: /open: true/.test(m[2]), students: /students: true/.test(m[2]), needs: needs ? needs[1] : null });
  }
  return out;
}

async function loadMenus(root) {
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
}

async function openWorld(root, { env = {} } = {}) {
  const port = await testPort(process.env.SCX_E2E_PORT, 'SCX_E2E_PORT');
  const server = await startServer({ root, port, env: { SCX_JOBS: '0', ...env } });
  const cookies = new Map();
  const passwords = new Map(Object.values(LOGINS));
  const names = Object.fromEntries(Object.entries(LOGINS).map(([k, [id]]) => [k, id]));

  async function request(who, method, url, body, headers = {}) {
    const upload = Buffer.isBuffer(body);
    const res = await send(port, {
      method,
      path: url,
      body,
      timeout: 30000,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': upload ? 'application/octet-stream' : 'application/json' }),
        ...(upload ? { 'X-Scholaryx-Upload': '1' } : {}),
        ...(cookies.has(who) && cookies.get(who).size ? { Cookie: [...cookies.get(who)].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...headers,
      },
    });
    for (const line of [].concat(res.headers['set-cookie'] || [])) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      if (at < 1) continue;
      if (!cookies.has(who)) cookies.set(who, new Map());
      const value = pair.slice(at + 1);
      if (value && !/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(line)) cookies.get(who).set(pair.slice(0, at), value);
      else cookies.get(who).delete(pair.slice(0, at));
    }
    if (res.status >= 500 || res.status === 0) throw new Error(`${method} ${url} as ${who}: ${res.status} ${res.error || ''} ${res.text.slice(0, 300)}\n${server.state.log.slice(-1500)}`);
    return { status: res.status, data: res.data || {}, text: res.text, headers: res.headers };
  }
  const need = (res, status = 200) => {
    assert.equal(res.status, status, JSON.stringify(res.data).slice(0, 600));
    return res.data;
  };
  const backups = new Map();
  async function signIn(who, password = passwords.get(who)) {
    cookies.delete(who);
    const res = await request(who, 'POST', '/api/auth/login', { identifier: who, password });
    assert.equal(res.status, 200, `${who} signs in: ${JSON.stringify(res.data)}`);
    if (res.data.twoFactor === true) {
      const codes = backups.get(who) || [];
      assert.ok(codes.length, `${who} has a backup code for the second step`);
      const second = await request(who, 'POST', '/api/auth/2fa', { code: codes.shift() });
      assert.equal(second.status, 200, `${who} second step: ${JSON.stringify(second.data)}`);
    }
    assert.ok(cookies.has(who) && cookies.get(who).has('scx_sid'), `${who} gets a session cookie`);
    return res.data;
  }
  async function twoStep(who) {
    const totp = require('../../server/lib/totp');
    const setup = need(await request(who, 'POST', '/api/me/2fa/setup', { password: passwords.get(who) }));
    const on = need(await request(who, 'POST', '/api/me/2fa/enable', { code: totp.codeAt(setup.secret) }));
    backups.set(who, [...on.backupCodes]);
    return on;
  }
  const proved = (who, body = {}) => ({ ...body, password: passwords.get(who) });
  const me = async (who) => need(await request(who, 'GET', '/api/me'));
  const audit = async () => need(await request(names.admin, 'GET', '/api/admin/audit')).entries;
  let unitList = null;
  async function units() {
    if (!unitList) {
      if (!cookies.has(names.admin)) await signIn(names.admin);
      unitList = need(await request(names.admin, 'GET', '/api/admin/org-units'));
    }
    return unitList;
  }
  async function unitNamed(th) {
    const u = (await units()).units.find((x) => x.name && x.name.th === th);
    assert.ok(u, `unit ${th}`);
    return u.id;
  }

  return { server, port, request, need, signIn, twoStep, backups, proved, me, audit, units, unitNamed, names, passwords, cookies, stop: () => server.stop() };
}

async function journey(root, check, label, steps, { jobs = false } = {}) {
  let w;
  await check(`e2e ${label}: a fresh sample university starts`, async () => {
    w = await openWorld(root, { env: { SCX_JOBS: jobs ? '1' : '0' } });
  });
  if (!w) return;
  try {
    await steps(w);
  } finally {
    await w.stop();
  }
}

async function pageSweep(w, root, who) {
  const { menuFor } = await loadMenus(root);
  const me = await w.me(who);
  const branding = w.need(await w.request(who, 'GET', '/api/branding'));
  const on = new Set(branding.features || []);
  const featureOn = (key) => (Array.isArray(key) ? key.some((k) => on.has(k)) : on.has(key));
  const menu = menuFor(me, { featureOn });
  const pages = pagesOf(root);
  const known = new Set(pages.map((p) => p.path));
  const opened = new Map();
  const open = async (p) => {
    if (!opened.has(p)) {
      const res = await w.request(who, 'GET', p, undefined, { Accept: 'text/html' });
      opened.set(p, res);
    }
    return opened.get(p);
  };
  const problems = [];
  for (const item of menu.items) {
    if (!item.href || item.action) continue;
    const p = item.href.split('#')[0];
    if (!known.has(p)) {
      problems.push(`menu item ${item.id} points to ${p}, which is not a page`);
      continue;
    }
    const res = await open(p);
    if (res.status !== 200 || !/text\/html/.test(res.headers['content-type'] || '') || !/<html/i.test(res.text)) problems.push(`menu item ${item.id} (${p}) answers ${res.status} ${res.headers.location || ''}`);
  }
  const perms = new Set(me.permissions || []);
  for (const page of pages) {
    if (page.path.includes(':')) continue;
    const res = await open(page.path);
    if (![200, 302, 303, 404].includes(res.status) && !(page.students && res.status === 403 && /students_only/.test(res.text))) problems.push(`${page.path} answers ${res.status}`);
    if (res.status === 200 && !/<html/i.test(res.text)) problems.push(`${page.path} answers 200 without a page`);
    if (page.needs && page.needs !== '(on)') {
      const list = JSON.parse(page.needs.replace(/'/g, '"'));
      const may = [].concat(list).some((p) => perms.has(p));
      if (!may && res.status === 200) problems.push(`${page.path} opens for ${who} without ${page.needs}`);
    }
    if (page.auth && res.status === 200 && page.path !== '/profile') {
      const back = await w.request(who, 'GET', '/api/me');
      if (back.status !== 200) problems.push(`${page.path} opened but /api/me says ${back.status}`);
    }
  }
  const notes = w.need(await w.request(who, 'GET', '/api/notifications'));
  for (const n of notes.items || []) {
    if (!n.href) continue;
    const p = n.href.split(/[?#]/)[0];
    if (!known.has(p)) problems.push(`notification ${n.kind} points to ${p}, which is not a page`);
    else if ((await open(p)).status !== 200) problems.push(`notification ${n.kind} points to ${p}, which answers ${(await open(p)).status}`);
  }
  assert.deepEqual(problems, []);
  return { me, menu, opened };
}


const isoDay = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const nextWeekday = (from = 3) => {
  for (let i = from; i < from + 7; i += 1) {
    const d = new Date(Date.now() + i * DAY);
    if (d.getUTCDay() >= 1 && d.getUTCDay() <= 5) return d.toISOString().slice(0, 10);
  }
  return isoDay(from);
};
const idem = () => crypto.randomUUID();

async function roomFor(w, { requiresApproval = false, code = `E2E-${crypto.randomBytes(3).toString('hex').toUpperCase()}` } = {}) {
  const staff = w.names.staff;
  const unitId = await w.unitNamed(ENG);
  const managerIds = requiresApproval ? [(await w.me(staff)).user.id] : [];
  const out = w.need(await w.request(staff, 'POST', '/api/bookings/office/resources', {
    unitId, kind: 'room', code, name: { en: 'Group study room', th: 'ห้องติวกลุ่ม' }, room: 'EN-205', building: 'EN', capacity: 12,
    audience: 'all', requiresApproval, managerIds, rules: { days: [1, 2, 3, 4, 5, 6, 7], opensAt: '08:00', closesAt: '20:00', minMinutes: 30, maxMinutes: 240, leadDays: 60, noticeHours: 0 },
  }), 201);
  return out.resource;
}

async function openCall(w, { committee = [] } = {}) {
  const staff = w.names.staff;
  const unitId = await w.unitNamed(ENG);
  const made = w.need(await w.request(staff, 'POST', '/api/scholarships/office/calls', {
    unitId, code: `E2E${crypto.randomBytes(2).toString('hex').toUpperCase()}`, name: { en: 'Merit scholarship', th: 'ทุนเรียนดี' }, sponsor: 'Alumni', kind: 'grant',
    amountSatang: 500000, awards: 2, opensOn: isoDay(-1), closesOn: isoDay(30), committeeIds: committee, minReviews: committee.length || 1, idemKey: idem(),
  }), 201).call;
  return w.need(await w.request(staff, 'POST', `/api/scholarships/office/calls/${made.id}/publish`, { version: made.version })).call;
}

async function studentJourney({ check, root }) {
  await journey(root, check, 'student', async (w) => {
    const { request, need, signIn, names, proved } = w;
    const S = names.student;
    let home;
    let exportId;
    await check('e2e student: signs in with the student number and lands on the student home with the requests that need them', async () => {
      const login = await signIn(S);
      assert.equal(login.home || '/home', '/home');
      const page = await request(S, 'GET', '/home', undefined, { Accept: 'text/html' });
      assert.equal(page.status, 200);
      home = need(await request(S, 'GET', '/api/home'));
      assert.equal(home.user.studentId, S);
      assert.equal(home.counts.attention, 1);
      assert.ok(home.announcements.length >= 1);
      const ask = need(await request(S, 'POST', '/api/data-export/me', { idemKey: idem() }), 201);
      exportId = ask.export.id;
      assert.equal(ask.export.status, 'queued');
    });

    await check('e2e student: a request sent back is fixed and sent again; it leaves the attention list and staff see it as re-sent', async () => {
      const list = need(await request(S, 'GET', '/api/requests')).requests;
      const back = list.find((r) => r.status === 'attention');
      assert.ok(back && back.note, 'the staff message shows');
      need(await request(S, 'POST', `/api/requests/${back.id}/resubmit`, { message: 'Signed page 2 now' }));
      assert.equal(need(await request(S, 'GET', '/api/home')).counts.attention, 0);
      await signIn(names.staff);
      const notes = need(await request(names.staff, 'GET', '/api/notifications')).items;
      assert.ok(notes.some((n) => n.kind === 'resubmitted' && n.requestId === back.id), JSON.stringify(notes.slice(0, 3)));
      const queue = need(await request(names.staff, 'GET', '/api/staff/requests'));
      assert.ok(JSON.stringify(queue).includes(back.id));
    });

    await check('e2e student: asks for a document, staff start it, attach the issued file and approve; the student follows each step, is told, and downloads it', async () => {
      const items = need(await request(S, 'GET', '/api/items')).items;
      const item = items.find((i) => i.id === 'general-petition');
      assert.ok(item);
      const made = need(await request(S, 'POST', '/api/requests', { itemId: item.id, contact: { phone: '+66812345678', email: 'jirayu.j@example.edu' } }), 201).request;
      assert.equal(made.status, 'submitted');
      const id = made.id;
      const staff = names.staff;
      const seen = need(await request(staff, 'GET', `/api/staff/requests/${id}`));
      assert.equal(seen.request.status, 'submitted');
      need(await request(staff, 'POST', `/api/staff/requests/${id}/status`, { status: 'processing' }));
      assert.equal(need(await request(S, 'GET', `/api/requests/${id}`)).request.status, 'processing');
      need(await request(staff, 'POST', `/api/staff/requests/${id}/files`, PDF, { 'X-File-Name': 'certificate.pdf' }), 201);
      const now = need(await request(staff, 'GET', `/api/staff/requests/${id}`)).request;
      const done = need(await request(staff, 'POST', `/api/staff/requests/${id}/status`, proved(staff, { status: 'approved', version: now.version })));
      assert.equal(done.request.status, 'approved');
      const mine = need(await request(S, 'GET', `/api/requests/${id}`)).request;
      assert.equal(mine.status, 'approved');
      const issued = mine.files.find((f) => f.kind === 'issued');
      assert.ok(issued, JSON.stringify(mine.files));
      const file = await request(S, 'GET', `/api/files/${issued.id}`);
      assert.equal(file.status, 200);
      assert.ok(file.text.startsWith('%PDF'));
      const notes = need(await request(S, 'GET', '/api/notifications')).items;
      assert.ok(notes.some((n) => n.kind === 'status' && n.requestId === id && n.status === 'approved'), JSON.stringify(notes.slice(0, 4)));
      assert.equal((await request(names.staffEng, 'GET', `/api/files/${issued.id}`)).status, 401);
    });

    await check('e2e student: books a room staff opened, sees it in their bookings and staff see it in the office; someone else cannot take the same time', async () => {
      await signIn(names.staff);
      const room = await roomFor(w);
      const rooms = need(await request(S, 'GET', '/api/bookings/resources')).items;
      assert.ok(rooms.some((r) => r.id === room.id));
      const date = nextWeekday();
      const made = need(await request(S, 'POST', '/api/bookings', { resourceId: room.id, date, start: '10:00', end: '11:00', purpose: 'Study group for CPE231' }), 201).booking;
      assert.equal(made.status, 'approved');
      const mine = need(await request(S, 'GET', '/api/bookings/me'));
      assert.ok(JSON.stringify(mine).includes(made.id));
      const office = need(await request(names.staff, 'GET', '/api/bookings/office/bookings'));
      assert.ok(JSON.stringify(office).includes(made.id));
      await signIn(names.teacher);
      const clash = await request(names.teacher, 'POST', '/api/bookings', { resourceId: room.id, date, start: '10:30', end: '11:30', purpose: 'Office hours' });
      assert.equal(clash.status, 409, JSON.stringify(clash.data));
      const free = need(await request(names.teacher, 'GET', `/api/bookings/resources/${room.id}/availability?from=${date}&to=${date}`));
      assert.ok(!JSON.stringify(free).includes('Study group'), 'another person does not see the purpose');
    });

    await check('e2e student: applies for a scholarship staff opened; the committee teacher sees the application to score and staff see it in the office', async () => {
      await signIn(names.teacher);
      const teacherId = (await w.me(names.teacher)).user.id;
      const call = await openCall(w, { committee: [teacherId] });
      const calls = need(await request(S, 'GET', '/api/scholarships/calls')).items;
      assert.ok(calls.some((c) => c.id === call.id));
      const draft = need(await request(S, 'POST', '/api/scholarships/applications', { callId: call.id, shareGpax: true, idemKey: idem() }), 201).application;
      const sent = need(await request(S, 'POST', `/api/scholarships/applications/${draft.id}/submit`, { version: draft.version })).application;
      assert.notEqual(sent.status, 'draft');
      const mine = need(await request(S, 'GET', '/api/scholarships/me'));
      assert.ok(JSON.stringify(mine).includes(draft.id));
      const office = need(await request(names.staff, 'GET', `/api/scholarships/office/calls/${call.id}/applications`));
      assert.ok(JSON.stringify(office).includes(draft.id));
      const review = need(await request(names.teacher, 'GET', `/api/scholarships/office/applications/${draft.id}`));
      assert.ok(review.application);
    });

    await check('e2e student: their grades, timetable and registration show the sections they study', async () => {
      const mine = need(await request(S, 'GET', '/api/academics/mine'));
      assert.ok(mine.enrolled.some((s) => s.courseCode === 'CPE231'));
      const reg = need(await request(S, 'GET', '/api/registration/me'));
      assert.ok(reg.enrolled.some((s) => s.courseCode === 'CPE231'));
      need(await request(S, 'GET', '/api/grades/me'));
    });

    await check('e2e student: cannot reach staff, teacher or admin work, or another person\'s things', async () => {
      for (const [url, codes] of [
        ['/api/staff/requests', [403]], ['/api/admin/users', [403]], ['/api/admin/audit', [403]], ['/api/academics/terms', [403]], ['/api/teacher/requests', [403]],
        ['/api/bookings/office/bookings', [403, 404]], ['/api/scholarships/office/calls', [403, 404]], ['/api/dashboard', [403, 404]], ['/api/class-lists', [403, 404]],
      ]) {
        const r = await request(S, 'GET', url);
        assert.ok(codes.includes(r.status), `${url}: ${r.status}`);
      }
      assert.deepEqual(need(await request(S, 'GET', '/api/grades/sections')).sections || [], []);
      const staffOwn = need(await request(names.staff, 'POST', '/api/requests', { itemId: 'student-status', contact: { phone: '+66811111111', email: 'somsri.t@example.edu' } }), 201).request;
      assert.equal((await request(S, 'GET', `/api/requests/${staffOwn.id}`)).status, 404);
      for (const p of ['/staff', '/console', '/dashboard', '/backups']) {
        const r = await request(S, 'GET', p, undefined, { Accept: 'text/html' });
        assert.equal(r.status, 302, p);
        assert.equal(r.headers.location, '/home', p);
      }
    });

    await check('e2e student: every menu item opens a page, every page answers without an error, and the bell links to pages', async () => {
      await pageSweep(w, root, S);
    });

    await check('e2e student: downloads their own data once the export is ready (password asked)', async () => {
      let cur;
      for (let i = 0; i < 90; i += 1) {
        cur = need(await request(S, 'GET', '/api/data-export/me')).current;
        if (cur && cur.status !== 'queued' && cur.status !== 'building') break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      assert.equal(cur && cur.id, exportId);
      assert.equal(cur.status, 'ready', JSON.stringify(cur));
      assert.equal((await request(S, 'POST', `/api/data-export/me/${exportId}/download`, {})).status, 403);
      const zip = await request(S, 'POST', `/api/data-export/me/${exportId}/download`, proved(S));
      assert.equal(zip.status, 200);
      assert.match(zip.headers['content-type'], /zip/);
    });
  }, { jobs: true });
}


async function account(w, login) {
  const list = w.need(await w.request(w.names.admin, 'GET', `/api/admin/users?q=${encodeURIComponent(login)}`));
  const found = (list.users || list.items || []).find((u) => u.studentId === login);
  assert.ok(found, `account ${login}`);
  return found;
}

async function giveRoles(w, login, extra) {
  const A = w.names.admin;
  const u = await account(w, login);
  const held = (u.roles || []).map((r) => ({ roleId: r.roleId, scopeUnitId: r.scopeUnitId === undefined ? null : r.scopeUnitId }));
  const res = await w.request(A, 'POST', `/api/admin/users/${u.id}/roles`, w.proved(A, { orgUnitId: u.orgUnitId, roles: [...held, ...extra] }));
  return { user: u, res };
}

async function onServer(w, root, cases) {
  const { confirmOnServer } = require('../lib/grant-keeper');
  await w.server.halt();
  confirmOnServer(root, w.server.env, cases.map((c) => c.reference));
  await w.server.restart();
}

async function gradeOffice(w, root) {
  const { waitingCases, serverCases } = require('../lib/grant-keeper');
  await w.signIn(w.names.admin);
  const eng = await w.unitNamed(ENG);
  const top = (await w.units()).rootId;
  const head = await giveRoles(w, w.names.teacher3, [{ roleId: 'department_head', scopeUnitId: eng }]);
  assert.equal(head.res.status, 200, JSON.stringify(head.res.data));
  const reg = await giveRoles(w, w.names.staffEng, [{ roleId: 'registrar', scopeUnitId: top }]);
  assert.equal(reg.res.status, 200, JSON.stringify(reg.res.data));
  const refs = [...serverCases(head.res), ...serverCases(reg.res)];
  assert.ok(refs.length >= 1, `the first holders of the grade rights wait for the server: ${JSON.stringify(head.res.data.grant)} ${JSON.stringify(reg.res.data.grant)}`);
  await onServer(w, root, refs);
  const later = [...waitingCases(head.res), ...waitingCases(reg.res)].filter((c) => !c.server);
  assert.deepEqual(later, [], 'nothing else waits');
  for (const who of [w.names.teacher3, w.names.staffEng]) {
    await w.signIn(who);
    const me = await w.me(who);
    if (me.needsTwoFactorSetup) {
      assert.equal((await w.request(who, 'GET', '/api/workflow/inbox')).data.error, 'two_factor_setup_required');
      await w.twoStep(who);
      await w.signIn(who);
    }
  }
  assert.ok((await w.me(w.names.teacher3)).permissions.includes('grades.review'));
  assert.ok((await w.me(w.names.staffEng)).permissions.includes('grades.approve'));
  return { head, reg };
}

async function decideCase(w, who, caseId, action = 'approve', note = '') {
  const seen = w.need(await w.request(who, 'GET', `/api/workflow/cases/${caseId}`));
  return w.request(who, 'POST', `/api/workflow/cases/${caseId}/decide`, w.proved(who, { action, version: seen.case.version, ...(note ? { note } : {}) }));
}

async function teacherJourney({ check, root }) {
  await journey(root, check, 'teacher', async (w) => {
    const { request, need, signIn, names, proved } = w;
    const T = names.teacher;
    const S = names.student;
    const SEC = '2569-2|CPE231|001';
    const sec = encodeURIComponent(SEC);
    await check('e2e teacher: signs in, lands on the teacher home and sees the sections they teach', async () => {
      const login = await signIn(T);
      await signIn(S);
      const me = await w.me(T);
      assert.equal(me.home, '/teacher');
      assert.equal(me.teaches, true);
      assert.equal((await request(T, 'GET', '/teacher', undefined, { Accept: 'text/html' })).status, 200);
      assert.equal((await request(T, 'GET', '/home', undefined, { Accept: 'text/html' })).headers.location, '/teacher');
      const mine = need(await request(T, 'GET', '/api/academics/mine'));
      assert.ok(mine.teaching.some((x) => x.id === SEC), JSON.stringify(mine.teaching).slice(0, 300));
      assert.ok(login);
    });

    await check('e2e teacher: opens a QR check-in, the student checks in with the code, and both see the mark', async () => {
      const opened = need(await request(T, 'POST', `/api/attendance/sections/${sec}/sessions`, { mode: 'qr' }), 201);
      const session = opened.session || opened;
      const code = need(await request(T, 'GET', `/api/attendance/sessions/${session.id}/code`));
      assert.ok(code.url.startsWith('/attend?'));
      const page = await request(S, 'GET', code.url, undefined, { Accept: 'text/html' });
      assert.equal(page.status, 200);
      need(await request(S, 'POST', '/api/attendance/check-in', { code: code.code }));
      const seen = need(await request(T, 'GET', `/api/attendance/sessions/${session.id}`));
      assert.ok(JSON.stringify(seen).includes('64000001'), JSON.stringify(seen).slice(0, 400));
      const mine = need(await request(S, 'GET', '/api/attendance/me'));
      assert.ok(JSON.stringify(mine).includes('CPE231'), JSON.stringify(mine).slice(0, 400));
      assert.equal((await request(names.teacherBus, 'GET', `/api/attendance/sessions/${session.id}`)).status, 401);
      await signIn(names.teacherBus);
      assert.equal((await request(names.teacherBus, 'GET', `/api/attendance/sessions/${session.id}`)).status, 404);
    });

    await check('e2e teacher: a student asks them to sign a request for their course; they are told, sign it, and staff can approve only after that', async () => {
      const options = need(await request(S, 'GET', '/api/me/signer-options'));
      const course = options.courses.find((c) => c.sectionId === SEC);
      const teacher = course && course.teachers.find((t) => t.name && t.id);
      assert.ok(teacher, JSON.stringify(options).slice(0, 400));
      const tid = (await w.me(T)).user.id;
      const r = need(await request(S, 'GET', '/api/requests')).requests.find((x) => x.item.id === 'add-drop' && x.status === 'submitted');
      assert.ok(r);
      need(await request(S, 'POST', `/api/requests/${r.id}/signers`, { userId: tid, relation: 'course', sectionId: SEC }));
      const notes = need(await request(T, 'GET', '/api/notifications')).items;
      assert.ok(notes.some((n) => n.kind === 'to_sign' && n.requestId === r.id), JSON.stringify(notes).slice(0, 300));
      const list = need(await request(T, 'GET', '/api/teacher/requests'));
      assert.equal(list.counts.waiting, 1);
      await signIn(names.staff);
      const early = await request(names.staff, 'POST', `/api/staff/requests/${r.id}/status`, proved(names.staff, { status: 'approved', version: need(await request(names.staff, 'GET', `/api/staff/requests/${r.id}`)).request.version }));
      assert.ok(early.status >= 400 && early.status < 500, `approved before the teacher signed: ${early.status}`);
      const one = need(await request(T, 'GET', `/api/teacher/requests/${r.id}`)).request;
      need(await request(T, 'POST', `/api/teacher/requests/${r.id}/sign`, proved(T, { decision: 'signed', version: one.version })));
      const back = need(await request(S, 'GET', `/api/requests/${r.id}`)).request;
      assert.ok(back.signers.some((x) => x.userId === tid && x.status === 'signed'), JSON.stringify(back.signers));
      assert.ok(need(await request(S, 'GET', '/api/notifications')).items.some((n) => n.kind === 'signed' && n.requestId === r.id));
      const now = need(await request(names.staff, 'GET', `/api/staff/requests/${r.id}`)).request;
      const done = need(await request(names.staff, 'POST', `/api/staff/requests/${r.id}/status`, proved(names.staff, { status: 'approved', version: now.version })));
      assert.equal(done.request.status, 'approved');
    });

    await check('e2e teacher: the admin imports a new advisor; the teacher sees the advisee and the student sees the advisor', async () => {
      const A = names.admin;
      const T3 = names.teacher3;
      await signIn(A);
      await signIn(T3);
      const token = need(await request(A, 'POST', '/api/proof/token', proved(A, { purpose: 'timetable_import' })));
      const csv = Buffer.from('student_id,advisor_id\n64000001,teacher-003\n');
      const imported = need(await request(A, 'POST', '/api/admin/timetable/import/advisors', csv, { 'X-File-Name': 'advisors.csv', 'x-scholaryx-proof-token': token.token }));
      assert.equal(imported.counts.advisors, 1);
      assert.equal(need(await request(T3, 'GET', '/api/advisors/advisees')).total, 0, 'the link waits for a confirmation first');
      assert.equal(need(await request(T, 'GET', '/api/advisors/advisees')).total, 0, 'the former advisor no longer advises');
      const waiting = imported.grant.waiting.cases.filter((c) => c.server || !c.confirmers);
      assert.ok(waiting.length, JSON.stringify(imported.grant));
      await onServer(w, root, waiting);
      const advisees = need(await request(T3, 'GET', '/api/advisors/advisees'));
      assert.ok(JSON.stringify(advisees).includes('64000001'), JSON.stringify(advisees).slice(0, 300));
      const mine = need(await request(S, 'GET', '/api/advisors/me'));
      assert.ok(JSON.stringify(mine).includes('teacher-003') || JSON.stringify(mine).includes((await w.me(T3)).user.name), JSON.stringify(mine).slice(0, 300));
      assert.ok(need(await request(T3, 'GET', '/api/me')).advisors.advising);
    });

    await check('e2e teacher: enters a grade and submits with their password; the head of department reviews, the registrar approves (two other people), and the student then sees it', async () => {
      await gradeOffice(w, root);
      await signIn(T);
      await signIn(S);
      const before = need(await request(S, 'GET', '/api/grades/me'));
      assert.ok(!JSON.stringify(before).includes('CPE231'), 'nothing before it is approved');
      const view = need(await request(T, 'GET', `/api/grades/sheets/${sec}`));
      const entry = view.entries.find((e) => e.studentId === S);
      need(await request(T, 'PUT', `/api/grades/sheets/${sec}/entries`, { sheetVersion: view.sheet.version, items: [{ userId: entry.userId, version: entry.version, letter: 'A' }] }));
      assert.ok(!JSON.stringify(need(await request(S, 'GET', '/api/grades/me'))).includes('CPE231'), 'a draft is never shown');
      const ready = need(await request(T, 'GET', `/api/grades/sheets/${sec}`));
      assert.equal((await request(T, 'POST', `/api/grades/sheets/${sec}/submit`, { version: ready.sheet.version, digest: ready.currentDigest })).status, 403);
      const sent = need(await request(T, 'POST', `/api/grades/sheets/${sec}/submit`, proved(T, { version: ready.sheet.version, digest: ready.currentDigest })), 202);
      const caseId = sent.caseId || (sent.sheet && sent.sheet.caseId);
      assert.ok(caseId, JSON.stringify(sent).slice(0, 300));
      const own = await decideCase(w, T, caseId);
      assert.ok([403, 404, 409].includes(own.status), `the teacher decides their own sheet: ${own.status}`);
      const inbox = need(await request(names.teacher3, 'GET', '/api/workflow/inbox'));
      assert.ok(JSON.stringify(inbox).includes(caseId), 'the head sees it in the inbox');
      need(await decideCase(w, names.teacher3, caseId));
      const twice = await decideCase(w, names.teacher3, caseId);
      assert.ok([403, 404, 409].includes(twice.status), `the reviewer approves too: ${twice.status}`);
      need(await decideCase(w, names.staffEng, caseId));
      const after = need(await request(S, 'GET', '/api/grades/me'));
      assert.ok(JSON.stringify(after).includes('CPE231') && JSON.stringify(after).includes('"A"'), JSON.stringify(after.terms).slice(0, 400));
      const sheet = need(await request(T, 'GET', `/api/grades/sheets/${sec}`)).sheet;
      assert.equal(sheet.status, 'published');
      const log = await w.audit();
      assert.ok(log.some((e) => /grade/.test(e.action)), 'the grade steps are in the change history');
    });

    await check('e2e teacher: cannot reach staff or admin work, other teachers\' sections, or a student\'s request they were not asked to sign', async () => {
      for (const [url, codes] of [['/api/staff/requests', [403]], ['/api/admin/users', [403]], ['/api/admin/audit', [403]], ['/api/bookings/office/bookings', [403, 404]], ['/api/dashboard', [403, 404]]]) {
        const r = await request(T, 'GET', url);
        assert.ok(codes.includes(r.status), `${url}: ${r.status}`);
      }
      const other = need(await request(names.teacherBus, 'GET', '/api/grades/sections'));
      assert.ok(!JSON.stringify(other).includes('CPE231'));
      assert.equal((await request(names.teacherBus, 'GET', `/api/grades/sheets/${sec}`)).status, 404);
      const r = need(await request(S, 'GET', '/api/requests')).requests.find((x) => x.status === 'processing');
      assert.equal((await request(T, 'GET', `/api/teacher/requests/${r.id}`)).status, 404);
      for (const p of ['/staff', '/console', '/dashboard']) {
        const res = await request(T, 'GET', p, undefined, { Accept: 'text/html' });
        assert.equal(res.status, 302, p);
        assert.equal(res.headers.location, '/teacher', p);
      }
    });

    await check('e2e teacher: every menu item opens a page, every page answers without an error, and the bell links to pages; the same for the head of department and the registrar', async () => {
      await pageSweep(w, root, T);
      const head = await pageSweep(w, root, names.teacher3);
      assert.ok(head.menu.items.some((i) => i.href === '/grade-office'), JSON.stringify(head.menu.items.map((i) => i.href)));
      const reg = await pageSweep(w, root, names.staffEng);
      assert.ok(reg.menu.items.some((i) => i.href === '/grade-office'), JSON.stringify(reg.menu.items.map((i) => i.href)));
    });
  });
}


async function newPerson(w, login, { role = 'student', faculty = ENG, extra = {} } = {}) {
  const A = w.names.admin;
  const body = { studentId: login, email: `${login}@example.edu`, name: `E2E ${login}`, role, faculty, ...extra };
  if (role === 'staff' && !body.staffFaculties) body.staffFaculties = [faculty];
  const made = w.need(await w.request(A, 'POST', '/api/admin/users', w.proved(A, body)), 201);
  assert.ok(made.temporaryPassword, 'a temporary password is shown once');
  await w.signIn(login, made.temporaryPassword);
  const first = await w.me(login);
  assert.equal(first.user.mustChangePassword, true);
  assert.equal((await w.request(login, 'GET', '/home', undefined, { Accept: 'text/html' })).headers.location, '/profile');
  const next = `River-stone-2569-${crypto.randomBytes(6).toString('hex')}`;
  w.need(await w.request(login, 'POST', '/api/me/password', { current: made.temporaryPassword, next }));
  w.passwords.set(login, next);
  await w.signIn(login);
  return made.user;
}

async function staffJourney({ check, root }) {
  await journey(root, check, 'staff', async (w) => {
    const { request, need, signIn, names, proved } = w;
    const ST = names.staff;
    const S = names.student;
    const CONTACT = { phone: '+66812345678', email: 'jirayu.j@example.edu' };
    await check('e2e staff: signs in, lands on the staff page and sees the request queue and the approvals inbox', async () => {
      await signIn(ST);
      await signIn(S);
      const me = await w.me(ST);
      assert.equal(me.home, '/staff');
      assert.equal((await request(ST, 'GET', '/staff', undefined, { Accept: 'text/html' })).status, 200);
      const summary = need(await request(ST, 'GET', '/api/staff/summary'));
      assert.ok(summary.counts.submitted >= 1);
      const queue = need(await request(ST, 'GET', '/api/staff/requests?status=submitted'));
      assert.ok((queue.requests || queue.items).length >= 1);
      const inbox = need(await request(ST, 'GET', '/api/workflow/inbox'));
      assert.ok(inbox.items.some((i) => i.type === 'requests.document'));
    });

    await check('e2e staff: takes a request, asks the student a question, sends it back with a note; the student is told and sees what to fix', async () => {
      const r = need(await request(S, 'POST', '/api/requests', { itemId: 'general-petition', contact: CONTACT }), 201).request;
      const me = (await w.me(ST)).user;
      need(await request(ST, 'POST', `/api/staff/requests/${r.id}/assign`, { to: 'me' }));
      need(await request(ST, 'POST', `/api/staff/requests/${r.id}/status`, { status: 'processing' }));
      need(await request(ST, 'POST', `/api/staff/requests/${r.id}/messages`, { text: 'Which term is this for?' }));
      const bare = await request(ST, 'POST', `/api/staff/requests/${r.id}/status`, { status: 'attention' });
      assert.equal(bare.status, 400, 'a send-back needs a note');
      need(await request(ST, 'POST', `/api/staff/requests/${r.id}/status`, { status: 'attention', note: 'Please attach the signed page' }));
      const home = need(await request(S, 'GET', '/api/home'));
      assert.equal(home.counts.attention, 2);
      const notes = need(await request(S, 'GET', '/api/notifications')).items.filter((n) => n.requestId === r.id);
      assert.ok(notes.some((n) => n.kind === 'message'), JSON.stringify(notes));
      assert.ok(notes.some((n) => n.kind === 'status' && n.status === 'attention'), JSON.stringify(notes));
      const mine = need(await request(S, 'GET', `/api/requests/${r.id}`)).request;
      assert.equal(mine.note, 'Please attach the signed page');
      assert.equal(mine.assignee && mine.assignee.id, me.id, 'the student sees who handles it');
    });

    await check('e2e staff: never handles their own request (four eyes), all-faculty staff see every faculty, and a staff member of one faculty cannot see another faculty\'s students', async () => {
      await signIn(names.admin);
      await newPerson(w, 'e2e-bus-01', { faculty: 'คณะบริหารธุรกิจ' });
      const busReq = need(await request('e2e-bus-01', 'POST', '/api/requests', { itemId: 'general-petition', contact: { phone: '+66812340000', email: 'e2e-bus-01@example.edu' } }), 201).request;
      await signIn(names.staffEng);
      assert.equal((await request(names.staffEng, 'GET', `/api/staff/requests/${busReq.id}`)).status, 404);
      assert.ok(!JSON.stringify(need(await request(names.staffEng, 'GET', '/api/staff/requests'))).includes(busReq.id));
      assert.equal(need(await request(ST, 'GET', `/api/staff/requests/${busReq.id}`)).request.id, busReq.id);
      const own = need(await request(ST, 'POST', '/api/requests', { itemId: 'general-petition', contact: { phone: '+66811111111', email: 'somsri.t@example.edu' } }), 201).request;
      const start = await request(ST, 'POST', `/api/staff/requests/${own.id}/status`, { status: 'processing' });
      assert.equal(start.status, 403, JSON.stringify(start.data));
      const log = await w.audit();
      assert.ok(log.some((e) => e.action === 'denied' || /own_request/.test(JSON.stringify(e))), 'the refusal is in the change history');
    });

    await check('e2e staff: posts an announcement; the student sees it on the home page and in the bell, and reads it', async () => {
      const made = need(await request(ST, 'POST', '/api/staff/announcements', { titleTh: 'ปิดอาคารวันเสาร์', titleEn: 'Building closed on Saturday', bodyTh: 'อาคาร EN ปิดซ่อม', bodyEn: 'EN building is closed for repairs', important: true, idemKey: idem() }), 201);
      const id = (made.announcement || made).id;
      const home = need(await request(S, 'GET', '/api/home'));
      assert.ok(home.announcements.some((a) => a.id === id));
      const bell = need(await request(S, 'GET', '/api/notifications'));
      assert.ok(bell.items.some((n) => n.kind === 'announcement' && n.href.includes(id)));
      need(await request(S, 'POST', `/api/announcements/${id}/read`, {}));
      const one = need(await request(S, 'GET', `/api/announcements/${id}`));
      assert.ok((one.announcement || one).readAt);
    });

    await check('e2e staff: a room that needs approval — the student\'s booking waits, staff approve it in the inbox, the student is told; staff cannot approve their own booking', async () => {
      const room = await roomFor(w, { requiresApproval: true });
      const date = nextWeekday(4);
      const b = need(await request(S, 'POST', '/api/bookings', { resourceId: room.id, date, start: '13:00', end: '14:00', purpose: 'Project meeting' }), 201).booking;
      assert.equal(b.status, 'pending');
      const inbox = need(await request(ST, 'GET', '/api/workflow/inbox'));
      const item = inbox.items.find((i) => i.id === b.caseId);
      assert.ok(item, 'the booking waits in the inbox');
      need(await decideCase(w, ST, b.caseId));
      const mine = need(await request(S, 'GET', `/api/bookings/me/${b.id}`));
      assert.equal((mine.booking || mine).status, 'approved');
      const bell = need(await request(S, 'GET', '/api/notifications'));
      assert.ok(bell.items.some((n) => /booking/.test(n.kind)), JSON.stringify(bell.items.map((n) => n.kind)));
      const own = need(await request(ST, 'POST', '/api/bookings', { resourceId: room.id, date, start: '15:00', end: '16:00', purpose: 'Staff meeting' }), 201).booking;
      assert.equal(own.status, 'pending');
      const self = await decideCase(w, ST, own.caseId);
      assert.ok([403, 404, 409].includes(self.status), `staff approves own booking: ${self.status} ${JSON.stringify(self.data)}`);
    });

    await check('e2e staff: imports scholarship calls from a CSV (preview, then save with the password) and opens one for students', async () => {
      const unit = (await w.units()).units.find((u) => u.name && u.name.th === ENG);
      const csv = Buffer.from(`code,name_en,name_th,sponsor,kind,amount,awards,opens_on,closes_on,term,unit\nE2E-IMP-01,Imported grant,ทุนนำเข้า,Alumni,grant,3000.00,2,${isoDay(-1)},${isoDay(20)},,${unit.code}\n`);
      const preview = need(await request(ST, 'POST', '/api/imports/scholarship-calls/preview', csv, { 'X-File-Name': 'calls.csv' }));
      assert.ok(preview.token, JSON.stringify(preview).slice(0, 400));
      assert.equal((await request(ST, 'POST', '/api/imports/scholarship-calls/commit', { token: preview.token })).status, 403);
      const saved = need(await request(ST, 'POST', '/api/imports/scholarship-calls/commit', proved(ST, { token: preview.token })));
      assert.ok(JSON.stringify(saved).includes('1'), JSON.stringify(saved).slice(0, 300));
      const calls = need(await request(ST, 'GET', '/api/scholarships/office/calls'));
      const call = (calls.items || []).find((c) => c.code === 'E2E-IMP-01');
      assert.ok(call, JSON.stringify(calls).slice(0, 300));
      assert.ok(!need(await request(S, 'GET', '/api/scholarships/calls')).items.some((c) => c.code === 'E2E-IMP-01'), 'a draft is not shown');
      const early = await request(ST, 'POST', `/api/scholarships/office/calls/${call.id}/publish`, { version: call.version });
      assert.equal(early.data.error, 'committee_not_allowed', 'a call needs its committee before it opens');
      const tid = (await account(w, names.teacher)).id;
      const edited = need(await request(ST, 'PUT', `/api/scholarships/office/calls/${call.id}`, { version: call.version, committeeIds: [tid], minReviews: 1 })).call;
      need(await request(ST, 'POST', `/api/scholarships/office/calls/${call.id}/publish`, { version: edited.version }));
      assert.ok(need(await request(S, 'GET', '/api/scholarships/calls')).items.some((c) => c.code === 'E2E-IMP-01'));
    });

    await check('e2e staff: cannot reach admin work, grade or record rights they do not hold', async () => {
      for (const [url, codes] of [['/api/admin/users', [403]], ['/api/admin/audit', [403]], ['/api/admin/features', [403]], ['/api/admin/backups', [403]], ['/api/access-log', [403, 404]], ['/api/grades/students?q=64000001', [403, 404]], ['/api/dashboard', [403, 404]]]) {
        const r = await request(ST, 'GET', url);
        assert.ok(codes.includes(r.status), `${url}: ${r.status}`);
      }
      for (const p of ['/console', '/backups', '/dashboard']) {
        const res = await request(ST, 'GET', p, undefined, { Accept: 'text/html' });
        assert.equal(res.status, 302, p);
        assert.equal(res.headers.location, '/staff', p);
      }
    });

    await check('e2e staff: every menu item opens a page, every page answers without an error, and the bell links to pages', async () => {
      await pageSweep(w, root, ST);
      await pageSweep(w, root, names.staffEng);
    });
  });
}


async function adminJourney({ check, root }) {
  await journey(root, check, 'admin', async (w) => {
    const { request, need, signIn, names, proved } = w;
    const A = names.admin;
    const S = names.student;
    await check('e2e admin: signs in, lands on the back office and holds no staff, teacher or grade work', async () => {
      await signIn(A);
      await signIn(S);
      const me = await w.me(A);
      assert.equal(me.home, '/console');
      assert.equal((await request(A, 'GET', '/console', undefined, { Accept: 'text/html' })).status, 200);
      for (const [url, codes] of [['/api/staff/requests', [403]], ['/api/teacher/requests', [403]], ['/api/grades/students?q=64000001', [403, 404]], ['/api/access-log', [403]]]) {
        const r = await request(A, 'GET', url);
        assert.ok(codes.includes(r.status), `${url}: ${r.status}`);
      }
      const self = await request(A, 'POST', `/api/admin/users/${me.user.id}/roles`, proved(A, { orgUnitId: (await w.units()).rootId, roles: [{ roleId: 'student', scopeUnitId: null }] }));
      assert.equal(self.status, 403);
    });

    await check('e2e admin: adds a staff account only with the password, the person must change the temporary password, and the change history names it', async () => {
      const body = { studentId: 'e2e-audit-01', email: 'e2e-audit-01@example.edu', name: 'E2E Auditor', role: 'staff', faculty: ENG, staffFaculties: [ENG] };
      const bare = await request(A, 'POST', '/api/admin/users', body);
      assert.equal(bare.status, 403, JSON.stringify(bare.data));
      assert.ok(['proof_needed', 'password_needed'].includes(bare.data.error) || /proof|password/.test(bare.data.error), bare.data.error);
      await newPerson(w, 'e2e-audit-01', { role: 'staff', faculty: ENG });
      const found = need(await request(A, 'GET', '/api/admin/users?q=e2e-audit-01'));
      assert.ok(JSON.stringify(found).includes('e2e-audit-01'));
      assert.ok((await w.audit()).some((e) => /user_(created|added)/.test(e.action) && e.name.includes('e2e-audit-01')), 'the account is in the change history');
    });

    await check('e2e admin: makes a role for the access log and gives it; the first holder is confirmed on the server, then the holder sees who opened a student\'s scholarship application and the student sees it too', async () => {
      const L = 'e2e-audit-01';
      if ((await w.me(L)).needsTwoFactorSetup) {
        await w.twoStep(L);
        await signIn(L);
      }
      need(await request(A, 'POST', '/api/admin/roles', proved(A, { id: 'e2e_auditor', name: { en: 'Access auditor', th: 'ผู้ตรวจการเข้าถึง' }, permissions: ['requests.own', 'access.audit'] })), 201);
      const top = (await w.units()).rootId;
      const given = await giveRoles(w, L, [{ roleId: 'e2e_auditor', scopeUnitId: top }]);
      assert.equal(given.res.status, 200, JSON.stringify(given.res.data));
      const { serverCases } = require('../lib/grant-keeper');
      const cases = serverCases(given.res);
      assert.ok(cases.length, JSON.stringify(given.res.data.grant));
      assert.equal((await request(L, 'GET', '/api/access-log')).status, 401, 'a role change signs the person out');
      await onServer(w, root, cases);
      await signIn(L);
      assert.ok((await w.me(L)).permissions.includes('access.audit'));
      await signIn(names.staff);
      await signIn(names.teacher);
      const call = await openCall(w, { committee: [(await account(w, names.teacher)).id] });
      const draft = need(await request(S, 'POST', '/api/scholarships/applications', { callId: call.id, idemKey: idem() }), 201).application;
      need(await request(S, 'POST', `/api/scholarships/applications/${draft.id}/submit`, { version: draft.version }));
      need(await request(names.staff, 'GET', `/api/scholarships/office/applications/${draft.id}`));
      let log;
      for (let i = 0; i < 20; i += 1) {
        log = need(await request(L, 'GET', '/api/access-log'));
        if (JSON.stringify(log).includes('scholarships.application')) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(JSON.stringify(log).includes('scholarships.application'), JSON.stringify(log).slice(0, 500));
      const mine = need(await request(S, 'GET', '/api/privacy/views'));
      assert.ok(JSON.stringify(mine).includes('scholarships.application'), JSON.stringify(mine).slice(0, 500));
      assert.equal((await request(A, 'GET', '/api/access-log')).status, 403, 'the admin still cannot read it');
    });

    await check('e2e admin: turning an account off signs the person out and stops sign-in; turning it on lets them back', async () => {
      const u = await account(w, names.staffEng);
      await signIn(names.staffEng);
      need(await request(A, 'POST', `/api/admin/users/${u.id}`, proved(A, { active: false })));
      assert.equal((await request(names.staffEng, 'GET', '/api/me')).status, 401);
      const tried = await request(names.staffEng, 'POST', '/api/auth/login', { identifier: names.staffEng, password: w.passwords.get(names.staffEng) });
      assert.notEqual(tried.status, 200);
      need(await request(A, 'POST', `/api/admin/users/${u.id}`, proved(A, { active: true })));
      await signIn(names.staffEng);
    });

    await check('e2e admin: switches room bookings off (password asked) — pages, menu items and routes are gone for everyone — and back on', async () => {
      assert.equal((await request(A, 'POST', '/api/admin/features', { changes: { bookings: false } })).status, 403);
      need(await request(A, 'POST', '/api/admin/features', proved(A, { changes: { bookings: false } })));
      try {
        assert.equal((await request(S, 'GET', '/bookings', undefined, { Accept: 'text/html' })).status, 404);
        assert.equal((await request(S, 'GET', '/api/bookings/resources')).status, 404);
        assert.ok(!need(await request(S, 'GET', '/api/branding')).features.includes('bookings'));
        const sweep = await pageSweep(w, root, S);
        assert.ok(!sweep.menu.items.some((i) => i.href === '/bookings'));
        assert.ok((await w.audit()).some((e) => e.action === 'features_changed'));
      } finally {
        need(await request(A, 'POST', '/api/admin/features', proved(A, { changes: { bookings: true } })));
      }
      assert.equal((await request(S, 'GET', '/bookings', undefined, { Accept: 'text/html' })).status, 200);
      assert.equal((await request(S, 'GET', '/api/bookings/resources')).status, 200);
    });

    await check('e2e admin: runs a backup with the password, tests it, and sees both in the list', async () => {
      assert.equal((await request(A, 'POST', '/api/admin/backups/run', {})).status, 403);
      const run = need(await request(A, 'POST', '/api/admin/backups/run', proved(A)));
      const id = run.backup.id;
      let list;
      for (let i = 0; i < 40; i += 1) {
        list = need(await request(A, 'GET', '/api/admin/backups'));
        if (!list.running) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      const row = list.items.find((b) => b.id === id);
      assert.ok(row, JSON.stringify(list).slice(0, 400));
      const tested = need(await request(A, 'POST', `/api/admin/backups/${id}/test`, proved(A)));
      assert.ok(tested.test, JSON.stringify(tested).slice(0, 300));
      assert.equal((await request(names.staff, 'GET', '/api/admin/backups')).status, 403);
    });

    await check('e2e admin: refused staff and admin attempts by others are in the change history, and the admin sees their own sign-ins', async () => {
      await request(S, 'GET', '/api/admin/users');
      const log = await w.audit();
      assert.ok(log.some((e) => e.action === 'access_denied' || e.action === 'denied' || /admin_only|forbidden/.test(JSON.stringify(e))), JSON.stringify(log.slice(0, 3)));
      const mine = need(await request(A, 'GET', '/api/me/sign-ins'));
      assert.ok(JSON.stringify(mine).length > 20);
    });

    await check('e2e admin: every menu item opens a page, every page answers without an error, and the bell links to pages', async () => {
      await pageSweep(w, root, A);
      await pageSweep(w, root, 'e2e-audit-01');
    });
  });
}


async function executiveJourney({ check, root }) {
  await journey(root, check, 'executive', async (w) => {
    const { request, need, signIn, names, proved } = w;
    const A = names.admin;
    const E = 'e2e-exec-01';
    let eng;
    let other;
    await check('e2e executive: the admin makes an executive role (dashboard and statistics export) and gives it for one faculty to a new account', async () => {
      await signIn(A);
      eng = await w.unitNamed(ENG);
      other = await w.unitNamed('คณะบริหารธุรกิจ');
      need(await request(A, 'POST', '/api/admin/roles', proved(A, { id: 'e2e_exec', name: { en: 'Faculty executive', th: 'ผู้บริหารคณะ' }, permissions: ['requests.own', 'dashboard.view', 'stats.export'] })), 201);
      await newPerson(w, E, { role: 'teacher', faculty: ENG, extra: { confirmSameName: true } });
      const given = await giveRoles(w, E, [{ roleId: 'e2e_exec', scopeUnitId: eng }]);
      assert.equal(given.res.status, 200, JSON.stringify(given.res.data));
      await signIn(E);
      const me = await w.me(E);
      assert.ok(me.permissions.includes('dashboard.view') && me.permissions.includes('stats.export'), JSON.stringify(me.permissions));
      assert.ok(me.dashboard && me.dashboard.view, JSON.stringify(me.dashboard));
    });

    await check('e2e executive: opens the dashboard for their faculty and downloads a figure as CSV; another faculty is not found and the student cannot open it', async () => {
      assert.equal((await request(E, 'GET', '/dashboard', undefined, { Accept: 'text/html' })).status, 200);
      const board = need(await request(E, 'GET', '/api/dashboard'));
      assert.ok(JSON.stringify(board).includes(eng), JSON.stringify(board).slice(0, 500));
      const key = (board.metrics || board.items || []).map((m) => m.key).find(Boolean) || 'students.active';
      const one = await request(E, 'GET', `/api/dashboard/metrics/${key}?unitId=${encodeURIComponent(eng)}`);
      assert.ok([200, 403].includes(one.status), `${key}: ${one.status} ${JSON.stringify(one.data).slice(0, 200)}`);
      const active = need(await request(E, 'GET', `/api/dashboard/metrics/students.active?unitId=${encodeURIComponent(eng)}`));
      assert.ok(active, 'students.active');
      const csv = await request(E, 'GET', `/api/dashboard/metrics/students.active.csv?unitId=${encodeURIComponent(eng)}`);
      assert.equal(csv.status, 200, csv.text.slice(0, 200));
      assert.match(csv.headers['content-type'], /csv/);
      const far = await request(E, 'GET', `/api/dashboard/metrics/students.active?unitId=${encodeURIComponent(other)}`);
      assert.equal(far.status, 404, JSON.stringify(far.data));
      await signIn(names.student);
      assert.ok([403, 404].includes((await request(names.student, 'GET', '/api/dashboard')).status));
      assert.equal((await request(names.student, 'GET', '/dashboard', undefined, { Accept: 'text/html' })).status, 302);
    });

    await check('e2e executive: exports a standard statistics template for their faculty, and the export is in the change history', async () => {
      assert.equal((await request(E, 'GET', '/stats-export', undefined, { Accept: 'text/html' })).status, 200);
      const list = need(await request(E, 'GET', '/api/stats/templates'));
      const t = list.templates.find((x) => x.code === 'STUDENTS_BY_PROGRAM') || list.templates[0];
      assert.ok(t, JSON.stringify(list).slice(0, 300));
      const preview = await request(E, 'POST', `/api/stats/templates/${t.id}/preview`, { unitId: eng });
      assert.equal(preview.status, 200, JSON.stringify(preview.data).slice(0, 300));
      const file = await request(E, 'POST', `/api/stats/templates/${t.id}/export`, { unitId: eng });
      assert.equal(file.status, 200, file.text.slice(0, 300));
      assert.match(file.headers['content-disposition'] || '', /attachment/);
      const far = await request(E, 'POST', `/api/stats/templates/${t.id}/export`, { unitId: other });
      assert.ok([403, 404].includes(far.status), `another faculty: ${far.status}`);
      assert.ok((await w.audit()).some((e) => e.action === 'stats_exported' && e.name.includes(t.code)));
    });

    await check('e2e executive: holds no student data, staff work or admin work', async () => {
      for (const [url, codes] of [['/api/staff/requests', [403]], ['/api/admin/users', [403]], ['/api/grades/students?q=64000001', [403, 404]], ['/api/access-log', [403]], ['/api/records/u-demo-student', [403, 404]]]) {
        const r = await request(E, 'GET', url);
        assert.ok(codes.includes(r.status), `${url}: ${r.status}`);
      }
    });

    await check('e2e executive: every menu item opens a page, every page answers without an error, and the bell links to pages', async () => {
      const { menu } = await pageSweep(w, root, E);
      for (const href of ['/dashboard', '/stats-export']) assert.ok(menu.items.some((i) => i.href === href), href);
    });
  });
}


async function inlineStyleChecks({ check, root }) {
  await check('e2e pages: h() gives a style through the element\'s style object, never the style attribute the page rules block, so week grids and indents are placed', async () => {
    const source = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'dom.js'), 'utf8');
    const made = [];
    const fake = {
      createElement: (tag) => {
        const el = {
          tag, attrs: {}, style: { cssText: '' }, dataset: {}, children: [],
          setAttribute(k, v) { this.attrs[k] = v; },
          addEventListener() {},
          append(...c) { this.children.push(...c); },
        };
        made.push(el);
        return el;
      },
      createTextNode: (text) => ({ text }),
    };
    const before = { document: globalThis.document, Node: globalThis.Node };
    globalThis.document = fake;
    globalThis.Node = class {};
    try {
      const { h } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
      const el = h('div', { class: 'wk-track', style: '--wk-lanes:2;grid-column:3 / 5' });
      assert.equal(el.attrs.style, undefined, 'no style attribute');
      assert.equal(el.style.cssText, '--wk-lanes:2;grid-column:3 / 5');
    } finally {
      globalThis.document = before.document;
      globalThis.Node = before.Node;
    }
    const csp = fs.readFileSync(path.join(root, 'server', 'lib', 'security.js'), 'utf8');
    assert.ok(!/style-src[^;"]*'unsafe-inline'/.test(csp), 'the page rules still block inline styles');
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js')) files.push(p);
      }
    };
    walk(path.join(root, 'public', 'js'));
    const bad = files.filter((f) => /setAttribute\(\s*['"]style['"]/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
    assert.deepEqual(bad, [], 'no script sets the style attribute');
  });
}


async function advisorLink(w, root, pairs) {
  const A = w.names.admin;
  await w.signIn(A);
  const token = w.need(await w.request(A, 'POST', '/api/proof/token', w.proved(A, { purpose: 'timetable_import' })));
  const csv = Buffer.from(`student_id,advisor_id\n${pairs.map((p) => p.join(',')).join('\n')}\n`);
  const imported = w.need(await w.request(A, 'POST', '/api/admin/timetable/import/advisors', csv, { 'X-File-Name': 'advisors.csv', 'x-scholaryx-proof-token': token.token }));
  const waiting = ((imported.grant && imported.grant.waiting && imported.grant.waiting.cases) || []).filter((c) => c.server || !c.confirmers);
  if (waiting.length) await onServer(w, root, waiting);
  return imported;
}

async function registrationJourney({ check, root }) {
  await journey(root, check, 'registration', async (w) => {
    const { request, need, signIn, names, proved } = w;
    const S = names.student;
    const T = names.teacher;
    const R = names.staffEng;
    const TERM = '2570-1';
    const sections = [];
    await check('e2e registration: the registrar opens a new term with a registration window, three courses and their sections', async () => {
      await gradeOffice(w, root);
      await advisorLink(w, root, [[S, T]]);
      for (const who of [S, T]) await signIn(who);
      await signIn(R);
      const now = need(await request(S, 'GET', '/api/academics/mine')).enrolled.find((x) => x.courseCode === 'CPE231');
      const eng = now.unitId;
      need(await request(R, 'POST', '/api/academics/terms', { year: 2570, code: '1', name: { en: 'Semester 1/2570', th: 'ภาคเรียนที่ 1/2570' }, kind: 'regular', startsOn: isoDay(20), endsOn: isoDay(140), status: 'registration' }));
      for (const kind of ['registration', 'add_drop']) need(await request(R, 'POST', '/api/academics/events', { termId: TERM, kind, name: { en: kind, th: kind }, startsOn: isoDay(-1), endsOn: isoDay(10) }));
      for (const [i, code] of ['E2E101', 'E2E102', 'E2E103'].entries()) {
        need(await request(R, 'POST', '/api/academics/courses', { code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits: 3, creditPattern: '3(3-0-6)', unitId: eng }));
        const made = need(await request(R, 'POST', '/api/academics/sections', { termId: TERM, courseCode: code, section: '01', teachers: [T], seats: 30, schedule: [{ day: i + 1, start: '09:00', end: '12:00', room: `EN-50${i}` }], unitId: eng }));
        assert.deepEqual(made.section.teacherIds, [(await account(w, T)).id]);
        sections.push(made.section.id);
      }
      assert.equal(sections.length, 3);
    });

    await check('e2e registration: the student finds the sections, fills the cart and sends it; the advisor then the registrar approve; the student is enrolled and the teacher sees them', async () => {
      const found = need(await request(S, 'GET', `/api/registration/sections?termId=${TERM}&q=E2E`));
      for (const id of sections) assert.ok(JSON.stringify(found).includes(id), JSON.stringify(found).slice(0, 300));
      const cart = need(await request(S, 'PUT', '/api/registration/me/cart', { termId: TERM, version: 0, items: sections.map((sectionId) => ({ action: 'add', sectionId })) })).cart;
      assert.deepEqual(cart.exceptions || [], [], JSON.stringify(cart).slice(0, 400));
      const sent = need(await request(S, 'POST', '/api/registration/me/cart/submit', { termId: TERM, version: cart.version, digest: cart.digest }), 202);
      const req = sent.request || sent;
      assert.ok(req.caseId, JSON.stringify(sent).slice(0, 400));
      const advisorInbox = need(await request(T, 'GET', '/api/workflow/inbox'));
      assert.ok(advisorInbox.items.some((i) => i.id === req.caseId), 'the advisor sees it');
      const peek = await request(R, 'GET', `/api/workflow/cases/${req.caseId}`);
      if (peek.status === 200) assert.ok((await decideCase(w, R, req.caseId)).status >= 400, 'the registrar cannot skip the advisor');
      else assert.equal(peek.status, 404);
      need(await decideCase(w, T, req.caseId));
      need(await decideCase(w, R, req.caseId));
      const mine = need(await request(S, 'GET', `/api/registration/me?termId=${TERM}`));
      assert.equal(mine.enrolled.filter((x) => sections.includes(x.sectionId)).length, 3, JSON.stringify(mine).slice(0, 500));
      assert.equal(mine.totalCredits, 9);
      const teaching = need(await request(T, 'GET', `/api/grades/sections?termId=${TERM}`));
      assert.ok(teaching.items.some((x) => sections.includes(x.sectionId) && x.students === 1), JSON.stringify(teaching).slice(0, 400));
      const tt = need(await request(S, 'GET', `/api/academics/mine?termId=${TERM}`));
      assert.ok(tt.enrolled.some((x) => sections.includes(x.id)));
    });

    await check('e2e registration: every page answers for the student, the advisor and the registrar after registration', async () => {
      await pageSweep(w, root, S);
      await pageSweep(w, root, T);
      await pageSweep(w, root, R);
    });
  });
}

module.exports = { inlineStyleChecks, studentJourney, registrationJourney, teacherJourney, staffJourney, adminJourney, executiveJourney, newPerson, giveRoles, gradeOffice, openWorld, pagesOf, pageSweep, journey, LOGINS, PDF, DAY, ENG };
