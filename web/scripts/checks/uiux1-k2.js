// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-k2-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(__dirname, 'uiux1-a1-dom.mjs'), path.join(dir, 'dom.mjs'));
  fs.cpSync(path.join(root, 'views'), path.join(dir, 'views'), { recursive: true });
  for (const lang of ['th', 'en']) fs.copyFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), path.join(dir, `${lang}.json`));
  return dir;
}

const START = `import './dom.mjs';
import { readFileSync } from 'node:fs';
const js = (p) => import(new URL('./js/' + p, import.meta.url).href);
replies.push({ url: /^\\/i18n\\//, data: () => JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8')) });
document.documentElement.dataset.langs = 'th en';
await (await js('core/i18n.js')).initI18n('th', ['th', 'en']);
calls.length = 0;
const { h } = await js('core/dom.js');
const words = JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8'));
const sent = (method, url) => calls.filter((c) => c.method === method && c.url === url);
const shown = (el) => Boolean(el) && el.isConnected && !el.hidden && !el.closest('[hidden]');
const main = h('main', { class: 'app-main' }, h('header', { class: 'topbar' }), h('div', { class: 'container' }));
document.body.append(main);
const room = main.querySelector('.container');
`;

const PAGE_START = `
const BRANDING = { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' };
const PERSON = { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0 };
replies.push({ url: '/api/branding', data: BRANDING });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const openPage = async (view, url, me, { wait = true } = {}) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  if (me && !replies.some((r) => r.url === '/api/me')) replies.push({ url: '/api/me', data: { ...PERSON, ...me } });
  await js('pages/' + view + '.js');
  for (let i = 0; wait && !ready && i < 200; i += 1) await tick(5);
  await tick(20);
};
const until = async (test) => {
  for (let i = 0; i < 600 && !test(); i += 1) await tick(5);
  return test();
};
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

async function sampleSignIns(root) {
  const server = (p) => require(path.join(root, 'server', p));
  const { createNetwork } = server('lib/network');
  const { createRateLimiter } = server('lib/rate-limit');
  const { hashPassword } = server('lib/password');
  const password = 'sample password 2569';
  const user = { id: 'u-sample', studentId: '69010001', name: 'Sample', role: 'student', active: true, passwordHash: await hashPassword(password) };
  const settings = { privateDir: '', audit() {}, secret: () => '', get: () => ({}) };
  const routes = {};
  const reasons = [];
  server('api/auth').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
    db: { async findUserByLogin() { return user; }, async findUserById() { return user; } },
    settings,
    auth: { async startSession() {} },
    config: { app: { server: {}, security: {} } },
    access: { homePath: () => '/home' },
    network: createNetwork({ settings }),
    demoGuard: { isProtected: () => true },
    siteHost: { demoSignInLimit: createRateLimiter({ max: 2, windowMinutes: 10 }) },
    signIns: { record: (req, who, outcome) => reasons.push(outcome.reason || 'ok') },
  });
  const out = [];
  for (let i = 0; i < 3; i += 1) {
    const req = { headers: {}, socket: { remoteAddress: '198.18.44.1' } };
    try {
      await routes['POST /api/auth/login']({ req, res: {}, body: { identifier: user.studentId, password } });
      out.push({ status: 200 });
    } catch (err) {
      out.push({ status: err.status, code: err.code, wait: err.retryAfter });
    }
  }
  return { out, reasons };
}

const saidOnLogin = (dir, code) => run(dir, `${PAGE_START}
  replies.push({ method: 'POST', url: '/api/auth/login', status: 429, data: { error: ${JSON.stringify(code)} }, headers: { 'Retry-After': '300' } });
  await openPage('login', '/login');
  const form = document.getElementById('login-form');
  form.identifier.value = '69010001';
  document.getElementById('password').value = 'sample password 2569';
  submit(form);
  const box = document.getElementById('login-error');
  await until(() => !box.hidden && box.textContent);
  return { said: box.textContent, marked: form.identifier.getAttribute('aria-invalid') };
`);

const DAY = 864e5;

async function builtDemo(root) {
  const { testPort, waitForServer } = require(path.join(root, 'scripts', 'lib', 'ports'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-k2-demo-'));
  const d = (p) => path.join(data, p);
  const port = await testPort(undefined);
  const base = {
    PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_PATH: process.env.NODE_PATH || '',
    SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', SCX_DB_ADAPTER: 'json', SCX_SMTP_URL: '', SCX_JOBS: '0',
    ...(process.env.SCX_SITE_DRAFT ? { SCX_SITE_DRAFT: process.env.SCX_SITE_DRAFT } : {}),
  };
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...base, HOST: '127.0.0.1', PORT: String(port), SCX_JSON_FILE: d('db/db.json'), SCX_PRIVATE_DIR: d('private'), SCX_UPLOAD_DIR: d('uploads'), SCX_SITE_DIR: d('site'), SCX_FORMS_DIR: d('files'), SCX_BACKUP_DIR: d('backups') },
  });
  child.stdout.on('data', (b) => { log += b; });
  child.stderr.on('data', (b) => { log += b; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await gone;
  };
  const file = d('db/demo/db.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const again = (script) => spawnSync(process.execPath, [path.join('scripts', script)], {
    cwd: root, encoding: 'utf8', timeout: 120000, env: { ...base, SCX_JSON_FILE: file, SCX_PRIVATE_DIR: d('private/demo'), SCX_UPLOAD_DIR: d('private/demo/uploads') },
  });
  try {
    await waitForServer(child, port, () => log, { tries: 3000 });
  } finally {
    await stop();
  }
  assert.ok(!/did not finish|demo_seed_failed/.test(log), log.split('\n').filter((l) => /did not finish|demo_seed_failed/.test(l)).join(' '));
  return { read, again, built: Date.now(), close: () => fs.rmSync(data, { recursive: true, force: true }) };
}

function waitingWork(db) {
  const login = new Map(db.users.map((u) => [u.id, u.studentId]));
  return db.cases.filter((c) => c.status === 'pending').map((c) => {
    const active = c.steps.filter((s) => s.status === 'active');
    return { ...c, days: Math.floor((Date.now() - Date.parse(c.createdAt)) / DAY), late: active.some((s) => s.dueAt && Date.parse(s.dueAt) < Date.now()), steps: active.map((s) => s.stepId), waits: active.flatMap((s) => s.assignees.map((id) => login.get(id))) };
  });
}

async function demoWorkChecks({ check, root }) {
  let demo = null;
  try {
    await check('uiux1-k2 demo work: waiting work has different ages, part of it past its time limit, and most of it recent', async () => {
      demo = await builtDemo(root);
      const open = waitingWork(demo.read());
      const count = (test) => open.filter(test).length;
      assert.ok(count((c) => c.days >= 3 && c.days <= 6) >= 3, 'three to six days');
      assert.ok(count((c) => c.days >= 7 && c.days <= 13) >= 2, 'one to two weeks');
      assert.ok(count((c) => c.days >= 14) >= 2, 'two weeks and more');
      assert.ok(count((c) => c.days <= 2) > open.length / 2, 'most is recent');
      assert.ok(count((c) => c.late) >= 3 && count((c) => c.late) < open.length / 2, `${count((c) => c.late)} of ${open.length} overdue`);
      assert.ok(open.every((c) => c.days <= 20), 'nothing is older than the sample');
    });

    await check('uiux1-k2 demo work: a request is filed for approval on the day it was sent', async () => {
      const db = demo.read();
      const sent = new Map(db.requests.map((r) => [r.id, Date.parse(r.createdAt)]));
      const older = db.cases.filter((c) => c.type === 'requests.document' && demo.built - sent.get(c.payload.requestId) > DAY);
      const onTheDay = older.filter((c) => Math.abs(Date.parse(c.createdAt) - sent.get(c.payload.requestId)) < 60000);
      assert.ok(older.length >= 10, `${older.length} requests older than a day`);
      assert.ok(onTheDay.length >= older.length - 2, `${onTheDay.length} of ${older.length} filed on the day they were sent`);
    });

    await check('uiux1-k2 demo work: one request to correct a published grade waits for review', async () => {
      const db = demo.read();
      const changes = db.gradeChanges.filter((x) => x.kind === 'change');
      assert.equal(changes.length, 1);
      assert.equal(changes[0].status, 'pending');
      assert.deepEqual(changes[0].items.map((i) => [i.from, i.to]), [['B', 'B+']]);
      assert.ok(changes[0].items[0].reason);
      const waiting = waitingWork(db).filter((c) => c.type === 'grades.change');
      assert.equal(waiting.length, 1);
      assert.ok(waiting[0].waits.includes('approver-001'), waiting[0].waits.join());
    });

    await check('uiux1-k2 demo work: other teachers than the first one also have work waiting for them', async () => {
      const open = waitingWork(demo.read());
      for (const teacher of ['teacher-002', 'teacher-006', 'teacher-011']) {
        const mine = open.filter((c) => c.waits.includes(teacher)).map((c) => c.type).sort();
        assert.deepEqual(mine, ['absences.class', 'absences.termleave'], teacher);
      }
    });

    await check('uiux1-k2 demo work: running the script again adds nothing', async () => {
      const before = demo.read();
      const r = demo.again('demo-workflow.js');
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /Everything was already there/);
      const after = demo.read();
      for (const key of ['cases', 'gradeChanges', 'absenceRequests', 'requests']) assert.equal(after[key].length, before[key].length, key);
    });
  } finally {
    if (demo) demo.close();
  }
}

async function uiux1K2Checks({ check, root }) {
  await demoWorkChecks({ check, root });
  const dir = stage(root);
  try {
    await check('uiux1-k2 office-23: staff choosing who signs a request read the course names in their own language', async () => {
      const server = (p) => require(path.join(root, 'server', p));
      const routes = {};
      const student = { id: 'st1', advisorId: null };
      server('api/signatures').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db: {
          async getRequestById() { return { id: 'r1', userId: 'st1', status: 'submitted', signers: [] }; },
          async findUserById(id) { return id === 'st1' ? student : { id: 't1', name: 'อ.ก' }; },
          async listTimetableTerms() { return [{ term: '2569-1' }]; },
          async getTimetable() { return { courses: [{ code: 'CS1101', name: 'Introduction to Programming', names: { th: 'การเขียนโปรแกรมเบื้องต้น', en: 'Introduction to Programming' } }], sections: [{ id: 's1', courseCode: 'CS1101', section: '001', teacherIds: ['t1'], schedule: [] }] }; },
          async listEnrollments() { return ['s1']; },
          async setRequestSigners() {},
          async listRequestsForSigner() { return []; },
          async listUsers() { return []; },
        },
        settings: { get: () => ({}), getOverrides: () => ({}), audit() {} },
        access: { can: () => true, require() {}, requireRequest() {}, tree: () => null },
        config: { app: {} },
        auth: {},
        mail: null,
      });
      const read = async (lang) => (await routes['GET /api/staff/requests/:id/signer-options']({ req: { url: `/x?lang=${lang}`, headers: {} }, user: { id: 'staff1' }, params: { id: 'r1' } })).courses[0].name;
      assert.equal(await read('th'), 'การเขียนโปรแกรมเบื้องต้น');
      assert.equal(await read('en'), 'Introduction to Programming');
    });

    await check('uiux1-k2 learn-31: a right sample password over the sample limit is still refused, and the screen does not call it a wrong sign-in', async () => {
      const { out, reasons } = await sampleSignIns(root);
      assert.deepEqual(out.map((x) => x.status), [200, 200, 429], 'the limit on sample accounts is as strict as before');
      assert.ok(out[2].wait > 0);
      assert.equal(reasons.length, 3);
      const { said, marked } = saidOnLogin(dir, out[2].code);
      assert.ok(!said.includes('ผิด'), said);
      assert.ok(said.includes('บัญชีตัวอย่าง') && said.includes('5 นาที'), said);
      assert.equal(marked, null, 'no box is marked as wrong');
      assert.ok(saidOnLogin(dir, 'too_many_attempts').said.includes('ผิดหลายครั้ง'), 'real wrong passwords are still called wrong');
    });

    await check('uiux1-k2 learn-31: a passkey sign-in over the sample limit says the same, not "wrong"', async () => {
      const { passkeyWorld } = require(path.join(root, 'scripts', 'checks', 'site-host-kf3'));
      const world = passkeyWorld({ demo: true });
      let last = { status: 200 };
      for (let i = 0; i < 40 && last.status === 200; i += 1) last = await world.signIn();
      assert.equal(last.status, 429);
      assert.ok(world.started.length <= 30);
      const { said } = saidOnLogin(dir, last.data.error);
      assert.ok(!said.includes('ผิด') && said.includes('บัญชีตัวอย่าง'), said);
    });

    await check('uiux1-k2 robust-15: the activity check-in tab goes from the page heading to a second level heading', async () => {
      const levels = run(dir, `
        replies.push({ url: /^\\/api\\/activities\\/office\\?/, data: { items: [{ id: 'a1', ref: 'ACT-1', name: { th: 'กิจกรรม' }, status: 'open', firstStartsAt: '2026-01-05T09:00', sessions: [{ id: 's1', date: '2026-01-05', start: '09:00', end: '12:00' }] }] } });
        replies.push({ url: /sign-ups/, data: { sessions: [] } });
        const { scanView } = await js('pages/activities-scan.js');
        await scanView(room, { say: () => {}, office: false });
        return room.querySelectorAll('h2, h3, h4').map((x) => x.localName);
      `);
      assert.deepEqual(levels, ['h2']);
    });

    await check('uiux1-k2 teach-26: the link to an approval case is coloured as a link, and the inbox button keeps its own width', async () => {
      const out = run(dir, `
        replies.push({ url: '/api/me', data: { user: { id: 't1' }, scholarships: { reviewing: true } } });
        replies.push({ url: /scholarships\\/office\\/calls/, data: { items: [] } });
        const { caseLink } = await js('pages/office-tabs.js');
        const { reviewView } = await js('pages/scholarships-office-review.js');
        await reviewView(room, { say: () => {}, openApps: () => {} });
        const inbox = room.querySelector('a[href="/inbox"]');
        const link = caseLink('c1');
        return { link: [link.getAttribute('href'), link.classList.contains('link')], inboxRow: inbox.parentElement.classList.contains('sch-actions') };
      `);
      assert.deepEqual(out.link, ['/inbox?view=mine&open=c1', true]);
      assert.equal(out.inboxRow, true, 'the button sits in a row of its own, not stretched across the page grid');
    });

    await check('uiux1-k2 exams: opening the conflicts tab directly checks the default semester instead of asking for one first', async () => {
      const out = run(dir, `
        replies.push({ url: '/api/exams/office', data: { termId: '2569-2', items: [{ id: 'x1', courseCode: 'CS1101', kind: 'final' }], total: 1, batches: [] } });
        replies.push({ url: '/api/exams/conflicts?termId=2569-2', data: { blocking: [{ code: 'room', slotIds: ['x1'], room: 'IT-401' }], warnings: [] } });
        const { setUpConflicts } = await js('pages/exam-office-conflicts.js');
        const state = { termId: '', items: [], picked: new Set() };
        await setUpConflicts(state)(room);
        return { term: state.termId, asked: room.textContent.includes(words['exams.pickTerm']), rows: room.querySelectorAll('tbody tr').length, named: room.textContent.includes('CS1101') };
      `);
      assert.deepEqual(out, { term: '2569-2', asked: false, rows: 1, named: true });
    });

    await check('uiux1-k2 exams: with no semester at all the conflicts tab still says to choose one', async () => {
      const out = run(dir, `
        replies.push({ url: '/api/exams/office', data: { termId: null, items: [], total: 0, batches: [] } });
        const { setUpConflicts } = await js('pages/exam-office-conflicts.js');
        await setUpConflicts({ termId: '', items: [] })(room);
        return { asked: room.textContent === words['exams.pickTerm'], tried: calls.filter((c) => c.url.startsWith('/api/exams/conflicts')).length };
      `);
      assert.deepEqual(out, { asked: true, tried: 0 });
    });

    await check('uiux1-k2 graduation: a curriculum is written with its code and name in the lists of the office, never as the key it is stored under', async () => {
      const out = run(dir, `
        const { curriculumText } = await js('pages/graduation-office.js');
        return [curriculumText({ code: 'CS-BSC-2565', name: { th: 'วิทยาการคอมพิวเตอร์', en: 'Computer Science' } }), curriculumText(null)];
      `);
      assert.deepEqual(out, ['CS-BSC-2565 · วิทยาการคอมพิวเตอร์', '-']);
      for (const [file, list] of [['graduation-office.js', 'a'], ['standing.js', 'x']]) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', file), 'utf8');
        assert.ok(src.includes(`curriculumText(${list}.curriculum)`) && !src.includes(`h('td', {}, ${list}.curriculumId)`), file);
      }
    });

    await check('uiux1-k2 class lists: the status column says the name, with the code in front only when the university uses number codes', async () => {
      const out = run(dir, `${PAGE_START}
        const row = (seq, status, th) => ({ seq, studentId: '6901000' + seq, name: { th: 'ก', en: 'A' }, status, statusName: th ? { th, en: th } : null, cohortGroup: '' });
        replies.push({ url: '/api/class-lists/filters', data: { role: 'staff', campuses: [], faculties: [], levels: [], programTypes: [], statuses: [], curricula: [], years: [] } });
        replies.push({ url: /^\\/api\\/class-lists\\?/, data: { role: 'staff', total: 4, items: [row(1, 'studying', 'กำลังศึกษา'), row(2, '10', 'ปกติ'), row(3, 'gone', ''), row(4, '', '')] } });
        await openPage('class-lists', '/class-lists', { user: { id: 's1', name: 'ส', role: 'staff' }, classLists: { staff: true } });
        await until(() => document.querySelectorAll('#cl-list tbody tr').length === 4);
        return [...document.querySelectorAll('#cl-list tbody tr')].map((tr) => tr.querySelectorAll('td')[3].textContent);
      `);
      assert.deepEqual(out, ['กำลังศึกษา', '10 ปกติ', 'gone', '-']);
    });

    await check('uiux1-k2 class lists: the faculty choice leaves out offices without students, keeps any office that has some, and no student drops off the list', async () => {
      const server = (p) => require(path.join(root, 'server', p));
      const unit = (id, kind, subtype, parentId) => ({ id, code: id, kind, subtype, parentId, name: { th: id, en: id }, active: true, sort: 0 });
      const tree = server('lib/org').createTree([
        unit('root', 'university', '', null), unit('campus', 'campus', '', 'root'), unit('eng', 'faculty', 'faculty', 'campus'), unit('arts', 'faculty', '', 'campus'),
        unit('college', 'faculty', 'school', 'campus'), unit('central', 'faculty', 'division', 'campus'), unit('library', 'faculty', 'institute', 'campus'),
        unit('graduate', 'faculty', 'institute', 'campus'), unit('gradlab', 'department', '', 'graduate'),
      ]);
      const data = {
        users: [{ id: 's1', studentId: '69010001', name: 'A', orgUnitId: 'eng' }, { id: 's2', studentId: '69010002', name: 'B', orgUnitId: 'gradlab' }],
        studentRecords: [{ userId: 's1', open: {} }, { userId: 's2', open: {} }],
      };
      const db = { ...server('db/adapters/classlists-json')({ data, persist: async () => {}, copy: (x) => structuredClone(x) }), getStudentRecord: async () => null };
      const lists = (scope) => server('lib/class-lists').createClassLists({
        db, settings: { get: () => ({}), getOverrides: () => ({}) }, access: { can: () => true, isHeld: () => false, scopeUnits: () => scope, tree: () => tree, is: { student: () => false } },
      });
      const staff = { id: 'staff1', active: true };
      const all = await lists(null).filters(staff);
      assert.deepEqual(all.faculties.map((u) => u.id).sort(), ['arts', 'college', 'eng', 'graduate']);
      assert.deepEqual(all.campuses, [{ id: 'campus', code: 'campus', name: { th: 'campus', en: 'campus' } }]);
      const query = (q) => new URLSearchParams(q);
      assert.equal((await lists(null).list(staff, query({}))).total, 2);
      assert.equal((await lists(null).list(staff, query({ facultyId: 'graduate' }))).total, 1);
      const scoped = await lists(['central', 'eng']).filters(staff);
      assert.deepEqual(scoped.faculties.map((u) => u.id), ['eng']);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { uiux1K2Checks };
