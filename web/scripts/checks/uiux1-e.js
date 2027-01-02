// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const day = (offset) => new Date(Date.now() + 7 * 3600e3 + offset * 864e5).toISOString().slice(0, 10);

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-e-'));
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
const room = main.querySelector('.container');
const place = (prefix) => {
  const message = h('p', { id: prefix + '-message', role: 'status', hidden: true });
  const box = h('section', { id: prefix + '-box' });
  room.append(message, box);
  return { message, box };
};
const features = Object.fromEntries(['requests', 'workflow', 'academics', 'registration', 'examTimetable', 'grades', 'internships', 'thesis', 'creditTransfer', 'docgen'].map((k) => [k, true]));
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
const named = (el, name) => el.querySelectorAll('button').find((b) => b.textContent === name);
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

async function status(p) {
  try {
    await p;
    return 200;
  } catch (err) {
    return err.status || err.message;
  }
}

async function academicsApi(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-e-db-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json') } }, { root });
  await db.saveTerm({ id: '2569-2', year: 2569, code: '2', name: { en: 'Semester 2/2569', th: 'ภาค 2/2569' }, kind: 'regular', startsOn: '2026-11-09', endsOn: '2027-03-19', status: 'teaching' });
  const access = {
    can: (user, permission) => user.perms.includes(permission),
    scopeUnits: () => null,
    tree: () => ({ rootId: 'root', list: [] }),
    loaded: () => false,
    is: { teacher: () => false, student: () => false },
  };
  const settings = { get: () => ({}), getOverrides: () => ({}), saveOverrides() {}, audit() {} };
  const routes = new Map();
  require('../../server/api/academics').register((method, url, handler) => routes.set(`${method} ${url}`, handler), { db, settings, access, auth: {}, features: { on: () => true } });
  const call = (perms, method, url, extra = {}) => routes.get(`${method} ${url}`)({ user: { id: 'u1', perms }, query: q(), params: {}, body: {}, req: {}, ...extra });
  return { db, call, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

async function termListChecks({ check, root }) {
  const OFFICE = ['registration.manage', 'registration.approve', 'grades.review', 'grades.approve', 'grades.manage', 'grades.view', 'exams.manage', 'exams.approve', 'internships.manage'];
  const w = await academicsApi(root);
  try {
    await check('uiux1 e: office-02 flows-13 the registration, grade, exam and internship offices can read the names and days of the terms, and nothing more of the academics system', async () => {
      for (const right of OFFICE) {
        const out = await w.call([right], 'GET', '/api/academics/terms');
        assert.deepEqual(out.terms, [{ id: '2569-2', name: { en: 'Semester 2/2569', th: 'ภาค 2/2569' }, startsOn: '2026-11-09', endsOn: '2027-03-19' }], right);
        assert.equal(out.staff, false, right);
        assert.equal(await status(w.call([right], 'GET', '/api/academics/overview')), 403, right);
        assert.equal(await status(w.call([right], 'GET', '/api/academics/sections')), 403, right);
        assert.equal(await status(w.call([right], 'POST', '/api/academics/terms', { body: {} })), 403, right);
      }
      for (const perms of [[], ['requests.own', 'sign.requests'], ['grades.enter'], ['internships.supervise']]) assert.equal(await status(w.call(perms, 'GET', '/api/academics/terms')), 403, perms.join());
      const staff = await w.call(['academics.view'], 'GET', '/api/academics/terms');
      assert.deepEqual([staff.staff, staff.terms[0].status], [true, 'teaching']);
    });
  } finally {
    w.cleanup();
  }
}

async function demoRegistrarChecks({ check, root }) {
  await check('uiux1 e: office-02 on a demo site the registrar role can see the academics records, and cannot change them', async () => {
    const { createDb } = require('../../server/db');
    const { createAccess } = require('../../server/lib/access');
    const P = require('../../server/lib/permissions');
    const siteMode = require('../../server/lib/site-mode');
    const { newUnitId } = require('../../server/lib/org');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-e-demo-'));
    try {
      const file = path.join(tmp, 'db.json');
      const open = () => createDb({ adapter: 'json', json: { file } }, { root });
      let db = await open();
      await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
      if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
      if (typeof db.close === 'function') await db.close();
      const env = { ...process.env, SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: file, SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads') };
      const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'demo-people.js')], { cwd: root, env, encoding: 'utf8', timeout: 150000 });
      assert.equal(r.status, 0, r.stderr || r.stdout);
      db = await open();
      const access = createAccess({}, { lockedPermissions: siteMode.DEMO_LOCKED_PERMISSIONS });
      await access.reload(db);
      for (const login of ['staff-001', 'staff-003', 'approver-004']) {
        const user = await db.findUserByLogin(login);
        if (!user) continue;
        assert.deepEqual([access.can(user, 'academics.view'), access.can(user, 'academics.manage')], [true, false], login);
      }
      assert.ok(await db.findUserByLogin('approver-004'));
      if (typeof db.close === 'function') await db.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

async function termPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 e: flows-33 the internship office picks a term from the list it may read', async () => {
      const out = run(dir, `replies.push({ url: /^\\/api\\/internships\\/office\\?/, data: { items: [], total: 0, counts: [] } });
        replies.push({ url: '/api/academics/overview', status: 403, data: { error: 'staff_only' } });
        replies.push({ url: '/api/academics/terms', data: { terms: [{ id: '2569-2', name: { th: 'ภาค 2' } }], staff: false } });
        await openPage('internships-office', '/internships-office#office', { internships: { office: true } });
        const view = () => document.querySelector('#ino-view-office');
        await until(() => Boolean(view().querySelector('.in-bar')));
        return { listed: view().querySelectorAll('option').some((o) => o.value === '2569-2'), asked: sent('GET', '/api/academics/overview').length };`);
      assert.deepEqual(out, { listed: true, asked: 0 });
    });

    await check('uiux1 e: flows-13 the grade office lists the terms without asking for the academics overview it may not read', async () => {
      const out = run(dir, `replies.push({ url: '/api/academics/overview', status: 403, data: { error: 'staff_only' } });
        const terms = { url: '/api/academics/terms', data: { terms: [{ id: '2569-2', name: { th: 'ภาค 2' } }], currentTermId: '2569-2', staff: false } };
        replies.push(terms);
        const { loadScope, filterBar } = await js('pages/grade-staff-common.js');
        const scope = await loadScope();
        const first = { select: filterBar(scope, { onChange() {} }).el.querySelectorAll('select').length, refused: sent('GET', '/api/academics/overview').length };
        terms.status = 403;
        terms.data = { error: 'staff_only' };
        const bad = filterBar(await loadScope(), { onChange() {} }).el;
        return { ...first, said: bad.textContent.includes('โหลดรายชื่อภาคเรียนไม่ได้') };`);
      assert.deepEqual(out, { select: 1, refused: 0, said: true });
    });

    await check('uiux1 e: flows-13 the registration office says when the list of terms could not be loaded instead of showing an empty box without a word', async () => {
      const out = run(dir, `replies.push({ url: '/api/academics/terms', status: 403, data: { error: 'staff_only' } });
        const { setUpBehalf } = await js('pages/registration-office-requests.js');
        const { box } = place('rg');
        await setUpBehalf()(box);
        return { input: Boolean(box.querySelector('input#rg-b-term')), said: box.textContent.includes('โหลดรายชื่อภาคเรียนไม่ได้') };`);
      assert.deepEqual(out, { input: true, said: true });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function returnedChecks({ check, root }) {
  const { regWorld } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, reg, sec, user, decide, submit, refused } = w;
  try {
    await check('uiux1 e: flows-14 a returned registration shows its owner the reason, and sending it again from the same items leaves no returned twin', async () => {
      const a = await sec('RG101');
      const b = await sec('RG102');
      const first = await submit('student', [{ action: 'add', sectionId: a.id }]);
      await decide('teacher', first.caseId, 'return', 'please add RG102 as well');
      const shown = async (who = 'student') => (await reg.me(await user(who), q({ termId: '2569-1' })));
      const card = (await shown()).requests.find((r) => r.id === first.request.id);
      assert.deepEqual([card.status, card.note], ['returned', 'please add RG102 as well']);
      await refused(reg.revise(await user('student2'), first.request.id), 'not_found', 404);
      const put = await reg.revise(await user('student'), first.request.id);
      assert.deepEqual(put.cart.items.map((x) => x.sectionId), [a.id]);
      assert.equal((await db.getRegRequest(first.request.id)).status, 'returned');
      const cart = await w.cart('student', [{ action: 'add', sectionId: a.id }, { action: 'add', sectionId: b.id }]);
      const again = await reg.submit(await user('student'), { termId: '2569-1', version: cart.cart.version, digest: cart.cart.digest });
      assert.notEqual(again.caseId, first.caseId);
      assert.equal((await db.getRegRequest(first.request.id)).status, 'withdrawn');
      assert.equal((await db.getCase(first.caseId)).status, 'cancelled');
      assert.deepEqual((await shown()).requests.map((r) => r.status).sort(), ['pending', 'withdrawn']);
      await refused(reg.revise(await user('student'), first.request.id), 'case_closed', 409);
    });

    await check('uiux1 e: learn-07 opening the registration page gives the warnings of the saved cart, the same ones submitting would give', async () => {
      const a = await sec('RG103');
      const b = await sec('RG111');
      const saved = await w.cart('student2', [{ action: 'add', sectionId: a.id }, { action: 'add', sectionId: b.id }]);
      assert.deepEqual(saved.checks.map((c) => c.code), ['missing_prerequisite']);
      const me = await reg.me(await user('student2'), q({ termId: '2569-1' }));
      assert.deepEqual(me.checks, saved.checks);
      assert.deepEqual((await reg.me(await user('student3'), q({ termId: '2569-1' }))).checks, []);
    });

    await check('uiux1 e: flows-15 the reviewer of a warning is named from the steps of the approval flow, not fixed to the head of department', async () => {
      const mine = async () => reg.me(await user('student3'), q({ termId: '2569-1' }));
      const thai = (list) => (list || []).map((n) => n.th);
      assert.deepEqual(thai((await mine()).reviewers), ['หัวหน้าสาขา']);
      const flows = require('../../server/lib/approvals/registration').DEFS[0][2].filter((s) => s.id !== 'head');
      await db.saveWorkflowFlow({ type: 'registration.request', steps: flows, updatedBy: 'check' });
      assert.deepEqual(thai((await mine()).reviewers), ['อาจารย์ที่ปรึกษา', 'งานทะเบียน']);
      const out = await submit('student3', [{ action: 'add', sectionId: (await sec('RG111')).id }]);
      const card = (await mine()).requests.find((r) => r.id === out.request.id);
      assert.deepEqual(thai(card.reviewers), ['อาจารย์ที่ปรึกษา', 'งานทะเบียน']);
      const { describe } = require('../../server/lib/registration/requests');
      const told = describe(await db.getCase(out.caseId)).map((d) => d.label.th).join(' ');
      assert.doesNotMatch(told, /หัวหน้าสาขา/);
      for (const lang of ['th', 'en']) {
        const words = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
        const fixed = Object.entries(words).filter(([k, v]) => /^registration\.(check|requests)\./.test(k) && /หัวหน้าสาขา|head of department/i.test(v));
        assert.deepEqual(fixed, [], lang);
      }
    });

    await check('uiux1 e: learn-19 the registration page opens on the term that is taking registrations, and else on the current term', async () => {
      await db.saveTerm({ id: '2568-2', year: 2568, code: '2', name: { en: 'Semester 2/2568', th: 'ภาค 2/2568' }, kind: 'regular', startsOn: day(-200), endsOn: day(-100), status: 'teaching' });
      w.settings.saveOverrides({ ...w.settings.getOverrides(), timetable: { currentTerm: '2568-2' } });
      const me = async () => (await reg.me(await user('student'), q())).termId;
      assert.equal(await me(), '2569-1');
      await w.event('2569-1', 'registration', day(-30), day(-20));
      for (const e of await db.listCalendarEvents({ termId: '2569-1' })) if (e.kind === 'registration' && e.endsOn >= day(0)) await db.deleteCalendarEvent(e.id);
      assert.equal(await me(), '2568-2');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
  const dir = stage(root);
  try {
    await check('uiux1 e: flows-14 the returned card shows the reason and a button that sends the same items back to the cart', async () => {
      const out = run(dir, `const { setUpRegister } = await js('pages/registration-cart.js');
        const request = { id: 'rr_1', status: 'returned', source: 'student', createdAt: '2026-12-20T00:00:00Z', exceptions: [], note: 'เลือกกลุ่มอื่น', items: [{ action: 'add', courseCode: 'CS101', result: 'pending' }] };
        const state = { termId: '2569-2', data: { windows: {}, blocks: [], requests: [request], cart: null, enrolled: [] } };
        replies.push({ method: 'POST', url: '/api/registration/requests/rr_1/revise', data: { cart: { items: [] }, checks: [] } });
        const { box } = place('rg');
        let again = 0;
        const show = setUpRegister({ state, reload: async () => { again += 1; } });
        await show(box);
        const button = named(box, 'แก้แล้วยื่นใหม่');
        if (button) press(button);
        await until(() => again);
        return { reason: box.textContent.includes('เลือกกลุ่มอื่น'), sent: sent('POST', '/api/registration/requests/rr_1/revise').length, again };`);
      assert.deepEqual(out, { reason: true, sent: 1, again: 1 });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function examOfficeChecks({ check, root }) {
  const { examWorld, room, isoDay } = require('./exams');
  const w = await examWorld(root);
  const { user, refused, section } = w;
  const x = w.flows.exams;
  try {
    await check('uiux1 e: office-04 the exam clash list names the student by number and name, also in a refused approval request', async () => {
      const a = await section('EX101', { students: ['student'] });
      const b = await section('EX102', { students: ['student'], teachers: ['teacher2'] });
      const officer = await user('officer');
      const one = await x.createSlot(officer, { sectionId: a.id, kind: 'final', date: isoDay(60), start: '09:00', end: '12:00', rooms: [room('101', 5)] });
      const two = await x.createSlot(officer, { sectionId: b.id, kind: 'final', date: isoDay(60), start: '10:00', end: '12:00', rooms: [room('102', 5)] });
      const list = await x.conflicts(officer, q({ termId: '2569-1' }));
      assert.equal(list.blocking.find((k) => k.code === 'student_clash').who, 's0001 · Exam Student One');
      const err = await refused(x.submitBatch(officer, { termId: '2569-1', unitId: w.units.dept.id, slotIds: [one.slot.id, two.slot.id] }, { prove: async () => {} }), 'exam_conflicts', 409);
      assert.equal(err.extra ? err.extra.blocking[0].who : err.blocking[0].who, 's0001 · Exam Student One');
    });
  } finally {
    w.cleanup();
  }
  const dir = stage(root);
  try {
    await check('uiux1 e: office-04 the clash table shows the person, not the account id', async () => {
      const out = run(dir, `const { conflictTables } = await js('pages/exam-office-conflicts.js');
        const box = h('section', {});
        box.append(...conflictTables({ blocking: [{ code: 'student_clash', userId: '012081bd-f3a8-4c2e-9d3b-000000000001', who: '64000001 · นภา', slotIds: [] }], warnings: [] }, []));
        return { id: box.textContent.includes('012081bd'), name: box.textContent.includes('64000001 · นภา') };`);
      assert.deepEqual(out, { id: false, name: true });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function printedChecks({ check, root }) {
  const { examWorld, room, isoDay } = require('./exams');
  const w = await examWorld(root);
  const { user, section, prove, decide, units } = w;
  const x = w.flows.exams;
  const thaiDay = (iso, zone) => new Intl.DateTimeFormat('th-TH-u-ca-buddhist', { day: 'numeric', month: 'short', year: 'numeric', timeZone: zone }).format(new Date(iso));
  try {
    await check('uiux1 e: learn-30 the printed exam timetable writes days as the site does, with the building and the word for the seat', async () => {
      const s = await section('EX101', { students: ['student'] });
      const officer = await user('officer');
      const made = await x.createSlot(officer, { sectionId: s.id, kind: 'final', date: isoDay(60), start: '09:00', end: '12:00', rooms: [room('301', 5)] });
      const batch = await x.submitBatch(officer, { termId: '2569-1', unitId: units.fac.id, slotIds: [made.slot.id] }, { prove });
      await decide('approver', batch.caseId);
      const { rows } = await x.pdfRows(await user('student'), '2569-1', 'th');
      assert.equal(rows[0][4], `${thaiDay(`${isoDay(60)}T00:00:00Z`, 'UTC')} 09:00-12:00 · ห้อง A 301 · ที่นั่ง 1`);
    });

    await check('uiux1 e: words-18 the notice of a coming exam names the kind of exam and the day in words', async () => {
      const s = await section('EX102', { students: ['student2'] });
      const officer = await user('officer');
      const made = await x.createSlot(officer, { sectionId: s.id, kind: 'midterm', date: isoDay(1), start: '09:00', end: '12:00', rooms: [room('101', 5)] });
      const batch = await x.submitBatch(officer, { termId: '2569-1', unitId: units.fac.id, slotIds: [made.slot.id] }, { prove });
      await decide('approver', batch.caseId);
      const [note] = await x.noticesFor(await user('student2'), 0);
      assert.match(note.title.th, /^ใกล้วันสอบ: EX102 \(สอบกลางภาค\) วันที่ \d{1,2} [ก-๙]+ \d{4} 09:00$/);
      assert.match(note.title.en, /^Exam soon: EX102 \(midterm exam\) on \d{1,2} [A-Za-z]+ \d{4} 09:00$/);
    });

    await check('uiux1 e: words-17 robust-24 a time printed on a document is the time of the university, set in its settings, and says no UTC', async () => {
      const { printedTime } = require('../../server/lib/languages');
      assert.match(printedTime('2026-12-25T22:07:00Z', 'th', 'Asia/Bangkok'), /^26 ธันวาคม 2569 .*05:07 น\.$/);
      const { createClassLists } = require('../../server/lib/class-lists');
      const zlib = require('node:zlib');
      const text = (buffer) => {
        const found = [];
        for (let at = buffer.indexOf('PK\x03\x04'); at >= 0; at = buffer.indexOf('PK\x03\x04', at + 4)) {
          const size = buffer.readUInt32LE(at + 18);
          const nameLength = buffer.readUInt16LE(at + 26);
          const from = at + 30 + nameLength + buffer.readUInt16LE(at + 28);
          if (buffer.subarray(at + 30, at + 30 + nameLength).toString() !== 'word/document.xml') continue;
          const raw = buffer.subarray(from, from + size);
          found.push((buffer.readUInt16LE(at + 8) ? zlib.inflateRawSync(raw) : raw).toString('utf8'));
        }
        return found.join('');
      };
      const fakeDb = { listClassList: async () => ({ items: [{ userId: 'u1', studentId: '64000001', name: { th: 'นภา', en: 'Napha' }, status: '', cohortGroup: '' }], total: 1 }), addClassListView: async () => {}, addRecordViews: async () => {} };
      const access = { can: () => true, scopeUnits: () => null, tree: () => ({ rootId: 'r', list: [], byId: new Map(), descendants: () => new Set() }), loaded: () => true, isHeld: () => false, is: { student: () => false } };
      const lists = createClassLists({ db: fakeDb, access, settings: { get: () => ({ academics: { timezone: 'Pacific/Kiritimati' } }) } });
      const before = new Date();
      const out = text((await lists.exportDocx({ id: 'u9' }, q({ lang: 'th', admissionYear: '2569' }))).buffer);
      assert.ok(out.includes(thaiDay(before.toISOString(), 'Pacific/Kiritimati').replace('ธ.ค.', 'ธันวาคม').split(' ')[0]), 'day of the set zone');
      assert.match(out, /พิมพ์เมื่อ \d{1,2} [ก-๙]+ \d{4} [^<]*\d{2}:\d{2} น\. · 1 คน/);
      assert.doesNotMatch(out, /UTC/);
    });
  } finally {
    w.cleanup();
  }
}

async function printHeadChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 e: learn-29 robust-10 the class timetable, the grades and the fees print a heading with the owner, the term and the time, shown only on paper', async () => {
      const out = run(dir, `replies.push({ url: '/api/me/class-timetable', data: { termId: '2569-2', terms: [{ id: '2569-2', name: { th: 'ภาค 2/2569' }, hasData: true }], sections: [] } });
        await openPage('class-timetable', '/class-timetable', { user: { id: 'u1', name: 'สมชาย ใจดี', studentId: '64000001', facultyName: { th: 'คณะวิศวกรรมศาสตร์', en: 'Engineering' }, role: 'student' } });
        await until(() => Boolean(document.querySelector('.print-head')));
        const head = document.querySelector('.print-head');
        const text = head ? head.textContent : '';
        return { named: ['สมชาย ใจดี', '64000001', 'คณะวิศวกรรมศาสตร์', 'ภาค 2/2569', 'พิมพ์เมื่อ'].filter((x) => !text.includes(x)) };`);
      assert.deepEqual(out, { named: [] });
      const read = (...p) => fs.readFileSync(path.join(root, 'public', ...p), 'utf8');
      const paper = read('css', 'pages', 'print-head.css');
      assert.match(paper, /^\.print-head \{ display: none; \}/);
      assert.match(paper, /@media print \{[\s\S]*\.print-head \{ display: grid;/);
      assert.match(paper, /@media print \{[\s\S]*\.demo-banner \{ display: none !important; \}/);
      for (const view of ['class-timetable', 'grades', 'fees']) assert.match(fs.readFileSync(path.join(root, 'views', `${view}.html`), 'utf8'), /css\/pages\/print-head\.css/, view);
      for (const page of ['grades', 'fees']) assert.match(read('js', 'pages', `${page}.js`), /printHead\(me, \{ title:/, page);
      assert.match(read('css', 'pages', 'class-timetable.css'), /@media print \{[\s\S]*\.ct-exams > \.btn/);
      assert.match(read('css', 'pages', 'grades.css'), /@media print \{\s*[^}]*\.gp-appeal/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function pickerChecks({ check, root }) {
  const { examWorld } = require('./exams');
  const w = await examWorld(root);
  const { user, section, refused } = w;
  const x = w.flows.exams;
  try {
    await check('uiux1 e: office-11 the exam office finds a section by course, only the sections of its own units', async () => {
      const s = await section('EX103');
      const found = await x.sectionChoices(await user('officer'), q({ termId: '2569-1', q: 'ex103' }));
      assert.deepEqual(found.items.map((i) => i.sectionId), [s.id]);
      assert.deepEqual((await x.sectionChoices(await user('officerFar'), q({ termId: '2569-1', q: 'ex103' }))).items, []);
      await refused(x.sectionChoices(await user('student'), q({ termId: '2569-1', q: 'ex103' })), 'forbidden', 403);
    });
  } finally {
    w.cleanup();
  }
  await check('uiux1 e: office-38 an officer who manages sections can search teachers by name, and nobody else can', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-e-pick-'));
    try {
      const { createDb } = require('../../server/db');
      const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json') } }, { root });
      await db.createUser({ studentId: 'teacher-090', email: 't90@example.org', name: 'ครูค้นหา ทดสอบ', faculty: '', passwordHash: 'x', role: 'teacher', orgUnitId: null, roles: [] });
      await db.createUser({ studentId: '64999999', email: 's99@example.org', name: 'ครูค้นหา ที่เป็นนักศึกษา', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: null, roles: [] });
      const routes = new Map();
      const access = { can: (u, p) => u.perms.includes(p), scopeUnits: () => null, tree: () => ({ rootId: 'root', list: [] }), loaded: () => false, is: { teacher: (u) => u.role === 'teacher', student: () => false } };
      require('../../server/api/academics').register((method, url, handler) => routes.set(`${method} ${url}`, handler), { db, settings: { get: () => ({}) }, access, auth: {}, features: { on: () => true } });
      const call = (perms) => routes.get('GET /api/academics/teachers')({ user: { id: 'u1', perms }, query: q({ q: 'ครูค้นหา' }) });
      assert.deepEqual(await call(['academics.manage']), { teachers: [{ login: 'teacher-090', name: 'ครูค้นหา ทดสอบ' }] });
      assert.equal(await status(call(['academics.view'])), 403);
      assert.equal(await status(call([])), 403);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  const dir = stage(root);
  try {
    await check('uiux1 e: office-11 the exam form fills the section code from the search, and a refused code names the box', async () => {
      const out = run(dir, `const { slotForm } = await js('pages/exam-office-slots.js');
        replies.push({ url: /^\\/api\\/exams\\/sections\\?/, data: { items: [{ sectionId: '2569-2|CS101|01', courseCode: 'CS101', name: { th: 'โปรแกรม' }, section: '01', teachers: [] }] } });
        replies.push({ method: 'POST', url: '/api/exams/slots', status: 400, data: { error: 'invalid_fields', fields: { sectionId: 'unknown_reference' } } });
        const form = slotForm(null, () => {}, '2569-2');
        document.body.append(form);
        const search = form.querySelector('#xo-find-section');
        search.typeIn('CS101');
        await until(() => Boolean(form.querySelector('.pick-list__item')));
        press(form.querySelector('.pick-list__item'));
        const code = form.querySelectorAll('input').find((i) => i.getAttribute('maxlength') === '80');
        const filled = code.value;
        submit(form);
        await until(() => code.getAttribute('aria-invalid') === 'true');
        return { filled, marked: code.getAttribute('aria-invalid'), said: form.textContent.includes('อยู่นอกหน่วยงานที่ดูแล') };`);
      assert.deepEqual(out, { filled: '2569-2|CS101|01', marked: 'true', said: true });
    });

    await check('uiux1 e: office-11 the registration office picks a section by name and sees an example of the current term', async () => {
      const out = run(dir, `replies.push({ url: '/api/academics/terms', data: { terms: [{ id: '2570-1', name: { th: 'ภาค 1' } }], currentTermId: '2570-1' } });
        replies.push({ url: /^\\/api\\/registration\\/sections\\?/, data: { items: [{ sectionId: '2570-1|CS101|01', courseCode: 'CS101', name: { th: 'โปรแกรม' }, section: '01', teachers: ['อาจารย์ ก'] }] } });
        const { setUpBehalf } = await js('pages/registration-office-requests.js');
        const { box } = place('rg');
        await setUpBehalf()(box);
        const code = box.querySelector('#rg-b-section');
        box.querySelector('#rg-b-find').typeIn('โปรแกรม');
        await until(() => Boolean(box.querySelector('.pick-list__item')));
        press(box.querySelector('.pick-list__item'));
        return { example: code.getAttribute('placeholder'), filled: code.value };`);
      assert.deepEqual(out, { example: '2570-1|CS101|01', filled: '2570-1|CS101|01' });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function studentPageChecks({ check, root }) {
  const dir = stage(root);
  const open = `const { setUpRegister } = await js('pages/registration-cart.js');
    const section = { sectionId: '2569-2|CS101|01', courseCode: 'CS101', name: { th: 'โปรแกรม' }, section: '01', credits: 3, schedule: [], teachers: [], seats: null, taken: 0, waitlisted: 0 };
    replies.push({ url: /^\\/api\\/registration\\/sections\\?/, data: { items: [section] } });
    const item = { itemId: 'ri_1', action: 'add', sectionId: section.sectionId, courseCode: 'CS101', credits: 3 };
    replies.push({ method: 'PUT', url: '/api/registration/me/cart', data: { cart: { version: 1, digest: 'd', items: [item] }, checks: [] } });
    const state = { termId: '2569-2', data: { windows: {}, blocks: [], requests: [], cart: null, enrolled: [{ sectionId: 'x|1', courseCode: 'MA101', courseName: { th: 'คณิต' }, status: 'enrolled' }], checks: [] } };
    const { box } = place('rg');
    await setUpRegister({ state, reload: async () => {} })(box);`;
  try {
    await check('uiux1 e: learn-08 adding a course keeps what was searched and its results', async () => {
      const out = run(dir, `${open}
        box.querySelector('#rg-search').typeIn('CS1');
        await until(() => Boolean(named(box, 'เพิ่ม')));
        press(named(box, 'เพิ่ม'));
        await until(() => box.textContent.includes('นำออก'));
        return { typed: box.querySelector('#rg-search').value, still: Boolean(named(box, 'เพิ่ม')) };`);
      assert.deepEqual(out, { typed: 'CS1', still: true });
    });

    await check('uiux1 e: robust-12 the drop and withdraw buttons say which course they are for', async () => {
      const out = run(dir, `${open}
        return box.querySelectorAll('button').filter((b) => b.dataset.focus && /^(drop|withdraw):/.test(b.dataset.focus)).map((b) => b.getAttribute('aria-label'));`);
      assert.deepEqual(out, ['ลด MA101', 'ถอน (W) MA101']);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function thesisAndTransferChecks({ check, root }) {
  const { t4World } = require('./class-lists');
  const w = await t4World(root, 'ue');
  const { db, user } = w;
  try {
    await check('uiux1 e: learn-20 the courses to ask credit for come with their names, and courses already credited are left out', async () => {
      const real = db.listTransferCredits;
      db.listTransferCredits = async () => [{ id: 'tc1', courseCode: 'TC102', credits: 3, requestId: 'x', createdAt: new Date().toISOString() }];
      try {
        const mine = await w.flows.transfer.me(await user('student'));
        const codes = mine.choices.map((c) => c.code);
        assert.deepEqual(codes, ['TC101', 'TC103', 'TC104', 'TC105']);
        assert.ok(mine.choices.every((c) => c.name && (c.name.th || c.name.en)), JSON.stringify(mine.choices));
      } finally {
        db.listTransferCredits = real;
      }
    });
    await check('uiux1 e: learn-35 the thesis page is told the level of study', async () => {
      assert.equal((await w.flows.thesis.me(await user('student'))).level, 'bachelor');
    });
  } finally {
    await w.close();
  }
  const dir = stage(root);
  const thesis = (reply) => `replies.push({ url: '/api/thesis/me', data: ${reply} });
    await openPage('thesis', '/thesis', { thesis: { own: true } });
    await until(() => Boolean(document.querySelector('#th-root').querySelector('select') || document.querySelector('#th-root').textContent.includes('เสร็จ')));
    const kind = document.querySelector('#th-root').querySelector('select');`;
  const project = `{ id: 't1', title: { th: 'โครงงาน', en: 'P' }, kind: 'project', status: 'completed', level: 'own', advisors: [], committee: [], events: [], submissions: [], can: {}, caseIds: [] }`;
  try {
    await check('uiux1 e: learn-35 an undergraduate starts at the project, a graduate student at the thesis, and a finished one gets no new form', async () => {
      assert.equal(run(dir, `${thesis(`{ items: [], level: 'bachelor' }`)} return kind.value;`), 'project');
      assert.equal(run(dir, `${thesis(`{ items: [], level: 'master' }`)} return kind.value;`), 'thesis');
      assert.equal(run(dir, `${thesis(`{ items: [${project}], level: 'bachelor' }`)} return kind ? 'form' : 'none';`), 'none');
    });

    await check('uiux1 e: learn-28 a thesis appointment under the exams is named in words', async () => {
      const out = run(dir, `replies.push({ url: '/api/me/class-timetable', data: { termId: '2569-2', terms: [{ id: '2569-2', name: { th: 'ภาค 2' }, hasData: true }], sections: [] } });
        replies.push({ url: '/api/thesis/me/events', data: { items: [{ kind: 'progress', date: '2027-01-14', start: '09:00', end: '10:00', place: 'online', status: 'scheduled' }, { kind: 'defence', date: '2027-02-14', start: '09:00', end: '10:00', place: 'A 301', status: 'scheduled' }] } });
        await openPage('class-timetable', '/class-timetable', { thesis: { own: true } });
        await until(() => Boolean(document.querySelector('.ct-exam__thesis')));
        const text = document.querySelector('.ct-exam__thesis').textContent;
        return ['รายงานความก้าวหน้า', 'สอบป้องกัน', 'ออนไลน์', 'progress', 'defence', 'online'].filter((x) => text.includes(x));`);
      assert.deepEqual(out, ['รายงานความก้าวหน้า', 'สอบป้องกัน', 'ออนไลน์']);
    });

    await check('uiux1 e: learn-23 the day column of the timetables is wide enough for the longest Thai day', () => {
      for (const [file, box] of [['class-timetable.css', '.ct-board'], ['teaching-timetables.css', '.tt-detail']]) {
        const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', file), 'utf8');
        const width = new RegExp(`${box.replace('.', '\\.')} \\.wk-row \\{ grid-template-columns: ([\\d.]+)rem`).exec(css);
        assert.ok(width && Number(width[1]) >= 4.25, file);
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function officeFormChecks({ check, root }) {
  await check('uiux1 e: office-10 a demo keeps a short building and room code, and replaces other words with ones that can be read', () => {
    const { sampleBody } = require('../../server/lib/demo-text');
    const kept = { rooms: [{ building: 'A', room: '301' }, { building: 'IT', room: 'A-12' }] };
    assert.deepEqual(sampleBody('/api/exams/slots', kept).body, kept);
    const typed = sampleBody('/api/exams/slots', { rooms: [{ building: 'ตึกของสมชาย', room: 'call me 0899999999' }, { building: 'my house', room: 'ห้องลับ' }] }).body.rooms;
    assert.match(typed[0].building, /^อาคารตัวอย่าง \d{3}$/);
    assert.match(typed[0].room, /^Sample room \d{3}$/);
    assert.match(typed[1].building, /^Sample building \d{3}$/);
    assert.match(typed[1].room, /^ห้องตัวอย่าง \d{3}$/);
    assert.ok(!JSON.stringify(typed).includes('สมชาย'));
  });
  const dir = stage(root);
  try {
    await check('uiux1 e: office-33 the courses of a curriculum pick a group by its name, and a group code left empty is made for it', async () => {
      const out = run(dir, `const ui = await js('pages/academics-ui.js');
        ui.setOverview({ units: [], terms: [], can: { manage: true, manageAll: true }, manageable: null, rootId: 'r' });
        replies.push({ method: 'POST', url: '/api/academics/curricula/cur1', data: { curriculum: {} } });
        replies.push({ url: '/api/academics/curricula', data: { curricula: [{ id: 'cur1', code: 'CS', name: { th: 'วิทยา', en: 'CS' }, degree: {}, year: 2570, totalCredits: 120, unitId: '', categories: [{ key: 'general', name: { th: 'หมวดศึกษาทั่วไป', en: 'General' }, minCredits: 30 }, { key: '', name: { th: 'หมวดวิชาเฉพาะ', en: 'Major courses' }, minCredits: 60 }], courses: [{ courseCode: 'CS101', categoryKey: 'general', required: true }] }] } });
        const { setUpCurricula } = await js('pages/academics-curricula.js');
        const root = h('div', {});
        document.body.append(root);
        setUpCurricula(root);
        await until(() => Boolean(named(root, 'แก้ไข')));
        press(named(root, 'แก้ไข'));
        const dialog = document.querySelector('dialog');
        const select = dialog.querySelector('#ac-cc-0-cat');
        const labels = select.querySelectorAll('option').map((o) => o.textContent);
        select.typeIn(select.querySelectorAll('option')[1].value);
        submit(dialog.querySelector('form'));
        await until(() => sent('POST', '/api/academics/curricula/cur1').length);
        const body = sent('POST', '/api/academics/curricula/cur1')[0].body;
        return { labels, keys: body.categories.map((c) => c.key), course: body.courses[0].categoryKey };`);
      assert.deepEqual(out, { labels: ['หมวดศึกษาทั่วไป', 'หมวดวิชาเฉพาะ'], keys: ['general', 'major-courses'], course: 'major-courses' });
    });

    await check('uiux1 e: office-36 the section and curriculum forms say that the end is before the start, that a box is empty and that the person is not a teacher', async () => {
      const out = run(dir, `const ui = await js('pages/academics-ui.js');
        ui.setOverview({ units: [], terms: [{ id: '2569-2', name: { th: 'ภาค 2' }, status: 'teaching' }], currentTermId: '2569-2', can: { manage: true, manageAll: true }, manageable: null, rootId: 'r' });
        replies.push({ url: '/api/academics/curricula', data: { curricula: [] } });
        const { setUpCurricula } = await js('pages/academics-curricula.js');
        const list = h('div', {});
        document.body.append(list);
        setUpCurricula(list);
        press(named(list, 'เพิ่มหลักสูตร'));
        let dialog = document.querySelector('dialog');
        submit(dialog.querySelector('form'));
        await until(() => !dialog.querySelector('#ac-cur-year-error').hidden);
        const curriculum = { year: dialog.querySelector('#ac-cur-year-error').textContent, total: dialog.querySelector('#ac-cur-total-error').textContent, posted: sent('POST', '/api/academics/curricula').length };
        dialog.close();
        replies.push({ url: /^\\/api\\/academics\\/sections\\?/, data: { sections: [], more: false } });
        const { setUpSections } = await js('pages/academics-sections.js');
        const root = h('div', {});
        document.body.append(root);
        setUpSections(root);
        press(named(root, 'เพิ่มกลุ่มเรียน'));
        dialog = document.querySelector('dialog');
        dialog.querySelector('#ac-m-0-start').value = '16:00';
        dialog.querySelector('#ac-m-0-end').value = '13:00';
        submit(dialog.querySelector('form'));
        const error = dialog.querySelector('#ac-sec-schedule-error');
        await until(() => !error.hidden);
        return { curriculum, times: error.textContent, teacher: ui.fieldText('not_teacher:staff-005') };`);
      assert.deepEqual(out, { curriculum: { year: 'กรุณากรอกช่องนี้', total: 'กรุณากรอกช่องนี้', posted: 0 }, times: 'เวลาสิ้นสุดต้องหลังเวลาเริ่ม', teacher: 'บัญชี staff-005 ไม่ใช่อาจารย์' });
    });

    await check('uiux1 e: office-35 a calendar day outside the term is saved only after a question', async () => {
      const out = run(dir, `const ui = await js('pages/academics-ui.js');
        ui.setOverview({ settings: { pattern: 'two_summer', timezone: 'Asia/Bangkok', yearEra: 'BE', creditLimit: 22 }, units: [], terms: [{ id: '2569-2', name: { th: 'ภาค 2/2569' }, status: 'teaching', startsOn: '2026-11-09', endsOn: '2027-03-19' }], currentTermId: '2569-2', can: { manage: true, manageAll: true }, manageable: null, rootId: 'r' });
        replies.push({ url: '/api/academics/terms/2569-2/events', data: { events: [] } });
        replies.push({ method: 'POST', url: '/api/academics/events', data: { event: {} } });
        const { setUpTerms } = await js('pages/academics-terms.js');
        const root = h('div', {});
        document.body.append(root);
        setUpTerms(root, { onTerms() {} });
        await tick(20);
        press(named(root, 'เพิ่มวัน'));
        const form = document.querySelector('dialog').querySelector('form');
        form.querySelector('#ac-ev-starts').value = '2027-09-06';
        form.querySelector('#ac-ev-ends').value = '2027-09-10';
        submit(form);
        await until(() => Boolean(document.querySelector('.confirm__text')) || sent('POST', '/api/academics/events').length);
        const question = document.querySelector('.confirm__text');
        const asked = question ? question.textContent : '';
        const before = sent('POST', '/api/academics/events').length;
        const box = question.closest('dialog');
        press(box.querySelector('button[type="submit"]'));
        box.close();
        await until(() => sent('POST', '/api/academics/events').length);
        return { asked: asked.includes('นอกช่วง'), before, after: sent('POST', '/api/academics/events').length };`);
      assert.deepEqual(out, { asked: true, before: 0, after: 1 });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function uiux1EChecks({ check, root }) {
  await termListChecks({ check, root });
  await demoRegistrarChecks({ check, root });
  await termPageChecks({ check, root });
  await returnedChecks({ check, root });
  await examOfficeChecks({ check, root });
  await printedChecks({ check, root });
  await printHeadChecks({ check, root });
  await pickerChecks({ check, root });
  await studentPageChecks({ check, root });
  await thesisAndTransferChecks({ check, root });
  await officeFormChecks({ check, root });
}

module.exports = { uiux1EChecks };
