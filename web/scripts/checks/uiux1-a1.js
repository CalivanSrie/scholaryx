// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-a1-'));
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
const shown = (el) => Boolean(el) && el.isConnected && !el.hidden && !el.closest('[hidden]');
const main = h('main', { class: 'app-main' }, h('header', { class: 'topbar' }), h('div', { class: 'container' }));
document.body.append(main);
const room = main.querySelector('.container');
`;

function run(dir, body, env = {}) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok', ...env }, encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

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
`;

const scriptsUnder =(dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? scriptsUnder(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));

const BUSY_READ = /(\w+)\.(?:getAttribute|hasAttribute)\('aria-busy'\)|(\w+)\.matches\('\[aria-busy/g;

function readsOwnBusyMark(code) {
  const bad = [];
  for (const m of code.matchAll(BUSY_READ)) {
    const name = m[1] || m[2];
    const made = new RegExp(`\\b${name} = (?:[^;]*type="submit"|h\\('button', \\{[^}]*type: 'submit')`).test(code);
    const before = code.slice(0, m.index);
    const handler = (before.match(/addEventListener\('\w+'/g) || []).pop() || '';
    if (made && handler !== "addEventListener('cancel'") bad.push(before.split('\n').length);
  }
  return bad;
}

const MONEY_START = `const { guardBusyButtons } = await js('core/boot.js');
guardBusyButtons();
const invoice = { id: 'inv1', number: 'INV-1', currency: 'THB', outstandingSatang: 100000, pendingSatang: 0, dueOn: '2099-01-31', lines: [] };
const said = [];
let finished = 0;
const after = { say: (text) => said.push(text), done: async () => { finished += 1; }, langs: ['th', 'en'] };
const go = async (form, url, method = 'POST') => {
  let answerNow;
  replies.push({ method, url, status: 201, until: new Promise((r) => { answerNow = r; }), data: { ok: true } });
  room.replaceChildren(form);
  const button = form.querySelector('button[type="submit"]');
  submit(form);
  await tick(1);
  submit(form);
  press(button);
  await tick(40);
  submit(form);
  const busy = button.getAttribute('aria-busy');
  answerNow();
  await tick(60);
  return { sent: sent(method, url).length, busy, after: button.getAttribute('aria-busy'), finished, error: shown(form.querySelector('[role="alert"]')) };
};
`;

const MONEY_FORMS = {
  'a student sends a payment slip': `const { slipForm } = await js('pages/fees-pay.js');
    replies.push({ method: 'POST', url: '/api/fees/me/uploads', status: 201, data: { file: { id: 'f1' } } });
    const form = slipForm({ invoice, amountSatang: 100000, ...after });
    form.querySelector('input[type="file"]').files = [new File(['%PDF-1.4 slip'], 'slip.pdf')];
    const out = await go(form, '/api/fees/me/slips');
    return { ...out, uploads: sent('POST', '/api/fees/me/uploads').length };`,
  'a student asks to pay in parts': `const { planForm } = await js('pages/fees-pay.js');
    return go(planForm({ invoice, rules: { maxParts: 3, lastDueDays: 60, minPartSatang: 100 }, ...after }), '/api/fees/me/plans');`,
  'the office records a payment': `const { paymentForm } = await js('pages/fees-office-payments.js');
    return go(paymentForm(invoice, { channels: ['cash'] }, after), '/api/fees/office/payments');`,
  'the office reverses a payment': `const { correctionForm } = await js('pages/fees-office-payments.js');
    return go(correctionForm('reverse_payment', { id: 'p1', number: 'P-1' }, after), '/api/fees/office/corrections');`,
};

async function uiux1A1Checks({ check, root }) {
  const dir = stage(root);
  try {
    for (const [what, body] of Object.entries(MONEY_FORMS)) {
      await check(`uiux1 a1: ${what}: pressing send sends it, and pressing it again and again while it is on its way sends it once`, async () => {
        const { uploads, ...out } = run(dir, MONEY_START + body);
        assert.deepEqual(out, { sent: 1, busy: 'true', after: null, finished: 1, error: false });
        if (uploads !== undefined) assert.equal(uploads, 1, 'the slip file is sent once too');
      });
    }

    await check('uiux1 a1: a money form the server refuses says why and can be sent again', async () => {
      const out = run(dir, `${MONEY_START}const { paymentForm } = await js('pages/fees-office-payments.js');
        const url = '/api/fees/office/payments';
        replies.push({ method: 'POST', url, status: 409, data: { error: 'over_outstanding' } });
        const form = paymentForm(invoice, { channels: ['cash'] }, after);
        room.append(form);
        submit(form);
        await tick(40);
        const text = form.querySelector('[role="alert"]').textContent;
        replies.at(-1).status = 201;
        submit(form);
        await tick(40);
        return { text, sent: sent('POST', url).length, finished, error: shown(form.querySelector('[role="alert"]')) };`);
      assert.deepEqual(out, { text: 'จำนวนเงินมากกว่ายอดค้างชำระ', sent: 2, finished: 1, error: false });
    });

    await check('uiux1 a1: a refused form names each wrong field with its own label and reason, marks it, ties the reason to it and puts the cursor there; correcting it takes the mark away', async () => {
      const out = run(dir, `const { showRefusal } = await js('core/field-errors.js');
        const field = (id, label, input) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), Object.assign(input, { id }));
        const purpose = h('textarea', {});
        const people = h('input', { type: 'number', min: '1', max: '40', value: '999' });
        const end = h('input', { type: 'time', value: '08:00' });
        const box = h('p', { role: 'alert', hidden: true });
        room.append(field('a', 'วัตถุประสงค์', purpose), field('b', 'จำนวนผู้ใช้ *', people), field('c', 'ถึง', end), box);
        purpose.box = { top: -600, bottom: -560, height: 40 };
        const err = Object.assign(new Error('x'), { code: 'invalid_fields', status: 400, data: { fields: { purpose: 'required', attendees: 'over_capacity', end: 'before_start' } } });
        showRefusal({ inputs: { purpose, attendees: people, end }, err, box });
        const reasonOf = (el) => (document.getElementById(el.getAttribute('aria-describedby') || '-') || { textContent: '' }).textContent;
        const first = { box: box.textContent, shown: !box.hidden, invalid: [purpose, people, end].map((el) => el.getAttribute('aria-invalid')), reasons: [purpose, people, end].map(reasonOf), focus: document.activeElement === purpose, scrolled: purpose.scrolls };
        purpose.typeIn('ประชุม');
        return { ...first, mended: [purpose.getAttribute('aria-invalid'), purpose.getAttribute('aria-describedby'), people.getAttribute('aria-invalid')] };`);
      assert.deepEqual(out, {
        box: 'กรุณาตรวจสอบ: วัตถุประสงค์ (กรุณากรอก) · จำนวนผู้ใช้ (ไม่เกิน 40) · ถึง (ต้องหลังจากเวลาเริ่ม)',
        shown: true, invalid: ['true', 'true', 'true'], reasons: ['กรุณากรอก', 'ไม่เกิน 40', 'ต้องหลังจากเวลาเริ่ม'], focus: true, scrolled: 1, mended: [null, null, 'true'],
      });
    });

    const FORMS = {
      'booking a room': { page: 'bookings', at: '/bookings', me: { bookings: { book: true } }, root: 'bk-form', fields: { purpose: 'required', attendees: 'over_capacity' }, post: '/api/bookings', find: ['วัตถุประสงค์', '40'],
        replies: `const resource = { id: 'r1', kind: 'room', name: { th: 'ห้อง 1' }, capacity: 40, rules: { opensAt: '08:00', closesAt: '18:00', days: [1, 2, 3, 4, 5], minMinutes: 30, maxMinutes: 180, leadDays: 30, maxDays: 1 } };
          replies.push({ url: /^\\/api\\/bookings\\/resources\\?/, data: { items: [resource], total: 1 } }, { url: /availability/, data: { today: '2026-12-26', resource, busy: [], classes: [], exams: [] } }, { url: /^\\/api\\/bookings\\/me/, data: { items: [], total: 0 } });`,
        open: `press(document.querySelector('.bk-result')); await tick(60);` },
      'asking for leave': { page: 'absences', at: '/absences', me: { absences: { own: true } }, root: 'ab-view-mine', fields: { sectionIds: 'invalid', to: 'invalid' }, post: '/api/absences/me/requests', find: ['กลุ่มเรียน', 'กรุณาเลือก'],
        replies: `replies.push({ url: '/api/absences/me', data: { requests: [], termId: '2569-2', sections: [{ id: 's1', courseCode: 'CS1', section: '1' }], missable: [], terms: [], reasons: ['sick'] } });`, open: '' },
      'an internship with a wrong mentor phone and mail': { page: 'internships', at: '/internships', me: { internships: { student: true } }, root: 'in-form', fields: { 'mentor.phone': 'invalid', 'mentor.email': 'invalid' }, post: '/api/internships', find: ['โทรศัพท์', 'อีเมล'],
        replies: `replies.push({ url: /^\\/api\\/internships\\//, data: { items: [], total: 0, terms: [] } });`,
        open: `press(document.getElementById('in-own')); for (const x of document.querySelectorAll('#in-form input')) x.value = x.type === 'tel' ? '12' : 'abc';` },
      'a new scholarship': { root: 'x', fields: { code: 'invalid', opensOn: 'invalid' }, post: '/api/scholarships/office/calls', find: ['รหัส', 'เปิดรับ', 'กรุณากรอก'],
        replies: `replies.push({ url: /\\/office\\/calls\\?/, data: { items: [], total: 0, units: [{ id: 'u1', name: { th: 'คณะ' } }], terms: [], currency: 'THB', minReviews: 1 } }, { url: /reviewers/, data: { items: [] } });`,
        open: `room.append(h('div', { id: 'x' })); await (await js('pages/scholarships-office-calls.js')).callsView(document.getElementById('x'), { say() {}, openApps() {} }, { offset: 0, status: '', q: '' });
          press(document.querySelector('#x .btn--primary')); document.querySelector('#x input[inputmode="decimal"]').value = '100'; await tick(20);` },
      'a new assignment without a due time': { root: 'x', fields: { title: 'invalid', dueAt: 'invalid' }, post: '/api/assignments/sections/s1', find: ['กำหนดส่ง', 'กรุณากรอก'],
        replies: `replies.push({ url: /sections\\/s1\\?/, data: { section: { id: 's1', courseCode: 'CS1', section: '1' }, items: [], total: 0, timezone: 'Asia/Bangkok' } });`,
        open: `room.append(h('div', { id: 'x' }), h('p', { id: 'asg-message', hidden: true })); await (await js('pages/assignments-teach.js')).sectionPanel(document.getElementById('x'), 's1');
          press([...document.querySelectorAll('#x .btn--primary')].at(-1)); await tick(10);` },
      'the state of a problem report without the message it needs': { root: 'x', fields: {}, post: '/api/issues/i1/status', find: ['กรุณาเขียนข้อความก่อน'], marked: 1, form: `[...document.querySelectorAll('#x form')].at(-1)`,
        replies: `replies.push({ url: '/api/issues/i1', data: { issue: { id: 'i1', title: 'ไฟเสีย', status: 'in_progress', ref: 'R1', priority: 'normal', unitId: 'u1', createdAt: '2026-12-26T00:00:00Z' }, category: { name: { th: 'ไฟ' } }, events: [], photos: [], viewer: { staff: true } } }, { url: /handlers/, data: { items: [] } });`,
        open: `room.append(h('p', { id: 'iss-message', hidden: true }), h('div', { id: 'x' })); await (await js('pages/issues-detail.js')).detailView(document.getElementById('x'), 'i1', { back: '/issues-office', options: { units: [] }, me: null });
          const pick = [...document.querySelectorAll('#x form')].at(-1).querySelector('select'); pick.value = 'resolved';` },
    };
    for (const [what, f] of Object.entries(FORMS)) {
      await check(`uiux1 a1: ${what}: the page says which field is wrong in the words on the screen, not "some fields are not valid"`, async () => {
        const out = run(dir, `${PAGE_START}${f.replies}
          ${f.page ? `await openPage('${f.page}', '${f.at}', ${JSON.stringify(f.me)});` : ''}
          ${f.open}
          replies.push({ method: 'POST', url: '${f.post}', status: 400, data: { error: 'invalid_fields', fields: ${JSON.stringify(f.fields)} } });
          const form = ${f.form || `document.getElementById('${f.root}').matches('form') ? document.getElementById('${f.root}') : document.getElementById('${f.root}').querySelector('form')`};
          submit(form);
          await tick(60);
          return { text: [...form.querySelectorAll('[role="alert"], .field__error')].filter(shown).map((x) => x.textContent).join(' | '), marked: form.querySelectorAll('[aria-invalid="true"]').length, inForm: form.contains(document.activeElement) && document.activeElement !== form };`);
        for (const word of f.find) assert.ok(out.text.includes(word), `${word} in: ${out.text}`);
        assert.ok(!out.text.includes('บางช่องไม่ถูกต้อง'), out.text);
        assert.equal(out.marked, f.marked || 2);
        assert.equal(out.inForm, true, 'the cursor is on the first wrong field');
      });
    }

    await check('uiux1 a1: a file of the wrong kind or too big says what the place accepts, wherever files are sent', async () => {
      const out = run(dir, `const { uploadFile } = await js('core/api.js');
        const { errorText } = await js('core/errors.js');
        const say = async (purpose, body, name) => uploadFile('/x', new File([body], name), purpose).then(() => 'sent', (err) => errorText(err));
        const small = await Promise.all(['student', 'submission', 'thesisFile', 'issuePhoto'].map((p) => say(p, 'hello', 'notes.txt')));
        const big = await say('student', '%PDF-' + 'x'.repeat(11 * 1024 * 1024), 'big.pdf');
        const empty = await say('student', '', 'empty.pdf');
        replies.push({ method: 'POST', url: '/api/x', status: 415, data: { error: 'file_type_not_allowed' } });
        return { small, big, empty, refusedByServer: await say('student', '%PDF-1.4', 'odd.pdf') };`);
      const photo = 'รูปภาพ (JPG, PNG, WebP, HEIC)';
      assert.deepEqual(out, {
        small: [`PDF, ${photo}`, `PDF, Word (.docx), ${photo}`, 'PDF', photo].map((types) => `ไม่รองรับไฟล์ประเภทนี้ ใช้ได้เฉพาะ ${types}`),
        big: 'ไฟล์มีขนาดเกิน 10 MB', empty: 'ไฟล์นี้ไม่มีข้อมูล', refusedByServer: `ไม่รองรับไฟล์ประเภทนี้ ใช้ได้เฉพาะ PDF, ${photo}`,
      });
    });

    await check('uiux1 a1: something that is gone (404) says it was not found, not "try again"; other failures still say try again', async () => {
      const out = run(dir, `const { api } = await js('core/api.js');
        const { errorText } = await js('core/errors.js');
        replies.push({ url: '/api/broken', status: 500, data: { error: 'server_error' } });
        const words = (path) => api(path).then(() => '', (err) => errorText(err));
        return [await words('/bookings/me/none'), await words('/broken')];`);
      assert.deepEqual(out, ['ไม่พบรายการนี้ อาจถูกลบแล้ว หรือท่านไม่มีสิทธิ์ดู', 'เกิดข้อผิดพลาด กรุณาลองอีกครั้ง']);
      const links = [['fees', '/fees?invoice=none', '#fee-message', `replies.push({ url: '/api/fees/me?view=outstanding', data: { terms: [], currency: 'THB', items: [], outstandingSatang: 0, rules: {} } });`],
        ['status', '/status?open=none', '.toast__text', `replies.push({ url: /^\\/api\\/requests/, data: { requests: [{ id: 'r1', reference: 'R1', status: 'submitted', history: [], files: [], signers: [] }] } });`]];
      for (const [page, at, where, more] of links) {
        const words = run(dir, `${PAGE_START}${more}
          await openPage('${page}', '${at}', { fees: { own: true } });
          await tick(40);
          const box = document.querySelector('${where}');
          return box && shown(box) ? box.textContent : '';`);
        assert.equal(words, 'ไม่พบรายการนี้ อาจถูกลบแล้ว หรือท่านไม่มีสิทธิ์ดู', at);
      }
    });

    await check('uiux1 a1: a page message out of sight (the page is scrolled down) is also shown where the person is looking, and only once', async () => {
      const out = run(dir, `const { say, failed } = await js('pages/office-tabs.js');
        const box = h('p', { id: 'x-message', role: 'status', hidden: true });
        room.append(box);
        const notes = () => document.querySelectorAll('.toast').map((x) => x.querySelector('.toast__text').textContent);
        say('x', 'บันทึกแล้ว');
        const inView = notes();
        box.box = { top: -600, bottom: -580, height: 20 };
        say('x', 'บันทึกอีกครั้ง');
        const above = notes();
        failed('x', { status: 404 });
        const failedNote = notes();
        say('x', '');
        return { inView, above, failedNote: failedNote.length, cleared: notes().length, text: box.textContent };`);
      assert.deepEqual(out, { inView: [], above: ['บันทึกอีกครั้ง'], failedNote: 1, cleared: 0, text: '' });
    });

    await check('uiux1 a1: the sign-in form ties its message to the box that is empty and puts the cursor there', async () => {
      const out = run(dir, `${PAGE_START}
        await openPage('login', '/login', null);
        const form = document.getElementById('login-form');
        form.identifier.value = '64000001';
        submit(form);
        await tick(5);
        const password = document.getElementById('password');
        const before = [password.getAttribute('aria-invalid'), password.getAttribute('aria-describedby'), form.identifier.getAttribute('aria-invalid'), document.activeElement === password, shown(document.getElementById('login-error'))];
        password.typeIn('x');
        return [...before, password.getAttribute('aria-invalid')];`);
      assert.deepEqual(out, ['true', 'login-error', null, true, true, null]);
    });

    const TROUBLE = `const alerts = () => document.querySelectorAll('[role="alert"]').filter((x) => shown(x) && x.textContent).map((x) => x.textContent);
      const retries = () => document.querySelectorAll('[data-retry]').filter(shown);
      const parts = () => main2().children.filter((x) => !x.matches('.topbar') && shown(x) && x.textContent.trim()).length;
      const main2 = () => document.querySelector('.app-main');`;
    for (const [page, status] of [['credit-transfer', 500], ['thesis', 429], ['integrity', 500], ['internships', 429], ['activities', 429], ['privacy', 500]]) {
      await check(`uiux1 a1: ${page}: when the account cannot be read (${status}) the page says so and offers to try again, instead of staying blank, saying there is nothing here or leaving`, async () => {
        const out = run(dir, `${PAGE_START}${TROUBLE}
          replies.push({ url: '/api/me', status: ${status}, data: { error: '${status === 429 ? 'too_many_requests' : 'server_error'}' }, headers: { 'Retry-After': '30' } });
          await openPage('${page}', '/${page}', null);
          await tick(40);
          const again = retries();
          const before = [...went];
          if (again[0]) press(again[0]);
          return { alerts: alerts(), retries: again.length, parts: parts(), before, after: went };`);
        assert.deepEqual(out, { alerts: [status === 429 ? 'ทำรายการบ่อยเกินไป กรุณารอประมาณ 30 วินาที' : 'เกิดข้อผิดพลาด กรุณาลองอีกครั้ง'], retries: 1, parts: 1, before: [], after: [['reload']] });
      });
    }

    await check('uiux1 a1: registration and the tabs of the other pages show a failed load in view with a retry that loads the tab again', async () => {
      const registration = run(dir, `${PAGE_START}${TROUBLE}
        const reply = { url: '/api/registration/me', status: 500, data: { error: 'server_error' } };
        replies.push(reply);
        await openPage('registration', '/registration', { registration: { own: true } });
        const failed = [alerts().length, retries().length];
        Object.assign(reply, { status: 200, data: { termId: '', terms: [], pattern: '' } });
        press(retries()[0]);
        await until(() => !retries().length);
        return { failed, after: [alerts().length, retries().length], text: document.getElementById('rg-view-register').textContent.length > 0 };`);
      assert.deepEqual(registration, { failed: [1, 1], after: [0, 0], text: true });
      const issues = run(dir, `${PAGE_START}${TROUBLE}
        const reply = { url: '/api/issues/options', status: 500, data: { error: 'server_error' } };
        replies.push(reply);
        await openPage('issues', '/issues', { issues: { report: true, own: true } });
        const failed = [alerts().length, retries().length];
        Object.assign(reply, { status: 200, data: { categories: [], campuses: [], units: [] } });
        press(retries()[0]);
        await until(() => document.querySelector('#iss-view-new form'));
        return { failed, after: [alerts().length, retries().length], form: shown(document.querySelector('#iss-view-new form')) };`);
      assert.deepEqual(issues, { failed: [1, 1], after: [0, 0], form: true });
    });

    await check('uiux1 a1: a page that shows its own message for a failed list still gets one retry button, and a page with a retry of its own does not get a second', async () => {
      const own = run(dir, `${PAGE_START}${TROUBLE}
        replies.push({ url: /^\\/api\\/announcements/, status: 500, data: { error: 'server_error' } });
        await openPage('announcements', '/announcements', {});
        await tick(60);
        return retries().length;`);
      assert.equal(own, 1);
      const list = run(dir, `${PAGE_START}${TROUBLE}
        replies.push({ url: /^\\/api\\/workflow\\//, status: 500, data: { error: 'server_error' } });
        await openPage('inbox', '/inbox', {});
        await tick(60);
        return { retries: retries().length, tabs: ['tab-waiting', 'tab-mine'].map((id) => document.getElementById(id).textContent) };`);
      assert.equal(list.retries, 1);
      assert.ok(list.tabs.every((x) => !x.includes('(')), `no count is claimed when none was read: ${list.tabs}`);
    });

    await check('uiux1 a1: a slow page says it is loading after a moment and stops saying so when it is there; the home page shows a dash, not 0, until the number is known', async () => {
      const out = run(dir, `${PAGE_START}
        let answerNow;
        replies.push({ url: '/api/issues/options', until: new Promise((r) => { answerNow = r; }), data: { categories: [], campuses: [], units: [] } });
        const note = () => document.querySelectorAll('.page-loading').map((x) => x.textContent);
        const begun = performance.now();
        let shownAt = 0;
        const watch = setInterval(() => { if (!shownAt && note().length) shownAt = performance.now(); }, 2);
        await openPage('issues', '/issues', { issues: { report: true, own: true } }, { wait: false });
        await until(() => shownAt);
        clearInterval(watch);
        const quick = shownAt > 0 && shownAt - begun < 390;
        const slow = note();
        answerNow();
        await until(() => !note().length);
        const done = note();
        putView(readFileSync(new URL('./views/home.html', import.meta.url), 'utf8'));
        return { quick, slow, done, home: document.getElementById('pending-count').textContent };`);
      assert.deepEqual(out, { quick: false, slow: ['กำลังโหลด…'], done: [], home: '–' });
    });

    const TYPED = `${PAGE_START}
      replies.push({ url: '/api/issues/options', data: { categories: [{ key: 'power', name: { th: 'ไฟฟ้า' } }], campuses: [], units: [] } });
      await openPage('issues', '/issues#new', { issues: { report: true, own: true } });
      const form = document.querySelector('#iss-view-new form');
      const box = () => document.querySelector('dialog[open]');`;
    await check('uiux1 a1: the session ends while a person types: the text stays, the page says why and does not leave; after signing in elsewhere as the same person the page goes on, and nothing is kept in the browser', async () => {
      const out = run(dir, `${TYPED}
        const area = form.querySelector('textarea');
        area.typeIn('หลอดไฟชั้น 3 เสียมาสองวันแล้ว');
        replies.unshift({ method: 'POST', url: '/api/issues', status: 401, data: { error: 'unauthorized' } });
        submit(form);
        await until(() => box() || went.length);
        await tick(20);
        const ended = { left: went.length, title: box() && box().querySelector('h2').textContent, text: area.value, link: box() && box().querySelector('a').href, busy: form.querySelector('button[type="submit"]').getAttribute('aria-busy') };
        dispatchEvent(new Event('focus'));
        await tick(40);
        return { ...ended, open: Boolean(box()), still: area.value, there: shown(area), left2: went.length, kept: kept.filter((x) => x[2].includes('หลอดไฟ')).length };`);
      assert.deepEqual(out, { left: 0, title: 'หมดเวลาเข้าสู่ระบบ', text: 'หลอดไฟชั้น 3 เสียมาสองวันแล้ว', link: '/login', busy: null, open: false, still: 'หลอดไฟชั้น 3 เสียมาสองวันแล้ว', there: true, left2: 0, kept: 0 });
    });

    await check('uiux1 a1: when somebody else signs in on that computer, the text of the person before is not left on the screen for them', async () => {
      const out = run(dir, `${TYPED}
        form.querySelector('textarea').typeIn('เรื่องส่วนตัว');
        replies.unshift({ method: 'POST', url: '/api/issues', status: 401, data: { error: 'unauthorized' } });
        submit(form);
        await until(() => box() || went.length);
        replies.unshift({ url: '/api/me', data: { ...PERSON, user: { id: 'u2', name: 'อีกคน' }, home: '/staff' } });
        dispatchEvent(new Event('focus'));
        await tick(40);
        const leaving = new Event('beforeunload');
        dispatchEvent(leaving);
        return { went, asks: leaving.defaultPrevented };`);
      assert.deepEqual(out, { went: [['replace', '/staff']], asks: false });
    });

    const ENDED = `const end = (url = '/api/me', method = 'GET') => replies.unshift({ method, url, status: 401, data: { error: 'unauthorized' } });
      const seen = () => [...document.body.children].filter((el) => el !== box() && shown(el)).length;
      const sendAndEnd = async () => {
        end('/api/issues', 'POST');
        submit(form);
        await until(() => box() || went.length);
        await tick(20);
      };
      const tryToClose = () => {
        const esc = new Event('cancel');
        box().dispatchEvent(esc);
        if (!esc.defaultPrevented) box().close();
        if (box()) box().close();
        const way = box() && box().querySelector('button[type="button"]');
        if (way) press(way);
      };
      const area = form.querySelector('textarea');`;
    await check('session end: while the box asks to sign in, nothing of the page is shown, not even an open pop-up; Esc and closing do not bring it back, being offline changes nothing, and the same person gets the page and the text back', async () => {
      const out = run(dir, `${TYPED}${ENDED}
        area.typeIn('หลอดไฟเสีย');
        const popup = h('dialog', {}, 'ข้อมูลในกล่องของหน้า');
        const away = h('div', { hidden: true }, 'x');
        document.body.append(popup, away);
        popup.showModal();
        const before = seen();
        const boxOf = () => [...document.querySelectorAll('dialog[open]')].find((x) => x !== popup);
        end('/api/issues', 'POST');
        submit(form);
        await until(boxOf);
        await tick(20);
        const ended = [shown(form), shown(popup)];
        const esc = new Event('cancel');
        boxOf().dispatchEvent(esc);
        boxOf().close();
        const closed = [esc.defaultPrevented, Boolean(boxOf()), shown(form)];
        const answer = { url: '/api/me', offline: true };
        replies.unshift(answer);
        dispatchEvent(new Event('focus'));
        await tick(40);
        const offline = [Boolean(boxOf()), shown(form)];
        replies.splice(replies.indexOf(answer), 1);
        dispatchEvent(new Event('focus'));
        await tick(40);
        return { before: before > 1, ended, closed, offline, back: [Boolean(boxOf()), shown(form), shown(popup), shown(away), area.value], went };`);
      assert.deepEqual(out, { before: true, ended: [false, false], closed: [true, true, false], offline: [true, false], back: [false, true, true, false, 'หลอดไฟเสีย'], went: [] });
    });

    await check('session end asvs3 14.3.1: once the session has ended nothing of the person is left in the document, not even hidden; the same person gets it all back, with the pop-up, the text and the places they had scrolled to', async () => {
      const out = run(dir, `${TYPED}${ENDED}
        const watchers = [];
        globalThis.MutationObserver = class { constructor(fn) { watchers.push(fn); } observe() {} disconnect() {} };
        area.typeIn('เรื่องส่วนตัว');
        form.before(h('p', {}, 'สมชาย ใจดี'));
        const list = form.parentElement;
        list.scrollTop = 120;
        const popup = h('dialog', {}, 'เลขบัญชี 123');
        document.body.append(popup);
        popup.showModal();
        const boxOf = () => [...document.querySelectorAll('dialog[open]')].find((x) => x !== popup);
        const held = () => [document.body.textContent.includes('สมชาย ใจดี'), document.body.textContent.includes('เลขบัญชี'), document.querySelectorAll('textarea').length > 0];
        const before = held();
        end('/api/issues', 'POST');
        submit(form);
        await until(boxOf);
        await tick(20);
        document.body.append(h('p', {}, 'มาทีหลัง สมชาย ใจดี'));
        for (const fn of watchers) fn();
        await tick(20);
        const ended = [...held(), area.value];
        list.scrollTop = 0;
        replies.shift();
        dispatchEvent(new Event('focus'));
        await tick(40);
        return { before, ended, back: [...held(), area.value, popup.open, list.scrollTop, Boolean(boxOf())] };`);
      assert.deepEqual(out, { before: [true, true, true], ended: [false, false, false, 'เรื่องส่วนตัว'], back: [true, true, true, 'เรื่องส่วนตัว', true, 120, false] });
    });

    await check('student record asvs3 14.2.6: religion, blood group, disability and family income are covered until the person asks for each of them, and other rows are not', async () => {
      const out = run(dir, `const { staticRow } = await js('components/record/view.js');
        const row = (f, text, alt) => staticRow({ name: { th: 'ชื่อแถว', en: 'Row' }, ...f }, text, alt);
        const rows = [row({ sensitive: true }, 'พุทธ', 'Buddhist'), row({ income: true }, '150,000'), row({}, 'กรุงเทพฯ')];
        room.append(...rows);
        const texts = () => rows.map((r) => r.textContent);
        const before = texts();
        const buttons = rows.map((r) => r.querySelector('button'));
        press(buttons[0]);
        return { before, buttons: buttons.map((b) => (b ? b.getAttribute('aria-label') : null)), after: texts(), empty: row({ sensitive: true }, '').querySelector('button') === null };`);
      assert.ok(!out.before[0].includes('พุทธ') && !out.before[0].includes('Buddhist') && !out.before[1].includes('150,000') && out.before[2].includes('กรุงเทพฯ'), JSON.stringify(out));
      assert.deepEqual(out.buttons, ['แสดงชื่อแถว', 'แสดงชื่อแถว', null]);
      assert.ok(out.after[0].includes('พุทธ') && out.after[0].includes('Buddhist') && !out.after[1].includes('150,000'), JSON.stringify(out));
      assert.equal(out.empty, true);
    });

    await check('session end: trying to close the box first does not let the next person see the page of the person before', async () => {
      const out = run(dir, `${TYPED}${ENDED}
        area.typeIn('เรื่องส่วนตัว');
        await sendAndEnd();
        tryToClose();
        const closed = seen();
        replies.unshift({ url: '/api/me', data: { ...PERSON, user: { id: 'u2', name: 'อีกคน' }, home: '/staff' } });
        dispatchEvent(new Event('focus'));
        await tick(40);
        return { closed, now: seen(), went };`);
      assert.deepEqual(out, { closed: 0, now: 0, went: [['replace', '/staff']] });
    });

    await check('session end: a sign-out in another tab reaches this one: it goes to the sign-in page, or hides the page when something is typed; a tab that still has its session, or is offline, stays as it is', async () => {
      const told = (typed, reply) => run(dir, `${TYPED}${ENDED}
        ${typed ? "area.typeIn('ยังไม่ส่ง');" : ''}
        ${reply}
        const other = new BroadcastChannel('scx-session');
        other.postMessage({ person: '' });
        await tick(80);
        return { seen: seen() > 0, box: Boolean(box()), went: went.map((x) => x[1].split('?')[0]) };`);
      assert.deepEqual(told(false, 'end();'), { seen: false, box: false, went: ['/login'] });
      assert.deepEqual(told(true, 'end();'), { seen: false, box: true, went: [] });
      assert.deepEqual(told(true, "replies.unshift({ url: '/api/me', data: { ...PERSON, user: { id: 'u2' }, home: '/staff' } });"), { seen: false, box: false, went: ['/staff'] });
      assert.deepEqual(told(true, ''), { seen: true, box: false, went: [] });
      assert.deepEqual(told(true, "replies.unshift({ url: '/api/me', offline: true });"), { seen: true, box: false, went: [] });
      assert.deepEqual(told(true, "replies.unshift({ url: '/api/me', status: 503, data: { error: 'busy' } });"), { seen: true, box: false, went: [] });
    });

    await check('session end: a tab that is looked at again, or that the back button brings back from the memory of the browser, asks the server who is signed in; the one from the back button shows nothing until then', async () => {
      const looked = run(dir, `${TYPED}${ENDED}
        end();
        document.dispatchEvent(new Event('visibilitychange'));
        await tick(40);
        return { seen: seen(), went: went.length };`);
      assert.deepEqual(looked, { seen: 0, went: 1 });
      const back = (reply) => run(dir, `${TYPED}${ENDED}
        ${reply}
        dispatchEvent(new Event('pageshow', { persisted: true }));
        const first = seen();
        await tick(60);
        return { first, later: seen() > 0, went: went.length };`);
      assert.deepEqual(back('end();'), { first: 0, later: false, went: 1 });
      assert.deepEqual(back(''), { first: 0, later: true, went: 0 });
      assert.deepEqual(back("replies.unshift({ url: '/api/me', offline: true });"), { first: 0, later: true, went: 0 });
    });

    await check('session end: signing out, or being away too long, with text that is not sent hides the page even when the person stays on it at the question of the browser', async () => {
      const out = run(dir, `globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
        ${TYPED}${ENDED}
        area.typeIn('ยังไม่ส่ง');
        replies.push({ method: 'POST', url: '/api/auth/logout', data: { ok: true } });
        const heard = [];
        const other = new BroadcastChannel('scx-session');
        other.addEventListener('message', (e) => heard.push(e.data.person));
        press(document.querySelectorAll('#app-nav button').find((b) => b.textContent.includes('ออกจากระบบ')));
        await until(() => went.length);
        await tick(40);
        return { seen: seen(), box: Boolean(box()), went, heard, text: area.value };`);
      assert.deepEqual(out, { seen: 0, box: true, went: [['replace', '/login']], heard: [''], text: 'ยังไม่ส่ง' });
      const idle = run(dir, `${TYPED}${ENDED}
        area.typeIn('ยังไม่ส่ง');
        const { watchIdle } = await js('core/guards.js');
        watchIdle(30);
        const real = Date.now;
        Date.now = () => real() + 29 * 60 * 1000;
        await until(() => box());
        const warned = box().querySelector('h2').textContent;
        Date.now = () => real() + 31 * 60 * 1000;
        await until(() => box() && box().querySelector('#session-title'));
        await tick(20);
        return { warned, boxes: document.querySelectorAll('dialog').length, seen: seen(), went, text: area.value };`);
      assert.deepEqual(idle, { warned: 'ยังใช้งานอยู่หรือไม่', boxes: 1, seen: 0, went: [], text: 'ยังไม่ส่ง' });
    });

    await check('session end: a page left open without a touch is hidden when its session runs out, stays hidden while the server cannot be reached, and goes on when the session still lives', async () => {
      const left = (reply, more = '') => run(dir, `${PAGE_START}
        replies.push({ url: '/api/issues/options', data: { categories: [], campuses: [], units: [] } });
        await openPage('issues', '/issues#new', { issues: { report: true, own: true }, sessionEndsIn: 0.2 });
        const seen = () => [...document.body.children].filter(shown).length;
        const before = seen() > 0;
        const asked = sent('GET', '/api/me').length;
        ${reply}
        await until(() => sent('GET', '/api/me').length > asked);
        await tick(40);
        ${more}
        return { before, seen: seen() > 0, went: went.length };`);
      const looks = "document.dispatchEvent(new Event('visibilitychange')); await tick(40);";
      assert.deepEqual(left("replies.unshift({ url: '/api/me', status: 401, data: { error: 'unauthorized' } });"), { before: true, seen: false, went: 1 });
      assert.deepEqual(left("replies.unshift({ url: '/api/me', offline: true });", looks), { before: true, seen: false, went: 0 });
      assert.deepEqual(left("replies.unshift({ url: '/api/me', data: { ...PERSON, sessionEndsIn: 3600 } });"), { before: true, seen: true, went: 0 });
    });

    await check('session end: signing out in the phone app also drops the calendar file and the photos the app still holds; an older app without that way still signs out', async () => {
      const out = (answer) => run(dir, `const asked = [];
        window.Capacitor = { PluginHeaders: [{ name: 'ScxShell' }], nativePromise: (...a) => { asked.push(a); return ${answer}; } };
        const { signedOut } = await js('core/session-end.js');
        signedOut();
        await tick(20);
        return { asked, went };`, { SCX_PAGE_AGENT: 'ScholaryxApp/1.0' });
      for (const answer of ['Promise.resolve()', "Promise.reject(new Error('not implemented'))"]) assert.deepEqual(out(answer), { asked: [['ScxShell', 'dropFiles', {}]], went: [['replace', '/login']] });
    });

    await check('contact links: an address with "?" or "&" in it cannot add receivers or text to the mail', async () => {
      const out = run(dir, `const { mailHref } = await js('core/dom.js');
        return [mailHref('somchai@uni.example'), mailHref('a?bcc=x&body=y@uni.example')];`);
      assert.deepEqual(out, ['mailto:somchai@uni.example', 'mailto:a%3Fbcc%3Dx%26body%3Dy@uni.example']);
      const raw = scriptsUnder(path.join(root, 'public', 'js')).filter((f) => /`mailto:\$\{(?!encodeURIComponent)/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f));
      assert.deepEqual(raw, [], 'every page makes its mail links with mailHref');
    });

    await check('session end: in the phone app, which has no second tab, the box itself takes the password, so the text is not lost', async () => {
      const out = run(dir, `${TYPED}${ENDED}
        area.typeIn('ยังไม่ส่ง');
        await sendAndEnd();
        await until(() => box().querySelector('form'));
        const sign = box().querySelector('form');
        const words = () => sign.querySelector('[role="alert"]').textContent;
        submit(sign);
        await tick(20);
        const empty = words();
        const answer = { method: 'POST', url: '/api/auth/login', status: 401, data: { error: 'invalid_credentials' } };
        replies.unshift(answer);
        const [name, password] = sign.querySelectorAll('input');
        name.typeIn('64000001');
        password.typeIn('x');
        submit(sign);
        await tick(40);
        const wrong = [words(), Boolean(box()), seen(), went.length];
        Object.assign(answer, { status: 200, data: { home: '/home' } });
        submit(sign);
        await tick(60);
        return { empty: Boolean(empty), wrong: [wrong[0] !== empty, ...wrong.slice(1)], sent: sent('POST', '/api/auth/login').length, left: password.value, open: Boolean(box()), there: shown(form), text: area.value, went };`, { SCX_PAGE_AGENT: 'ScholaryxApp/1.0' });
      assert.deepEqual(out, { empty: true, wrong: [true, true, 0, 0], sent: 2, left: '', open: false, there: true, text: 'ยังไม่ส่ง', went: [] });
    });

    await check('uiux1 a1: the session ends with nothing typed: the sign-in page says why and leads back to the same page', async () => {
      const out = run(dir, `${TYPED}
        const { api } = await js('core/api.js');
        replies.unshift({ url: '/api/x', status: 401, data: { error: 'unauthorized' } });
        await api('/x').catch(() => {});
        await until(() => went.length);
        const to = went[0][1];
        went.length = 0;
        visit(to);
        replies.push({ method: 'POST', url: '/api/auth/login', data: { home: '/home' } });
        ready = 0;
        await openPage('login', to, null);
        const words = document.getElementById('login-error').textContent;
        const sign = document.getElementById('login-form');
        sign.identifier.value = 'a';
        document.getElementById('password').value = 'b';
        submit(sign);
        await tick(40);
        return { to, words, went };`);
      assert.deepEqual(out, { to: '/login?reason=ended&next=%2Fissues%23new', words: 'หมดเวลาเข้าสู่ระบบแล้ว กรุณาเข้าสู่ระบบอีกครั้ง ระบบจะพาท่านกลับไปหน้าเดิม', went: [['replace', '/issues#new']] });
    });

    await check('uiux1 a1: a demo visitor who tries another position after the session ended goes to the start page of that position, not to the page of the earlier person', async () => {
      const out = run(dir, `${PAGE_START}
        replies.unshift({ url: '/api/branding', data: { ...BRANDING, siteMode: 'demo', demoTry: ['student', 'teacher'] } }, { method: 'POST', url: '/api/auth/demo/teacher', data: { home: '/teacher' } });
        await openPage('login', '/login?reason=ended&next=%2Fattendance', null);
        const sign = document.getElementById('login-form');
        submit(sign);
        await tick(20);
        const buttons = [...document.querySelectorAll('#demo-try-buttons button')];
        buttons[1].click();
        await tick(40);
        return { offered: buttons.length, went };`);
      assert.deepEqual(out, { offered: 3, went: [['replace', '/teacher']] });
    });

    await check('uiux1 a1: only pages of this site can be the page to come back to', async () => {
      const out = run(dir, `const { backTo } = await js('core/session-end.js');
        return ['/issues?id=1#mine', '//evil.example/home', '/\\\\evil.example/home', 'https://evil.example/home', 'javascript:alert(1)', '/login?next=/home', '/api/auth/logout', '/nowhere', '/home/../api/x', '/\\t/evil.example', '', null].map((x) => backTo(x));`);
      assert.deepEqual(out, ['/issues?id=1#mine', '', '', '', '', '', '', '', '', '', '', '']);
    });

    await check('uiux1 a1: keyboard focus stays on the button after the page is drawn again: dropping a course, the next week of a booking, and opening and leaving a grade sheet', async () => {
      const drop = run(dir, `${PAGE_START}
        const data = { termId: '2569-2', terms: [{ id: '2569-2', year: 2569, code: '2', name: { th: 'ภาค 2' } }], pattern: '', cart: null, windows: {}, blocks: [], requests: [], enrolled: [{ sectionId: 's1', courseCode: 'CS1', courseName: {}, status: 'enrolled' }] };
        replies.push({ url: /^\\/api\\/registration\\/me/, data }, { method: 'PUT', url: '/api/registration/me/cart', data: { cart: { version: 1, items: [{ itemId: 'i1', action: 'drop', sectionId: 's1', courseCode: 'CS1' }] }, checks: [] } });
        await openPage('registration', '/registration', {});
        const find = (words) => document.querySelectorAll('#rg-view-register button').find((b) => b.textContent.trim() === words);
        find('ลด').focus();
        press(find('ลด'));
        await tick(60);
        const first = document.activeElement.textContent;
        const told = document.querySelectorAll('.toast').map((x) => x.textContent);
        replies.unshift({ method: 'PUT', url: '/api/registration/me/cart', data: { cart: { version: 2, items: [] }, checks: [] } });
        find('นำออก').focus();
        press(find('นำออก'));
        await tick(60);
        return { first, told, second: document.activeElement.id };`);
      assert.deepEqual(drop, { first: 'ลด', told: ['เพิ่มในรายการที่เลือกแล้ว'], second: 'rg-cart-title' });
      const week = run(dir, `${PAGE_START}${FORMS['booking a room'].replies}
        await openPage('bookings', '/bookings', { bookings: { book: true } });
        press(document.querySelector('.bk-result'));
        await tick(60);
        const next = () => document.querySelectorAll('#bk-week-nav button').at(-1);
        next().focus();
        press(next());
        await tick(60);
        return [document.activeElement === next(), document.querySelector('.bk-week').getAttribute('aria-live')];`);
      assert.deepEqual(week, [true, 'polite']);
      const sheet = run(dir, `${PAGE_START}
        replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '' } }, { url: '/api/grades/sections', data: { items: [{ sectionId: 's1', section: '1', students: 1, status: 'open', courseCode: 'CS1' }] } },
          { url: '/api/grades/sheets/s1', data: { sheet: { sectionId: 's1', termId: '2569-2', status: 'open', mode: 'letter', components: [], cutoffs: {} }, entries: [], scale: [], section: { courseCode: 'CS1', section: '1' } } });
        await openPage('grade-entry', '/grade-entry', {});
        const go = async (hash) => { document.activeElement = document.body; location.hash = hash; dispatchEvent(new Event('hashchange')); await tick(60); };
        await go('#sheet=s1');
        const opened = document.activeElement === document.querySelector('#ge-view-sheet h2');
        await go('#sections');
        return [opened, document.activeElement.getAttribute('href')];`);
      assert.deepEqual(sheet, [true, '#sheet=s1']);
    });

    await check('uiux1 a1: no page takes the busy mark on its own send button for "already sending", because the guard sets that mark before the page hears the form', async () => {
      assert.deepEqual(readsOwnBusyMark("const b = form.querySelector('button[type=\"submit\"]');\nif (b.getAttribute('aria-busy') === 'true') return;"), [2], 'the check finds the mistake');
      assert.deepEqual(readsOwnBusyMark("const b = h('button', { type: 'button' });\nif (b.getAttribute('aria-busy') === 'true') return;"), []);
      const js = path.join(root, 'public', 'js');
      const found = scriptsUnder(js).flatMap((file) => readsOwnBusyMark(fs.readFileSync(file, 'utf8')).map((line) => `${path.relative(js, file).replace(/\\/g, '/')}:${line}`));
      assert.deepEqual(found, []);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { uiux1A1Checks, stage, run };
