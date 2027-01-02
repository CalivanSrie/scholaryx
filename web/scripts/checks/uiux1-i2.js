// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-i2-'));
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
const BRANDING = { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' };
replies.push({ url: '/api/branding', data: BRANDING });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const openPage = async (view, url, me = {}) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'staff' }, permissions: [], home: '/home', idleMinutes: 0, ...me } });
  await js('pages/' + view + '.js');
  await until(() => ready);
  await tick(20);
};
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 90000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const UNIT = { id: 'un_root', kind: 'university', code: 'university', name: { th: 'มหาวิทยาลัยตัวอย่าง', en: 'Sample University' } };
const FACULTY = { id: 'un_fac', kind: 'faculty', code: 'faculty-2', name: { th: 'คณะวิทยาศาสตร์', en: 'Faculty of Science' } };

const DASHBOARD = `const UNIT = ${JSON.stringify(UNIT)};
const FACULTY = ${JSON.stringify(FACULTY)};
const metric = (key, name, dims, views, unit = 'cases', term = false) => ({ key, name: { th: name, en: name }, unit, dims, fixed: [], measures: [], views, suppress: 'never', term });
const metrics = [metric('grades.distribution', 'การกระจายเกรด', ['unit', 'letter'], [['letter']], 'cases', true)];
const at = new Date().toISOString();
replies.push({ url: /^\\/api\\/dashboard\\/metrics\\//, data: (c) => (/by=unit/.test(c.url)
  ? { metric: metrics[0], by: ['unit'], rows: [{ unit: FACULTY.id, value: 128, suppressed: false }], names: { unit: { [FACULTY.id]: FACULTY } }, computedAt: at, minCell: 5 }
  : { metric: metrics[0], by: ['letter'], rows: [{ letter: 'A', value: 128, suppressed: false }], names: {}, computedAt: at, minCell: 5 }) });
replies.push({ url: /^\\/api\\/dashboard(\\?|$)/, data: { unit: UNIT, units: [UNIT, FACULTY], term: '2569-2', terms: [{ id: '2569-2', name: { th: 'ภาคเรียนที่ 2/2569', en: 'Semester 2/2569' } }], minCell: 5, retentionAfter: [1], currency: 'THB', metrics, tiles: [{ metric: 'grades.distribution', value: 128, suppressed: false, computedAt: at, trend: [] }] } });
await openPage('dashboard', '/dashboard', { dashboard: { view: true } });
await until(() => document.querySelector('.db-tile') && document.querySelector('#db-grades-title'));
`;

const UNITS = `const UNIT = ${JSON.stringify(UNIT)};
const FACULTY = ${JSON.stringify(FACULTY)};
const texts = (el) => el.querySelectorAll('option').map((o) => o.textContent);
`;

const NEWS = `putView(readFileSync(new URL('./views/staff.html', import.meta.url), 'utf8'));
const ann = (over = {}) => ({ id: 'a1', version: 3, title: { th: 'ประกาศปิดระบบ', en: 'System closed' }, body: { th: 'รายละเอียด', en: 'Details' }, important: false, publicPage: false, requireAck: true, ackBy: null, expiresOn: null,
  status: 'published', fanout: 'done', audience: { kind: 'everyone', unitIds: [], sectionIds: [], curriculumIds: [], roles: [], admitYears: [] }, audienceCount: 5, readCount: 2, ackCount: 1, publishedAt: '2026-12-01T03:00:00.000Z', canEdit: true, canPeople: true, ...over });
const openNews = async (items, options = {}) => {
  replies.push({ url: '/api/staff/announcements/audience-options', data: { roles: [], units: [], sections: [], curricula: [], years: [], everyone: true, max: 20, ...options } });
  replies.push({ url: /^\\/api\\/staff\\/announcements\\?/, data: { items, total: items.length } });
  replies.push({ method: 'POST', url: '/api/staff/announcements/audience-count', data: { count: 5 } });
  (await js('core/i18n.js')).applyI18n(document);
  const news = await js('pages/staff-news.js');
  await news.setUpNews();
  await tick(30);
};
const button = (words) => document.querySelectorAll('#news-list button').find((b) => b.textContent.includes(words));
`;

async function unitNameChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 office-15 flows-34: the dashboard names units without their internal codes, in the picker and in the breakdown', () => {
      const out = run(dir, `${DASHBOARD}
        document.querySelector('#db-x-metric').value = 'grades.distribution';
        document.querySelector('#db-x-by').value = 'unit';
        submit(document.querySelector('#db-explore-form'));
        await until(() => document.querySelector('#db-x-result table'));
        return { picker: document.querySelector('#db-unit').querySelectorAll('option').map((o) => o.textContent), values: document.querySelector('#db-unit').querySelectorAll('option').map((o) => o.value), cell: document.querySelector('#db-x-result tbody th').textContent };`);
      assert.deepEqual(out.picker, ['มหาวิทยาลัยตัวอย่าง', 'คณะวิทยาศาสตร์']);
      assert.deepEqual(out.values, ['un_root', 'un_fac'], 'the value sent back is unchanged');
      assert.equal(out.cell, 'คณะวิทยาศาสตร์');
    });

    await check('uiux1 office-15: data quality, statistics export and evaluation rounds show unit names, with the code only to tell two units of one name apart', () => {
      const out = run(dir, `${UNITS}
        const twin = (id, code) => ({ id, kind: 'department', code, name: { th: 'ฝ่ายวิชาการ', en: 'Academic affairs' } });
        replies.push({ url: /^\\/api\\/quality/, data: { unitId: UNIT.id, units: [UNIT, FACULTY, twin('d1', 'aa'), twin('d2', 'bb')], checks: [], scannedAt: null } });
        await openPage('data-quality', '/data-quality');
        await until(() => document.querySelector('#dq-unit option'));
        const quality = texts(document.querySelector('#dq-unit'));
        replies.push({ url: /^\\/api\\/stats\\/templates/, data: { templates: [], manage: false, export: true, units: [UNIT, FACULTY], terms: { list: [], current: '' }, minCell: 5, languages: ['th', 'en'] } });
        replies.push({ url: /^\\/api\\/stats\\/runs/, data: { runs: [], total: 0 } });
        const st = document.querySelector('.app-main .container');
        putView(readFileSync(new URL('./views/stats-export.html', import.meta.url), 'utf8'));
        await js('pages/stats-export.js');
        await until(() => document.querySelector('#sx-unit option'));
        const stats = texts(document.querySelector('#sx-unit'));
        replies.push({ url: /^\\/api\\/evaluation\\/forms/, data: { items: [] } });
        replies.push({ url: /^\\/api\\/evaluation\\/rounds\\?limit=50/, data: { items: [{ id: 'r1', termId: '2569-1', unitId: FACULTY.id, opensOn: '2026-10-01', closesOn: '2026-10-20', status: 'published', state: 'closed', sectionCount: 3 }], units: [UNIT, FACULTY], terms: [], total: 1 } });
        const box = h('div');
        document.body.append(box);
        const rounds = await js('pages/evaluation-office-rounds.js');
        await rounds.roundsView(box);
        const cell = box.querySelectorAll('td, th').map((c) => c.textContent).find((x) => x.includes('คณะ'));
        press(box.querySelector('button'));
        await until(() => box.querySelector('select'));
        return { quality, stats, cell, form: box.querySelectorAll('select')[1].querySelectorAll('option').map((o) => o.textContent) };`);
      assert.deepEqual(out.quality, ['มหาวิทยาลัยตัวอย่าง', 'คณะวิทยาศาสตร์', 'ฝ่ายวิชาการ (aa)', 'ฝ่ายวิชาการ (bb)']);
      assert.deepEqual(out.stats, ['มหาวิทยาลัยตัวอย่าง', 'คณะวิทยาศาสตร์']);
      assert.equal(out.cell, 'คณะวิทยาศาสตร์');
      assert.deepEqual(out.form, ['มหาวิทยาลัยตัวอย่าง', 'คณะวิทยาศาสตร์']);
    });

    await check('uiux1 office-20 flows-35: a closed round says closed once, and a published round that is open says both', () => {
      const out = run(dir, `
        replies.push({ url: /^\\/api\\/evaluation\\/forms/, data: { items: [] } });
        const round = (id, status, state) => ({ id, termId: '2569-1', unitId: 'un_fac', opensOn: '2026-10-01', closesOn: '2026-10-20', status, state, sectionCount: 3 });
        replies.push({ url: /^\\/api\\/evaluation\\/rounds/, data: { items: [round('r1', 'closed', 'closed'), round('r2', 'published', 'open')], units: [], terms: [], total: 2 } });
        const box = h('div');
        document.body.append(box);
        const rounds = await js('pages/evaluation-office-rounds.js');
        await rounds.roundsView(box);
        return box.querySelectorAll('tbody tr').map((tr) => tr.children[3].textContent);`);
      assert.deepEqual(out, ['ปิดแล้ว', 'อนุมัติแล้ว · เปิดอยู่']);
    });

    await check('uiux1 office-44: the list of who read an announcement names each unit', () => {
      const out = run(dir, `${NEWS}
        replies.push({ url: /^\\/api\\/staff\\/announcements\\/a1\\/people/, data: { items: [{ name: 'สมหญิง', studentId: '64000001', unit: 'faculty-4', unitName: { th: 'คณะวิศวกรรมศาสตร์', en: 'Engineering' }, readAt: null, ackAt: null, recipient: true }], total: 1 } });
        await openNews([ann()]);
        press(button('อ่าน'));
        await until(() => document.querySelector('#news-people-rows td'));
        return document.querySelector('#news-people-rows').querySelectorAll('td')[2].textContent;`);
      assert.equal(out, 'คณะวิศวกรรมศาสตร์');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await check('uiux1 office-44: the server sends the unit\'s name with each reader, keeping the code and id', async () => {
    const { announcementWorld } = require('./announcements');
    assert.equal(typeof announcementWorld, 'function');
    const w = await announcementWorld(root);
    try {
      const { x, user, units } = w;
      const made = await x.createAnnouncement(await user('poster'), { titleTh: 'ก', titleEn: 'A', audience: { kind: 'groups', unitIds: [units.dept.id], roles: ['student'], admitYears: [], sectionIds: [], curriculumIds: [] } });
      const people = await x.people(await user('poster'), made.announcement.id, q());
      assert.ok(people.items.length);
      assert.deepEqual(people.items[0].unitName, units.dept.name);
      assert.equal(people.items[0].unit, units.dept.code);
    } finally {
      w.cleanup();
    }
  });
}

const SEND = `const form = document.querySelector('#news-form');
const send = async (status, data) => {
  replies.splice(replies.findIndex((r) => r.marked), replies.some((r) => r.marked) ? 1 : 0);
  replies.unshift({ marked: true, method: 'POST', url: /^\\/api\\/staff\\/announcements(\\/a1)?$/, status, data });
  submit(form);
  await tick(30);
};
`;

async function announcementPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 office-41: a refused announcement names the field that is wrong and marks it', () => {
      const out = run(dir, `${NEWS}${SEND}
        await openNews([]);
        const seen = () => ({ words: document.querySelector('#news-error').textContent, marked: ['titleTh', 'titleEn', 'ackBy', 'expiresOn'].filter((n) => form[n].getAttribute('aria-invalid') === 'true') });
        await send(400, { error: 'invalid_fields', fields: { title: 'required' } });
        const title = seen();
        await send(400, { error: 'invalid_fields', fields: { expiresOn: 'invalid' } });
        const date = seen();
        await send(201, { announcement: { fanout: 'done' } });
        return { title, date, after: seen(), hidden: document.querySelector('#news-error').hidden };`);
      assert.match(out.title.words, /กรุณากรอกหัวข้อเป็น/);
      assert.deepEqual(out.title.marked, ['titleEn']);
      assert.match(out.date.words, /กรุณาตรวจสอบวันที่/);
      assert.deepEqual(out.date.marked, ['expiresOn']);
      assert.deepEqual([out.after.marked, out.hidden], [[], true]);
    });

    await check('uiux1 office-43: the text of an announcement someone has acknowledged is locked from the start, with the reason', () => {
      const out = run(dir, `${NEWS}
        await openNews([ann(), ann({ id: 'a2', title: { th: 'ยังไม่มีใครรับทราบ', en: 'Fresh' }, ackCount: 0 })]);
        const form = document.querySelector('#news-form');
        const note = () => document.querySelector('#news-text-locked');
        const state = () => ({ locked: ['titleTh', 'titleEn', 'bodyTh', 'bodyEn'].map((n) => Boolean(form[n].readOnly)), note: Boolean(note()) && !note().hidden, words: note() ? note().textContent : '', expires: Boolean(form.expiresOn.readOnly) });
        const edits = document.querySelectorAll('#news-list button').filter((b) => b.textContent === 'แก้ไข');
        press(edits[0]);
        const locked = state();
        press(document.querySelector('#news-cancel'));
        const cleared = state();
        press(edits[0]);
        press(edits[1]);
        return { locked, cleared, open: state() };`);
      assert.deepEqual(out.locked.locked, [true, true, true, true]);
      assert.equal(out.locked.note, true);
      assert.match(out.locked.words, /รับทราบ/);
      assert.equal(out.locked.expires, false, 'the dates can still change');
      assert.deepEqual([out.cleared.locked, out.cleared.note], [[false, false, false, false], false]);
      assert.deepEqual([out.open.locked, out.open.note], [[false, false, false, false], false]);
    });

    await check('uiux1 office-42: the button that confirms withdrawing an announcement says withdraw, not delete', () => {
      const out = run(dir, `${NEWS}
        await openNews([ann()]);
        press(button('ถอนประกาศ'));
        await until(() => document.querySelector('dialog'));
        const d = document.querySelector('dialog');
        return { ok: d.querySelector('button[type="submit"]').textContent, title: d.querySelector('.sheet__title').textContent };`);
      assert.equal(out.ok, 'ถอนประกาศ');
      assert.equal(out.title, 'ถอนประกาศ');
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const POPUP = `const showPopup = async (me = {}) => {
  replies.push({ url: '/api/announcements/a1', data: { announcement: { id: 'a1', requireAck: true, ackAt: null, title: { th: 'ประกาศปิดระบบ', en: 'x' }, body: { th: 'รายละเอียด', en: 'y' } } } });
  const stamped = h('link', { rel: 'stylesheet', href: '/css/components/dialog.css?v=9d1a' });
  document.head.append(stamped);
  const popup = await js('components/attention-dialog.js');
  const shown = popup.showAttention({ user: { id: 'u1' }, attention: [{ kind: 'announcement_ack', id: 'a1', href: '/news', title: { th: 'ประกาศปิดระบบ', en: 'x' } }], ...me });
  await tick(20);
  for (const link of document.querySelectorAll('link')) link.dispatchEvent(new Event('load'));
  await shown;
  await tick(20);
  return document.querySelector('dialog.sheet--ack');
};
`;

async function popupChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 office-32: the pop-up does not add the dialog style sheet a second time over the one the page already has', () => {
      const out = run(dir, `${POPUP}
        await showPopup();
        return document.querySelectorAll('link').map((l) => l.href);`);
      assert.deepEqual(out, ['/css/components/dialog.css?v=9d1a']);
    });

    await check('uiux1 office-45: the pop-up opens with its heading focused, not the announcement text, so no box is drawn around the text', () => {
      const out = run(dir, `${POPUP}
        const d = await showPopup();
        const at = document.activeElement;
        return { heading: at === d.querySelector('.ack__title'), text: at === d.querySelector('.ack__text'), outline: at.style.outline || '', scrollable: d.querySelector('.ack__text').getAttribute('tabindex') };`);
      assert.deepEqual(out, { heading: true, text: false, outline: 'none', scrollable: '0' });
    });

    await check('uiux1 readOnlyAdmin: the read-only demo administrator is told that account can only look, in the pop-up and when a form is held', () => {
      const out = run(dir, `${POPUP}
        const d = await showPopup({ demoReadOnly: true });
        const note = d.querySelector('.ack__note').textContent;
        replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'A B', role: 'admin' }, permissions: [], home: '/home', idleMinutes: 0, demoReadOnly: true } });
        const core = await js('core/boot.js');
        await core.boot({ page: 'home', titleKey: 'app.tagline' });
        const form = h('form', { method: 'post' });
        document.body.append(form);
        submit(form);
        await tick(5);
        return { note, told: document.body.textContent };`);
      assert.match(out.note, /ดูได้อย่างเดียว/);
      assert.match(out.told, /บัญชีผู้ดูแลในเว็บทดลองดูได้อย่างเดียว จึงบันทึกไม่ได้/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function dashboardPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 flows-16: the grade card says that its number counts published grades of the chosen term', () => {
      const out = run(dir, `${DASHBOARD}
        return document.querySelector('.db-tile__note').textContent;`);
      assert.match(out, /เกรดที่ประกาศแล้ว/);
      assert.match(out, /รายการ/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const isoDay = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const tileOf = (out, key) => out.tiles.find((t) => t.metric === key);

async function inDashboard(root, work) {
  const { dashboardWorld } = require('./dashboard');
  const w = await dashboardWorld(root);
  try {
    await work(w);
  } finally {
    w.cleanup();
  }
}

function admit(data, unitId, year, count, tag) {
  for (let i = 0; i < count; i += 1) {
    const id = `${tag}${i}`;
    data.users.push({ id, studentId: id, name: id, role: 'student', orgUnitId: unitId, active: true, roles: [{ roleId: 'student', scopeUnitId: unitId }] });
    data.studentRecords.push({ userId: id, open: { curriculumId: 'cur_dash_a', 'admission.year': year, status: 'studying' }, sealed: '', version: 1 });
  }
}

async function figureChecks({ check, root }) {
  await check('uiux1 office-06: new students are those admitted in the current academic year, also when an earlier term is chosen', () => inDashboard(root, async (w) => {
    const { db, x, user, units, data } = w;
    await db.saveTerm({ id: '2568-1', year: 2568, code: '1', name: { en: 'Semester 1/2568', th: 'ภาค 1/2568' }, kind: 'regular', startsOn: isoDay(-400), endsOn: isoDay(-280), status: 'closed' });
    x.forgetTerms();
    admit(data, units.dept.id, 2026, 7, 'i2new');
    const viewer = await user('dashRoot');
    const earlier = await x.overview(viewer, q({ termId: '2568-1' }));
    assert.equal(tileOf(earlier, 'students.new').value, 7, 'the chosen term does not change which year is the current one');
    const now = await x.overview(viewer, q());
    assert.equal(tileOf(now, 'students.new').value, 7, 'the figure kept for the next viewer is the same');
    const detail = await x.detail(await x.prepare(viewer, 'students.new', q({ termId: '2568-1' })));
    assert.equal(detail.rows.reduce((n, r) => n + (r.value || 0), 0), 7);
  }));
}

const viaRoute = async (w, userId) => {
  const got = await w.call('GET', '/api/dashboard', { user: await w.user(userId) });
  assert.equal(got.status, 200, got.code);
  return got.out;
};

async function sameMomentChecks({ check, root }) {
  await check('uiux1 office-08 flows-16: a card with a chart on the same page is counted at the same moment as the chart', () => inDashboard(root, async (w) => {
    const { x, units, user, store } = w;
    const before = new Date(x.clock() - 30 * 60e3).toISOString();
    await store.saveMetricSnapshot({ metric: 'workflow.pending', unitId: units.top.id, termId: null, byKey: 'unit', day: x.today(), rows: [{ unit: units.campus.id, value: 29 }], computedAt: before });
    await store.saveMetricSnapshot({ metric: 'grades.distribution', unitId: units.top.id, termId: '2569-1', byKey: 'unit', day: x.today(), rows: [{ unit: units.campus.id, value: 128, hidden: false, tileHidden: false }], computedAt: before });
    const out = await viaRoute(w, 'dashRoot');
    const ages = await x.detail(await x.prepare(await user('dashRoot'), 'workflow.pending', q({ by: 'age' })));
    assert.equal(tileOf(out, 'workflow.pending').value, ages.rows.reduce((n, r) => n + r.value, 0), 'the card and the chart of pending work agree');
    assert.ok(Date.parse(tileOf(out, 'workflow.pending').computedAt) > Date.parse(before));
    assert.equal(tileOf(out, 'grades.distribution').value, 17, 'the grade card is counted again too');
  }));

  await check('uiux1 flows-16: grades are listed from the highest, A B+ B C+ C D+ D F, in the chart, the breakdown and the CSV file', () => inDashboard(root, async (w) => {
    const { x, user, units, data, call } = w;
    for (const [n, letter] of ['B+', 'C+', 'F', 'D+', 'W'].entries()) {
      data.grades.push({ id: `i2g${n}`, userId: 'dash_s1', termId: '2569-1', courseCode: `I2G${n}`, unitId: units.dept.id, letter, status: 'current', publishedAt: new Date().toISOString() });
    }
    const wanted = ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F', 'W'];
    const viewer = await user('dashRoot');
    const chart = await x.detail(await x.prepare(viewer, 'grades.distribution', q({ by: 'letter' })));
    assert.deepEqual(chart.rows.map((r) => r.letter), wanted);
    const split = await x.detail(await x.prepare(viewer, 'grades.distribution', q({ by: 'unit,letter' })));
    for (const unit of new Set(split.rows.map((r) => r.unit))) {
      const letters = split.rows.filter((r) => r.unit === unit).map((r) => r.letter);
      assert.deepEqual(letters, wanted.filter((l) => letters.includes(l)), 'each unit in the same order');
    }
    const csv = await call('GET', '/api/dashboard/metrics/grades.distribution.csv', { user: viewer, query: { by: 'letter' } });
    assert.deepEqual(csv.sent.body.toString('utf8').replace(/^﻿/, '').trim().split(/\r?\n/).slice(1).map((line) => line.split(',')[0].replace(/"/g, '')), wanted);
  }));
}

const csvRows = (text) => text.replace(/^﻿/, '').trim().split('\r\n').map((line) => line.slice(1, -1).split('","').map((c) => c.replace(/""/g, '"')));

async function requestCsv(root, lang) {
  const { examWorld } = require('./exams');
  const w = await examWorld(root);
  try {
    const list = [{
      id: 'r1', reference: 'REQ-2026-0001', userId: 'u1', status: 'processing', note: '=1+1', createdAt: '2026-12-25T18:30:00.000Z', updatedAt: '2026-12-26T01:05:00.000Z', history: [],
      item: { title: { th: 'ใบรับรองการเป็นนักศึกษา', en: 'Certificate of student status' } }, student: { studentId: '64000001', name: 'จิรายุ ใจดี', faculty: 'คณะวิศวกรรมศาสตร์', facultyEn: 'Faculty of Engineering' },
    }];
    const db = { ...w.db, listAllRequests: async () => list };
    const access = { require() {}, scopeUnits: () => null, inScope: () => true, tree: () => null, can: () => true };
    const settings = { ...w.ctx.settings, audit() {} };
    const routes = new Map();
    require('../../server/api/staff').register((method, pattern, handler) => routes.set(`${method} ${pattern}`, handler), { ...w.ctx, db, access, settings, config: { root: w.ctx.config ? w.ctx.config.root : root, app: {} }, uploads: null, mail: null });
    const sent = {};
    await routes.get('GET /api/staff/requests.csv')({
      req: { url: `/api/staff/requests.csv?lang=${lang}`, headers: {} }, user: { id: 'staff1', name: 'Staff', active: true }, query: new URLSearchParams(),
      res: { writeHead: (status, head) => { sent.head = head; }, end: (body) => { sent.text = body.toString('utf8'); } },
    });
    return { rows: csvRows(sent.text), name: sent.head['Content-Disposition'] };
  } finally {
    w.cleanup();
  }
}

async function fileChecks({ check, root }) {
  await check('uiux1 office-18: the request spreadsheet has its headings, document names and statuses in the reader\'s language, times in the university time zone and formulas kept as text', async () => {
    const thai = await requestCsv(root, 'th');
    assert.deepEqual(thai.rows[0], ['เลขที่คำร้อง', 'เอกสาร', 'รหัสนักศึกษา', 'ชื่อนักศึกษา', 'คณะ', 'สถานะ', 'ยื่นเมื่อ (Asia/Bangkok)', 'ปรับปรุงล่าสุด (Asia/Bangkok)', 'ผู้รับผิดชอบ', 'หมายเหตุ']);
    assert.deepEqual(thai.rows[1], ['REQ-2026-0001', 'ใบรับรองการเป็นนักศึกษา', '64000001', 'จิรายุ ใจดี', 'คณะวิศวกรรมศาสตร์', 'กำลังดำเนินการ', '2026-12-26 01:30', '2026-12-26 08:05', '', '\'=1+1']);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
    assert.match(thai.name, new RegExp(`requests-${today}\\.csv`), 'the file is named after the local day');
    const english = await requestCsv(root, 'en');
    assert.deepEqual(english.rows[0].slice(0, 2), ['Request reference', 'Document']);
    assert.deepEqual([english.rows[1][1], english.rows[1][4]], ['Certificate of student status', 'Faculty of Engineering']);
  });

  await check('uiux1 office-18: the standard statistics files have their headings in the language of whoever exports, a chosen language stays', async () => {
    const { statsWorld } = require('./stats');
    const w = await statsWorld(root);
    try {
      const { x, call, units } = w;
      const exporter = { ...(await w.user('exRoot')), lang: 'th' };
      const seeded = (await x.list(await w.user('mgr'), q())).templates.find((t) => t.code === 'STUDENTS_BY_PROGRAM');
      const headings = async (id, user) => {
        const got = await call('POST', `/api/stats/templates/${id}/export`, { user, body: { unitId: units.top.id, params: {} } });
        assert.equal(got.status, 200, `${got.code} ${JSON.stringify(got.detail)}`);
        return require('../../server/lib/imports/xlsx').readXlsx(got.sent.body)[0].cells;
      };
      const read = await headings(seeded.id, exporter);
      assert.ok(read.includes('นักศึกษาปัจจุบัน') && read.includes('หน่วยงาน'), read.join(' | '));
      assert.ok((await headings(seeded.id, { ...exporter, lang: 'en' })).includes('Active students'));
      const fixed = await w.make({ code: 'FIXED_EN', name: { en: 'Fixed', th: '' }, rows: { by: 'none' }, format: 'xlsx', columns: [{ key: 'col_a', header: { en: 'Students', th: 'นักศึกษา' }, metric: 'students.active', filter: {}, value: 'value' }] });
      assert.ok((await headings(fixed.id, exporter)).includes('Students'), 'a template that names its language keeps it');
    } finally {
      w.cleanup();
    }
  });
}

async function officeKindChecks({ check, root }) {
  await check('uiux1 office-14: an office found in the accounts is added as a division or institute, not as a faculty', async () => {
    const { planOrgMigration } = require(path.join(root, 'server', 'lib', 'org-migrate'));
    const names = [
      ['คณะวิทยาศาสตร์', 'faculty'], ['กองกลาง', 'division'], ['สำนักงานอธิการบดี', 'division'], ['งานสื่อสารองค์กร', 'division'],
      ['สำนักวิทยบริการและเทคโนโลยีสารสนเทศ', 'institute'], ['สำนักวิชาการแพทย์', 'school'], ['บริหารธุรกิจ', 'faculty'], ['General Affairs Division', 'division'],
    ];
    const db = {
      listOrgUnits: async () => [], listRoles: async () => [],
      listUsers: async () => names.map(([faculty], i) => ({ id: `u${i}`, studentId: `s${i}`, role: 'staff', faculty })),
    };
    const plan = await planOrgMigration({ db });
    const got = names.map(([n]) => [n, plan.createUnits.find((u) => u.kind === 'faculty' && (u.name.th === n || u.name.en === n)).subtype]);
    assert.deepEqual(got, names);
  });
  await check('uiux1 office-14: the list of units to move a problem report to calls an office an office', async () => {
    const { issuesWorld } = require('./issues');
    const w = await issuesWorld(root);
    let units;
    try {
      const { x, db, access, units: made, user } = w;
      await db.updateOrgUnit(made.fac2.id, { subtype: 'division' });
      await access.reload(db);
      units = (await x.options(await user('rootManager'))).units.filter((u) => u.id === made.fac.id || u.id === made.fac2.id);
      assert.equal(units.find((u) => u.id === made.fac2.id).subtype, 'division');
    } finally {
      w.cleanup();
    }
    const dir = stage(root);
    try {
      const listed = [{ id: 'f1', kind: 'faculty', subtype: 'faculty', name: { th: 'คณะหนึ่ง', en: 'One' } }, { id: 'f2', kind: 'faculty', subtype: 'division', name: { th: 'กองกลาง', en: 'Two' } }];
      const out = run(dir, `
        const issue = { id: 'i1', ref: 'IS-1', category: 'it', status: 'new', priority: 'normal', title: 't', description: 'd', unitId: 'u0', version: 1, createdAt: '2026-12-01T00:00:00.000Z', dueAt: '2027-12-01T00:00:00.000Z', reporter: { id: 'u2', name: 'n', email: '' } };
        replies.push({ url: /^\\/api\\/issues\\/handlers/, data: { items: [] } });
        replies.push({ url: /^\\/api\\/issues\\/i1/, data: { issue, category: { name: { th: 'ไอที', en: 'IT' } }, photos: [], events: [], eventsNext: null, assignees: [], viewer: { staff: true, manager: true, handler: false } } });
        const { detailView } = await js('pages/issues-detail.js');
        const box = h('div', {});
        room.append(box);
        await detailView(box, 'i1', { back: () => {}, options: { units: ${JSON.stringify(listed)} }, me: { id: 'u1' } });
        await tick(30);
        return box.querySelectorAll('option').map((o) => o.textContent).filter((x) => x.includes('('));`);
      assert.deepEqual(out, ['คณะหนึ่ง (คณะ)', 'กองกลาง (กองหรือหน่วยงาน)']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function uiux1I2Checks({ check, root }) {
  await officeKindChecks({ check, root });
  await fileChecks({ check, root });
  await figureChecks({ check, root });
  await sameMomentChecks({ check, root });
  await dashboardPageChecks({ check, root });
  await unitNameChecks({ check, root });
  await announcementPageChecks({ check, root });
  await popupChecks({ check, root });
}

module.exports = { uiux1I2Checks };
