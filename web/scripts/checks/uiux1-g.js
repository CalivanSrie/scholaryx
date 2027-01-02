// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-g-'));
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
const sent = (method, url) => calls.filter((c) => c.method === method && c.url === url);
const main = h('main', { class: 'app-main' }, h('header', { class: 'topbar' }), h('div', { class: 'container' }));
document.body.append(main);
if (!('lastElementChild' in main)) Object.defineProperty(Object.getPrototypeOf(main), 'lastElementChild', { configurable: true, get() { return this.children[this.children.length - 1] || null; } });
const features = Object.fromEntries(['requests', 'signatures', 'workflow', 'announcements', 'documents', 'integrity', 'bookings', 'calendarFeeds', 'signInHistory', 'records', 'studentRecords', 'privacy', 'dataExport', 'recordPhotos'].map((k) => [k, true]));
replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const openPage = async (view, url, me = {}) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0, ...me } });
  await js('pages/' + view + '.js');
  await until(() => ready);
};
const buttons = (el) => el.querySelectorAll('button');
const named = (el, name) => buttons(el).find((b) => b.textContent === name);
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

async function withStage(root, fn) {
  const dir = stage(root);
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function integrityChecksG({ check, root }) {
  const { t4World } = require('./class-lists');
  const w = await t4World(root, 'g-ic');
  const { db, user, ids, prove } = w;
  const t = w.flows.integrity;
  try {
    await check('uiux1 g learn-26: the student reads what was written to them and opens their own file; the description, witness names and reporter stay away', async () => {
      const report = await t.report(await user('teacher'), { studentId: ids.student, sectionId: w.section.id, kind: 'plagiarism', description: 'WITNESS Prasert saw it', studentMessage: 'two paragraphs match another report' }, { prove });
      const student = await user('student');
      const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
      const file = await t.saveFile(student, pdf);
      await t.statement(student, report.integrity.id, { statement: 'my own words', evidenceIds: [file.id] });
      const mine = await t.me(student);
      assert.equal(mine.items[0].message, 'two paragraphs match another report');
      assert.deepEqual(mine.items[0].statementFiles, [file.id]);
      assert.ok(!JSON.stringify(mine).includes('WITNESS') && !JSON.stringify(mine).includes(ids.teacher) && !JSON.stringify(mine).includes('Somchai'));
      assert.ok((await t.evidence(student, report.integrity.id, file.id)).buffer.length > 0);
      assert.ok(!JSON.stringify(await db.getIntegrityCase(report.integrity.id)).includes('paragraphs'), 'sealed');
      const v = await t.view(await user('office'), report.integrity.id);
      assert.equal(v.integrity.studentMessage, 'two paragraphs match another report');
    });

    await check('uiux1 g learn-26: a case written before the message existed does not open its description by itself', async () => {
      const report = await t.report(await user('teacher'), { studentId: ids.student, sectionId: w.section.id, kind: 'other', description: 'OLDNOTE committee only' }, { prove });
      const item = (await t.me(await user('student'))).items.find((x) => x.id === report.integrity.id);
      assert.equal(item.message, '');
      assert.ok(!JSON.stringify(item).includes('OLDNOTE'));
    });
  } finally {
    w.close();
  }

  await withStage(root, async (dir) => {
    await check('uiux1 g learn-26: the case card shows the message and links to the files the student attached', async () => {
      const out = run(dir, `replies.push({ url: '/api/integrity/me', data: { items: [{ id: 'ic_abcdefgh', kind: 'plagiarism', status: 'investigating', reportedAt: '2026-12-20T03:00:00.000Z', courseCode: 'CS101', canState: false, message: 'ย่อหน้าตรงกับรายงานอื่น', statement: 'ชี้แจง', statementFiles: ['f1'], outcome: null }] } });
        await openPage('integrity', '/integrity', { integrity: { own: true } });
        await until(() => document.querySelector('#ic-root .rg-text'));
        const box = document.querySelector('#ic-root');
        return { text: box.textContent, links: box.querySelectorAll('a').map((a) => a.getAttribute('href')) };`);
      assert.match(out.text, /ย่อหน้าตรงกับรายงานอื่น/);
      assert.deepEqual(out.links, ['/api/integrity/cases/ic_abcdefgh/evidence/f1']);
    });
  });
}

function routesOf(module, ctx) {
  const list = [];
  module.register((method, url, handler) => list.push({ key: `${method} ${url}`, handler }), ctx);
  return async (key, user, { params = {}, body = {}, query = '' } = {}) => {
    const res = { statusCode: 200, setHeader() {} };
    const found = list.find((r) => r.key === key);
    try {
      const data = await found.handler({ req: { headers: {} }, res, user, params, body, query: new URLSearchParams(query) });
      return { status: res.statusCode, data };
    } catch (err) {
      if (!err.status) throw err;
      return { status: err.status, error: err.code, fields: err.fields || null };
    }
  };
}

async function requesterChecks({ check, root }) {
  const { t4World } = require('./class-lists');
  const w = await t4World(root, 'g-rq');
  const { db, access, ids, user } = w;
  try {
    const requests = routesOf(require('../../server/api/requests'), w.ctx);
    const documents = routesOf(require('../../server/api/documents'), { db, config: { root }, features: { on: () => true }, access });
    const ask = async (who, itemId) => requests('POST /api/requests', await user(who), { body: { itemId, contact: { phone: '+66812345678', email: 'someone@example.edu' } } });

    await check('uiux1 g teach-28: staff cannot request a student document, a student and a student who also works can', async () => {
      const teacher = await ask('teacher', 'student-status');
      assert.deepEqual([teacher.status, teacher.error], [403, 'students_only']);
      assert.deepEqual(await db.listRequests(ids.teacher, {}), []);
      assert.equal((await ask('student', 'student-status')).status, 201);
      const both = await db.findUserById(ids.student2);
      await db.updateUser(both.id, { roles: [...both.roles, { roleId: 'teacher', scopeUnitId: w.units.dept.id }] });
      assert.equal((await ask('student2', 'student-status')).status, 201);
    });

    await check('uiux1 g teach-28: the lists of staff offer no document they cannot request and keep the blank forms to download', async () => {
      const list = async (who) => (await documents('GET /api/items', await user(who), { query: 'sort=name' })).data.items;
      const staff = await list('teacher2');
      assert.ok(!staff.some((i) => i.id === 'student-status'));
      assert.equal(staff.find((i) => i.id === 'leave-of-absence').noRequest, true);
      assert.ok(!staff.find((i) => i.id === 'general-petition').noRequest);
      assert.ok((await list('student')).some((i) => i.id === 'student-status'));
    });
  } finally {
    w.close();
  }

  await withStage(root, async (dir) => {
    await check('uiux1 g teach-28: a form that cannot be requested shows no submit button', async () => {
      const out = run(dir, `replies.push({ url: '/api/categories', data: { categories: [] } });
        replies.push({ url: /^\\/api\\/items/, data: { items: [{ id: 'leave-of-absence', kind: 'form', title: { th: 'ลาพัก' }, hasFile: true, noRequest: true }] } });
        await openPage('request', '/request');
        await until(() => document.querySelector('#form-list .doc-card'));
        return document.querySelector('#form-list').querySelectorAll('button').length;`);
      assert.equal(out, 0);
    });
  });
}

const BOOKING = `const resource = { id: 'r1', code: 'STUDY-03', name: { th: 'ห้องค้นคว้า' }, kind: 'room', capacity: 6, requiresApproval: false, rules: { opensAt: '08:30', closesAt: '16:30', days: [1, 2, 3, 4, 5], minMinutes: 30, maxMinutes: 120, leadDays: 30 } };
replies.push({ url: /^\\/api\\/bookings\\/resources\\?/, data: { items: [resource], total: 1 } }, { url: /availability/, data: { today: '2026-12-26', resource, busy: [], classes: [], exams: [] } }, { url: /^\\/api\\/bookings\\/me/, data: { items: [], total: 0 } });
await openPage('bookings', '/bookings', { bookings: { book: true } });
await until(() => document.querySelector('.bk-result'));
press(document.querySelector('.bk-result'));
await until(() => document.querySelector('#bk-grid .bk-grid'));
const grid = () => document.querySelector('#bk-grid');
const form = () => document.querySelector('#bk-form');
const cell = (time, n = 0) => grid().querySelectorAll('.bk-cell__button').filter((b) => b.getAttribute('aria-label').includes(' ' + time + ' '))[n];
const times = () => form().querySelectorAll('input').filter((i) => i.getAttribute('type') === 'time').map((i) => i.value);
const openWeek = async () => {
  if (grid().querySelectorAll('.bk-cell__button').length) return;
  press(named(document.querySelector('#bk-week-nav'), 'สัปดาห์ถัดไป'));
  await until(() => grid().querySelectorAll('.bk-cell__button').length);
};
`;

async function bookingPageChecks({ check, root }) {
  await withStage(root, async (dir) => {
    await check('uiux1 g services-06 teach-32: a room closed for the rest of this week opens on the next one, and the columns carry day names', async () => {
      const out = run(dir, `${BOOKING}return { free: grid().querySelectorAll('.bk-cell__button').length, head: grid().querySelectorAll('thead th')[1].textContent };`);
      assert.ok(out.free > 0);
      assert.match(out.head, /^จัน.* 28 ธ\.ค\./);
    });

    await check('uiux1 g robust-01 services-04: one press takes the shortest booking of the room, a second press further on extends it', async () => {
      const out = run(dir, `${BOOKING}await openWeek(); press(cell('08:30')); await tick(20);
        const one = times();
        press(cell('09:15')); await tick(20);
        const two = times();
        press(cell('16:15', 1)); await tick(20);
        return [one, two, times()];`);
      assert.deepEqual(out, [['08:30', '09:00'], ['08:30', '09:30'], ['16:00', '16:30']]);
    });

    await check('uiux1 g robust-02: what was typed stays when another time or week is chosen', async () => {
      const out = run(dir, `${BOOKING}await openWeek(); press(cell('08:30')); await tick(20);
        form().querySelector('textarea').typeIn('ติวสอบ');
        form().querySelectorAll('input').find((i) => i.getAttribute('type') === 'number').typeIn('4');
        press(cell('10:00')); await tick(20);
        const after = [form().querySelector('textarea').value, times()[0]];
        press(named(document.querySelector('#bk-week-nav'), 'สัปดาห์ถัดไป')); await tick(60);
        return [...after, form().querySelector('textarea').value, form().querySelectorAll('input').find((i) => i.getAttribute('type') === 'number').value];`);
      assert.deepEqual(out, ['ติวสอบ', '08:30', 'ติวสอบ', '4']);
    });

    await check('uiux1 g services-05: a time that is too short or too long is named with the length allowed', async () => {
      const out = run(dir, `${BOOKING}await openWeek(); const said = [];
        for (const data of [{ error: 'invalid_fields', fields: { end: 'too_short' } }, { error: 'too_long' }]) {
          replies.unshift({ method: 'POST', url: '/api/bookings', status: 400, data });
          press(cell('08:30')); await tick(20);
          form().querySelector('textarea').typeIn('ติวสอบ');
          press(form().querySelector('button[type="submit"]')); await tick(80);
          said.push([form().querySelector('.bk-warn').textContent, form().querySelectorAll('input').filter((i) => i.getAttribute('aria-invalid') === 'true').length]);
          replies.shift();
        }
        return said;`);
      assert.deepEqual(out, [['จองได้ครั้งละอย่างน้อย 30 นาที', 1], ['จองได้ครั้งละไม่เกิน 120 นาที', 1]]);
    });
  });
}

async function alreadyFiledChecks({ check, root }) {
  await withStage(root, async (dir) => {
    await check('uiux1 g services-09: a request already filed is said inside the window, which keeps what was entered', async () => {
      const out = run(dir, `replies.push({ url: '/api/categories', data: { categories: [] } });
        replies.push({ url: /^\\/api\\/items/, data: { items: [{ id: 'general-petition', kind: 'form', title: { th: 'คำร้องทั่วไป' }, fields: [{ id: 'why', type: 'text', label: { th: 'เรื่อง' } }] }] } });
        replies.push({ method: 'POST', url: '/api/requests', status: 409, data: { error: 'already_requested' } });
        await openPage('request', '/request');
        await until(() => document.querySelector('#form-list .doc-card'));
        press(document.querySelector('#form-list .doc-card button'));
        await until(() => document.querySelector('dialog'));
        const boxes = () => document.querySelector('dialog').querySelectorAll('input').filter((i) => ['tel', 'email', 'text'].includes(i.getAttribute('type') || 'text'));
        for (const i of boxes()) i.typeIn(i.getAttribute('type') === 'email' ? 'a@example.edu' : '0812345678');
        press(document.querySelector('dialog').querySelector('button[type="submit"]'));
        await until(() => sent('POST', '/api/requests').length);
        await tick(80);
        const d = document.querySelector('dialog');
        return { open: Boolean(d), text: d ? d.textContent : '', link: d ? d.querySelectorAll('a').map((a) => a.getAttribute('href')) : [], kept: d ? boxes().filter((i) => i.value).length : 0 };`);
      assert.equal(out.open, true);
      assert.match(out.text, /ท่านยื่นเรื่องนี้ไว้แล้ว/);
      assert.ok(out.link.includes('/status'));
      assert.ok(out.kept > 0);
    });
  });
}

async function advisorChoiceChecks({ check, root }) {
  await withStage(root, async (dir) => {
    await check('uiux1 g services-03: an advisor already chosen as a course teacher can still be chosen as the advisor', async () => {
      const out = run(dir, `replies.push({ url: '/api/categories', data: { categories: [] } });
        replies.push({ url: /^\\/api\\/items/, data: { items: [{ id: 'leave-of-absence', kind: 'form', title: { th: 'ลาพัก' }, signing: { advisor: true }, fields: [{ id: 'why', type: 'text', label: { th: 'เรื่อง' } }] }] } });
        const teacher = { id: 't1', name: 'อ.ก', department: 'CPE' };
        replies.push({ url: '/api/me/signer-options', data: { term: '2569-1', advisor: teacher, courses: [{ code: 'CPE101', name: 'Programming', section: '001', sectionId: 's1', schedule: [], teachers: [teacher] }] } });
        await openPage('request', '/request', { canAskTeacher: true });
        await until(() => document.querySelector('#form-list .doc-card'));
        press(document.querySelector('#form-list .doc-card button'));
        await until(() => document.querySelector('dialog .teacher-chooser'));
        const pickers = () => document.querySelectorAll('dialog').filter((d) => d.querySelector('.picker'));
        const pickAt = async (n) => {
          press(named(document.querySelector('dialog .teacher-chooser'), 'ขอให้อาจารย์ลงนาม'));
          await until(() => pickers().length && pickers()[0].querySelectorAll('.teacher-option').length);
          const d = pickers()[0];
          const option = d.querySelectorAll('.teacher-option')[n];
          const off = option.disabled;
          if (!off) press(option); else d.close();
          await tick(40);
          return off;
        };
        await pickAt(1);
        const off = await pickAt(0);
        return { off, chips: document.querySelector('.chosen-teachers').textContent };`);
      assert.equal(out.off, false);
      assert.equal(out.chips, 'อ.ก · ที่ปรึกษา');
    });
  });
}

const APP_PARTS = ['config', 'data/geo', 'data/files', 'data/seed.json', 'package.json', 'public', 'scripts', 'server', 'views'];

async function demoServer(root) {
  const { testPort, waitForServer } = require('../lib/ports');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-g-demo-'));
  const app = path.join(base, 'app');
  const d = (p) => path.join(base, 'run', p);
  for (const part of APP_PARTS) if (fs.existsSync(path.join(root, part))) fs.cpSync(path.join(root, part), path.join(app, part), { recursive: true });
  const port = await testPort(undefined);
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: app,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_PATH: [path.join(root, 'node_modules'), process.env.NODE_PATH || ''].filter(Boolean).join(path.delimiter),
      SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', HOST: '127.0.0.1', PORT: String(port),
      SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: d('db/db.json'), SCX_PRIVATE_DIR: d('private'), SCX_UPLOAD_DIR: d('uploads'),
      SCX_SITE_DIR: d('site'), SCX_FORMS_DIR: d('files'), SCX_BACKUP_DIR: d('backups'), SCX_SMTP_URL: '', SCX_JOBS: '0',
    },
  });
  child.stdout.on('data', (x) => { log += x; });
  child.stderr.on('data', (x) => { log += x; });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await gone;
    }
    fs.rmSync(base, { recursive: true, force: true });
  };
  try {
    await waitForServer(child, port, () => log, { tries: 3000 });
    const at = `http://127.0.0.1:${port}`;
    const post = (url, body, cookie = '') => fetch(`${at}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at, cookie }, body: JSON.stringify(body) });
    const cookieOf = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    let r = await post('/api/auth/login', { identifier: '64000001', password: 'scholaryx-demo' });
    assert.equal(r.status, 200);
    let cookie = cookieOf(r);
    if ((await r.json()).demoPass) {
      r = await post('/api/auth/2fa/demo-pass', {}, cookie);
      cookie = cookieOf(r);
    }
    const json = async (url) => {
      const got = await fetch(`${at}${url}`, { headers: { cookie } });
      assert.equal(got.status, 200, url);
      return got.json();
    };
    return { json, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function demoLockChecks({ check, root }) {
  const { createDemoGuard } = require('../../server/lib/demo-guard');

  await check('uiux1 g services-08 learn-14: the guard can say beforehand what it will refuse, and it still refuses it', async () => {
    const access = { holdsAdminRights: () => false, role: () => null, grantsAdmin: () => false };
    const guard = createDemoGuard({ access, protectedIds: ['demo'], uploadBytes: 1, quotaBytes: 1 });
    const who = { id: 'demo' };
    for (const at of ['/api/calendar/feeds', '/api/records/me/photo', '/api/data-export/me']) {
      assert.equal(guard.refuses(who, 'POST', at), true, at);
      assert.throws(() => guard.before({ method: 'POST', pathname: at, user: who }), /demo_locked/);
    }
    assert.equal(guard.refuses({ id: 'other' }, 'POST', '/api/records/me/photo'), false);
  });

  await check('uiux1 g services-08 18 learn-14: the demo tells the pages beforehand which of their actions are locked', async () => {
    const server = await demoServer(root);
    try {
      const me = await server.json('/api/me');
      assert.deepEqual([me.calendarLocked, me.photoLocked, me.dataExport], [true, true, undefined]);
      assert.equal((await server.json('/api/me/sign-ins?offset=420')).bare, true);
    } finally {
      await server.stop();
    }
  });

  await withStage(root, async (dir) => {
    await check('uiux1 g learn-14 office-27: a locked calendar page offers no button to create, change or stop a link', async () => {
      const out = run(dir, `replies.push({ url: '/api/calendar/feeds', data: { items: [{ id: 'f1', name: 'x', tokenHint: 'abcd', sources: ['classes'], createdAt: '2026-12-01T00:00:00Z', version: 1 }], sources: ['classes'], max: 3, languages: ['th'] } });
        await openPage('calendar-links', '/calendar-links', { calendarLocked: true });
        await until(() => document.querySelector('#cal-list .cal-card'));
        return { card: document.querySelector('#cal-list').querySelectorAll('button').length, create: Boolean(document.querySelector('#cal-submit').closest('[hidden]')) };`);
      assert.deepEqual(out, { card: 0, create: true });
    });

    await check('uiux1 g services-18 teach-36: without origins the history has no empty columns, no advice that cannot be followed, and a date on every row', async () => {
      const out = run(dir, `const row = { at: '2026-12-26T03:00:00.000Z', ok: true, method: 'password', ip: '', device: '' };
        replies.push({ url: /^\\/api\\/me\\/sign-ins/, data: { month: '2026-12', months: ['2026-12'], retentionDays: 90, bare: true, signIns: [row, row] } });
        await openPage('sign-ins', '/sign-ins');
        await until(() => document.querySelector('.signins__table'));
        return { heads: document.querySelectorAll('.signins__table th').length, dates: document.querySelectorAll('.signins__table tr').slice(1).map((r) => r.querySelectorAll('td')[1].textContent), intro: document.querySelector('.signins__intro').textContent };`);
      assert.equal(out.heads, 4);
      assert.ok(out.dates.every((d) => d.includes('26')));
      assert.ok(!out.intro.includes('เปลี่ยนรหัสผ่าน'));
    });
  });
}

async function homeStatusChecks({ check, root }) {
  await check('uiux1 g services-15: only unread announcements of the last week are called new', async () => {
    const at = new Date().toISOString();
    const item = (id, extra) => ({ id, title: { th: 'ข่าว', en: 'News' }, body: { th: '', en: '' }, publishedAt: at, ...extra });
    const rows = [item('a', { readAt: at }), ...'bcdefg'.split('').map((id) => item(id)), item('old', { publishedAt: '2020-01-01T00:00:00Z' })];
    const call = routesOf(require('../../server/api/home'), {
      db: { listAnnouncementsFor: async ({ limit }) => rows.slice(0, limit), countRequests: async () => null },
      config: { branding: {} }, settings: { get: () => ({}) }, access: { tree: () => ({ byId: new Map() }), can: () => false }, mail: null, features: { on: (k) => k === 'announcements' },
    });
    const { data } = await call('GET /api/home', { id: 'u', name: 'ก', role: 'student', roles: [] });
    assert.equal(data.announcements.length, 5);
    assert.equal(data.unread, 6);
  });

  await withStage(root, async (dir) => {
    await check('uiux1 g services-11 15: the home page says how many requests wait for a fix and links to them', async () => {
      const out = run(dir, `replies.push({ url: '/api/home', data: { user: { name: 'ก ข', role: 'student' }, counts: { pending: 2, approved: 0, attention: 1 }, unread: 3, announcements: [] } });
        await openPage('home', '/home');
        await until(() => document.querySelector('.home__ask'));
        const link = document.querySelector('.home__ask');
        return { href: link && link.getAttribute('href'), text: link && link.textContent, news: document.querySelector('#ann-count').textContent };`);
      assert.deepEqual(out, { href: '/status?filter=attention', text: 'คำร้องต้องแก้ไข 1 รายการ', news: 'ใหม่ 3 รายการ' });
    });

    await check('uiux1 g services-13: a cancelled request no longer says a signature is waited for', async () => {
      const out = run(dir, `const signer = { id: 's', userId: 't1', name: 'อ.ก', status: 'waiting', relation: 'advisor', addedByName: 'ฉัน' };
        replies.push({ url: /^\\/api\\/requests/, data: { requests: [{ id: 'r1', reference: 'SCX-1', status: 'cancelled', item: { id: 'x', title: { th: 'คำร้อง' } }, history: [], files: [], signers: [signer], createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }] } });
        await openPage('status', '/status');
        await until(() => document.querySelector('.status-card'));
        return document.querySelector('.status-card').textContent;`);
      assert.ok(!out.includes('รอลงนาม'), out);
    });
  });
}

async function signerLanguageChecks({ check, root }) {
  await check('uiux1 g services-16 teach-24: signer cards and the choice list name courses and faculties in the reader\'s language', async () => {
    const tt = require('../../server/lib/timetable');
    const db = {
      getTimetable: async () => ({ courses: [{ code: 'CPE101', name: 'Computer Programming', names: { th: 'การเขียนโปรแกรม', en: 'Computer Programming' } }], sections: [{ id: 's1', courseCode: 'CPE101', section: '001', teacherIds: ['t1'], schedule: [] }] }),
      findUserById: async () => ({ id: 't1', faculty: 'คณะวิศวกรรมศาสตร์', facultyEn: 'Faculty of Engineering' }),
      listTimetableTerms: async () => ['2569-1'],
      listEnrollments: async () => ['s1'],
    };
    const settings = { get: () => ({}), getOverrides: () => ({}) };
    const signer = { id: 'a', userId: 't1', faculty: 'คณะวิศวกรรมศาสตร์', course: { term: '2569-1', code: 'CPE101', name: 'Computer Programming', section: '001' } };
    assert.equal(typeof tt.localizeSigners, 'function', 'signers are localized');
    const [th] = await tt.localizeSigners(db, [{ signers: [signer], mine: signer }], 'th', settings, null);
    assert.equal(th.signers[0].course.name, 'การเขียนโปรแกรม');
    assert.equal(th.mine.course.name, 'การเขียนโปรแกรม');
    const [en] = await tt.localizeSigners(db, [{ signers: [signer] }], 'en', settings, null);
    assert.equal(en.signers[0].faculty, 'Faculty of Engineering');
  });
}

async function transcriptDateChecks({ check, root }) {
  await check('uiux1 g services-17: the dates in the activity transcript are written in the calendar of its language', async () => {
    const svc = {
      db: { listActivityHours: async () => [{ on: '2026-12-12', category: 'volunteer', minutes: 60, activityId: 'a1', at: '2026-12-12T00:00:00Z' }], hoursTotals: async () => ({ minutes: 60, byCategory: {}, byTerm: {} }) },
      categoryOf: () => ({ name: { en: 'Volunteering', th: 'จิตอาสา' } }),
      activityList: async () => new Map([['a1', { ref: 'A1', name: { en: 'Open day', th: 'เปิดบ้าน' } }]]),
      pubHours: (h) => ({ on: h.on, category: h.category, time: '1:00' }),
    };
    require('../../server/lib/activities/transcript')(svc);
    assert.equal((await svc.docRows({ id: 'u1' }, 'th')).rows[0][0], '12 ธันวาคม 2569');
    assert.equal((await svc.docRows({ id: 'u1' }, 'en')).rows[0][0], '12 December 2026');
  });
}

async function assignmentNoticeChecks({ check, root }) {
  await check('uiux1 g services-21: notices about two assignments of one course name each assignment', async () => {
    const at = new Date().toISOString();
    const rows = [{ id: 'a1', sectionId: 's', title: 'รายงานบทที่ 1', publishedAt: at, dueAt: at, status: 'published' }, { id: 'a2', sectionId: 's', title: 'โครงงานกลุ่ม', publishedAt: at, dueAt: at, status: 'published' }];
    const svc = {
      db: { listSectionEnrollments: async () => [{ sectionId: 's', status: 'enrolled' }], listAssignments: async () => rows, getSection: async () => ({ courseCode: 'CPE231' }), listSubmissionEvents: async () => [] },
      on: () => true, rights: { active: () => true }, academics: { currentTermId: async () => 't' }, clock: () => Date.now(), allSubmissions: async () => [], lockedFor: async () => new Set(),
    };
    require('../../server/lib/assignments/notices')(svc);
    const titles = (await svc.noticesFor({ id: 'u' }, 0)).filter((n) => n.kind === 'assignment_new').map((n) => n.title.th);
    assert.deepEqual(titles.sort(), ['งานใหม่: รายงานบทที่ 1 · CPE231', 'งานใหม่: โครงงานกลุ่ม · CPE231'].sort());
  });
}

async function hubChecks({ check, root }) {
  await check('uiux1 g services-24: searching the word people say for a transcript finds it', async () => {
    let asked = null;
    const call = routesOf(require('../../server/api/documents'), {
      db: { listItems: async (f) => { asked = f.q; return []; }, listRequests: async () => [] },
      config: { root }, features: { on: () => false }, access: { is: { student: () => true } },
    });
    await call('GET /api/items', { id: 'u' }, { query: `q=${encodeURIComponent('ทรานสคริปต์')}` });
    assert.equal(asked, 'ใบแสดงผลการเรียน');
  });

  await check('uiux1 g services-25: the opened list of who looked keeps a space under its last link', async () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'record.css'), 'utf8');
    assert.match(css, /\.rec-people \.rec-lazy\[open\] \{ padding-bottom: /);
  });

  await withStage(root, async (dir) => {
    await check('uiux1 g services-23: a form card on the document page can submit, not only download', async () => {
      const out = run(dir, `replies.push({ url: '/api/categories', data: { categories: [] } });
        replies.push({ url: /^\\/api\\/items/, data: { items: [{ id: 'general-petition', kind: 'form', title: { th: 'คำร้องทั่วไป' }, hasFile: true }] } });
        await openPage('hub', '/hub');
        await until(() => document.querySelector('#popular-list .doc-card'));
        return document.querySelector('#popular-list .doc-card').querySelectorAll('button').map((b) => b.textContent);`);
      assert.deepEqual(out, ['ยื่นคำร้อง']);
    });
  });
}

async function inboxChecks({ check, root }) {
  await withStage(root, async (dir) => {
    await check('uiux1 g from b: step and delegation notices have icons of their own', async () => {
      const out = run(dir, `const { iconFor } = await js('components/notifications.js');
        return [iconFor({ kind: 'case_step', href: '/inbox' }), iconFor({ kind: 'case_delegated', href: '/inbox' })];`);
      assert.deepEqual(out, ['check', 'users']);
    });

    await check('uiux1 g from b: a case opened in the inbox is asked for in the reader\'s language', async () => {
      const out = run(dir, `replies.push({ url: /^\\/api\\/workflow\\/summary/, data: { waiting: 0, mine: 0 } }, { url: /^\\/api\\/workflow\\/(inbox|mine)/, data: { items: [], total: 0 } }, { url: /^\\/api\\/workflow\\/cases/, status: 404, data: { error: 'not_found' } });
        await openPage('inbox', '/inbox?open=wf_1234567890', { workflow: true });
        await until(() => calls.some((c) => c.url.startsWith('/api/workflow/cases/')));
        return calls.find((c) => c.url.startsWith('/api/workflow/cases/')).url;`);
      assert.equal(out, '/api/workflow/cases/wf_1234567890?lang=th');
    });
  });
}

async function uiux1GChecks({ check, root }) {
  await inboxChecks({ check, root });
  await hubChecks({ check, root });
  await assignmentNoticeChecks({ check, root });
  await transcriptDateChecks({ check, root });
  await signerLanguageChecks({ check, root });
  await homeStatusChecks({ check, root });
  await demoLockChecks({ check, root });
  await advisorChoiceChecks({ check, root });
  await alreadyFiledChecks({ check, root });
  await integrityChecksG({ check, root });
  await requesterChecks({ check, root });
  await bookingPageChecks({ check, root });
}

module.exports = { uiux1GChecks };
