// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const PRONOUN = /(?<!ขอบ)คุณ(?!สมบัติ|ภาพ|วุฒิ|ลักษณะ|ค่า|ครู)/;
const BANNED = [
  ['คุณ used as "you" (say ท่าน)', PRONOUN],
  ['โปรด (say กรุณา)', /โปรด(?!ปราน)/],
  ['ภาคการศึกษา (say ภาคเรียน)', /ภาคการศึกษา/],
  ['แคมปัส (say วิทยาเขต)', /แคมปัส/],
  ['ติชม, which also means to blame (say ชื่นชม)', /ติชม/],
  ['เลขบัญชี for a user account, which reads as a bank account (say รหัสบัญชี)', /เลขบัญชี(?!ธนาคาร)/],
  ['a second name for ใบส่งเกรด', /ใบเกรด|ใบกรอกเกรด/],
  ['a second name for กล่องงานรออนุมัติ', /กล่องงานอนุมัติ/],
];
const NOT_SYSTEM_WORDING = /(^|[\\/])(legal|demo[^\\/]*)([\\/]|$)|grades[\\/]transcript\.js$/;

const scriptsUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? scriptsUnder(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-k1-'));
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
const main = h('main', { class: 'app-main' }, h('header', { class: 'topbar' }), h('div', { class: 'container' }));
document.body.append(main);
const room = main.querySelector('.container');
const BRANDING = { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' };
const PERSON = { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0 };
replies.push({ url: '/api/branding', data: BRANDING });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const openPage = async (view, url, me) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  replies.push({ url: '/api/me', data: { ...PERSON, ...me } });
  await js('pages/' + view + '.js');
  for (let i = 0; !ready && i < 400; i += 1) await tick(5);
  await tick(20);
};
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

async function wordingChecks({ check, root }) {
  const json = (...p) => JSON.parse(fs.readFileSync(path.join(root, ...p), 'utf8'));
  const th = json('public', 'i18n', 'th.json');
  const en = json('public', 'i18n', 'en.json');

  await check('uiux1 k1: the Thai interface addresses people and names things one way throughout', async () => {
    const bad = [];
    for (const [key, value] of Object.entries(th)) {
      for (const [why, pattern] of BANNED) if (pattern.test(value)) bad.push(`${key}: ${why}`);
    }
    assert.deepEqual(bad, []);
  });

  await check('uiux1 k1: mail, notices and exports the server writes use the same words', async () => {
    const lib = path.join(root, 'server');
    const bad = [];
    for (const file of scriptsUnder(lib)) {
      const name = path.relative(lib, file);
      if (NOT_SYSTEM_WORDING.test(name)) continue;
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
        for (const [why, pattern] of BANNED) if (pattern.test(line)) bad.push(`${name}:${i + 1}: ${why}`);
      });
    }
    assert.deepEqual(bad, []);
  });

  await check('uiux1 k1: sample notices, documents and placements shown inside the system use the same words', async () => {
    const bad = [];
    for (const name of ['demo-announcements.js', 'demo-internships.js', 'fixtures/seed.json']) {
      fs.readFileSync(path.join(root, 'scripts', name), 'utf8').split('\n').forEach((line, i) => {
        const said = line.replace(/name: 'คุณ/g, '');
        for (const [why, pattern] of BANNED) if (pattern.test(said)) bad.push(`${name}:${i + 1}: ${why}`);
      });
    }
    assert.deepEqual(bad, []);
  });

  await check('uiux1 k1: no status reads like the message shown while something is being saved or loaded', async () => {
    const area = (key) => key.split('.')[0];
    const working = new Map(Object.entries(th).filter(([, v]) => v.endsWith('…')).map(([k, v]) => [`${area(k)}|${v.slice(0, -1).trim()}`, k]));
    const clash = Object.entries(th).filter(([k, v]) => k.includes('.status.') && working.has(`${area(k)}|${v}`)).map(([k, v]) => `${k} and ${working.get(`${area(k)}|${v}`)}`);
    assert.deepEqual(clash, []);
  });

  await check('uiux1 k1: a field whose hint says others read it is not called private', async () => {
    const bad = Object.keys(th).filter((k) => th[`${k}Hint`] && /กรรมการ|งานทุน|เจ้าหน้าที่/.test(th[`${k}Hint`]) && (th[k].includes('ส่วนตัว') || /private/i.test(en[k])));
    assert.deepEqual(bad, []);
  });

  await check('uiux1 k1: the public menu, the letters and the form call the feedback box the same', async () => {
    const links = JSON.stringify(json('config', 'app.json'));
    const mail = fs.readFileSync(path.join(root, 'server', 'lib', 'mail-notices.js'), 'utf8');
    assert.ok(links.includes(`{"th":"${th['feedback.title']}","en":"${en['feedback.title']}"}`), 'config/app.json');
    assert.ok(mail.includes(`feedback: ['${th['feedback.title']}'`), 'the mail heading');
    assert.ok(mail.includes(`praise: ['${th['feedback.type.praise']}'`), 'the mail kind');
    assert.ok(th['feedback.title'].includes(th['feedback.type.praise']), 'the title names the choice as the choice does');
  });
}

async function screenChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 k1: a grade that is not in the scale is answered with the grades that can be used', async () => {
      const out = run(dir, `const { createGrid } = await js('pages/grade-entry-grid.js');
        const grid = createGrid({ sheet: { mode: 'letter', status: 'open', components: [], cutoffs: {} }, entries: [{ userId: 's1', name: 's1', enrollment: 'enrolled', scores: {}, letter: 'Z', version: 1 }], scale: ['A', 'B', 'C'].map((letter) => ({ letter, gpa: true })) });
        room.append(grid.el);
        return grid.el.textContent;`);
      assert.match(out, /ใช้ได้เฉพาะ A, B, C/);
    });

    await check('uiux1 k1: the score button says whether it will show or hide the scores', async () => {
      const out = run(dir, `const { sectionPanel } = await js('pages/assignments-teach.js');
        const counts = { submitted: 0, students: 0, late: 0, scored: 0, missing: 0 };
        const item = (id, scoresReleased) => ({ id, title: id, status: 'published', maxScore: 10, scoresReleased, counts, version: 1, dueAt: '2027-01-01T00:00:00Z' });
        replies.push({ url: /^\\/api\\/assignments\\/sections\\/s1/, data: { section: { id: 's1', courseCode: 'CS101', section: '1', courseName: {} }, items: [item('a1', false), item('a2', true)], total: 2, canSendToGrades: false, timezone: 'Asia/Bangkok' } });
        const box = h('div', {});
        room.append(box);
        await sectionPanel(box, 's1');
        return box.querySelectorAll('button').map((b) => b.textContent);`);
      assert.ok(out.includes('ให้นักศึกษาเห็นคะแนน'), out.join(' | '));
      assert.ok(out.includes('ซ่อนคะแนน'), out.join(' | '));
    });

    await check('uiux1 k1: the list of applications says its number is how many members scored', async () => {
      const out = run(dir, `const { applicationsView } = await js('pages/scholarships-office-review.js');
        replies.push({ url: /^\\/api\\/scholarships\\/office\\/calls\\/c1\\/applications/, data: { call: { code: 'X', name: { th: 'ทุน' } }, can: { manage: true }, total: 1, items: [{ id: 'a1', student: { studentId: '64000001', name: 'นภา' }, status: 'submitted', submittedAt: '2026-12-01T00:00:00Z', reviews: 1, meanScore: 80 }] } });
        const box = h('div', {});
        room.append(box);
        await applicationsView(box, 'c1', { say: () => {}, back: () => {} });
        return box.querySelectorAll('th').map((c) => c.textContent);`);
      assert.ok(out.includes('จำนวนกรรมการที่ให้คะแนน'), out.join(' | '));
    });

    await check('uiux1 k1: a list of terms for a student or teacher shows the names without the internal codes', async () => {
      const out = run(dir, `const { termOptions } = await js('pages/academics-ui.js');
        const terms = [{ id: '2569-2', name: { th: 'ภาคเรียนที่ 2/2569' } }];
        return { plain: termOptions(terms, '2569-2', { plain: true }).filter(Boolean).map((o) => o.textContent), office: termOptions(terms, '2569-2').filter(Boolean).map((o) => o.textContent) };`);
      assert.deepEqual(out, { plain: ['ภาคเรียนที่ 2/2569'], office: ['ภาคเรียนที่ 2/2569 (2569-2)'] });
    });

    await check('uiux1 k1: the calendar page of the demo says what is locked and where it works', async () => {
      const out = run(dir, `replies.push({ url: /^\\/api\\/(me\\/)?calendar/, data: { feeds: [], items: [], sources: [], limit: 3, max: 3 } });
        await openPage('calendar-links', '/calendar-links', { calendarLocked: true });
        await until(() => Boolean(document.querySelector('.cal-empty')));
        return document.querySelector('.cal-empty').textContent;`);
      assert.match(out, /ระบบจริงใช้ได้/);
    });

    await check('uiux1 k1: an import row with a value outside the list is told which values are allowed', async () => {
      const out = run(dir, `Object.getPrototypeOf(document.body).hasChildNodes = () => false;
        const { openImportPanel } = await js('components/import-panel.js');
        replies.push({ method: 'POST', url: /^\\/api\\/imports\\/accounts\\/preview/, data: { total: 1, valid: 0, invalid: 1, unchanged: 0, sample: [], errors: [{ line: 2, column: 'role', code: 'not_allowed' }] } });
        openImportPanel({ key: 'accounts', name: { th: 'บัญชี' }, maxRows: 10, columns: [{ key: 'role', name: { th: 'บทบาท' }, type: 'enum', enum: ['student', 'staff'] }] });
        const input = document.querySelector('#imp-file');
        input.files = [new File(['role\\nx'], 'a.csv')];
        input.dispatchEvent(new Event('change'));
        await tick(20);
        press(document.querySelectorAll('button').find((b) => b.textContent === 'ตรวจสอบไฟล์') || document.querySelector('.imp-actions button.btn--primary'));
        await until(() => Boolean(document.querySelector('.imp-errors')));
        return document.querySelector('.imp-errors').textContent;`);
      assert.match(out, /ใช้ได้เฉพาะ student, staff/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function uiux1K1Checks({ check, root }) {
  await wordingChecks({ check, root });
  await screenChecks({ check, root });
}

module.exports = { uiux1K1Checks };
