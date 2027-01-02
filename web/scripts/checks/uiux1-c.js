// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const prove = async () => {};

async function serverChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, engine, grades: g, ids, user } = w;
  const query = (text) => new URLSearchParams(text);
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const fill = async (s, letters) => {
    const t = await user('teacher');
    const v = await g.view(t, s.id);
    await g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items: Object.entries(letters).map(([k, letter]) => ({ userId: ids[k], version: v.entries.find((e) => e.userId === ids[k]).version, letter })) });
  };
  const submit = async (s) => {
    const t = await user('teacher');
    const v = await g.view(t, s.id);
    return (await g.submit(t, s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove })).caseId;
  };
  const publish = async (code, letters, options) => {
    const s = await w.section(code, options);
    await fill(s, letters);
    const caseId = await submit(s);
    await decide('head', caseId);
    await decide('registrar', caseId);
    assert.equal((await db.getGradeSheet(s.id)).status, 'published', `${s.id} is published`);
    return s;
  };
  const gradeOf = async (s, who) => (await db.listGrades({ sectionId: s.id, userId: ids[who] }))[0];
  const appealFor = async (s, who) => (await g.appeal(await user(who), { gradeId: (await gradeOf(s, who)).id, reason: 'ขอให้ตรวจข้อ 4' })).appeal;
  const change = async (s, who, to) => (await g.createChange(await user('teacher'), { sectionId: s.id, items: [{ userId: ids[who], to, reason: 'รวมคะแนนผิด' }] }, { prove })).change;
  const passChange = async (caseId) => {
    await decide('head', caseId);
    await decide('dean', caseId);
    await decide('registrar', caseId);
  };

  try {
    await check('uiux1 c: a teacher can pick the published sections of every term for a grade change, and only the ones they teach and may grade', async () => {
      const old = await publish('GR101', { student: 'B', student2: 'C' });
      const later = await publish('GR102', { student: 'B', student2: 'C' }, { termId: '2567-2' });
      await w.section('GR103', { termId: '2567-2' });
      const list = async (who, q = 'status=published') => (await g.mySections(await user(who), query(q))).items.map((x) => x.sectionId).sort();
      assert.deepEqual(await list('teacher'), [old.id, later.id].sort());
      assert.deepEqual(await list('teacher', 'status=published&termId=2567-2'), [later.id]);
      assert.deepEqual([await list('teacher2'), await list('student'), await list('head')], [[], [], []]);
      await assert.rejects(async () => g.mySections(await user('teacher'), query('status=open')), (e) => e.fields && e.fields.status === 'invalid');
    });

    await check('uiux1 c: an accepted appeal tells the teacher whether the grade change is filed, waiting, done or refused', async () => {
      const s = await publish('GR104', { student: 'B', student2: 'C' });
      const a = await appealFor(s, 'student');
      const follow = async () => (await g.listChanges(await user('teacher'), query('kind=appeal'))).items.find((x) => x.id === a.id).follow || null;
      assert.equal(await follow(), null, 'not decided yet');
      await decide('teacher', a.caseId);
      const other = await change(s, 'student2', 'B');
      assert.equal(await follow(), 'none', 'a change for someone else is not this one');
      await g.withdrawChange(await user('teacher'), other.id);
      const first = await change(s, 'student', 'A');
      assert.equal(await follow(), 'pending');
      await decide('head', first.caseId, 'reject', 'no');
      assert.equal(await follow(), 'closed');
      await passChange((await change(s, 'student', 'A')).caseId);
      assert.equal(await follow(), 'changed');
      assert.equal((await gradeOf(s, 'student')).letter, 'A');
    });
    await check('uiux1 c: the student sees what became of an accepted appeal and gets a notice when results come out or are changed, never with a grade in it, and none before the release day or while the section is locked', async () => {
      const L = require('../../server/lib/grades/lock');
      const started = Date.now() - 1000;
      const ctx = { ...w.ctx, noticeSources: [], auth: { sessionOf: () => null, current: () => null } };
      require('../../server/api/grades').register(() => {}, ctx);
      const bell = async (who, since = started) => (await Promise.all(ctx.noticeSources.map(async (fn) => fn(await user(who), since)))).flat();
      const notices = async (who, since) => (await bell(who, since)).filter((n) => n.title.en.includes('GR106')).map((n) => n.kind).sort();
      await db.saveCalendarEvent({ id: 'ev_c_release', termId: '2567-2', kind: 'grade_release', startsOn: '2999-01-01', endsOn: '2999-01-31', unitId: null, name: { en: 'R', th: 'R' } });
      const s = await w.section('GR106', { termId: '2567-2' });
      await fill(s, { student: 'B', student2: 'C' });
      const caseId = await submit(s);
      await decide('head', caseId);
      await decide('registrar', caseId);
      assert.equal((await db.getGradeSheet(s.id)).status, 'approved');
      const shownEarly = JSON.stringify([await bell('student', 0), await g.me(await user('student'))]);
      assert.ok(!shownEarly.includes('GR106'), 'approved but not released: the student hears nothing');
      const waiting = await db.getGradeSheet(s.id);
      await db.saveGradeSheet({ ...waiting, releaseOn: '2024-01-01' }, { expectedVersion: waiting.version });
      await g.releaseDue();
      await db.deleteCalendarEvent('ev_c_release');
      assert.deepEqual(await notices('student'), ['grade_published']);
      assert.deepEqual([await notices('student', Date.now() + 60000), await notices('student3'), await notices('teacher')], [[], [], []]);

      const appeal = await appealFor(s, 'student');
      const row = async () => (await g.me(await user('student'))).terms.flatMap((x) => x.rows).find((r) => r.courseCode === 'GR106');
      await decide('teacher', appeal.caseId);
      assert.equal((await row()).appeal.follow, 'none');
      const { caseId: changeCase } = await change(s, 'student', 'A');
      assert.equal((await row()).appeal.follow, 'pending');
      assert.deepEqual(await notices('student'), ['grade_published'], 'nothing while the change waits');
      await passChange(changeCase);
      assert.equal((await row()).appeal.follow, 'changed');
      assert.deepEqual(await notices('student'), ['grade_changed', 'grade_published']);
      assert.deepEqual(await notices('student2'), ['grade_published'], 'not to a classmate');
      const told = await bell('student');
      assert.ok(told.length >= 2 && told.every((n) => n.href === '/grades'));
      assert.doesNotMatch(JSON.stringify(told.map((n) => n.title)), /[^A-Z](A|B\+?|C)[^A-Za-z]|\d\.\d/, 'no grade in the words');

      L.useLock({ key: 'uiux1c', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === s.id)) });
      try {
        assert.deepEqual(await notices('student'), [], 'locked until the course is evaluated');
      } finally {
        L.dropLock('uiux1c');
      }
      w.off.add('grades');
      const off = await bell('student');
      w.off.delete('grades');
      assert.deepEqual(off, []);
    });

    await check('uiux1 c: an approved sheet that waits for the release day tells the office and its teacher which day that is', async () => {
      await db.saveCalendarEvent({ id: 'ev_c_wait', termId: '2567-2', kind: 'grade_release', startsOn: '2999-04-02', endsOn: '2999-04-30', unitId: null, name: { en: 'R', th: 'R' } });
      const s = await w.section('GR107', { termId: '2567-2' });
      await fill(s, { student: 'B', student2: 'C' });
      const office = async () => (await g.tracker(await user('registrar'), query('termId=2567-2&limit=200'))).items.find((x) => x.sectionId === s.id);
      const teacher = async () => (await g.mySections(await user('teacher'), query('termId=2567-2'))).items.find((x) => x.sectionId === s.id);
      const caseId = await submit(s);
      assert.deepEqual([(await office()).releaseOn || null, (await teacher()).releaseOn || null], [null, null], 'no day before the approval');
      await decide('head', caseId);
      await decide('registrar', caseId);
      await db.deleteCalendarEvent('ev_c_wait');
      assert.deepEqual([(await office()).status, (await office()).releaseOn, (await teacher()).releaseOn], ['approved', '2999-04-02', '2999-04-02']);
      await assert.rejects(async () => g.tracker(await user('student'), query('termId=2567-2')), (e) => e.status === 403);
    });

    await check('uiux1 c: a score in the change history comes with the name of its component', async () => {
      const s = await w.section('GR108');
      const t = await user('teacher');
      const { sheet } = await g.update(t, s.id, { version: 0, components: [{ id: 'mid', name: { en: 'Midterm', th: 'สอบกลางภาค' }, weight: 40, max: 40 }, { id: 'fin', name: { en: 'Final', th: 'สอบปลายภาค' }, weight: 60, max: 60 }] });
      await g.saveEntries(t, s.id, { sheetVersion: sheet.version, items: [{ userId: ids.student, version: 0, scores: { fin: 51 } }] });
      const { items } = await g.auditList(t, query(`sectionId=${encodeURIComponent(s.id)}`));
      const row = items.find((x) => x.what === 'score');
      assert.deepEqual([row.to, row.part], ['fin:51', { en: 'Final', th: 'สอบปลายภาค' }]);
      assert.ok(items.filter((x) => x.what !== 'score').every((x) => x.part === null));
    });

    await check('uiux1 c: the grade report names its term, and when that term has nothing it names the terms that have published grades in the units of the viewer', async () => {
      const ask = async (who, q) => g.distribution(await user(who), query(q));
      const empty = await ask('registrar', 'termId=2567-3');
      assert.deepEqual([empty.termId, empty.termName, empty.sections, empty.otherTerms], ['2567-3', { en: 'Summer 2567', th: 'ภาคฤดูร้อน 2567' }, [], [{ id: '2567-2', name: { en: 'Semester 2/2567', th: 'ภาค 2/2567' } }, { id: '2567-1', name: { en: 'Semester 1/2567', th: 'ภาค 1/2567' } }]]);
      assert.deepEqual((await ask('registrar', 'termId=2567-3&courseCode=GR101')).otherTerms.map((x) => x.id), ['2567-1'], 'for the chosen course');
      assert.deepEqual((await ask('registrarOut', 'termId=2567-3')).otherTerms, [], 'not what is published in other units');
      const full = await ask('registrar', 'termId=2567-1');
      assert.deepEqual([full.sections.length > 0, full.otherTerms], [true, []]);
    });

    await check('uiux1 c: the transcript and the registration document write credits once: 3(2-2-5)', async () => {
      const transcript = require('../../server/lib/grades/transcript');
      const row = (credits, creditPattern) => ({ courseCode: 'C1', courseName: { en: 'c', th: 'ค' }, credits, creditPattern, letter: 'A', repeat: 'counted' });
      const table = transcript.tableRows({ decimals: 2, terms: [{ termId: 't', name: { en: 't', th: 't' }, rows: [row(3, '3(2-2-5)'), row(3, '3-0-6'), row(1.5, '')], term: {}, cumulative: {}, state: 'calculated' }] }, 'th');
      const seen = table.flat().filter((x) => ['3(2-2-5)', '3 (3-0-6)', '1.5', '3 (3(2-2-5))'].includes(x));
      assert.deepEqual(seen, ['3(2-2-5)', '3 (3-0-6)', '1.5']);
      require('../../server/lib/registration/docgen');
      const source = require('../../server/lib/docgen').SOURCES.get('registration.table');
      const student = await user('student');
      const { rows } = await source.resolve(student, { access: w.access, viewer: student, db, features: w.features, lang: 'th', fields: { termId: '2567-1' } });
      assert.ok(rows.length && rows.every((r) => /^[\d.]+\(3-0-6\)$/.test(r[3])), JSON.stringify(rows));
    });

    await check('uiux1 c: "who opened my results" gives the name of the role in both languages and leaves out the student themself', async () => {
      const viewed = async (viewer, what) => db.addGradeView({ studentId: ids.student3, viewerId: ids[viewer], what });
      await viewed('registrar', 'grades');
      await viewed('student3', 'transcript');
      const { items } = await g.myViews(await user('student3'));
      const role = w.access.role('registrar').name;
      assert.ok(role.th && role.en);
      assert.deepEqual(items.map((x) => [x.viewer.name, x.viewer.role, x.what]), [['Grade Registrar', role, 'grades']]);
    });

    await check('uiux1 c: a co-teacher of a section of another unit is told so with the name of that unit, and still may not open the sheet; someone who may grade it, a paused person and a stranger are not', async () => {
      const s = await w.section('GR105', { termId: '2567-2', teachers: ['teacher', 'teacherFar'] });
      const told = async (who) => (await g.mySections(await user(who), query('termId=2567-2'))).outside;
      assert.deepEqual((await told('teacherFar')).map((x) => [x.sectionId, x.courseCode, x.section, x.unit]), [[s.id, 'GR105', '01', { en: 'gr-dept', th: 'gr-dept' }]]);
      assert.deepEqual((await g.mySections(await user('teacherFar'), query('termId=2567-2'))).items, []);
      await assert.rejects(async () => g.view(await user('teacherFar'), s.id), (e) => e.status === 404);
      assert.deepEqual([await told('teacher'), await told('teacher2')], [[], []]);
      const { dutiesOutside } = require('../../server/lib/academics/outside');
      const far = await user('teacherFar');
      const access = { can: (u, right, place) => place === undefined || place.unitId !== s.unitId };
      assert.deepEqual(dutiesOutside({ access }, far, s), ['grades', 'attendance', 'assignments']);
      assert.deepEqual(dutiesOutside({ access, features: { on: (k) => k !== 'attendance' } }, far, s), ['grades', 'assignments'], 'a system that is off is not named');
      assert.deepEqual(dutiesOutside({ access: { ...access, isHeld: () => true } }, far, s), []);
    });
  } finally {
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }

  await check('uiux1 c: on a demo site the score components of a grade sheet keep their usual names, and names of one\'s own become different numbered samples, never what was typed', async () => {
    const { sampleBody } = require('../../server/lib/demo-text');
    const at = '/api/grades/sheets/2569-2%7CCS1101%7C01';
    const names = (list) => sampleBody(at, { version: 1, components: list.map((name, i) => ({ id: `c${i + 1}`, name, weight: 20, max: 10 })) });
    const own = names([{ en: 'My secret one', th: 'ความลับหนึ่ง' }, { en: 'My secret two', th: '' }, { en: 'Midterm', th: 'สอบกลางภาค' }]);
    assert.deepEqual(own.body.components.map((c) => [c.id, c.name.en, c.name.th, c.weight]), [['c1', 'Sample 1', 'ตัวอย่าง 1', 20], ['c2', 'Sample 2', '', 20], ['c3', 'Midterm', 'สอบกลางภาค', 20]]);
    assert.equal(own.changed, true);
    assert.ok(!/secret|ความลับ/.test(JSON.stringify(own.body)));
    assert.equal(names([{ en: 'Final', th: 'สอบปลายภาค' }]).changed, false, 'nothing to tell the visitor');
    const odd = sampleBody(at, { components: [{ id: 'c1', name: { en: 'x', other: 'my own words' }, note: 'my own words' }, 'my own words'] });
    assert.ok(!JSON.stringify(odd.body).includes('my own words'));
    assert.deepEqual(sampleBody('/api/other', { components: [{ name: { en: 'Midterm' } }] }).body.components[0].name, { en: 'Sample' }, 'only on a grade sheet');
  });

  await check('uiux1 c: every teacher of a sample class may teach in the unit of that class, and running the sample script again adds nothing', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-c-demo-'));
    try {
      const dbFile = path.join(tmp, 'db.json');
      const env = { ...process.env, SCX_NO_DOTENV: '1', SCX_JOBS: '0', SCX_SITE_MODE_LOCK: 'demo', SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: dbFile, SCX_SEED_FILE: path.join(root, 'scripts', 'fixtures', 'seed.json') };
      const script = (name, ...args) => {
        const r = spawnSync(process.execPath, [path.join(root, 'scripts', name), ...args], { cwd: root, env, encoding: 'utf8', timeout: 120000 });
        assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
        return r.stdout;
      };
      script('demo-people.js');
      script('demo-academics.js', '--teacher', 'teacher-001', '--student', '64000001');
      const { createTree } = require('../../server/lib/org');
      const read = () => JSON.parse(fs.readFileSync(dbFile, 'utf8'));
      const data = read();
      const tree = createTree(data.orgUnits);
      const people = new Map(data.users.map((u) => [u.id, u]));
      const shut = data.academics.sections.flatMap((s) => (s.teacherIds || []).filter((id) => !(people.get(id).roles || []).some((a) => a.roleId === 'teacher' && tree.covers(a.scopeUnitId, s.unitId || tree.rootId))).map((id) => `${people.get(id).studentId} ${s.courseCode}`));
      assert.deepEqual(shut, []);
      const co = data.academics.sections.find((s) => s.courseCode === 'CS1102').teacherIds.map((id) => people.get(id).studentId);
      assert.deepEqual(co, ['teacher-007', 'teacher-011'], 'the class keeps both teachers');
      script('demo-academics.js', '--teacher', 'teacher-001', '--student', '64000001');
      assert.deepEqual(read().users.map((u) => u.roles), data.users.map((u) => u.roles));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-c-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(__dirname, 'uiux1-a1-dom.mjs'), path.join(dir, 'dom.mjs'));
  fs.cpSync(path.join(root, 'views'), path.join(dir, 'views'), { recursive: true });
  for (const lang of ['th', 'en']) fs.copyFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), path.join(dir, `${lang}.json`));
  return dir;
}

const PAGE = `import './dom.mjs';
import { readFileSync } from 'node:fs';
const js = (p) => import(new URL('./js/' + p, import.meta.url).href);
replies.push({ url: /^\\/i18n\\//, data: () => JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8')) });
document.documentElement.dataset.langs = 'th en';
await (await js('core/i18n.js')).initI18n('th', ['th', 'en']);
const features = Object.fromEntries(['workflow', 'grades', 'academics'].map((k) => [k, true]));
replies.push({ url: '/api/branding', data: { appName: 'Scholaryx', wordmark: { lead: 'Sch', tail: 'olaryx' }, logo: '/assets/logo.svg', locale: 'th', institution: { nameLocal: 'ม', name: 'U' }, auth: {}, features, languages: { default: 'th', enabled: ['th', 'en'] }, timezone: 'Asia/Bangkok' } });
let ready = 0;
document.addEventListener('scx:ready', () => { ready += 1; });
const shown = (el) => Boolean(el) && el.isConnected && !el.closest('[hidden]');
const sent = (method, url) => calls.filter((c) => c.method === method && (url instanceof RegExp ? url.test(c.url) : c.url === url));
const openPage = async (view, url, me = {}) => {
  visit(url);
  putView(readFileSync(new URL('./views/' + view + '.html', import.meta.url), 'utf8'));
  replies.push({ url: '/api/me', data: { user: { id: 'u1', name: 'สมชาย ใจดี', role: 'teacher' }, permissions: ['grades.enter'], home: '/home', idleMinutes: 0, ...me } });
  await js('pages/' + view + '.js');
  await until(() => ready);
  await tick(30);
};
const all = (s, where = document) => where.querySelectorAll(s);
const named = (text, where = document) => all('button', where).filter((b) => shown(b) && b.textContent.trim() === text);
const dialogs = () => all('dialog').filter((d) => d.open);
const top = () => dialogs().pop();
const click = async (text, where = document) => { const b = named(text, where)[0]; if (!b) throw new Error('no button ' + text + ' in ' + where.textContent.slice(0, 400)); b.focus(); press(b); await tick(30); };
const answer = async (text) => { const box = top(); const b = box && named(text, box)[0]; if (!b) throw new Error('no answer ' + text + ' in ' + (box ? box.textContent : 'no box')); press(b); box.close(); await tick(40); };
const toasts = () => all('.toast__text').map((x) => x.textContent);
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${PAGE}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${(r.stderr || r.stdout).slice(0, 900)}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const APPEAL = `
let appeal = { id: 'gc_1', kind: 'appeal', sectionId: 'old1', courseCode: 'EE201', section: '01', termId: '2569-1', status: 'pending', caseId: 'wf_1', createdAt: '2026-12-20T03:00:00.000Z', items: [{ gradeId: 'g2', userId: 's2', name: 'นภา สองศรี' }], follow: null };
const person = (n, letter) => ({ userId: 's' + n, studentId: '6900' + n, name: ['', 'กานดา หนึ่ง', 'นภา สองศรี'][n], enrollment: 'enrolled', scores: {}, letter, currentLetter: letter, version: 1 });
replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '2569-2' } },
  { url: /^\\/api\\/grades\\/sections\\?status=published/, data: { items: [{ sectionId: 'old1', section: '01', students: 2, status: 'published', courseCode: 'EE201', termId: '2569-1' }] } },
  { url: /^\\/api\\/grades\\/sections/, data: { items: [] } },
  { url: /^\\/api\\/grades\\/changes\\?kind=appeal/, data: () => ({ items: [appeal], total: 1 }) },
  { url: /^\\/api\\/grades\\/changes\\?/, data: { items: [], total: 0 } },
  { url: '/api/grades/changes/gc_1', data: () => ({ change: appeal }) },
  { url: '/api/grades/sheets/old1', data: { sheet: { sectionId: 'old1', termId: '2569-1', status: 'published', mode: 'letter', components: [], cutoffs: {} }, entries: [person(1, 'C'), person(2, 'B')], changeLetters: ['A', 'B', 'C'], scale: [], section: { courseCode: 'EE201', section: '01' } } },
  { url: /\\/workflow\\/cases\\/wf_1(\\?lang=th)?$/, data: { case: { id: 'wf_1', type: 'grades.appeal', typeName: { en: 'Appeal', th: 'คำร้อง' }, title: { en: 'Appeal', th: 'คำร้องทบทวนเกรด EE201' }, status: 'pending', version: 'v', createdAt: '2026-12-20T03:00:00.000Z', steps: [], history: [], can: { decide: true, actions: ['approve', 'reject'] } } } },
  { method: 'POST', url: '/api/workflow/cases/wf_1/decide', data: (c) => { appeal = { ...appeal, status: c.body.action === 'approve' ? 'applied' : 'rejected', follow: c.body.action === 'approve' ? 'none' : null }; return { case: { status: globalThis.moreSteps ? 'pending' : c.body.action === 'approve' ? 'approved' : 'rejected' } }; } },
  { method: 'POST', url: '/api/grades/changes', data: () => { appeal = { ...appeal, follow: 'pending' }; return { change: { id: 'gc_2', caseId: 'wf_2' } }; } });
const people = () => all('tbody th', top()).map((x) => x.textContent);
`;

const SHEET = `
const saved = new Map([['s1', { letter: null, version: 0 }], ['s2', { letter: null, version: 0 }]]);
let sheetVersion = 1;
let net = 'ok';
let puts = 0;
const entry = (id) => ({ userId: id, studentId: '6900' + id, name: 'คน ' + id, enrollment: 'enrolled', scores: {}, reason: '', ...saved.get(id) });
const keep = (c) => c.body.items.map((i) => {
  const cur = saved.get(i.userId);
  if (cur.version !== i.version) return { userId: i.userId, ok: false, error: 'entry_changed', current: entry(i.userId) };
  saved.set(i.userId, { letter: i.letter, version: cur.version + 1 });
  return { userId: i.userId, ok: true, version: cur.version + 1 };
});
replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '2569-2' } }, { url: '/api/grades/sections', data: { items: [{ sectionId: 's', section: '01', students: 2, status: 'open', courseCode: 'CS1' }] } },
  { url: '/api/grades/sheets/s', data: () => ({ sheet: { sectionId: 's', termId: '2569-2', status: 'open', mode: 'letter', components: [], cutoffs: {}, version: sheetVersion }, entries: ['s1', 's2'].map(entry), scale: ['A', 'B', 'C'].map((letter, i) => ({ letter, points: 4 - i, gpa: true })), section: { courseCode: 'CS1', section: '01' } }) },
  { method: 'PUT', url: '/api/grades/sheets/s/entries', get offline() { return net === 'off'; }, get status() { puts += 1; return net === 'moved' ? 409 : net === 'refused' ? 403 : 200; }, data: (c) => (net === 'moved' ? { error: 'sheet_changed' } : net === 'refused' ? { error: 'forbidden' } : { sheetVersion, results: keep(c) }) });
const letterOf = (i) => all('.gs-input--letter')[i];
const says = () => document.querySelector('#ge-savestate').textContent;
const wait = async (done, ms = 9000) => { for (let i = 0; i < ms / 20 && !done(); i += 1) await new Promise((r) => setTimeout(r, 20)); };
const go = async (hash) => { location.hash = hash; dispatchEvent(new Event('hashchange')); await tick(60); };
const putCalls = () => sent('PUT', '/api/grades/sheets/s/entries').length;
await openPage('grade-entry', '/grade-entry#sheet=s');
await until(() => letterOf(0));
`;

async function pageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 c: the results page says that an accepted appeal is filed, done or refused, instead of "on its way" for ever', async () => {
      const out = run(dir, `
        const { renderTerms } = await js('pages/grades-terms.js');
        const row = (courseCode, appeal) => ({ gradeId: courseCode, courseCode, courseName: { th: courseCode }, credits: 3, creditPattern: '3(3-0-6)', letter: 'A', appeal });
        const box = document.createElement('div');
        document.body.append(box);
        const follow = ['none', 'pending', 'changed', 'closed'];
        renderTerms(box, { terms: [{ termId: 't', name: { th: 'ภาค' }, rows: [...follow.map((x, i) => row('C' + i, { id: 'a' + i, status: 'applied', follow: x })), row('C9', { id: 'a9', status: 'rejected', note: 'n' })], term: {}, cumulative: {} }] });
        return all('.gp-appeal .gp-tag', box).map((x) => x.textContent);`);
      assert.deepEqual(out, ['อาจารย์รับเรื่องแล้ว รอยื่นแก้เกรด','ยื่นแก้เกรดแล้ว รออนุมัติ', 'แก้เกรดแล้ว', 'การแก้เกรดไม่ผ่าน เกรดคงเดิม', 'ตรวจสอบแล้ว เกรดคงเดิม']);
    });

    await check('uiux1 c: "approved" is followed by the day the results come out, in the office list and in the list of the teacher', async () => {
      const out = run(dir, `
        const item = { sectionId: 's', courseCode: 'CS1', section: '01', termId: '2569-2', teachers: [], students: 2, status: 'approved', releaseOn: '2027-04-02' };
        replies.push({ url: /^\\/api\\/grades\\/tracker/, data: { items: [item, { ...item, sectionId: 'p', status: 'published', releaseOn: null }], total: 2, counts: {} } });
        const box = document.createElement('div');
        document.body.append(box);
        await (await js('pages/grade-office-tracker.js')).setUpTracker(box, { scope: { terms: [], units: [] }, canRemind: false }).load();
        const office = all('tbody tr', box).map((x) => all('.case-badge', x).map((b) => b.textContent));
        replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '2569-2' } }, { url: /^\\/api\\/grades\\/sections/, data: { items: [item] } });
        await openPage('grade-entry', '/grade-entry');
        await until(() => all('#ge-list .case-badge').length);
        return [office, all('#ge-list .case-badge').map((x) => x.textContent)];`);
      assert.deepEqual(out, [[['ประกาศ 2 เม.ย. 2570'], []], ['ประกาศ 2 เม.ย. 2570']]);
    });

    await check('uiux1 c: the change history of a sheet, for its teacher and for the office, is in words: no codes, braces or component ids', async () => {
      const out = run(dir, `
        const at = '2026-12-20T03:00:00.000Z';
        const parts = JSON.stringify([{ id: 'c1', name: { en: 'Midterm', th: 'สอบกลางภาค' }, weight: 40, max: 50 }, { id: 'c2', name: { en: 'Final', th: 'สอบปลายภาค' }, weight: 60, max: 100 }]);
        const by = { name: 'อ.นิภา' };
        const rows = [
          { at, by, what: 'component', from: '[]', to: parts }, { at, by, what: 'component', from: parts, to: parts.slice(0, 40) },
          { at, by, what: 'sheet', from: 'cutoffs:{}', to: 'cutoffs:{"B":70,"A":80}' }, { at, by, what: 'sheet', from: 'showScores:false', to: 'showScores:true' }, { at, by, what: 'sheet', from: 'mode:"letter"', to: 'mode:"su"' },
          { at, by, what: 'sheet', from: 'open', to: 'submitted' }, { at, by: { name: 'system' }, what: 'sheet', from: 'approved', to: 'published' },
          { at, by, what: 'score', from: null, to: 'c2:71', part: { en: 'Final', th: 'สอบปลายภาค' }, student: { name: 'นภา', studentId: '69001' } }, { at, by, what: 'score', from: 'c9:5', to: null, part: null },
          { at, by: { name: 'system' }, what: 'grade', from: 'I', to: 'F', reason: 'incomplete_deadline' }];
        replies.push({ url: /^\\/api\\/grades\\/audit/, data: { items: rows, total: rows.length } });
        const box = document.createElement('div');
        document.body.append(box);
        await (await js('pages/grade-office-changes.js')).setUpAudit(box, { allUnits: true }).load();
        const office = all('tbody tr', box).map((x) => x.children.filter((c, i) => [1, 4, 5, 6, 7].includes(i)).map((c) => c.textContent));
        replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '2569-2' } }, { url: /^\\/api\\/grades\\/sections/, data: { items: [] } },
          { url: '/api/grades/sheets/s', data: { sheet: { sectionId: 's', termId: '2569-2', status: 'open', mode: 'letter', components: [], cutoffs: {}, version: 1 }, entries: [], scale: [], section: { courseCode: 'CS1', section: '01' } } });
        await openPage('grade-entry', '/grade-entry#sheet=s');
        const history = all('.ge-details').pop();
        history.open = true;
        history.dispatchEvent(new Event('toggle'));
        await until(() => all('.gs-history li', history).length);
        return [office, all('.gs-history li', history).map((x) => x.children.slice(1).map((c) => c.textContent).join(' | '))];`);
      const [office, teacher] = out;
      const parts = 'สอบกลางภาค 40% ของเกรด เต็ม 50 · สอบปลายภาค 60% ของเกรด เต็ม 100';
      assert.deepEqual(office, [
        ['อ.นิภา', 'องค์ประกอบคะแนน', 'ไม่มีองค์ประกอบคะแนน', parts, ''],
        ['อ.นิภา', 'องค์ประกอบคะแนน', parts, 'มีการแก้ไข', ''],
        ['อ.นิภา', 'เกณฑ์คะแนน', 'ตามเกณฑ์กลาง', 'A 80 · B 70', ''],
        ['อ.นิภา', 'นักศึกษาเห็นคะแนนของตน', 'ปิด', 'เปิด', ''],
        ['อ.นิภา', 'ชนิดของเกรด', 'เกรดตัวอักษร', 'ผ่าน / ไม่ผ่าน (S/U)', ''],
        ['อ.นิภา', 'ใบส่งเกรด', 'เปิดให้กรอก', 'รออนุมัติ', ''],
        ['ระบบ', 'ใบส่งเกรด', 'อนุมัติแล้ว', 'ประกาศแล้ว', ''],
        ['อ.นิภา', 'คะแนน: สอบปลายภาค', '–', '71', ''],
        ['อ.นิภา', 'คะแนน', '5', '–', ''],
        ['ระบบ', 'เกรดที่ประกาศ', 'I', 'F', 'ผลไม่สมบูรณ์ครบกำหนด'],
      ]);
      assert.equal(teacher.length, 10);
      assert.equal(teacher[7], 'อ.นิภา · นภา (69001) · คะแนน: สอบปลายภาค · – → 71');
      assert.equal(teacher[9], 'ระบบ · เกรดที่ประกาศ · I → F | ผลไม่สมบูรณ์ครบกำหนด');
      assert.doesNotMatch(teacher.join('\\n'), /[{}[\\]"]|c\\d|:\\d|open|submitted|system|false/);
    });

    await check('uiux1 c: an empty grade report says which term it is about and leads to a term that has grades with one press', async () => {
      const out = run(dir, `
        const term = (id) => ({ id, name: { th: 'ภาค ' + id } });
        replies.push({ url: /^\\/api\\/grades\\/reports\\/distribution/, data: (c) => {
          const full = c.url.includes('termId=2569-1');
          return { termId: full ? '2569-1' : '2569-2', termName: term(full ? '2569-1' : '2569-2').name, sections: full ? [{ sectionId: 's', courseCode: 'CS1', section: '01', counts: { A: 7 }, total: 7, mean: 4 }] : [], overall: { counts: full ? { A: 7 } : {}, total: full ? 7 : 0, mean: null }, otherTerms: full ? [] : [term('2569-1')] };
        } });
        const box = document.createElement('div');
        document.body.append(box);
        await (await js('pages/grade-office-reports.js')).setUpReports(box, { scope: { terms: [], units: [] } }).load();
        const first = all('.empty', box).map((x) => x.textContent);
        await click('ภาค 2569-1 (2569-1)', box);
        await until(() => all('.go-report__item', box).length);
        return [first, all('.go-report__item', box).length, box.textContent.includes('กำลังแสดง ภาค 2569-1 (2569-1)'), all('input', box)[0].value];`);
      assert.deepEqual(out, [['ยังไม่มีเกรดที่ประกาศแล้วใน ภาค 2569-2 (2569-2)'], 1, true, '2569-1']);
    });

    await check('uiux1 c: the results, the registration results and the class box write credits once: 3(2-2-5)', async () => {
      const pages = run(dir, `
        const box = document.createElement('div');
        document.body.append(box);
        const row = (credits, creditPattern) => ({ gradeId: 'g', courseCode: 'C', courseName: { th: 'ค' }, credits, creditPattern, letter: 'A' });
        (await js('pages/grades-terms.js')).renderTerms(box, { terms: [{ termId: 't', name: { th: 'ภาค' }, rows: [row(3, '3(2-2-5)'), row(3, '3-0-6'), row(1.5, '')], term: {}, cumulative: {} }] });
        const grades = all('.gp-credits', box).map((x) => x.textContent);
        const enrolled = [['3(2-2-5)', 3], ['3-0-6', 3], ['', 2], ['', 0]].map(([creditPattern, credits]) => ({ status: 'enrolled', courseCode: 'C', courseName: {}, studyType: 'GD', section: '1', credits, creditPattern }));
        await (await js('pages/registration-results.js')).setUpResults({ state: { termId: 't', data: { enrolled, totalCredits: 8 } } })(box);
        const column = all('thead th', box).findIndex((x) => x.textContent.startsWith('หน่วยกิต'));
        return [grades, all('tbody tr', box).map((x) => x.children[column].textContent)];`);
      assert.deepEqual(pages, [['3(2-2-5)', '3 (3-0-6)', '1.5'], ['3(2-2-5)', '3 (3-0-6)', '2', '-']]);
      const box = run(dir, `
        const section = { code: 'CS1', name: { th: 'วิชา' }, section: '01', credits: 3, creditPattern: '3(2-2-5)', teachers: [], status: 'enrolled', schedule: [{ day: 1, start: '09:00', end: '12:00', room: 'R1', kind: 'C' }] };
        replies.push({ url: /^\\/api\\/me\\/class-timetable/, data: { termId: 't', terms: [{ id: 't', year: 2569, name: { th: 'ภาค' }, hasData: true }], sections: [section] } });
        await openPage('class-timetable', '/class-timetable', { user: { id: 'u1', name: 'น', role: 'student' }, permissions: [] });
        await until(() => all('#ct-board button').length);
        press(all('#ct-board button')[0]);
        await until(() => dialogs().length);
        return all('.ct-fact dd', top()).map((x) => x.textContent).slice(0, 2);`);
      assert.deepEqual(box, ['01', '3(2-2-5)']);
    });

    await check('uiux1 c: a term with a grade in brackets says what the brackets mean, and a course that cannot be reviewed has no empty "review" label on a phone', async () => {
      const out = run(dir, `
        const row = (letter, extra) => ({ gradeId: letter, courseCode: letter, courseName: { th: 'ค' }, credits: 3, creditPattern: '', letter, ...extra });
        const term = (id, rows) => ({ termId: id, name: { th: id }, rows, term: {}, cumulative: {} });
        const box = document.createElement('div');
        document.body.append(box);
        const until = new Date(Date.now() + 864e5).toISOString();
        (await js('pages/grades-terms.js')).renderTerms(box, { terms: [
          term('t1', [row('D', { repeat: 'superseded' }), row('A', { appeal: { canAppeal: true, until } })]), term('t2', [row('B')]), term('t3', [row('C', { repeat: 'superseded', locked: true })])] });
        const cards = all('.gp-term', box);
        const note = (card) => card.children.filter((x) => x.localName === 'p').map((x) => x.textContent);
        return [cards.map(note), all('.gp-appeal', cards[0]).map((x) => [x.getAttribute('data-label'), x.children.length])];`);
      assert.deepEqual(out, [[['( ) = ถูกแทนด้วยการเรียนครั้งหลัง ไม่นับ'], [], []], [[null, 0], ['ขอตรวจสอบเกรด', 2]]]);
    });

    await check('uiux1 c: the grade page and "my classes" show a class of another unit with what cannot be done and whom to ask, not "no classes"', async () => {
      const unit = { th: 'สาขาวิทยาการคอมพิวเตอร์', en: 'Computer Science' };
      const grade = run(dir, `
        replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '2569-2' } }, { url: /^\\/api\\/grades\\/sections/, data: { items: [], outside: [{ sectionId: 's', courseCode: 'CS1102', courseName: { th: 'คณิตศาสตร์ดิสครีต' }, section: '01', unit: ${JSON.stringify(unit)} }] } });
        await openPage('grade-entry', '/grade-entry');
        await until(() => all('#ge-list li').length === 1 && !all('#ge-list .skeleton').length);
        const list = document.querySelector('#ge-list');
        return [all('li', list).length, all('.job__title', list).map((x) => x.textContent), list.textContent.includes('เป็นของสาขาวิทยาการคอมพิวเตอร์'), list.textContent.includes('ผู้ดูแลระบบ'), all('a', list).length, all('.empty', list).length];`);
      assert.deepEqual(grade, [1, ['CS1102 คณิตศาสตร์ดิสครีต'], true, true, 0, 0]);
      const mine = run(dir, `
        const teaching = ['a', 'b'].map((id) => ({ id, termId: '2569-2', courseCode: 'CS1', section: '01', schedule: [], teachers: [], seats: 40, enrolled: 1, unitId: 'x', course: { code: 'CS1', name: { th: 'วิชา ' + id }, credits: 3, creditPattern: '3(3-0-6)' } }));
        replies.push({ url: '/api/academics/mine', data: { terms: [{ id: '2569-2', name: { th: 'ภาค 2' } }], termId: '2569-2', teaching, enrolled: [], outside: [{ sectionId: 'b', unit: ${JSON.stringify(unit)}, duties: ['grades', 'attendance'] }] } });
        const box = document.createElement('div');
        document.body.append(box);
        (await js('pages/academics-mine.js')).setUpMine(box);
        await until(() => all('.ac-row', box).length === 2);
        return all('.ac-row', box).map((x) => x.textContent.includes('ยังทำสิ่งนี้ไม่ได้: บันทึกเกรด · เช็กชื่อ กรุณาติดต่อสาขาวิทยาการคอมพิวเตอร์'));`);
      assert.deepEqual(mine, [false, true]);
    });

    await check('uiux1 c: grades typed while the network is down are saved by themselves when it is back, and until then the page says they are not saved', async () => {
      const out = run(dir, `${SHEET}
        net = 'off';
        letterOf(0).typeIn('A');
        await wait(() => putCalls() === 1);
        await tick(40);
        const down = says();
        net = 'ok';
        dispatchEvent(new Event('online'));
        await wait(() => saved.get('s1').letter);
        await tick(40);
        return [down, saved.get('s1').letter, says()];`);
      assert.deepEqual(out, ['เชื่อมต่อระบบไม่ได้ ยังไม่ได้บันทึก 1 แถว ระบบจะลองบันทึกใหม่เอง', 'A', 'บันทึกการเปลี่ยนแปลงทั้งหมดแล้ว']);
      const alone = run(dir, `${SHEET}
        net = 'off';
        letterOf(1).typeIn('B');
        await wait(() => putCalls() === 1);
        net = 'ok';
        await wait(() => saved.get('s2').letter);
        return [saved.get('s2').letter, toasts().length];`);
      assert.deepEqual(alone, ['B', 1], 'also without the browser saying it is online, and the error is told once');
    });

    await check('uiux1 c: "save now" and "submit" do not say or act as if saved while a save fails; a refusal is not tried again and says so', async () => {
      const out = run(dir, `${SHEET}
        net = 'refused';
        letterOf(0).typeIn('A');
        letterOf(1).typeIn('B');
        await click('บันทึกทันที');
        await wait(() => putCalls() >= 1);
        await tick(60);
        const after = says();
        const told = toasts().includes('บันทึกการเปลี่ยนแปลงทั้งหมดแล้ว');
        const before = sent('GET', '/api/grades/sheets/s').length;
        await click('ส่งขออนุมัติเกรด');
        await tick(60);
        const tries = putCalls();
        await tick(3500);
        return [after, told, sent('GET', '/api/grades/sheets/s').length - before, dialogs().length, putCalls() - tries];`);
      assert.deepEqual(out, ['ยังไม่ได้บันทึก 2 แถว กรุณากด "บันทึกทันที"', false, 0, 0, 0]);
    });

    await check('uiux1 c: pressing "save now" with a score over the full mark goes to that very cell, and the column that says what is wrong is kept in sight', async () => {
      const out = run(dir, `
        El.prototype.select = function select() {};
        const parts = [1, 2, 3].map((n) => ({ id: 'c' + n, name: { th: 'ส่วน ' + n }, weight: n === 3 ? 40 : 30, max: 10 }));
        replies.push({ url: '/api/academics/mine', data: { terms: [], termId: '2569-2' } }, { url: /^\\/api\\/grades\\/sections/, data: { items: [] } },
          { url: '/api/grades/sheets/s', data: { sheet: { sectionId: 's', termId: '2569-2', status: 'open', mode: 'letter', components: parts, cutoffs: {}, version: 1 }, scale: [{ letter: 'A', gpa: true, min: 0, points: 4 }], section: { courseCode: 'CS1', section: '01' },
            entries: ['ก', 'ข', 'ค'].map((name, i) => ({ userId: 'u' + i, studentId: String(i), name, enrollment: 'enrolled', scores: {}, letter: null, version: 0 })) } });
        await openPage('grade-entry', '/grade-entry#sheet=s');
        await until(() => all('.gs-input--num').length === 9);
        const cell = all('.gs-input--num')[7];
        cell.typeIn('99');
        document.activeElement = document.body;
        press(named('บันทึกทันที')[0]);
        await tick(60);
        return [document.activeElement === cell, cell.getAttribute('aria-invalid'), sent('PUT', /entries$/).length, all('.gs-cell-state').length, (all('.gs-cell-state')[3] || {}).textContent || ''];`);
      assert.deepEqual(out, [true, 'true', 0, 4, 'ใส่ 0 ถึงคะแนนเต็ม (ทศนิยม 2 ตำแหน่ง)']);
      const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages', 'grade-entry.css'), 'utf8');
      assert.match(css, /\.gs-cell-state \{[^}]*position: sticky;[^}]*inset-inline-end: 0/);
    });

    await check('uiux1 c: a sheet changed in another tab is never written over: saving stops, the page says the rows are not saved, and nothing is sent again', async () => {
      const out = run(dir, `${SHEET}
        net = 'moved';
        letterOf(0).typeIn('A');
        await wait(() => putCalls() === 1);
        await tick(40);
        letterOf(1).typeIn('B');
        dispatchEvent(new Event('online'));
        await tick(3500);
        return [says(), putCalls(), saved.get('s1').letter, saved.get('s2').letter];`);
      assert.deepEqual(out, ['ยังไม่ได้บันทึก 2 แถว ใบส่งเกรดนี้ถูกเปลี่ยนจากที่อื่น กรุณาโหลดใหม่แล้วกรอกแถวเหล่านี้อีกครั้ง', 1, null, null]);
    });

    await check('uiux1 c: when the answer of a save is lost the next try sees its own value and keeps what was typed after it, but the value of someone else is shown', async () => {
      const out = run(dir, `
        const { createGrid } = await js('pages/grade-entry-grid.js');
        const grid = createGrid({ sheet: { mode: 'letter', status: 'open', components: [], cutoffs: {} }, entries: ['s1', 's2'].map((id) => ({ userId: id, name: id, enrollment: 'enrolled', scores: {}, letter: null, version: 0 })), scale: ['A', 'B', 'C'].map((letter) => ({ letter, gpa: true })) });
        document.body.append(grid.el);
        const cells = all('.gs-input--letter');
        cells[0].typeIn('A');
        cells[1].typeIn('A');
        const first = grid.collect();
        cells[0].typeIn('B');
        const conflicts = grid.applyResults([{ userId: 's1', ok: false, error: 'entry_changed', current: { letter: 'A', scores: {}, reason: '', version: 1 } }, { userId: 's2', ok: false, error: 'entry_changed', current: { letter: 'C', scores: {}, reason: '', version: 4 } }], first.sent, first.items);
        return [conflicts, grid.rows.map((r) => [r.letter, r.version, r.dirty])];`);
      assert.deepEqual(out, [1, [['B', 1, true], ['C', 4, false]]]);
    });

    await check('uiux1 c: leaving a sheet with grades that could not be saved asks first, and staying keeps them on the page', async () => {
      const out = run(dir, `${SHEET}
        net = 'off';
        letterOf(0).typeIn('A');
        await go('#changes');
        await until(() => dialogs().length);
        const asked = dialogs().length;
        if (asked) await answer('อยู่ต่อ');
        const stayed = [location.hash, shown(letterOf(0)) && letterOf(0).value];
        net = 'ok';
        await go('#changes');
        await until(() => saved.get('s1').letter);
        return [asked, ...stayed, saved.get('s1').letter, dialogs().length, shown(document.querySelector('#ge-view-changes'))];`);
      assert.deepEqual(out, [1, '#sheet=s', 'A', 'A', 0, true]);
    });

    await check('uiux1 c: accepting an appeal opens the grade change of that one student at once, and the change that is sent is for them', async () => {
      const out = run(dir, `${APPEAL}
        await openPage('grade-entry', '/grade-entry?appeal=gc_1#changes');
        await until(() => dialogs().length);
        await click('อนุมัติ', top());
        await answer('อนุมัติ');
        await until(() => dialogs().some((d) => d.querySelector('.gs-input--letter')));
        const seen = [people(), document.activeElement.classList.contains('gs-input--letter')];
        all('.gs-input--letter', top())[0].typeIn('A');
        all('.gs-input--reason', top())[0].typeIn('รวมคะแนนผิด');
        await click('ส่งขออนุมัติ', top());
        await until(() => sent('POST', '/api/grades/changes').length);
        await tick(40);
        return [...seen, sent('POST', '/api/grades/changes')[0].body, all('.case-badge').map((x) => x.textContent), named('ยื่นแก้เกรด').length];`);
      assert.deepEqual(out, [['นภา สองศรี'], true, { sectionId: 'old1', items: [{ userId: 's2', to: 'A', reason: 'รวมคะแนนผิด' }] }, ['คำขอแก้เกรดรออนุมัติ'], 0]);
    });

    await check('uiux1 c: an accepted appeal whose change was never sent keeps a button that opens the same form; a refused appeal opens nothing', async () => {
      const kept = run(dir, `${APPEAL}
        appeal = { ...appeal, status: 'applied', follow: 'none' };
        await openPage('grade-entry', '/grade-entry#changes');
        await until(() => named('ยื่นแก้เกรด').length);
        await click('ยื่นแก้เกรด');
        await until(() => dialogs().length);
        return people();`);
      assert.deepEqual(kept, ['นภา สองศรี']);
      const refused = run(dir, `${APPEAL}
        await openPage('grade-entry', '/grade-entry?appeal=gc_1#changes');
        await until(() => dialogs().length);
        all('textarea', top())[0].value = 'ถูกแล้ว';
        await click('ไม่อนุมัติ', top());
        await answer('ไม่อนุมัติ');
        await tick(60);
        return [sent('POST', /decide$/).length, dialogs().length, named('ยื่นแก้เกรด').length];`);
      assert.deepEqual(refused, [1, 0, 0]);
    });

    await check('uiux1 c: a teacher who accepts the appeal in the approvals box is taken to the same grade change, but not while the appeal has further steps', async () => {
      const inBox = (before) => run(dir, `${APPEAL}
        ${before}
        replies.push({ url: '/api/workflow/summary', data: { waiting: 1, mineTotal: 0, demo: null } },
          { url: /^\\/api\\/workflow\\/inbox/, data: { items: [{ id: 'wf_1', reference: 'WF-1', type: 'grades.appeal', typeName: { th: 'คำร้อง' }, title: { th: 'คำร้องทบทวนเกรด' }, status: 'pending', version: 'v', createdAt: '2026-12-20T03:00:00.000Z', subject: { name: 'นภา' }, step: { name: { th: 'อาจารย์' } } }], total: 1, types: [] } });
        await openPage('inbox', '/inbox');
        press(all('#inbox-list button')[0]);
        await until(() => dialogs().length);
        await click('อนุมัติ', top());
        await answer('อนุมัติ');
        await tick(60);
        return went.filter(([how]) => how === 'assign');`);
      assert.deepEqual(inBox(''), [['assign', '/grade-entry?fix=wf_1#changes']]);
      assert.deepEqual(inBox('globalThis.moreSteps = true;'), []);
      const form = run(dir, `${APPEAL}
        appeal = { ...appeal, status: 'applied', follow: 'none' };
        await openPage('grade-entry', '/grade-entry?fix=wf_1#changes');
        await until(() => dialogs().length);
        return people();`);
      assert.deepEqual(form, ['นภา สองศรี']);
    });

    await check('uiux1 c: "file a grade change" offers the published sections of earlier terms and says which term each is', async () => {
      const out = run(dir, `${APPEAL}
        await openPage('grade-entry', '/grade-entry#changes');
        await click('ยื่นคำขอแก้ไขเกรด');
        await until(() => dialogs().length || toasts().length);
        const offered = all('option', document.querySelector('#gs-pick-section') || document.body).map((x) => x.textContent);
        await click('ถัดไป', top());
        await until(() => top() && top().querySelector('.gs-input--letter'));
        return [offered, people()];`);
      assert.deepEqual(out, [['2569-1 · EE201 · กลุ่ม 01'], ['กานดา หนึ่ง', 'นภา สองศรี']]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function uiux1CChecks({ check, root }) {
  await serverChecks({ check, root });
  await pageChecks({ check, root });
}

module.exports = { uiux1CChecks };
