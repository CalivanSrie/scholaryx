'use strict';

/**
 * API fuzz check: every route in server/api/*.js, as every role and signed out, with valid input and
 * with input no screen would send (wrong types, odd Unicode, long text, broken JSON, odd addresses,
 * duplicated query values, wrong content types, bad files), plus ten identical writes at once.
 *
 * It fails on: any 5xx; a request that takes over 5 s; an error printed by the server; the server
 * stopping; a role getting a 2xx where server/lib/access.js says no; an error that is not { error: code };
 * a public page that breaks after something was saved; parallel writes that leave the data wrong.
 *
 * Opt-in, because it sends thousands of requests:  SCX_FUZZ=1 npm run check
 * On its own, with a report:                       node scripts/checks/api-fuzz.js [--seed 7] [--deep] [--json out.json] [--site <site folder to copy>] [--port 3782]
 * The run is repeatable: the same SCX_FUZZ_SEED (or --seed) picks the same cases.
 * Its server takes a free port picked by the system, or SCX_FUZZ_PORT (or --port, which wins) when given.
 */

const fs = require('node:fs');
const path = require('node:path');
const { startServer, send, closeClient } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const P = require('./fuzz-payloads');
const { ROUTES, ROLES, listRoutes, inventory } = require('./fuzz-routes');
const files = require('../lib/test-files');

const DEMO = {
  student: ['64000001', 'scholaryx-demo'],
  teacher: ['teacher-001', 'scholaryx-teacher'],
  teacher2: ['teacher-002', 'scholaryx-teacher2'],
  staff: ['staff-001', 'scholaryx-staff'],
  staff2: ['staff-002', 'scholaryx-staff2'],
  admin: ['admin', 'scholaryx-admin'],
  student2: ['65990001', 'fuzz-student-two-pw'],
  // A second admin puts settings back at once when a case saved something that blocks the first one (a limit of 1).
  admin2: ['fz-admin2', 'fuzz-admin-two-password'],
};
const STUDENT2 = { studentId: '65990001', email: 'fuzz.two@example.org', name: 'นักศึกษา สอง', faculty: 'คณะบริหารธุรกิจ', password: 'fuzz-student-two-pw' };
const DENIED = new Set([401, 403, 404]);
const LOG_TROUBLE = /unexpected error|Unhandled|uncaught|TypeError|RangeError|URIError|ReferenceError|SyntaxError|\n\s+at .+:\d+:\d+/i;

// ---------- A tiny WebM (same structure as scripts/checks/site.js) ----------
const vint = (n) => (n < 0x7f ? Buffer.from([0x80 | n]) : Buffer.from([0x40 | (n >> 8), n & 0xff]));
const el = (id, ...parts) => {
  const data = Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));
  const idBuf = Buffer.from(id.toString(16).padStart(id > 0xffffff ? 8 : id > 0xffff ? 6 : id > 0xff ? 4 : 2, '0'), 'hex');
  return Buffer.concat([idBuf, vint(data.length), data]);
};
const WEBM = (() => {
  const header = el(0x1a45dfa3, el(0x4286, Buffer.from([1])), el(0x4282, 'webm'));
  const tracks = el(0x1654ae6b, el(0xae, el(0xd7, Buffer.from([1])), el(0x83, Buffer.from([1])), el(0x86, 'V_VP9')));
  const cluster = el(0x1f43b675, el(0xe7, Buffer.from([0])), el(0xa3, Buffer.from([0x81, 0, 0, 0x80, 1, 2, 3, 4])));
  return Buffer.concat([header, el(0x18538067, el(0x1549a966, el(0x2ad7b1, Buffer.from([0x0f, 0x42, 0x40]))), tracks, cluster)]);
})();

async function runFuzz({ root, port, seed = 1, deep = false, siteFrom = '', progress = () => {} }) {
  const random = P.rng(seed);
  const findings = [];
  const stats = { requests: 0, byStatus: {}, routes: 0, startedAt: Date.now(), echoes: {}, validNotOk: [], deniedCodes: {}, limited: {} };
  const server = await startServer({ root, port, siteFrom });
  const host = `localhost:${port}`;
  const origin = `http://${host}`;
  const jar = {};
  const fx = {};
  let current = '';

  let logPos = 0;
  const finding = (kind, severity, info) => findings.push({ kind, severity, route: current, ...info });

  /** One request as a role. Keeps the role's cookie unless keepJar is false. */
  async function call(role, method, url, { body, raw, headers = {}, keepJar = true, json = true, timeout } = {}) {
    const h = { Host: host, Accept: 'application/json', ...headers };
    if (method !== 'GET' && h.Origin === undefined) h.Origin = origin;
    if (method !== 'GET' && json && h['Content-Type'] === undefined && (body !== undefined || raw !== undefined)) h['Content-Type'] = 'application/json';
    if (role !== 'anon' && jar[role]) h.Cookie = jar[role];
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const res = await send(port, { method, path: url, body: raw !== undefined ? raw : body, headers: h, timeout });
    stats.requests += 1;
    if (res.error && !server.state.exited) await new Promise((r) => setTimeout(r, 400)); // a crash shows up a moment after the reset
    if (server.state.exited) {
      // The whole server stopped: name the request, keep its last words, and start it again on the same data.
      const tail = server.logSince(logPos);
      finding('server_exit', 'critical', { role, case: 'process stopped', request: { method, path: url.length > 200 ? `${url.slice(0, 200)}…` : url, body: shortBody(raw !== undefined ? raw : body) }, status: res.status, detail: `${JSON.stringify(server.state.exited)} ${tail.trim().split('\n').filter((l) => l.trim()).slice(-14).join(' | ').slice(0, 1500)}` });
      stats.exits = (stats.exits || 0) + 1;
      if (stats.exits > 20) throw new Error('the server stopped more than 20 times');
      await server.restart();
      logPos = server.logPos();
    }
    stats.byStatus[res.status] = (stats.byStatus[res.status] || 0) + 1;
    if (res.status === 429) { const k = `${current} ${role} ${res.data && res.data.error}`; stats.limited[k] = (stats.limited[k] || 0) + 1; }
    if (keepJar && role !== 'anon') {
      const set = [].concat(res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('scx_sid='));
      if (set) jar[role] = set === 'scx_sid=' ? '' : set;
    }
    return res;
  }

  async function login(role) {
    const [identifier, password] = DEMO[role];
    jar[role] = '';
    const r = await call(role, 'POST', '/api/auth/login', { body: { identifier, password } });
    if (r.status !== 200) throw new Error(`fuzz: cannot sign in as ${role}: ${r.status} ${r.text.slice(0, 200)}`);
  }
  async function ensure(role) {
    if (role === 'anon') return;
    const r = await call(role, 'GET', '/api/me');
    if (r.status !== 200) await login(role);
  }
  const ok = (r, what) => {
    if (r.status < 200 || r.status >= 300) throw new Error(`fuzz setup: ${what} answered ${r.status} ${r.text.slice(0, 300)}`);
    return r.data;
  };

  /** Judges one answer. `allowed`: whether this role may succeed. Returns true when something was wrong. */
  function judge(role, allowed, label, req, res, { isPublic = false, expectDenied = true } = {}) {
    const base = { role, case: label, request: req, status: res.status };
    let bad = false;
    if (res.error === 'hang') {
      finding('hang', 'high', { ...base, detail: `no answer within 5 s` });
      bad = true;
    } else if (res.error) {
      finding('connection', 'medium', { ...base, detail: `connection error ${res.error} instead of an answer` });
      bad = true;
    }
    if (res.status >= 500) {
      finding('server_error', 'high', { ...base, detail: (res.data && res.data.ref ? `ref ${res.data.ref}` : res.text.slice(0, 200)) });
      bad = true;
    }
    // 431: Node's own answer to headers over 16 KB, before the app sees the request.
    if (res.status >= 400 && res.status !== 431 && !res.error) {
      const isJson = /application\/json/.test(res.headers['content-type'] || '');
      if (!isJson || !res.data || typeof res.data.error !== 'string') {
        finding('error_shape', 'low', { ...base, detail: `${res.headers['content-type'] || 'no type'}: ${res.text.slice(0, 120)}` });
        bad = true;
      }
    }
    if (!allowed && res.status >= 200 && res.status < 400 && expectDenied) {
      finding('permission', 'critical', { ...base, detail: `answered ${res.status} to a role that may not use it: ${res.text.slice(0, 160)}` });
      bad = true;
    }
    if (!allowed && role === 'anon' && !isPublic && res.status !== 401 && !res.error) {
      finding('anon_not_401', 'medium', { ...base, detail: `signed out got ${res.status}` });
      bad = true;
    }
    // The router reads the body before the handler checks the role, so broken JSON is a 400 for everyone.
    if (!allowed && res.status >= 400 && res.status < 500 && !DENIED.has(res.status) && res.status !== 429 && label !== 'broken json') {
      const k = `${current} ${role} ${res.status} ${res.data && res.data.error}`;
      stats.deniedCodes[k] = (stats.deniedCodes[k] || 0) + 1;
    }
    if (res.text && res.text.includes(P.HTML_MARK)) {
      const type = res.headers['content-type'] || '';
      if (!/json|csv/.test(type)) {
        finding('html_echo', 'high', { ...base, detail: `the marker came back in ${type}` });
        bad = true;
      } else {
        stats.echoes[current] = (stats.echoes[current] || 0) + 1;
      }
    }
    return bad;
  }

  /** New server output since `from`; anything that looks like an error becomes a finding. */
  async function checkLog(role, label, req) {
    const text = server.logSince(logPos);
    logPos = server.logPos();
    if (text && LOG_TROUBLE.test(text)) {
      finding('server_log', 'high', { role, case: label, request: req, detail: text.trim().split('\n').slice(0, 6).join(' | ').slice(0, 600) });
    }
  }

  /** Sends one case and judges it. */
  async function exercise(role, route, label, { url, body, raw, headers, json = true, allowed, expectDenied }) {
    const req = { method: route.m, path: url.length > 200 ? `${url.slice(0, 200)}…(${url.length})` : url, body: shortBody(body !== undefined ? body : raw) };
    const res = await call(role, route.m, url, { body, raw, headers, json, keepJar: !route.session });
    judge(role, allowed, label, req, res, { isPublic: route.public || route.off, expectDenied });
    await checkLog(role, label, req);
    return res;
  }

  try {
    // ---------- 0. Every route is described ----------
    const registered = listRoutes(root).map((r) => r.key);
    const described = ROUTES.map((r) => `${r.m} ${r.p}`);
    for (const k of registered) if (!described.includes(k)) findings.push({ kind: 'not_described', severity: 'medium', route: k, detail: 'route in server/api has no entry in scripts/checks/fuzz-routes.js' });
    for (const k of described) if (!registered.includes(k)) findings.push({ kind: 'stale_entry', severity: 'low', route: k, detail: 'fuzz-routes.js lists a route the server no longer has' });

    // ---------- 1. Accounts, limits and things to point at ----------
    progress('setup');
    for (const role of ['admin', 'student', 'teacher', 'teacher2', 'staff', 'staff2']) await login(role);
    const net = ok(await call('admin', 'GET', '/api/admin/network'), 'network');
    const high = { apiPerAccount: 30000, apiPerAddress: 60000, uploads: 6000, downloads: 30000, loginPerAccount: 100, loginPerAddress: 10000 };
    fx.networkBody = { allowlist: net.allowlist, adminOnlyFromAllowlist: false, listedLimits: { apiPerAddress: 600000, loginPerAddress: 100000 }, limits: high, password: DEMO.admin[1] };
    ok(await call('admin', 'POST', '/api/admin/network', { body: fx.networkBody }), 'raise limits');
    const settings = ok(await call('admin', 'GET', '/api/admin/settings'), 'settings').settings;
    settings.auth.passkey = { enabled: true, rpId: '', origins: [] };
    fx.adminSettings = settings;
    ok(await call('admin', 'POST', '/api/admin/settings', { body: { settings, password: DEMO.admin[1] } }), 'turn on passkeys');
    const added = await call('admin', 'POST', '/api/admin/users', { body: { studentId: STUDENT2.studentId, email: STUDENT2.email, name: STUDENT2.name, faculty: STUDENT2.faculty, role: 'student' } });
    if (added.status === 201) {
      jar.student2 = '';
      ok(await call('student2', 'POST', '/api/auth/login', { body: { identifier: STUDENT2.studentId, password: added.data.temporaryPassword } }), 'student2 signs in');
      ok(await call('student2', 'POST', '/api/me/password', { body: { current: added.data.temporaryPassword, next: STUDENT2.password } }), 'student2 sets a password');
    }
    await login('student2');

    // Requests: `req` (student, tagged teacher), `req2` (student, the student's own tag to remove), `cancelReq`,
    // `attentionReq` (from the seed), `bizReq` (student2, Business faculty), `issuedFile` (approved, for /verify).
    const items = ok(await call('student', 'GET', '/api/items?limit=100'), 'items').items;
    const plain = items.filter((i) => !i.fields && !(i.signing && (i.signing.advisor || i.signing.course)));
    const mine = ok(await call('student', 'GET', '/api/requests'), 'requests').requests;
    const busy = new Set(mine.filter((r) => r.status !== 'cancelled').map((r) => r.item && r.item.id));
    const free = plain.filter((i) => !busy.has(i.id));
    if (free.length < 3) throw new Error('fuzz setup: not enough documents to request');
    const newReq = async (role, itemId) => ok(await call(role, 'POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId } }), `request ${itemId}`).request.id;
    fx.req = await newReq('student', free[0].id);
    fx.req2 = await newReq('student', free[1].id);
    fx.cancelReq = await newReq('student', free[2].id);
    fx.attentionReq = (mine.find((r) => r.status === 'attention') || {}).id || fx.req2;
    fx.formItem = (items.find((i) => i.hasFile) || {}).id || 'add-drop';
    const online = items.find((i) => i.fields && i.fields.length);
    if (online) {
      fx.onlineFormItem = online.id;
      fx.onlineFormAnswers = Object.fromEntries(online.fields.map((f) => [f.id, f.type === 'checkbox' ? true : f.type === 'select' ? 0 : f.type === 'number' ? '1' : f.type === 'date' ? '2026-01-01' : 'ตอบ']));
    }
    fx.reqFile = ok(await rawUpload('student', `/api/requests/${fx.req}/files`, files.PDF.ok, 'scan.pdf'), 'student file').file.id;
    const tag = ok(await call('student', 'POST', `/api/requests/${fx.req}/signers`, { body: { userId: 'u-demo-teacher-eng', relation: 'advisor' } }), 'tag advisor');
    fx.reqSignerKept = tag.request.signers.find((s) => s.userId === 'u-demo-teacher-eng').id;
    const tag2 = ok(await call('student', 'POST', `/api/requests/${fx.req2}/signers`, { body: { userId: 'u-demo-teacher-eng', relation: 'advisor' } }), 'tag advisor 2');
    fx.reqSigner = tag2.request.signers.find((s) => s.userId === 'u-demo-teacher-eng').id;

    const items2 = plain.map((i) => i.id);
    fx.bizReq = await newReq('student2', items2[0]);
    const issueReq = await newReq('student2', items2[1]);
    const t1 = ok(await call('staff', 'POST', `/api/staff/requests/${fx.bizReq}/signers`, { body: { userId: 'u-demo-teacher-bus', relation: 'staff', reason: 'fuzz check tag' } }), 'staff tag');
    fx.bizSigner = t1.request.signers.find((s) => s.userId === 'u-demo-teacher-bus').id;
    const t2 = ok(await call('staff', 'POST', `/api/staff/requests/${fx.bizReq}/signers`, { body: { userId: 'u-demo-teacher-eng2', relation: 'staff', reason: 'fuzz check spare' } }), 'staff tag spare');
    fx.bizSignerSpare = t2.request.signers.find((s) => s.userId === 'u-demo-teacher-eng2').id;
    const issued = ok(await rawUpload('staff', `/api/staff/requests/${issueReq}/files`, files.PDF.ok, 'transcript.pdf'), 'issued file');
    fx.issuedFile = issued.request.files.find((f) => f.kind === 'issued').id;
    const seen = ok(await call('staff', 'GET', `/api/staff/requests/${issueReq}`), 'staff view before approving');
    ok(await call('staff', 'POST', `/api/staff/requests/${issueReq}/status`, { body: { status: 'approved', version: seen.request.version } }), 'approve');

    fx.announcement = ok(await call('staff', 'POST', '/api/staff/announcements', { body: { titleTh: 'ประกาศ fuzz', titleEn: 'Fuzz notice' } }), 'announcement').announcement.id;
    fx.throwAnnouncement = ok(await call('staff', 'POST', '/api/staff/announcements', { body: { titleTh: 'ลบได้', titleEn: 'Can be deleted' } }), 'announcement 2').announcement.id;
    const itemBody = { kind: 'form', categoryId: 'general', titleTh: 'ฟอร์ม fuzz', titleEn: 'Fuzz form' };
    fx.fuzzItem = ok(await call('staff', 'POST', '/api/staff/items', { body: itemBody }), 'item').item.id;
    fx.throwItem = ok(await call('staff', 'POST', '/api/staff/items', { body: itemBody }), 'item 2').item.id;
    fx.category = 'general';
    const docBody = { templateKey: 'student_status', subjectUserId: 'u-demo-student', lang: 'th', fields: { purpose: 'fuzz' }, password: DEMO.staff[1] };
    fx.docTemplate = 'student_status';
    fx.issuedDoc = ok(await call('staff', 'POST', '/api/docgen/issue', { body: docBody }), 'issued document').document.id;
    fx.throwDoc = ok(await call('staff', 'POST', '/api/docgen/issue', { body: docBody }), 'issued document 2').document.id;

    const a2 = ok(await call('admin', 'POST', '/api/admin/users', { body: { studentId: 'fz-admin2', email: 'fz.admin2@example.org', name: 'Fuzz Admin Two', role: 'admin', password: DEMO.admin[1] } }), 'second admin');
    jar.admin2 = '';
    ok(await call('admin2', 'POST', '/api/auth/login', { body: { identifier: 'fz-admin2', password: a2.temporaryPassword } }), 'second admin sign-in');
    ok(await call('admin2', 'POST', '/api/me/password', { body: { current: a2.temporaryPassword, next: DEMO.admin2[1] } }), 'second admin password');
    fx.targetUser = ok(await call('admin', 'POST', '/api/admin/users', { body: { studentId: 'fz-target', email: 'fz.target@example.org', name: 'Fuzz Target', role: 'student' } }), 'target user').user.id;
    ok(await call('admin', 'POST', '/api/admin/secrets', { body: { name: 'SCX_TURNSTILE_SECRET_KEY', value: 'x', password: DEMO.admin[1] } }), 'secret');
    const org = ok(await call('admin', 'GET', '/api/admin/org-units'), 'org units');
    fx.orgFaculty = org.units.find((u) => u.kind === 'faculty').id;
    const dept = (code) => call('admin', 'POST', '/api/admin/org-units', { body: { kind: 'department', parentId: fx.orgFaculty, code, name: { en: `Fuzz ${code}` } } });
    fx.orgUnit = ok(await dept('fz-dept'), 'department').unit.id;
    fx.throwUnit = ok(await dept('fz-dept-del'), 'department 2').unit.id;
    const role = (id) => call('admin', 'POST', '/api/admin/roles', { body: { id, name: { en: id }, permissions: ['requests.own'], password: DEMO.admin[1] } });
    fx.fuzzRole = ok(await role('fz_role'), 'role').role.id;
    fx.throwRole = ok(await role('fz_role_del'), 'role 2').role.id;
    fx.secretName = 'SCX_TURNSTILE_SECRET_KEY';
    ok(await call('admin', 'POST', '/api/admin/features', { body: { changes: { translator: true, integrations: true }, password: DEMO.admin[1] } }), 'translator and connections on');

    const staffRole = ok(await call('admin', 'GET', '/api/admin/roles'), 'roles').roles.find((r) => r.id === 'staff');
    ok(await call('admin', 'POST', '/api/admin/roles/staff', { body: { name: staffRole.name, permissions: [...staffRole.permissions, 'academics.manage', 'records.view', 'records.manage'], requireTwoFactor: staffRole.requireTwoFactor === true, idleMinutes: staffRole.idleMinutes || 0, password: DEMO.admin[1] } }), 'staff manage academic and student records');
    const acTerm = (code) => call('staff', 'POST', '/api/academics/terms', { body: { year: 2570, code, name: { en: `Fuzz term ${code}` }, startsOn: '2027-06-14', endsOn: '2027-10-20' } });
    fx.acTerm = ok(await acTerm('1'), 'term').term.id;
    fx.throwTerm = ok(await acTerm('2'), 'term 2').term.id;
    fx.acCourse = ok(await call('staff', 'POST', '/api/academics/courses', { body: { code: 'FZ101', name: { en: 'Fuzz course', th: 'วิชาทดสอบ' }, credits: 3, creditPattern: '3(2-2-5)' } }), 'course').course.code;
    const acEvent = () => call('staff', 'POST', '/api/academics/events', { body: { termId: fx.acTerm, kind: 'holiday', name: { en: 'Fuzz day' }, startsOn: '2027-07-01', endsOn: '2027-07-01' } });
    fx.acEvent = ok(await acEvent(), 'calendar date').event.id;
    fx.throwEvent = ok(await acEvent(), 'calendar date 2').event.id;
    fx.acCurriculum = ok(await call('staff', 'POST', '/api/academics/curricula', { body: { code: 'FZ-2570', name: { en: 'Fuzz curriculum' }, year: 2570, totalCredits: 120, categories: [{ key: 'core', name: { en: 'Core' }, minCredits: 3 }], courses: [{ courseCode: 'FZ101', categoryKey: 'core', required: true }] } }), 'curriculum').curriculum.id;
    const acSection = (section, start = '09:00', end = '12:00') => call('staff', 'POST', '/api/academics/sections', { body: { termId: fx.acTerm, courseCode: 'FZ101', section, teachers: ['teacher-001'], seats: 40, schedule: [{ day: 1, start, end, room: 'FZ-1' }] } });
    fx.acSection = ok(await acSection('01'), 'section').section.id;
    fx.teacherUser = 'u-demo-teacher-eng';
    fx.recStudent = 'u-demo-student';
    fx.throwSection = ok(await acSection('02', '13:00', '16:00'), 'section 2').section.id;
    ok(await call('staff', 'POST', `/api/academics/sections/${encodeURIComponent(fx.acSection)}/enrollments`, { body: { studentId: DEMO.student[0] } }), 'enrol');
    const dropped = ok(await call('staff', 'POST', `/api/academics/sections/${encodeURIComponent(fx.acSection)}/enrollments`, { body: { studentId: STUDENT2.studentId } }), 'enrol 2');
    fx.acDropUser = dropped.enrollment.userId;

    ok(await call('admin', 'POST', '/api/site/faculties', { body: { code: 'fzbus', kind: 'faculty', faculty: { th: 'คณะบริหารธุรกิจ', en: 'Business' } } }), 'faculty site');
    fx.faculty = 'fzbus';
    ok(await call('admin', 'POST', '/api/site/faculties', { body: { code: 'fzdel', kind: 'faculty', faculty: { th: 'คณะลบได้', en: 'Can be deleted' } } }), 'faculty site 2');
    fx.throwFaculty = 'fzdel';
    fx.facultySite = ok(await call('admin', 'GET', '/api/site/faculties/fzbus'), 'faculty site read').site;

    const pageBody = { title: { en: 'Fuzz post', th: 'โพสต์ fuzz' }, blocks: [{ type: 'text', title: '', body: 'x' }] };
    fx.page = ok(await call('admin', 'POST', '/api/site/pages', { body: pageBody }), 'page').page.slug;
    fx.throwPage = ok(await call('admin', 'POST', '/api/site/pages', { body: pageBody }), 'page 2').page.slug;
    fx.siteSettings = ok(await call('admin', 'GET', '/api/site'), 'site').settings;
    fx.landing = ok(await call('admin', 'GET', '/api/admin/landing'), 'landing');

    // A message from the public contact form: the form's time stamp must be at least 3 s old.
    const contactPage = await call('anon', 'GET', `/contact`, { headers: { Accept: 'text/html' } });
    const token = (/name="_t" value="([^"]+)"/.exec(contactPage.text) || [])[1] || '';
    fx.formToken = token;
    await new Promise((r) => setTimeout(r, 3200));
    const msgBody = { name: 'ผู้มาเยือน', email: 'visitor@example.org', subject: 'สอบถาม', body: 'ข้อความ', _t: token };
    ok(await call('anon', 'POST', '/api/messages/contact', { body: msgBody }), 'message');
    ok(await call('anon', 'POST', '/api/messages/contact', { body: msgBody }), 'message 2');
    const inbox = ok(await call('admin', 'GET', '/api/site/messages'), 'inbox').messages;
    fx.message = inbox[0].id;
    fx.throwMessage = inbox[1].id;

    Object.assign(fx, { unknown: 'no-such-id', langTh: 'th', geoProvince: '1', geoDistrict: '1001', contactKind: 'contact', advisorsKind: 'advisors', importType: 'org-units', qualityCheck: 'accounts_no_unit', metricKey: 'students.active', retentionKind: 'signIns', dataExportId: 'dx_00000000-0000-4000-8000-000000000000', statsTemplate: 'st_00000000-0000-4000-8000-000000000000', apiKey: 'ak_00000000-0000-4000-8000-000000000000', webhook: 'wh_00000000-0000-4000-8000-000000000000', webhookDelivery: 'wd_00000000-0000-4000-8000-000000000000' });
    const uploadsFor = {
      student: files.PDF.ok, issued: files.PDF.ok, form: files.DOCX.ok, siteFile: files.PDF.ok, thesisFile: files.PDF.ok, siteVideo: WEBM,
      avatar: await files.makeWebp(64, 64), recordPhoto: Buffer.concat([await files.makeWebp(600, 800), await files.makeWebp(64, 64)]), banner: await files.makeWebp(320, 100), siteImage: await files.makeWebp(80, 64),
      issuePhoto: await files.makeWebp(80, 64),
      csv: Buffer.from('student_id,advisor_id\n64000001,teacher-001\n'),
      import: Buffer.from('code,kind,parent_code,name_en\nfz-import,program,no-such-unit,Fuzz\n'),
    };
    const MAX = { student: 10, issued: 10, form: 10, avatar: 2, recordPhoto: 4, banner: 3, siteImage: 5, siteFile: 10, thesisFile: 10, csv: 2, import: 5, issuePhoto: 5 };
    logPos = server.logPos();
    await checkLog('setup', 'setup', null);

    // ---------- 2. The write gate (same site, JSON only) ----------
    progress('gate');
    current = 'write gate';
    const gate = [
      ['text/plain body', { 'Content-Type': 'text/plain' }, 415],
      ['form body', { 'Content-Type': 'application/x-www-form-urlencoded' }, 415],
      ['no content type', { 'Content-Type': null }, 415],
      ['another website', { Origin: 'https://evil.example' }, 403],
      ['Origin: null', { Origin: 'null' }, 403],
      ['Origin with path trick', { Origin: `http://${host}.evil.example` }, 403],
    ];
    for (const route of [['POST', '/api/staff/announcements', 'staff'], ['POST', '/api/admin/users', 'admin'], ['POST', '/api/requests', 'student'], ['POST', '/api/auth/login', 'anon'], ['POST', '/api/me/sessions/end-others', 'student']]) {
      for (const [label, headers, want] of gate) {
        const res = await call(route[2], route[0], route[1], { raw: '{}', headers, keepJar: false });
        if (res.status !== want) finding('write_gate', 'high', { route: `${route[0]} ${route[1]}`, role: route[2], case: label, status: res.status, detail: `expected ${want}` });
      }
    }
    for (const [label, headers, want] of [
      ['upload without X-Scholaryx-Upload', { 'Content-Type': 'application/octet-stream' }, 400],
      ['upload as JSON', { 'Content-Type': 'application/json', 'X-Scholaryx-Upload': '1' }, 415],
      ['upload from another website', { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', Origin: 'https://evil.example' }, 403],
    ]) {
      const res = await call('student', 'POST', '/api/me/avatar', { raw: uploadsFor.avatar, headers, json: false });
      if (res.status !== want) finding('write_gate', 'high', { route: 'POST /api/me/avatar', role: 'student', case: label, status: res.status, detail: `expected ${want}` });
    }
    for (const m of ['PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      const res = await call('student', m, '/api/requests', { keepJar: false });
      if (res.status !== 405) finding('method', 'low', { route: 'GET /api/requests', role: 'student', case: m, status: res.status, detail: 'expected 405' });
    }
    await ensure('student');

    // ---------- 3. Every route, every role ----------
    for (const route of ROUTES) {
      current = `${route.m} ${route.p}`;
      stats.routes += 1;
      progress(current);
      const primary = route.primary || route.allow.filter((r) => r !== 'anon')[0] || 'anon';
      const example = () => (typeof route.body === 'function' ? route.body(fx) : route.body);
      const urlWith = (over = {}) => route.p.replace(/:(\w+)/g, (_, k) => (k in over ? over[k] : encodeURIComponent(String(fx[route.params[k]] ?? 'missing-fixture'))));
      const okAs = route.okAs || route.allow;

      for (const role of ROLES) {
        const allowed = route.allow.includes(role);
        await ensure(role);
        const cases = [];
        const valid = route.upload
          ? { label: 'valid', url: urlWith(), raw: uploadsFor[route.upload], headers: uploadHeaders('scan'), json: false }
          : { label: 'valid', url: urlWith(), body: route.m === 'GET' ? undefined : example() };
        cases.push(valid);
        if (role === primary || (deep && allowed)) {
          // Body fields
          if (!route.upload && route.m !== 'GET') {
            const sample = example();
            for (const [label, body] of P.fieldMutations(sample, random, deep ? 8 : 2)) cases.push({ label, url: urlWith(), body });
            for (const [label, raw] of P.rawBodies()) cases.push({ label, url: urlWith(), raw: raw === undefined ? undefined : raw, body: undefined });
          }
          // Files
          if (route.upload) {
            const good = uploadsFor[route.upload];
            for (const [label, name] of P.fileNames()) cases.push({ label: `file name ${label}`, url: urlWith(), raw: good, headers: uploadHeaders(name, true), json: false });
            cases.push({ label: 'empty file', url: urlWith(), raw: Buffer.alloc(0), headers: uploadHeaders('scan'), json: false });
            cases.push({ label: 'random bytes', url: urlWith(), raw: Buffer.from(Array.from({ length: 2048 }, () => random.int(256))), headers: uploadHeaders('scan'), json: false });
            cases.push({ label: 'PDF with HTML glued on', url: urlWith(), raw: files.PDF.withTail, headers: uploadHeaders('scan'), json: false });
            cases.push({ label: 'PNG', url: urlWith(), raw: files.PNG, headers: uploadHeaders('scan'), json: false });
            cases.push({ label: 'cut-off WebP', url: urlWith(), raw: uploadsFor.avatar.subarray(0, 30), headers: uploadHeaders('scan'), json: false });
            cases.push({ label: 'code extension in name', url: urlWith(), raw: good, headers: uploadHeaders(encodeURIComponent('scan.pdf.js'), true), json: false });
            if (MAX[route.upload]) cases.push({ label: 'one byte over the size limit', url: urlWith(), raw: Buffer.alloc(MAX[route.upload] * 1024 * 1024 + 1, 0x41), headers: uploadHeaders('scan'), json: false });
          }
          // Path parts
          for (const k of Object.keys(route.params || {})) {
            for (const [label, value] of P.pathParams()) cases.push({ label: `:${k} ${label}`, url: urlWith({ [k]: value }), body: route.m === 'GET' || route.upload ? undefined : example(), raw: route.upload ? uploadsFor[route.upload] : undefined, headers: route.upload ? uploadHeaders('scan') : undefined, json: !route.upload });
          }
          // Query strings
          if (route.m === 'GET') {
            for (const [label, q] of P.queries(route.query || [])) cases.push({ label: `query ${label}`, url: `${urlWith()}?${q}` });
          }
        } else if (allowed) {
          if (!route.upload && route.m !== 'GET') for (const [label, raw] of P.rawBodies().slice(1, 4)) cases.push({ label, url: urlWith(), raw });
        } else if (role !== 'anon') {
          // Not allowed: also with a broken body and an unknown id (the answer must still be a refusal).
          if (!route.upload && route.m !== 'GET') cases.push({ label: 'broken json', url: urlWith(), raw: '{"a":' });
          if (route.params) cases.push({ label: 'unknown id', url: urlWith(Object.fromEntries(Object.keys(route.params).map((k) => [k, 'no-such-id']))), body: route.m === 'GET' || route.upload ? undefined : example(), raw: route.upload ? uploadsFor[route.upload] : undefined, headers: route.upload ? uploadHeaders('scan') : undefined, json: !route.upload });
        }

        for (const c of cases.filter((x) => !(route.avoid && route.avoid.test(x.label)))) {
          const res = await exercise(role, route, c.label, { url: c.url, body: c.body, raw: c.raw, headers: c.headers, json: c.json !== false, allowed });
          if (route.restore && res.status >= 200 && res.status < 300 && c.label !== 'valid') await restore(route.restore, 'admin2');
          if (c.label === 'valid' && okAs.includes(role) && (res.status < 200 || res.status >= 400)) {
            stats.validNotOk.push(`${current} as ${role}: ${res.status} ${(res.data && res.data.error) || ''}`);
          }
          if (route.session) await ensure(role);
        }
      }
      // Put back what the route may have changed, so later routes see a working system.
      await new Promise((r) => setTimeout(r, 20));
      await checkLog('-', 'after route', null);
      await restore(route.restore);
    }

    // ---------- 4. Odd text saved, then shown on the pages that show it ----------
    progress('stored text');
    await storedTextChecks();

    // ---------- 5. Ten identical writes at once ----------
    progress('parallel');
    await parallelChecks();

    // ---------- 6. Everything still opens ----------
    progress('last checks');
    await lastChecks();
  } catch (err) {
    findings.push({ kind: 'run_stopped', severity: 'critical', route: current, detail: `${err.message}${server.state.exited ? ` (server exited ${JSON.stringify(server.state.exited)})` : ''}` });
  } finally {
    await new Promise((r) => setTimeout(r, 50));
    const tail = server.logSince(logPos);
    if (tail && LOG_TROUBLE.test(tail)) findings.push({ kind: 'server_log', severity: 'high', route: 'end of run', detail: tail.slice(0, 600) });
    if (server.state.exited) findings.push({ kind: 'server_exit', severity: 'critical', route: current, detail: `${JSON.stringify(server.state.exited)}\n${server.state.log.slice(-1500)}` });
    stats.log = server.state.log;
    await server.stop();
    closeClient();
  }
  stats.ms = Date.now() - stats.startedAt;
  return { findings, stats, inventory: inventory(root) };

  // ---------- helpers that need the run's state ----------

  function uploadHeaders(name, encoded = false) {
    return { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encoded ? name : encodeURIComponent(`${name}.bin`) };
  }

  async function rawUpload(role, url, bytes, name) {
    return call(role, 'POST', url, { raw: bytes, headers: uploadHeaders(encodeURIComponent(name), true), json: false });
  }

  async function restore(what, as = 'admin') {
    if (!what) return;
    await ensure(as);
    const put = { network: ['/api/admin/network', { ...fx.networkBody, password: DEMO[as][1] }], settings: ['/api/admin/settings', { settings: fx.adminSettings, password: DEMO[as][1] }], landing: ['/api/admin/landing', fx.landing], siteSettings: ['/api/site/settings', fx.siteSettings], languages: ['/api/admin/languages', { enabled: ['en', 'th'], default: 'en', password: DEMO[as][1] }] }[what];
    const r = await call(as, 'POST', put[0], { body: put[1] });
    if (r.status !== 200) {
      // The network limits come first: a saved limit of 1 also blocks the other settings.
      await call(as, 'POST', '/api/admin/network', { body: { ...fx.networkBody, password: DEMO[as][1] } });
      await call(as, 'POST', put[0], { body: put[1] });
    }
  }

  /** Saves text that has broken pages before, then opens every page and list that shows it. */
  async function storedTextChecks() {
    const bad = { lone: P.STRINGS.loneHigh, cut150: P.STRINGS.emojiAt150, cut40: P.STRINGS.emojiAt40, cut200: P.STRINGS.emojiAt200, html: P.HTML_MARK };
    const shown = async (label, role, url, html = false) => {
      current = `stored text → GET ${url.split('?')[0]}`;
      const res = await call(role, 'GET', url, { headers: html ? { Accept: 'text/html' } : {} });
      const req = { method: 'GET', path: url };
      if (res.status >= 500 || res.error) finding('stored_crash', 'high', { role, case: label, request: req, status: res.status, detail: res.error || res.text.slice(0, 200) });
      if (html && res.text.includes(P.HTML_MARK)) finding('html_echo', 'high', { role, case: label, request: req, status: res.status, detail: 'marker unescaped in a page' });
      await checkLog(role, label, req);
      return res;
    };
    const saved = async (label, role, method, url, body) => {
      current = `stored text → ${method} ${url}`;
      const res = await call(role, method, url, { body });
      judge(role, true, label, { method, path: url, body: shortBody(body) }, res);
      await checkLog(role, label, { method, path: url });
      return res;
    };
    await ensure('admin');
    await ensure('staff');
    await ensure('student');

    for (const [label, s] of Object.entries(bad)) {
      // A university post (title cut at 150, categories at 40, summary at 300).
      const page = await saved(`post ${label}`, 'admin', 'POST', '/api/site/pages', {
        title: s, summary: s, categories: [s, `x${s}`], blocks: [{ type: 'text', title: s, body: s }, { type: 'list', title: s, groups: [{ title: s, note: s, items: [s] }] }, { type: 'contact', title: s, address: s, phone: s, email: 'a@example.org', website: `https://example.org/${s}` }],
      });
      const slug = page.data && page.data.page && page.data.page.slug;
      if (slug) {
        await shown(`post ${label}`, 'anon', `/edu/${slug}`, true);
        await shown(`post ${label}`, 'anon', `/edu/`, true);
        await shown(`post ${label}`, 'anon', `/news`, true);
        await shown(`post ${label}`, 'anon', `/edu/search?q=a`, true);
        await shown(`post ${label}`, 'admin', `/api/site/pages/${slug}`);
        await shown(`post ${label}`, 'admin', `/api/site`);
        await call('admin', 'POST', `/api/site/pages/${slug}/delete`, { body: {} });
      }
      // A faculty's own site.
      const fs1 = { ...fx.facultySite, title: s, intro: s, website: `https://example.org/${s}`, published: true, blocks: [{ type: 'text', title: s, body: s }], pages: [{ title: s, blocks: [{ type: 'text', title: s, body: s }] }] };
      await saved(`faculty site ${label}`, 'admin', 'POST', `/api/site/faculties/${fx.faculty}`, fs1);
      await shown(`faculty site ${label}`, 'anon', `/edu/${fx.faculty}/`, true);
      await shown(`faculty site ${label}`, 'anon', `/units`, true);
      // The contact pages' settings and a published Q&A answer.
      await saved(`contact settings ${label}`, 'admin', 'POST', '/api/site/contact', { intro: { th: s, en: s }, categories: [{ th: s, en: s }] });
      await shown(`contact settings ${label}`, 'anon', '/contact', true);
      await shown(`contact settings ${label}`, 'anon', '/qa', true);
      await saved(`answer ${label}`, 'admin', 'POST', `/api/site/messages/${fx.message}`, { answer: s, published: true });
      await shown(`answer ${label}`, 'anon', '/qa', true);
      // The front page.
      const landing = JSON.parse(JSON.stringify(fx.landing));
      if (landing.hero) { landing.hero.title = { th: s, en: s }; landing.hero.subtitle = { th: s, en: s }; }
      await saved(`front page ${label}`, 'admin', 'POST', '/api/admin/landing', landing);
      await shown(`front page ${label}`, 'anon', '/', true);
      await shown(`front page ${label}`, 'anon', '/programs', true);
      // An announcement, a message on a request, an account name.
      await saved(`announcement ${label}`, 'staff', 'POST', `/api/staff/announcements/${fx.announcement}`, { titleTh: s, titleEn: s, bodyTh: s });
      await saved(`request message ${label}`, 'student', 'POST', `/api/requests/${fx.req}/messages`, { text: s });
      await saved(`account name ${label}`, 'admin', 'POST', `/api/admin/users/${fx.targetUser}`, { name: s });
      for (const [role, url, html] of [['student', '/api/home'], ['student', '/home', true], ['student', '/api/notifications'], ['staff', '/api/notifications'], ['staff', '/api/staff/requests'], ['staff', '/api/staff/requests.csv'], ['staff', `/api/staff/requests/${fx.bizReq}`], ['admin', '/api/admin/users'], ['admin', '/api/admin/users.csv'], ['admin', '/api/admin/overview'], ['admin', '/api/admin/audit.csv'], ['staff', '/api/teachers?q=a'], ['student', '/status', true], ['staff', '/staff', true], ['admin', '/console', true], ['admin', '/site', true]]) {
        await shown(`after saving ${label}`, role, url, html);
      }
    }
    await restore('landing');
    await restore('siteSettings');
    await call('admin', 'POST', `/api/site/faculties/${fx.faculty}`, { body: fx.facultySite });
    await call('admin', 'POST', `/api/site/messages/${fx.message}`, { body: { answer: 'ตอบแล้ว', published: false } });
    await call('staff', 'POST', `/api/staff/announcements/${fx.announcement}`, { body: { titleTh: 'ประกาศ fuzz', titleEn: 'Fuzz notice' } });
    await call('admin', 'POST', `/api/admin/users/${fx.targetUser}`, { body: { name: 'Fuzz Target' } });

    // A file name cut in the middle of an emoji, then downloaded.
    const longName = encodeURIComponent(`${'ก'.repeat(119)}${P.EMOJI}.pdf`);
    current = 'stored text → file name';
    const up = await call('student', 'POST', `/api/requests/${fx.req2}/files`, { raw: files.PDF.ok, headers: uploadHeaders(longName, true), json: false });
    if (up.status === 201) {
      await shown('student file named with an emoji at the cut', 'student', `/api/files/${up.data.file.id}`);
      await shown('student file named with an emoji at the cut', 'staff', `/api/files/${up.data.file.id}`);
    }
    const form = await call('staff', 'POST', `/api/staff/items/${fx.fuzzItem}/file`, { raw: files.PDF.ok, headers: uploadHeaders(longName, true), json: false });
    if (form.status === 200) await shown('blank form named with an emoji at the cut', 'student', `/api/items/${fx.fuzzItem}/download`);
  }

  /** Ten identical writes at once; then read back and compare. */
  async function parallelChecks() {
    const ten = (fn) => Promise.all(Array.from({ length: 10 }, (_, i) => fn(i)));
    const codes = (list) => list.map((r) => r.status).sort().join(',');
    const expectOne = (label, list, okCodes = [200, 201]) => {
      current = `parallel: ${label}`;
      list.forEach((r, i) => judge('-', true, `${label} #${i}`, { method: 'parallel' }, r));
      const wins = list.filter((r) => okCodes.includes(r.status)).length;
      if (wins !== 1) finding('race', 'high', { case: label, detail: `${wins} of 10 succeeded (expected exactly 1): ${codes(list)}` });
      return wins;
    };
    for (const role of ['student', 'student2', 'staff', 'admin', 'teacher']) await ensure(role);
    const items = (((await call('student2', 'GET', '/api/items?limit=100')).data || {}).items || []).filter((i) => !i.fields && !(i.signing && (i.signing.advisor || i.signing.course)));
    const have = new Set((((await call('student2', 'GET', '/api/requests')).data || {}).requests || []).filter((r) => r.status !== 'cancelled').map((r) => r.item && r.item.id));
    const freeItems = items.filter((i) => !have.has(i.id)).map((i) => i.id);

    // The same document requested ten times: one request.
    if (freeItems[0]) {
      const list = await ten(() => call('student2', 'POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: freeItems[0] } }));
      expectOne('the same request sent 10 times', list);
      const kept = (await call('student2', 'GET', '/api/requests')).data.requests.filter((r) => r.item && r.item.id === freeItems[0] && r.status !== 'cancelled');
      if (kept.length !== 1) finding('race', 'high', { case: 'the same request sent 10 times', detail: `${kept.length} requests kept for one document` });
    }
    // Ten messages at once: every 200 is one message in the history.
    {
      const text = `parallel message ${seed}`;
      const list = await ten(() => call('student', 'POST', `/api/requests/${fx.req2}/messages`, { body: { text } }));
      current = 'parallel: 10 messages on one request';
      list.forEach((r, i) => judge('student', true, `message #${i}`, { method: 'parallel' }, r));
      const okCount = list.filter((r) => r.status === 200).length;
      const r = (await call('student', 'GET', `/api/requests/${fx.req2}`)).data.request;
      const stored = r.history.filter((e) => e.type === 'message' && e.text === text).length;
      if (stored !== okCount) finding('race', 'high', { case: '10 messages on one request', detail: `${okCount} answered 200 but ${stored} are in the history: ${codes(list)}` });
    }
    // Staff move one request to "processing" ten times: one change in the history.
    if (freeItems[1]) {
      const id = (await call('student2', 'POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: freeItems[1] } })).data.request.id;
      const list = await ten(() => call('staff', 'POST', `/api/staff/requests/${id}/status`, { body: { status: 'processing' } }));
      expectOne('the same status change 10 times', list, [200]);
      const r = (await call('staff', 'GET', `/api/staff/requests/${id}`)).data.request;
      const steps = r.history.filter((e) => !e.type && e.status === 'processing').length;
      if (steps !== 1) finding('race', 'high', { case: 'the same status change 10 times', detail: `${steps} "processing" steps in the history` });
      // Ten issued files at once: at most 5 per request.
      const up = await ten((i) => call('staff', 'POST', `/api/staff/requests/${id}/files`, { raw: files.PDF.ok, headers: uploadHeaders(encodeURIComponent(`issued-${i}.pdf`), true), json: false }));
      current = 'parallel: 10 issued files at once';
      up.forEach((x, i) => judge('staff', true, `issued file #${i}`, { method: 'parallel' }, x));
      const issuedNow = (await call('staff', 'GET', `/api/staff/requests/${id}`)).data.request.files.filter((f) => f.kind === 'issued').length;
      if (issuedNow > 5) finding('race', 'medium', { case: '10 issued files at once', detail: `${issuedNow} issued files kept; the limit is 5 (${codes(up)})` });
      // The student cancels ten times: one cancel.
    }
    if (freeItems[2]) {
      const id = (await call('student2', 'POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: freeItems[2] } })).data.request.id;
      const list = await ten(() => call('student2', 'POST', `/api/requests/${id}/cancel`, { body: { reason: 'x' } }));
      expectOne('the same cancel 10 times', list, [200]);
      // Ten student files at once on one request: at most 5.
    }
    {
      const up = await ten((i) => call('student', 'POST', `/api/requests/${fx.req}/files`, { raw: files.PDF.ok, headers: uploadHeaders(encodeURIComponent(`mine-${i}.pdf`), true), json: false }));
      current = 'parallel: 10 student files at once';
      up.forEach((x, i) => judge('student', true, `student file #${i}`, { method: 'parallel' }, x));
      const r = (await call('student', 'GET', `/api/requests/${fx.req}`)).data.request;
      const n = r ? r.files.filter((f) => f.kind === 'student').length : 0;
      if (n > 5) finding('race', 'medium', { case: '10 student files at once', detail: `${n} files kept; the limit is 5 (${codes(up)})` });
    }
    // Ten new accounts with one account number: one account.
    {
      const body = { studentId: 'fz-race', email: 'fz.race@example.org', name: 'Race Admin Made', role: 'student' };
      const list = await ten(() => call('admin', 'POST', '/api/admin/users', { body }));
      expectOne('the same new account 10 times', list, [201]);
      const all = (await call('admin', 'GET', '/api/admin/users?q=fz-race')).data.users.filter((u) => u.studentId === 'fz-race');
      if (all.length !== 1) finding('race', 'high', { case: 'the same new account 10 times', detail: `${all.length} accounts with one account number` });
    }
    // Ten faculty sites with one code: one site.
    {
      const list = await ten(() => call('admin', 'POST', '/api/site/faculties', { body: { code: 'fzrace', faculty: { th: 'คณะแข่ง', en: 'Race' } } }));
      expectOne('the same faculty site 10 times', list, [200]);
    }
    // The student tags the same teacher ten times: one tag.
    {
      const del = await call('student', 'POST', `/api/requests/${fx.req2}/signers/${fx.reqSigner}/delete`, { body: {} });
      if (del.status === 200 || del.status === 404) {
        const list = await ten(() => call('student', 'POST', `/api/requests/${fx.req2}/signers`, { body: { userId: 'u-demo-teacher-eng', relation: 'advisor' } }));
        expectOne('the same teacher tagged 10 times', list, [200]);
        const r = (await call('student', 'GET', `/api/requests/${fx.req2}`)).data.request;
        const waiting = r.signers.filter((s) => s.userId === 'u-demo-teacher-eng' && s.status === 'waiting').length;
        if (waiting !== 1) finding('race', 'high', { case: 'the same teacher tagged 10 times', detail: `${waiting} waiting tags for one teacher` });
        // The teacher answers ten times: one answer.
        const ans = await ten(() => call('teacher', 'POST', `/api/teacher/requests/${fx.req2}/sign`, { body: { decision: 'declined', note: 'parallel' } }));
        expectOne('the same signature answer 10 times', ans, [200]);
      }
    }
    // Ten announcements and ten posts at once: all kept, each once.
    {
      const title = `พร้อมกัน ${seed}`;
      const list = await ten(() => call('staff', 'POST', '/api/staff/announcements', { body: { titleTh: title, titleEn: title } }));
      current = 'parallel: 10 announcements';
      list.forEach((r, i) => judge('staff', true, `announcement #${i}`, { method: 'parallel' }, r));
      const n = (await call('staff', 'GET', '/api/staff/announcements')).data.announcements.filter((a) => a.title.th === title).length;
      if (n !== list.filter((r) => r.status === 201).length) finding('race', 'high', { case: '10 announcements', detail: `${n} kept for ${codes(list)}` });
      const posts = await ten((i) => call('admin', 'POST', '/api/site/pages', { body: { title: { en: `Post at once ${i}`, th: `โพสต์พร้อมกัน ${i}` }, blocks: [] } }));
      current = 'parallel: 10 new posts';
      posts.forEach((r, i) => judge('admin', true, `post #${i}`, { method: 'parallel' }, r));
      const slugs = new Set(posts.filter((r) => r.status === 200).map((r) => r.data.page.slug));
      if (slugs.size !== posts.filter((r) => r.status === 200).length) finding('race', 'high', { case: '10 new posts', detail: `${slugs.size} different addresses for ${codes(posts)}` });
    }
    // Ten slides at once: never more than 10 kept.
    {
      const pic = await files.makeWebp(90, 60);
      const list = await ten(() => call('admin', 'POST', '/api/site/slides', { raw: pic, headers: uploadHeaders('slide'), json: false }));
      current = 'parallel: 10 slides';
      list.forEach((r, i) => judge('admin', true, `slide #${i}`, { method: 'parallel' }, r));
      const n = (await call('admin', 'GET', '/api/site')).data.settings.slides.length;
      if (n > 10) finding('race', 'medium', { case: '10 slides', detail: `${n} slides kept; the limit is 10` });
    }
    // A blank form replaced ten times at once: one file left on disk for it.
    {
      const before = fs.readdirSync(server.dirs.forms).filter((f) => f.startsWith('tpl-')).length;
      const list = await ten((i) => call('staff', 'POST', `/api/staff/items/${fx.fuzzItem}/file`, { raw: files.PDF.ok, headers: uploadHeaders(encodeURIComponent(`blank-${i}.pdf`), true), json: false }));
      current = 'parallel: 10 blank-form uploads';
      list.forEach((r, i) => judge('staff', true, `blank form #${i}`, { method: 'parallel' }, r));
      const after = fs.readdirSync(server.dirs.forms).filter((f) => f.startsWith('tpl-')).length;
      if (after - before > 0 && list.some((r) => r.status === 200)) {
        // Every item points at one tpl- file; any other tpl- file is left behind.
        const stItems = (await call('staff', 'GET', '/api/staff/items')).data.items;
        const used = new Set(stItems.map((i) => i.file).filter(Boolean));
        const orphans = fs.readdirSync(server.dirs.forms).filter((f) => f.startsWith('tpl-') && !used.has(f));
        if (orphans.length) finding('race', 'low', { case: '10 blank-form uploads', detail: `${orphans.length} blank-form files left on disk that no document uses` });
      }
    }
    await new Promise((r) => setTimeout(r, 300)); // the json database saves a moment later
    try {
      JSON.parse(fs.readFileSync(server.dirs.db, 'utf8'));
    } catch (err) {
      finding('data', 'critical', { case: 'database file after parallel writes', detail: err.message });
    }
    await checkLog('-', 'parallel', null);
  }

  /** Cases that leave the server unusable when they go wrong, so they come last. */
  async function lastChecks() {
    // Values deeper than the field mutations reach, aimed at code that turns input into text without checking it.
    const poison = P.VALUES.poison;
    for (const role of ['admin', 'staff', 'student']) await ensure(role);
    const form = await call('staff', 'POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'ฟอร์มออนไลน์ fuzz', titleEn: 'Fuzz online form', fields: ['text', 'textarea', 'number', 'date', 'select', 'checkbox'].map((type, i) => ({ id: `f${i}`, type, label: { th: type, en: type }, options: [{ th: 'ก', en: 'A' }] })) } });
    const formId = form.data && form.data.item && form.data.item.id;
    const deep = [
      ...(formId ? ['f0', 'f1', 'f2', 'f3', 'f4'].flatMap((f) => [
        [`online form answer ${f}=poison`, 'student', 'POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: formId, answers: { [f]: poison } }],
        [`online form answer ${f}=[poison]`, 'student', 'POST', '/api/requests', { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: formId, answers: { [f]: [poison] } }],
      ]) : []),
      ['post block contact email=poison', 'admin', 'POST', '/api/site/pages', { title: 'x', blocks: [{ type: 'contact', email: poison }] }],
      ['post block contact email=[poison]', 'admin', 'POST', '/api/site/pages', { title: 'x', blocks: [{ type: 'contact', email: [poison] }] }],
      ['post block contact website=poison', 'admin', 'POST', '/api/site/pages', { title: 'x', blocks: [{ type: 'contact', website: poison }] }],
      ['post block map map=poison', 'admin', 'POST', '/api/site/pages', { title: 'x', blocks: [{ type: 'map', map: poison }] }],
      ['post block list group title=poison', 'admin', 'POST', '/api/site/pages', { title: 'x', blocks: [{ type: 'list', groups: [{ title: poison, items: [poison] }] }] }],
      ['post block contact website=lone surrogate', 'admin', 'POST', '/api/site/pages', { title: 'x', blocks: [{ type: 'contact', website: `https://example.org/${P.STRINGS.loneHigh}` }] }],
      ['faculty page id=poison', 'admin', 'POST', `/api/site/faculties/${fx.faculty}`, { ...fx.facultySite, pages: [{ id: poison, title: 'x' }] }],
      ['faculty contact phone=poison', 'admin', 'POST', `/api/site/faculties/${fx.faculty}`, { ...fx.facultySite, contact: { ...(fx.facultySite.contact || {}), phone: poison } }],
      ['faculty block contact email=[poison]', 'admin', 'POST', `/api/site/faculties/${fx.faculty}`, { ...fx.facultySite, blocks: [{ type: 'contact', email: [poison] }] }],
      ['network allowlist address=poison', 'admin', 'POST', '/api/admin/network', { ...fx.networkBody, allowlist: [{ address: poison, note: 'x' }] }],
      ['site menu url=lone surrogate', 'admin', 'POST', '/api/site/settings', { ...fx.siteSettings, menu: [{ label: { th: 'x' }, url: `/news?cat=${P.STRINGS.loneHigh}` }] }],
      ['site slide link=lone surrogate', 'admin', 'POST', '/api/site/settings', { ...fx.siteSettings, footer: { ...(fx.siteSettings.footer || {}), links: [{ label: { th: 'x' }, url: `/${P.STRINGS.loneHigh}` }] } }],
      ['contact categories=[poison]', 'admin', 'POST', '/api/site/contact', { categories: [poison] }],
      ['contact categories=[{th:poison}]', 'admin', 'POST', '/api/site/contact', { categories: [{ th: poison }] }],
      ['account teaching faculties=[poison]', 'admin', 'POST', `/api/admin/users/${fx.targetUser}`, { role: 'teacher', teaching: { faculties: [poison] }, confirmSameName: true, password: DEMO.admin[1] }],
      ['landing program name=poison', 'admin', 'POST', '/api/admin/landing', { ...fx.landing, programs: { ...(fx.landing.programs || {}), list: [{ name: { th: poison }, url: poison }] } }],
    ];
    for (const [label, role, method, url, body] of deep) {
      current = `grey-box ${method} ${url.replace(/[0-9a-f-]{36}|fzbus|doc-[0-9a-f]+/g, ':id')}`;
      const res = await call(role, method, url, { body });
      judge(role, true, label, { method, path: url, body: shortBody(body) }, res);
      await new Promise((r) => setTimeout(r, 10));
      await checkLog(role, label, { method, path: url });
      if (res.status === 200 && /network|settings|landing/.test(url)) await restore(url.includes('network') ? 'network' : url.includes('landing') ? 'landing' : 'siteSettings', 'admin2');
    }
    await call('admin', 'POST', `/api/site/faculties/${fx.faculty}`, { body: fx.facultySite });
    await restore('siteSettings');
    await restore('landing');
    await sweep();

    current = 'POST /api/admin/network';
    await ensure('admin');
    for (const field of ['limits.apiPerAccount', 'listedLimits.apiPerAddress']) {
      const body = P.setPath(fx.networkBody, field.split('.'), true);
      const res = await call('admin', 'POST', '/api/admin/network', { body });
      judge('admin', true, `${field}=true`, { method: 'POST', path: '/api/admin/network', body: shortBody(body) }, res);
      if (res.status === 200) {
        finding('validation', 'medium', { role: 'admin', case: `${field}=true`, request: { method: 'POST', path: '/api/admin/network', body: `{... ${field}: true ...}` }, status: 200, detail: `saved as ${JSON.stringify(field.startsWith('limits') ? res.data.limits.apiPerAccount : res.data.listedLimits.apiPerAddress)}: a limit of 1 call a minute` });
        break; // the admin is now limited to one call a minute; nothing more can be tried
      }
    }
  }

  /** Every public page, every signed-in page and every GET route opens after the run. */
  async function sweep() {
    for (const role of ROLES) await ensure(role);
    const pages = ['/', '/edu/', '/news', '/programs', '/units', '/contact', '/qa', '/feedback', `/edu/${fx.page}`, `/edu/${fx.faculty}/`, `/verify?code=${fx.issuedFile}`, '/login', '/sitemap.xml', '/robots.txt'];
    for (const p of pages) {
      current = `sweep GET ${p}`;
      const r = await call('anon', 'GET', p, { headers: { Accept: 'text/html' } });
      if (r.status >= 500 || r.error) finding('stored_crash', 'high', { role: 'anon', case: 'public page after the run', request: { method: 'GET', path: p }, status: r.status, detail: r.error || r.text.slice(0, 200) });
      await checkLog('anon', 'sweep', { path: p });
    }
    for (const [role, list] of Object.entries({ student: ['/home', '/hub', '/request', '/status', '/profile'], teacher: ['/teacher', '/sign'], staff: ['/staff', '/site'], admin: ['/console', '/site'] })) {
      for (const p of list) {
        current = `sweep GET ${p}`;
        const r = await call(role, 'GET', p, { headers: { Accept: 'text/html' } });
        if (r.status >= 500 || r.error) finding('stored_crash', 'high', { role, case: 'signed-in page after the run', request: { method: 'GET', path: p }, status: r.status, detail: r.error || r.text.slice(0, 200) });
      }
    }
    for (const route of ROUTES.filter((x) => x.m === 'GET')) {
      for (const role of route.allow) {
        current = `sweep ${route.m} ${route.p}`;
        const url = route.p.replace(/:(\w+)/g, (_, k) => encodeURIComponent(String(fx[route.params[k]])));
        const r = await call(role, 'GET', url);
        if (r.status >= 500 || r.error) finding('stored_crash', 'high', { role, case: 'GET after the run', request: { method: 'GET', path: url }, status: r.status, detail: r.error || r.text.slice(0, 200) });
      }
    }
    await checkLog('-', 'sweep', null);
  }
}

/** A short form of a body for the report. */
function shortBody(b) {
  if (b === undefined) return undefined;
  if (Buffer.isBuffer(b)) return `<${b.length} bytes>`;
  const s = typeof b === 'string' ? b : JSON.stringify(b);
  return s.length > 240 ? `${s.slice(0, 240)}…(${s.length})` : s;
}

/** Findings grouped: one line per kind + route + case shape. */
function summarize(findings) {
  const groups = new Map();
  for (const f of findings) {
    const shape = String(f.case || '').replace(/#\d+/, '#n');
    const key = `${f.kind}|${f.route}|${shape}|${f.status || ''}`;
    if (!groups.has(key)) groups.set(key, { ...f, count: 0, roles: new Set() });
    const g = groups.get(key);
    g.count += 1;
    if (f.role) g.roles.add(f.role);
  }
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  return [...groups.values()].map((g) => ({ ...g, roles: [...g.roles] })).sort((a, b) => order[a.severity] - order[b.severity] || a.route.localeCompare(b.route));
}

/** For scripts/smoke-test.js: one check per kind of problem, so the list shows what to fix. */
async function apiFuzzChecks({ check, root }) {
  const seed = Number(process.env.SCX_FUZZ_SEED) || 1;
  let result;
  await check(`api fuzz: the run finished (seed ${seed})`, async () => {
    const port = await testPort(process.env.SCX_FUZZ_PORT, 'SCX_FUZZ_PORT');
    result = await runFuzz({ root, port, seed });
    const stopped = result.findings.filter((f) => f.kind === 'run_stopped');
    if (stopped.length) throw new Error(stopped.map((f) => f.detail).join('; ').slice(0, 1500));
  });
  if (!result) return;
  const groups = summarize(result.findings);
  const kinds = [
    ['not_described', 'every API route is described in fuzz-routes.js'],
    ['server_exit', 'the server process never stops'],
    ['server_error', 'no request gets a 5xx'],
    ['hang', 'every request is answered within 5 s'],
    ['server_log', 'the server prints no errors'],
    ['permission', 'no role gets a 2xx where access.js says no'],
    ['anon_not_401', 'signed-out calls to signed-in routes get 401'],
    ['write_gate', 'writes need JSON (or the upload header) and this site'],
    ['error_shape', 'errors are JSON { error: code }'],
    ['html_echo', 'no page echoes markup that was sent'],
    ['stored_crash', 'pages and lists still open after odd text was saved'],
    ['race', 'ten identical writes at once leave the data right'],
    ['connection', 'no connection is dropped without an answer'],
    ['validation', 'settings refuse values of the wrong type'],
    ['data', 'the database file is whole after parallel writes'],
    ['method', 'other methods get 405'],
    ['stale_entry', 'fuzz-routes.js lists only routes the server has'],
  ];
  for (const [kind, name] of kinds) {
    await check(`api fuzz: ${name}`, async () => {
      const list = groups.filter((g) => g.kind === kind);
      if (list.length) {
        throw new Error(`${list.length} problem(s):\n${list.slice(0, 15).map((g) => `      ${g.route} [${g.roles.join(',')}] ${g.case || ''} → ${g.status || ''} ${String(g.detail || '').slice(0, 160)}`).join('\n')}${list.length > 15 ? `\n      … and ${list.length - 15} more` : ''}`);
      }
    });
  }
}

module.exports = { apiFuzzChecks, runFuzz, summarize };

if (require.main === module) {
  const args = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const root = path.resolve(__dirname, '..', '..');
  const seed = Number(arg('--seed', process.env.SCX_FUZZ_SEED || 1));
  const portName = args.includes('--port') ? '--port' : 'SCX_FUZZ_PORT';
  testPort(arg('--port', process.env.SCX_FUZZ_PORT), portName)
    .then((port) => {
      process.stderr.write(`fuzz server: http://127.0.0.1:${port}\n`);
      return runFuzz({ root, port, seed, deep: args.includes('--deep'), siteFrom: arg('--site', ''), progress: (p) => process.stderr.write(`\r\x1b[K${p.slice(0, 100)}`) });
    })
    .then(({ findings, stats, inventory: inv }) => {
      process.stderr.write('\n');
      const groups = summarize(findings);
      console.log(`seed ${seed}: ${stats.requests} requests over ${stats.routes} routes in ${(stats.ms / 1000).toFixed(1)} s`);
      console.log(`status counts: ${JSON.stringify(stats.byStatus)}`);
      console.log(`routes by file: ${Object.entries(inv).map(([f, l]) => `${f} ${l.length}`).join(', ')}`);
      for (const g of groups) {
        console.log(`\n[${g.severity}] ${g.kind} ×${g.count}  ${g.route}  roles=${g.roles.join(',')}  case=${g.case || ''}  status=${g.status || ''}`);
        if (g.request) console.log(`   request: ${JSON.stringify(g.request).slice(0, 400)}`);
        if (g.detail) console.log(`   detail: ${String(g.detail).slice(0, 700)}`);
      }
      console.log(`\nvalid example did not succeed (state-dependent, for reading): ${stats.validNotOk.length}`);
      for (const v of stats.validNotOk) console.log(`   ${v}`);
      console.log(`\nrefused roles answered with something other than 401/403/404 (input checked before permission):`);
      for (const [k, n] of Object.entries(stats.deniedCodes)) console.log(`   ${k} ×${n}`);
      console.log(`\nmarker echoed in JSON (stored as typed, screens must use textContent): ${Object.entries(stats.echoes).map(([r, n]) => `${r} ×${n}`).join('; ')}`);
      console.log('\n429 answers by route and role:');
      for (const [k, n] of Object.entries(stats.limited)) console.log(`   ${k} ×${n}`);
      const out = arg('--json', '');
      if (out) fs.writeFileSync(out, JSON.stringify({ seed, stats: { ...stats, log: undefined }, groups, log: stats.log }, null, 2));
      if (arg('--log', '')) fs.writeFileSync(arg('--log', ''), stats.log);
      process.exitCode = groups.length ? 1 : 0;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
