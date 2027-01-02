// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-d-'));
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
const named = (el, name) => el.querySelectorAll('button').find((b) => b.textContent === name);
const dialog = () => document.querySelector('dialog');
const answer = async (yes) => {
  await until(() => Boolean(dialog()));
  const d = dialog();
  const text = d ? d.querySelector('.confirm__text').textContent : '';
  if (d && yes) press(d.querySelector('button[type="submit"]'));
  if (d) d.close();
  await tick(60);
  return text;
};
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${START}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const SCORING = `const { submissionsPanel } = await js('pages/assignments-scoring.js');
const { message, box } = place('asg');
const row = (n, extra = {}) => ({ userId: 'u' + n, studentId: '6900' + n, name: 'นักศึกษา ' + n, enrollment: 'enrolled', readOnly: false, status: 'submitted', submittedAt: '2026-12-20T03:00:00Z', late: false, attempt: 1, files: [], text: '', score: null, feedback: '', version: 1, ...extra });
const assignment = { id: 'a1', title: 'งาน', maxScore: 30, status: 'published', scoresReleased: false, version: 1 };
let items = [row(1), row(2), row(3)];
replies.push({ url: /\\/api\\/assignments\\/a1\\/submissions/, data: () => ({ assignment, items: items.map((x) => ({ ...x })), total: items.length }) });
replies.push({ url: '/api/assignments/a1', data: { timezone: 'Asia/Bangkok' } });
const URL_SCORES = '/api/assignments/a1/scores';
const saved = { method: 'PUT', url: URL_SCORES, data: (c) => ({ results: c.body.items.map((i) => ({ userId: i.userId, ok: true, version: i.version + 1 })) }) };
const open = async () => { await submissionsPanel(box, assignment, () => {}, () => {}); await tick(30); };
const scores = () => box.querySelectorAll('input.asg-score');
const notes = () => box.querySelectorAll('textarea.asg-feedback');
const save = async () => { press(named(box, 'บันทึกคะแนน')); await tick(60); };
const state = () => ({ scores: scores().map((x) => x.value), notes: notes().map((x) => x.value), wrong: scores().map((x) => x.getAttribute('aria-invalid') === 'true') });
`;

async function pageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 d: a score above the maximum is named before anything is sent, and everything typed stays', async () => {
      const out = run(dir, `${SCORING}replies.push(saved);
        await open();
        scores()[0].typeIn('24.5'); scores()[1].typeIn('35'); notes()[2].typeIn('ดีมาก');
        await save();
        return { ...state(), sent: sent('PUT', URL_SCORES).length, message: message.textContent };`);
      assert.deepEqual([out.scores, out.notes, out.wrong, out.sent], [['24.5', '35', ''], ['', '', 'ดีมาก'], [false, true, false], 0]);
      assert.match(out.message, /นักศึกษา 2/);
    });

    await check('uiux1 d: when the server refuses the scores the typed values stay and the refused row is marked', async () => {
      const out = run(dir, `${SCORING}replies.push({ method: 'PUT', url: URL_SCORES, status: 400, data: { error: 'invalid_fields', fields: { 'items.1.score': 'invalid' } } });
        await open();
        scores()[0].typeIn('24'); scores()[1].typeIn('12'); notes()[0].typeIn('ตรวจแล้ว');
        await save();
        return { ...state(), message: message.textContent };`);
      assert.deepEqual([out.scores, out.notes[0], out.wrong], [['24', '12', ''], 'ตรวจแล้ว', [false, true, false]]);
      assert.match(out.message, /นักศึกษา 2/);
    });

    await check('uiux1 d: a row someone else changed keeps what was typed, says so, and can be saved again', async () => {
      const out = run(dir, `${SCORING}let first = true;
        replies.push({ method: 'PUT', url: URL_SCORES, data: (c) => {
          if (!first) return { results: c.body.items.map((i) => ({ userId: i.userId, ok: true, version: i.version + 1 })) };
          first = false;
          items = [row(1, { score: 20, status: 'scored', version: 2 }), row(2, { score: 7, status: 'scored', version: 5 }), row(3)];
          return { results: [{ userId: 'u1', ok: true, version: 2 }, { userId: 'u2', ok: false, error: 'submission_changed' }] };
        } });
        await open();
        scores()[0].typeIn('20'); scores()[1].typeIn('12');
        await save();
        const after = state();
        const note = box.textContent.includes('คะแนนที่บันทึกอยู่: 7');
        await save();
        return { after: after.scores, note, again: sent('PUT', URL_SCORES)[1].body.items.map((i) => [i.userId, i.score, i.version]) };`);
      assert.deepEqual(out, { after: ['20', '12', ''], note: true, again: [['u2', 12, 5]] });
    });

    await check('uiux1 d: a comment without a score is sent, and pressing save with nothing changed says so', async () => {
      const out = run(dir, `${SCORING}replies.push(saved);
        await open();
        await save();
        const quiet = { sent: sent('PUT', URL_SCORES).length, message: message.textContent };
        scores()[0].typeIn('10'); notes()[1].typeIn('ขอแก้ข้อ 2');
        await save();
        return { quiet, items: sent('PUT', URL_SCORES)[0].body.items.map((i) => [i.userId, i.score, i.feedback]) };`);
      assert.deepEqual(out, { quiet: { sent: 0, message: 'ไม่มีรายการที่เปลี่ยน จึงไม่ได้บันทึก' }, items: [['u1', 10, ''], ['u2', null, 'ขอแก้ข้อ 2']] });
    });

    await check('uiux1 d: removing a stored score asks first with the number of students, and is sent only after yes', async () => {
      const out = run(dir, `${SCORING}replies.push(saved);
        items = [row(1, { score: 8, status: 'scored' }), row(2, { score: 9, status: 'scored' })];
        await open();
        scores()[0].typeIn(''); scores()[1].typeIn('');
        press(named(box, 'บันทึกคะแนน'));
        const asked = await answer(false);
        const cancelled = sent('PUT', URL_SCORES).length;
        press(named(box, 'บันทึกคะแนน'));
        await answer(true);
        return { asked, cancelled, items: sent('PUT', URL_SCORES)[0].body.items.map((i) => [i.score, i.clear]) };`);
      assert.match(out.asked, /2 คน/);
      assert.deepEqual([out.cancelled, out.items], [0, [[null, true], [null, true]]]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function scoreServerChecks({ check, root }) {
  const { assignmentsWorld } = require('./assignments');
  const w = await assignmentsWorld(root);
  const { x, db, ids, user, refused, section, clock, iso } = w;
  try {
    const s = await section('AS101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
    const t = await user('teacher');
    const body = { title: 'Work', instructions: '', dueAt: iso(2 * DAY), lateUntil: null, latePenaltyPercent: 0, maxScore: 20, maxFiles: 0, allowText: true };
    let a = (await x.create(t, s.id, body)).assignment;
    a = (await x.publish(t, a.id, { version: a.version })).assignment;
    await x.submitWork(await user('student'), a.id, { version: 0, text: 'mine' });
    const put = (item) => x.saveScores(t, a.id, { items: [item] });
    const of = (k) => db.getSubmission(a.id, ids[k]);

    await check('uiux1 d: the server stores a comment that has no score without marking the work as scored, and a resubmission keeps it', async () => {
      const first = await put({ userId: ids.student, version: 1, score: null, feedback: 'ดูข้อ 2' });
      assert.equal(first.results[0].ok, true);
      let row = await of('student');
      assert.deepEqual([row.status, row.score, row.feedback], ['submitted', null, 'ดูข้อ 2']);
      await put({ userId: ids.student2, version: 0, score: null, feedback: 'ยังไม่ส่ง' });
      row = await of('student2');
      assert.deepEqual([row.status, row.score, row.feedback], ['none', null, 'ยังไม่ส่ง']);
      clock.add(HOUR);
      await x.submitWork(await user('student'), a.id, { version: (await of('student')).version, text: 'fixed' });
      assert.equal((await of('student')).feedback, 'ดูข้อ 2');
    });

    await check('uiux1 d: the server refuses to remove a stored score without the confirmation and removes it with it', async () => {
      await put({ userId: ids.student, version: (await of('student')).version, score: 15 });
      const scored = await of('student');
      const no = await refused(put({ userId: ids.student, version: scored.version, score: null }), 'invalid_fields');
      assert.equal(no.fields['items.0.score'], 'clear_unconfirmed');
      assert.equal((await of('student')).score, 15);
      const yes = await put({ userId: ids.student, version: scored.version, score: null, clear: true });
      assert.equal(yes.results[0].ok, true);
      const row = await of('student');
      assert.deepEqual([row.status, row.score, row.scoredBy], ['submitted', null, null]);
      const events = await db.listSubmissionEvents({ assignmentId: a.id, userId: ids.student, what: 'score_changed', limit: 5 });
      assert.deepEqual(events.map((e) => [e.from, e.to]), [['15', null]]);
    });
  } finally {
    clock.reset();
    w.cleanup();
  }
}

async function toGradesChecks({ check, root }) {
  const { assignmentsWorld } = require('./assignments');
  const w = await assignmentsWorld(root);
  const { x, db, ids, user, refused, section, clock, iso, flows } = w;
  const g = flows.grades;
  try {
    const s = await section('AS201', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
    const t = await user('teacher');
    const v0 = await g.view(t, s.id);
    await g.update(t, s.id, { version: v0.sheet.version, components: [{ id: 'quiz', name: { en: 'Quiz', th: 'ทดสอบย่อย' }, weight: 40, max: 20 }, { id: 'fin', name: { en: 'Final', th: 'ปลายภาค' }, weight: 60, max: 100 }] });
    const sheetNow = async () => (await x.sectionView(t, s.id, q())).sheet.version;
    const quiz = async () => (await g.currentRows(await db.getSection(s.id))).map((r) => [r.userId, r.scores.quiz]).sort();
    const view = await g.view(t, s.id);
    const entry = (k) => view.entries.find((e) => e.userId === ids[k]).version;
    await g.saveEntries(t, s.id, { sheetVersion: view.sheet.version, items: [{ userId: ids.student, version: entry('student'), scores: { quiz: 16 } }, { userId: ids.student2, version: entry('student2'), scores: { quiz: 0 } }] });
    let a = (await x.create(t, s.id, { title: 'Quiz work', instructions: '', dueAt: iso(2 * HOUR), lateUntil: null, latePenaltyPercent: 0, maxScore: 20, maxFiles: 0, allowText: true, gradeComponentId: 'quiz' })).assignment;
    a = (await x.publish(t, a.id, { version: a.version })).assignment;
    clock.add(DAY);

    await check('uiux1 d: the preview counts the students whose stored score would change, and sending without that number is refused and writes nothing', async () => {
      assert.equal((await x.gradePreview(t, s.id)).overwrite, 1);
      const before = await quiz();
      const no = await refused(x.sendToGrades(t, s.id, { sheetVersion: await sheetNow() }), 'overwrite_unconfirmed', 409);
      assert.deepEqual(no.extra, { count: 1 });
      await refused(x.sendToGrades(t, s.id, { sheetVersion: await sheetNow(), overwrite: 3 }), 'overwrite_unconfirmed', 409);
      assert.deepEqual(await quiz(), before);
      assert.equal((await x.sendToGrades(t, s.id, { sheetVersion: await sheetNow(), overwrite: 1 })).written, 3);
      assert.equal((await quiz()).find((r) => r[0] === ids.student)[1], 0);
    });

    await check('uiux1 d: sending the same values again overwrites nothing and needs no confirmation', async () => {
      assert.equal((await x.gradePreview(t, s.id)).overwrite, 0);
      assert.equal((await x.sendToGrades(t, s.id, { sheetVersion: await sheetNow() })).written, 3);
    });
  } finally {
    clock.reset();
    w.cleanup();
  }
}

async function toGradesPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 d: the send button says how many stored scores will be overwritten and sends only after yes', async () => {
      const out = run(dir, `const { sectionPanel } = await js('pages/assignments-teach.js');
        const { box } = place('asg');
        const URL_SEND = '/api/assignments/sections/s1/to-grades';
        replies.push({ url: '/api/assignments/sections/s1?limit=50&offset=0', data: { section: { id: 's1', courseCode: 'AS101', courseName: { th: 'ว' }, section: '1' }, timezone: 'Asia/Bangkok', items: [], total: 0, components: [], sheet: { version: 3, status: 'open' }, canSendToGrades: true } });
        replies.push({ url: URL_SEND, data: { sheet: { version: 3, status: 'open' }, students: 16, overwrite: 16, open: 0, unscored: 0, components: [{ id: 'quiz', name: { th: 'ทดสอบย่อย' }, max: 20, assignments: 1, maxScore: 20 }] } });
        replies.push({ method: 'POST', url: URL_SEND, data: { written: 16, failed: [] } });
        await sectionPanel(box, 's1');
        await tick(30);
        press(named(box, 'ส่งเข้าใบส่งเกรด'));
        const asked = await answer(false);
        const cancelled = sent('POST', URL_SEND).length;
        press(named(box, 'ส่งเข้าใบส่งเกรด'));
        await answer(true);
        return { asked, cancelled, body: sent('POST', URL_SEND)[0].body };`);
      assert.match(out.asked, /16 คน/);
      assert.deepEqual([out.cancelled, out.body], [0, { sheetVersion: 3, overwrite: 16 }]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function attendanceServerChecks({ check, root }) {
  const { attendanceWorld } = require('./attendance');
  const w = await attendanceWorld(root);
  const { x, user, refused, section } = w;
  try {
    const s = await section('AT101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
    const t = await user('teacher');
    const open = async (body) => (await x.open(t, s.id, body)).session;
    const lateMinutes = (a) => [(Date.parse(a.lateAfter) - Date.parse(a.startsAt)) / 60000, (Date.parse(a.endsAt) - Date.parse(a.startsAt)) / 60000];

    await check('uiux1 d: with nothing set, a session has a stretch of time in which a check-in counts as late', async () => {
      const a = await open({ mode: 'qr' });
      assert.deepEqual(lateMinutes(a), [10, 15]);
      await x.cancel(t, a.id);
    });

    await check('uiux1 d: a late time that is not before the closing time is refused with a reason, but not for roll call by hand', async () => {
      for (const body of [{ mode: 'qr', minutes: 10, lateAfterMinutes: 20 }, { mode: 'qr', minutes: 10, lateAfterMinutes: 10 }, { mode: 'qr', minutes: 10 }, { mode: 'qr', lateAfterMinutes: 15 }]) {
        const no = await refused(x.open(t, s.id, body), 'invalid_fields');
        assert.equal(no.fields.lateAfterMinutes, 'not_before_close', JSON.stringify(body));
      }
      const hand = await open({ mode: 'manual', minutes: 5 });
      await x.cancel(t, hand.id);
    });

    await check('uiux1 d: a university that set the late time at or after the closing time can still open with its own values', async () => {
      w.ctx.settings.saveOverrides({ attendance: { defaultMinutes: 15, lateAfterMinutes: 15 } });
      const a = await open({ mode: 'qr' });
      assert.deepEqual(lateMinutes(a), [15, 15]);
      await x.cancel(t, a.id);
      const b = await open({ mode: 'qr', minutes: 10 });
      assert.deepEqual(lateMinutes(b), [10, 10]);
      await x.cancel(t, b.id);
      w.ctx.settings.saveOverrides({});
    });
  } finally {
    w.clock.reset();
    w.cleanup();
  }
}

const ATT = `const { teachView } = await js('pages/attendance-teach.js');
const { box } = place('att');
const message = room.querySelector('#att-message');
const counts = { present: 0, late: 0, absent: 0, excused: 0 };
const session = { id: 's', sectionId: 'c1', date: '2026-12-26', mode: 'qr', status: 'open', startsAt: '2026-12-26T02:00:00Z', lateAfter: '2026-12-26T02:10:00Z', endsAt: '2026-12-26T02:15:00Z', counts, version: 1 };
const section = { id: 'c1', courseCode: 'AT101', courseName: { th: 'ว' }, section: '1' };
let panel = { section, readOnly: false, plan: { plannedSessions: 15, default: true }, defaults: { minutes: 15, lateAfterMinutes: 10 }, sessions: [], students: [], total: 0 };
const mark = (n, extra = {}) => ({ userId: 'u' + n, studentId: '6900' + n, name: 'นักศึกษา ' + n, status: null, source: null, at: null, changed: false, onLeave: false, version: 0, ...extra });
let one = { session, section, readOnly: false, correctable: true, cancellable: true, locked: null, marks: [mark(1), mark(2), mark(3)], total: 3 };
replies.push({ url: '/api/attendance/sections/c1?limit=50&offset=0', data: () => panel });
replies.push({ url: '/api/attendance/sessions/s?limit=200', data: () => JSON.parse(JSON.stringify(one)) });
replies.push({ url: /changes/, data: { items: [] } });
const openSection = async () => { await teachView(box, 'c1'); await tick(30); };
const openSession = async () => {
  panel = { ...panel, sessions: [{ ...one.session }] };
  await openSection();
  press(named(box, 'เปิดดู') || box.querySelector('.att-open button'));
  await tick(60);
};
`;

async function attendancePageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 d: the form that opens check-in marks the late box and says why it was refused', async () => {
      const out = run(dir, `${ATT}const URL_OPEN = '/api/attendance/sections/c1/sessions';
        replies.push({ method: 'POST', url: URL_OPEN, status: 400, data: { error: 'invalid_fields', fields: { lateAfterMinutes: 'not_before_close' } } });
        await openSection();
        const form = box.querySelector('form.att-form.att-inline:not(.att-roll)');
        const forms = box.querySelectorAll('form');
        const start = forms[forms.length - 1];
        const [minutes, late] = start.querySelectorAll('input[type="number"]');
        const hints = [minutes.getAttribute('placeholder'), late.getAttribute('placeholder')];
        minutes.typeIn('10'); late.typeIn('20');
        submit(start);
        await tick(60);
        return { hints, marked: late.getAttribute('aria-invalid'), message: message.textContent };`);
      assert.deepEqual([out.hints, out.marked], [['15', '10'], 'true']);
      assert.match(out.message, /ไม่มีใครถูกนับว่าสาย/);
    });

    await check('uiux1 d: closing check-in first says how many students will be absent, and nothing happens on cancel', async () => {
      const out = run(dir, `${ATT}const URL_CLOSE = '/api/attendance/sessions/s/close';
        one = { ...one, closing: { absent: 2, excused: 1 }, marks: [mark(1), mark(2), mark(3, { onLeave: true })] };
        replies.push({ method: 'POST', url: URL_CLOSE, data: { session } });
        replies.push({ method: 'PUT', url: '/api/attendance/sessions/s/marks', data: { results: [{ userId: 'u1', ok: true, version: 1 }] } });
        await openSession();
        press(named(box, 'ปิดเช็กชื่อ'));
        const asked = await answer(false);
        const cancelled = sent('POST', URL_CLOSE).length;
        press(box.querySelector('.att-roll__row [data-status="present"]'));
        press(named(box, 'ปิดเช็กชื่อ'));
        const again = await answer(true);
        return { asked, cancelled, again, closed: sent('POST', URL_CLOSE).length };`);
      assert.match(out.asked, /ขาด 2 คน .*ลา 1 คน/);
      assert.match(out.again, /ขาด 1 คน .*ลา 1 คน/);
      assert.deepEqual([out.cancelled, out.closed], [0, 1]);
    });

    await check('uiux1 d: closing hand-in asks first with the number not handed in, and a closed assignment can be opened again', async () => {
      const out = run(dir, `const { sectionPanel } = await js('pages/assignments-teach.js');
        const { box } = place('asg');
        const row = (status) => ({ id: 'a1', title: 'งาน', status, dueAt: '2099-01-01T00:00:00Z', maxScore: 0, version: status === 'closed' ? 3 : 2, counts: { students: 9, submitted: 5, late: 0, scored: 0, missing: 4 } });
        let status = 'published';
        replies.push({ url: '/api/assignments/sections/s1?limit=50&offset=0', data: () => ({ section: { id: 's1', courseCode: 'AS101', courseName: { th: 'ว' }, section: '1' }, timezone: 'Asia/Bangkok', items: [row(status)], total: 1, components: null, sheet: null, canSendToGrades: false }) });
        replies.push({ method: 'POST', url: '/api/assignments/a1/close', data: { assignment: row('closed') } });
        replies.push({ method: 'POST', url: '/api/assignments/a1/reopen', data: { assignment: row('published') } });
        await sectionPanel(box, 's1');
        await tick(30);
        press(named(box, 'ปิดรับงาน'));
        const asked = await answer(false);
        const cancelled = sent('POST', '/api/assignments/a1/close').length;
        status = 'closed';
        await sectionPanel(box, 's1');
        await tick(30);
        press(named(box, 'เปิดรับงานอีกครั้ง'));
        await tick(60);
        return { asked, cancelled, reopened: sent('POST', '/api/assignments/a1/reopen').map((c) => c.body) };`);
      assert.match(out.asked, /4 คน/);
      assert.deepEqual([out.cancelled, out.reopened], [0, [{ version: 3 }]]);
    });

    await check('uiux1 d: typing a number of sessions takes the tick off "use the usual number", so the number is what is saved', async () => {
      const out = run(dir, `${ATT}const URL_PLAN = '/api/attendance/sections/c1/plan';
        replies.push({ method: 'PUT', url: URL_PLAN, data: { plan: { plannedSessions: 30, default: false } } });
        await openSection();
        const form = box.querySelector('form');
        const number = form.querySelector('input[type="number"]');
        const usual = form.querySelector('input[type="checkbox"]');
        number.typeIn('30');
        const ticked = usual.checked;
        submit(form);
        await tick(60);
        return { ticked, body: sent('PUT', URL_PLAN)[0].body };`);
      assert.deepEqual(out, { ticked: false, body: { plannedSessions: 30 } });
    });

    await check('uiux1 d: closing the QR screen loads the check-ins again', async () => {
      const out = run(dir, `${ATT}replies.push({ url: '/api/attendance/sessions/s/code', data: { url: '/attend?s=s&t=t', token: 't', code: '123456', counts, now: new Date().toISOString(), expiresAt: new Date(Date.now() + 15000).toISOString() } });
        await openSession();
        press(named(box, 'แสดงคิวอาร์โค้ด') || box.querySelector('.att-actions .btn--primary'));
        await tick(60);
        const layer = document.querySelector('.att-qr');
        const before = sent('GET', '/api/attendance/sessions/s?limit=200').length;
        one = { ...one, marks: [mark(1, { status: 'present', version: 1 }), mark(2), mark(3)] };
        press(layer.querySelector('button'));
        await tick(80);
        return { reloaded: sent('GET', '/api/attendance/sessions/s?limit=200').length - before, gone: !document.querySelector('.att-qr'), shown: box.querySelector('.att-roll__row [data-status="present"]').getAttribute('aria-checked') };`);
      assert.deepEqual(out, { reloaded: 1, gone: true, shown: 'true' });
    });

    await check('uiux1 d: a mark picked before the QR screen is saved when the screen closes, so loading again does not lose it', async () => {
      const out = run(dir, `${ATT}replies.push({ url: '/api/attendance/sessions/s/code', data: { url: '/attend?s=s&t=t', token: 't', code: '123456', counts, now: new Date().toISOString(), expiresAt: new Date(Date.now() + 15000).toISOString() } });
        replies.push({ method: 'PUT', url: '/api/attendance/sessions/s/marks', data: { results: [{ userId: 'u2', ok: true, version: 1 }] } });
        await openSession();
        press(box.querySelectorAll('.att-roll__row')[1].querySelector('[data-status="late"]'));
        press(box.querySelector('.att-actions .btn--primary'));
        await tick(60);
        const before = sent('PUT', '/api/attendance/sessions/s/marks').length;
        press(document.querySelector('.att-qr').querySelector('button'));
        await tick(80);
        return { before, saved: sent('PUT', '/api/attendance/sessions/s/marks').map((c) => c.body.items.map((i) => [i.userId, i.status])) };`);
      assert.deepEqual(out, { before: 0, saved: [[['u2', 'late']]] });
    });

    await check('uiux1 d: the P L A E keys work on a Thai keyboard layout, and Ctrl+P is left to the browser', async () => {
      const out = run(dir, `${ATT}await openSession();
        const rows = box.querySelectorAll('.att-roll__row');
        const key = (row, k, code, extra = {}) => { const e = new Event('keydown', { bubbles: true, key: k, code, ...extra }); row.dispatchEvent(e); return e.defaultPrevented; };
        const picked = (row) => row.querySelectorAll('[data-status]').filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.getAttribute('data-status')).join();
        key(rows[0], 'ย', 'KeyP');
        key(rows[1], 'ส', 'KeyL');
        const printing = key(rows[2], 'p', 'KeyP', { ctrlKey: true });
        return { marks: rows.map(picked), printing };`);
      assert.deepEqual(out, { marks: ['present', 'late', ''], printing: false });
    });

    await check('uiux1 d: a session that can no longer be cancelled or corrected shows no cancel button and says why, and one entered later says so', async () => {
      const out = run(dir, `${ATT}one = { ...one, session: { ...session, status: 'closed', date: '2026-12-21', enteredLater: true }, correctable: false, cancellable: false, locked: 'sheet', correctionDays: 14 };
        await openSession();
        return { cancel: Boolean(named(box, 'ยกเลิกรายการนี้')), text: box.textContent };`);
      assert.equal(out.cancel, false);
      assert.match(out.text, /ส่งใบส่งเกรดของกลุ่มนี้แล้ว/);
      assert.match(out.text, /บันทึกย้อนหลังเมื่อ/);
      assert.doesNotMatch(out.text, / – /);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function closingServerChecks({ check, root }) {
  const { attendanceWorld } = require('./attendance');
  const { assignmentsWorld } = require('./assignments');
  const att = await attendanceWorld(root);
  try {
    const s = await att.section('AT101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
    const t = await att.user('teacher');
    await check('uiux1 d: the server says how many would be absent or on leave if check-in closed now', async () => {
      await att.db.saveAbsenceRequest({ userId: att.ids.student3, kind: 'class', termId: s.termId, from: att.x.today(), to: att.x.today(), sectionIds: [s.id], reasonCode: 'sick', status: 'approved',
        caseIds: [{ sectionId: s.id, caseId: 'wf_x', status: 'approved' }] }, { expectedVersion: 0 });
      const a = (await att.x.open(t, s.id, { mode: 'manual' })).session;
      await att.x.saveMarks(t, a.id, { items: [{ userId: att.ids.student, status: 'present', version: 0 }] });
      const view = await att.x.sessionView(t, a.id, q());
      assert.deepEqual(view.closing, { absent: 1, excused: 1 });
      assert.deepEqual(view.marks.filter((m) => m.onLeave).map((m) => m.userId), [att.ids.student3]);
      assert.deepEqual((await att.x.close(t, a.id)).session.counts, { present: 1, late: 0, absent: 1, excused: 1 });
    });

    await check('uiux1 d: the server says whether a closed session can still be cancelled, why it is read only, and whether it was entered afterwards', async () => {
      const day = (n) => new Date(Date.parse(`${att.x.today()}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
      const a = (await att.x.open(t, s.id, { mode: 'manual', date: day(-3) })).session;
      await att.x.close(t, a.id);
      let view = await att.x.sessionView(t, a.id, q());
      assert.deepEqual([view.cancellable, view.locked, view.session.enteredLater], [true, null, true]);
      att.clock.add(61 * 60000);
      view = await att.x.sessionView(t, a.id, q());
      assert.deepEqual([view.cancellable, view.locked], [false, null]);
      att.clock.add(15 * DAY);
      view = await att.x.sessionView(t, a.id, q());
      assert.deepEqual([view.cancellable, view.locked], [false, 'late']);
      att.clock.reset();
      att.x.sheetOpen = async () => false;
      assert.equal((await att.x.sessionView(t, a.id, q())).locked, 'sheet');
    });
  } finally {
    att.cleanup();
  }
  const w = await assignmentsWorld(root);
  const { x, user, refused, section, clock, iso, call, audits } = w;
  try {
    const s = await section('AS101', { students: ['student'], teachers: ['teacher'] });
    const t = await user('teacher');
    await check('uiux1 d: a closed assignment can be opened again by its teacher only, and students can hand in again', async () => {
      let a = (await x.create(t, s.id, { title: 'Work', instructions: '', dueAt: iso(DAY), lateUntil: null, latePenaltyPercent: 0, maxScore: 10, maxFiles: 0, allowText: true })).assignment;
      a = (await x.publish(t, a.id, { version: a.version })).assignment;
      assert.equal((await call('POST', `/api/assignments/${a.id}/reopen`, { user: t, body: { version: a.version } })).err.code, 'not_closed');
      a = (await x.closeAssignment(t, a.id, { version: a.version })).assignment;
      await refused(x.submitWork(await user('student'), a.id, { version: 0, text: 'x' }), 'closed', 409);
      assert.equal((await call('POST', `/api/assignments/${a.id}/reopen`, { user: await user('student'), body: { version: a.version } })).status, 404);
      const back = await call('POST', `/api/assignments/${a.id}/reopen`, { user: t, body: { version: a.version } });
      assert.equal(back.out.assignment.status, 'published');
      assert.ok(audits.some((e) => e.action === 'assignment_reopened'));
      assert.equal((await x.submitWork(await user('student'), a.id, { version: 0, text: 'x' })).submission.status, 'submitted');
    });
  } finally {
    clock.reset();
    w.cleanup();
  }
}

async function internshipPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 d: before the evaluation opens a supervisor gets the date instead of score boxes and a link button', async () => {
      const out = run(dir, `const { staffDetail } = await js('pages/internships-supervise.js');
        const { box } = place('ino');
        const internship = { id: 'int_1', status: 'approved', student: { name: 'ก', studentId: '1' }, company: { name: { th: 'บ' }, contact: {} }, mentor: {}, termId: '2569-2', kind: 'internship', fromDate: '2027-01-05', toDate: '2027-01-23', role: 'r', criteria: [{ key: 'work', name: { th: 'งาน' }, max: 5 }], link: { active: false }, evaluateFrom: '2027-01-09', evaluationOpen: false, version: 1 };
        let open = false;
        replies.push({ url: '/api/internships/supervising/int_1', data: () => ({ internship: { ...internship, evaluationOpen: open }, evaluations: { mentor: null, mentorWaived: null, supervisor: null, passPercent: 60 } }) });
        const look = async () => {
          await staffDetail(box, '/internships/supervising/int_1', { mode: 'supervisor', say: () => {} }).catch(() => {});
          await tick(60);
          return { radios: box.querySelectorAll('input[type="radio"]').length, link: Boolean(named(box, 'สร้างลิงก์ประเมิน')) || box.querySelectorAll('.in-card .btn--primary').length > 0, told: box.textContent.includes('ประเมินได้ตั้งแต่') };
        };
        const before = await look();
        open = true;
        return { before, after: await look() };`);
      assert.deepEqual(out, { before: { radios: 0, link: false, told: true }, after: { radios: 6, link: true, told: false } });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const STUDENT_PAGE = `replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'นักศึกษา ก', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0, attendance: { own: true } } });
const openPage = async (view, url) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  await js('pages/' + view + '.js');
  await tick(80);
};
`;

async function studentAttendanceChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 d: the words that a check-in succeeded stay on the screen after the page loads the figures again', async () => {
      const out = run(dir, `${STUDENT_PAGE}replies.push({ url: '/api/attendance/me', data: { termId: 't1', terms: [{ id: 't1', name: { th: 'ภาค 1' } }], sections: [], rules: { warnPercent: 15, limitPercent: 20, latesPerAbsence: 3 } } });
        replies.push({ url: '/api/attendance/me?termId=t1', data: { termId: 't1', terms: [{ id: 't1', name: { th: 'ภาค 1' } }], sections: [], rules: { warnPercent: 15, limitPercent: 20, latesPerAbsence: 3 } } });
        replies.push({ method: 'POST', url: '/api/attendance/check-in', data: { status: 'present', courseCode: 'AT101', section: '1', date: '2026-12-26' } });
        await openPage('attendance', '/attendance');
        await until(() => document.querySelector('.att-code-input'));
        document.querySelector('.att-code-input').typeIn('123456');
        submit(document.querySelector('.att-checkin'));
        await tick(120);
        const said = document.querySelector('.att-checkin .att-message');
        return { loads: sent('GET', '/api/attendance/me?termId=t1').length, said: said.hidden ? '' : said.textContent };`);
      assert.equal(out.loads, 1);
      assert.match(out.said, /AT101 1/);
    });

    for (const [what, url, reply] of [
      ['a session that does not exist', '/attend?s=ats_00000000-0000-0000-0000-000000000000&t=abcdefghijklmnopqrstuv', { status: 404, data: { error: 'not_found' } }],
      ['a shortened address', '/attend?s=ats_123&t=abc', null],
    ]) {
      await check(`uiux1 d: a QR link to ${what} is called unusable and the code box is offered`, async () => {
        const out = run(dir, `${STUDENT_PAGE}const reply = ${JSON.stringify(reply)};
          if (reply) replies.push({ method: 'POST', url: '/api/attendance/check-in', ...reply });
          await openPage('attend', '${url}');
          await until(() => document.querySelector('.att-code-input'));
          const box = document.querySelector('#att-attend');
          return { code: Boolean(box.querySelector('.att-code-input')), text: box.textContent };`);
        assert.equal(out.code, true);
        assert.match(out.text, /ลิงก์นี้ใช้ไม่ได้/);
      });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function outsideUnitChecks({ check, root }) {
  for (const [name, load, list] of [
    ['attendance', () => require('./attendance').attendanceWorld(root), (x, t) => x.sections(t, q())],
    ['assignments', () => require('./assignments').assignmentsWorld(root), (x, t) => x.teachingList(t, q())],
  ]) {
    const w = await load();
    const { x, user, refused, section, units } = w;
    try {
      await check(`uiux1 d: ${name} names a section of another unit with that unit, opens nothing there, and keeps the page reachable`, async () => {
        const t = await user('teacher');
        assert.equal((await list(x, t)).outside, undefined);
        assert.equal((await x.session(t)).outside, undefined);
        const far = await section(name === 'attendance' ? 'AT102' : 'AS102', { teachers: ['teacher'], students: ['student'], unitId: units.dept2.id });
        const got = await list(x, t);
        assert.deepEqual(got.items, []);
        assert.deepEqual(got.outside.map((o) => [o.sectionId, o.courseCode, o.section, o.unit.en]), [[far.id, far.courseCode, far.section, units.dept2.name.en]]);
        assert.deepEqual([(await x.session(t)).teaching, (await x.session(t)).outside], [false, true]);
        await refused(x.sectionView(t, far.id, q()), 'not_found', 404);
        assert.equal((await list(x, await user('teacher2'))).outside, undefined);
      });
    } finally {
      w.cleanup();
    }
  }
  const dir = stage(root);
  try {
    await check('uiux1 d: the attendance and assignment pages say what cannot be done in a section of another unit and whom to ask, and keep the menu', async () => {
      const out = run(dir, `const unit = { th: 'สาขาคอม', en: 'Computing' };
        const outside = [{ sectionId: 'x', courseCode: 'CS1', courseName: { th: 'วิชา' }, section: '01', unit }];
        replies.push({ url: '/api/attendance/sections', data: { termId: 't', items: [], outside } });
        replies.push({ url: '/api/assignments/teaching', data: { termId: 't', items: [], outside } });
        const texts = [];
        for (const [page, prefix] of [['attendance-teach', 'att'], ['assignments-teach', 'asg']]) {
          const { box } = place(prefix);
          await (await js('pages/' + page + '.js')).teachView(box);
          texts.push(box.textContent);
        }
        const { MENU_ITEMS } = await js('core/menus.js');
        const shown = ['attendance', 'assignments'].map((id) => MENU_ITEMS.find((m) => m.id === id).show(() => false, { [id]: { outside: true } }));
        return { texts, shown };`);
      for (const text of out.texts) assert.match(text, /CS1 วิชา.*เป็นของสาขาคอม.*กรุณาติดต่อสาขาคอมหรือผู้ดูแลระบบ/);
      assert.match(out.texts[0], /จึงเช็กชื่อไม่ได้/);
      assert.match(out.texts[1], /จึงมอบหมายงานไม่ได้/);
      assert.ok(!out.texts.join('').includes('ไม่มีกลุ่มเรียน'));
      assert.deepEqual(out.shown, [true, true]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function demoAssignmentChecks({ check, root }) {
  await check('uiux1 d: the sample assignments hold no late work on an assignment that takes none', async () => {
    const made = [];
    const saved = [];
    const db = {
      name: 'memory', listTerms: async () => [{ id: 't1' }], listSections: async () => [{ id: 'c1', courseCode: 'AT101', section: '1', teacherIds: ['tea'] }], countAssignments: async () => 0,
      listSectionEnrollments: async () => Array.from({ length: 9 }, (_, i) => ({ userId: `u${i}`, status: 'enrolled' })),
      saveAssignment: async (a) => { made.push(a); return a; }, saveScores: async (id, { items }) => { saved.push({ id, items }); },
    };
    const stand = {
      '../server/db': { createDb: async () => db }, '../server/lib/config': { loadConfig: () => ({ database: {}, root }), ROOT: root }, '../server/lib/settings': { loadSecretsEnv: () => {} },
      '../server/lib/running-server': { refuseWhileRunning: () => {} }, '../server/lib/assignments': { supported: () => true }, './lib/demo-clock': { terms: () => ({ now: { id: 't1' } }) },
    };
    const script = fs.readFileSync(path.join(root, 'scripts', 'demo-assignments.js'), 'utf8');
    await new Promise((done, failed) => {
      const fake = { argv: ['node', 'demo-assignments.js'], exit: (code) => (code ? failed(new Error('the script failed')) : done()) };
      new Function('require', 'process', 'console', script)((name) => stand[name] || require(name), fake, { log() {}, error: failed });
    });
    const closed = new Set(made.filter((a) => !a.lateUntil).map((a) => a.id));
    const handed = saved.filter((s) => closed.has(s.id)).flatMap((s) => s.items);
    assert.ok(handed.length > 0, 'work was handed in on an assignment that takes no late work');
    assert.equal(handed.filter((i) => i.submission.late).length, 0);
  });
}

async function returnPageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 d: work returned before the due date may be handed in again until the due date at least', async () => {
      const out = run(dir, `${SCORING}const due = new Date(Date.now() + 20 * 864e5); due.setSeconds(0, 0);
        assignment.dueAt = due.toISOString();
        await open();
        press(named(box, 'ส่งคืนให้แก้ไข'));
        await until(() => Boolean(dialog()));
        replies.push({ method: 'POST', url: '/api/assignments/a1/submissions/u1/return', data: { submission: {} } });
        submit(dialog().querySelector('form'));
        await tick(60);
        return { days: Math.round((Date.parse(sent('POST', '/api/assignments/a1/submissions/u1/return')[0].body.resubmitUntil) - Date.now()) / 864e5) };`);
      assert.equal(out.days, 20);
    });

    await check('uiux1 d: the student reads the later of the due date and the date given with returned work', async () => {
      const out = run(dir, `replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
        replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'นักศึกษา ก', role: 'student' }, permissions: [], home: '/home', idleMinutes: 0, assignments: { own: true } } });
        replies.push({ url: '/api/assignments/a1', data: { teacher: false, section: { courseCode: 'AS101', section: '1' }, assignment: { id: 'a1', sectionId: 's1', title: 'งาน', instructions: '', attachments: [], dueAt: '2099-01-15T05:00:00Z', lateUntil: null, maxScore: 10, maxFiles: 0, allowText: true }, submission: { status: 'returned', late: false, attempt: 1, submittedAt: '2098-12-20T05:00:00Z', resubmitUntil: '2099-01-02T05:00:00Z', note: 'แก้', open: true, files: [], text: '', version: 2 } } });
        visit('/assignments?id=a1');
        putView(readFileSync(new URL('./views/assignments.html', import.meta.url), 'utf8'));
        await js('pages/assignments.js');
        await until(() => document.querySelector('.asg-facts'));
        const cells = document.querySelector('.asg-facts').querySelectorAll('dt, dd').map((x) => x.textContent);
        return { until: cells[cells.indexOf('ส่งใหม่ได้ถึง') + 1] };`);
      assert.match(out.until, /15 ม\.ค\./);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function integrityPageChecks({ check, root }) {
  const dir = stage(root);
  const PAGE_OPEN = `replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features: {}, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
  replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'อาจารย์ ก', role: 'staff' }, permissions: ['integrity.report'], home: '/home', idleMinutes: 0, integrity: { reporter: true } } });
  replies.push({ url: '/api/integrity/reports/mine', data: { items: [] } });
  replies.push({ url: '/api/academics/mine', data: { teaching: [] } });
  const URL_SEND = '/api/integrity/reports';
  visit('/integrity');
  putView(readFileSync(new URL('./views/integrity.html', import.meta.url), 'utf8'));
  await js('pages/integrity.js');
  await until(() => document.querySelector('#ic-root textarea'));
  await tick(40);
  const root = () => document.querySelector('#ic-root');
  const studentBox = () => root().querySelector('input.field__input');
  const send = async () => { press(named(root(), 'ส่งรายงาน')); await tick(80); };
  `;
  try {
    await check('uiux1 d: sending an empty integrity report asks for the student ID and sends nothing', async () => {
      const out = run(dir, `${PAGE_OPEN}await send();
        return { sent: sent('POST', URL_SEND).length, marked: studentBox().getAttribute('aria-invalid'), text: root().textContent };`);
      assert.deepEqual([out.sent, out.marked], [0, 'true']);
      assert.match(out.text, /รหัสนักศึกษา \(กรุณากรอก\)/);
    });

    await check('uiux1 d: an integrity report that was sent says so', async () => {
      const out = run(dir, `${PAGE_OPEN}replies.push({ method: 'POST', url: URL_SEND, status: 202, data: { integrity: { id: 'ic_1' } } });
        studentBox().typeIn('69010001'); root().querySelector('textarea').typeIn('พบกระดาษโน้ต');
        await send();
        return { sent: sent('POST', URL_SEND).length, said: root().textContent.includes('ส่งรายงานแล้ว'), left: studentBox().value };`);
      assert.deepEqual(out, { sent: 1, said: true, left: '' });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function internshipServerChecks({ check, root }) {
  const { internshipWorld } = require('./internships');
  const w = await internshipWorld(root);
  try {
    await check('uiux1 d: the server says whether the evaluation of an internship is open yet', async () => {
      const open = (ends) => w.x.staffView({ id: 'int_x', toDate: w.day(ends), unitId: w.units.dept.id, studentId: w.ids.student }).evaluationOpen;
      assert.deepEqual([open(60), open(14), open(0)], [false, true, true]);
    });
  } finally {
    w.clock.reset();
    w.cleanup();
  }
}

async function uiux1DChecks({ check, root }) {
  await outsideUnitChecks({ check, root });
  await studentAttendanceChecks({ check, root });
  await demoAssignmentChecks({ check, root });
  await returnPageChecks({ check, root });
  await integrityPageChecks({ check, root });
  await internshipServerChecks({ check, root });
  await internshipPageChecks({ check, root });
  await closingServerChecks({ check, root });
  await attendancePageChecks({ check, root });
  await pageChecks({ check, root });
  await attendanceServerChecks({ check, root });
  await scoreServerChecks({ check, root });
  await toGradesChecks({ check, root });
  await toGradesPageChecks({ check, root });
}

module.exports = { uiux1DChecks };
