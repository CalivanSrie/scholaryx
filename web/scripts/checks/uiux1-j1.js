// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { testPort, waitForServer } = require('../lib/ports');
const { showCheck } = require('../lib/show-site');

const DATES = ['2026-12-26', '2028-03-10'];

async function startDemo(root, date) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-j1-'));
  const d = (p) => path.join(data, p);
  const port = await testPort(undefined);
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_PATH: process.env.NODE_PATH || '',
    SCX_NO_DOTENV: '1', SCX_SITE_MODE_LOCK: 'demo', HOST: '127.0.0.1', PORT: String(port), SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: d('db/db.json'), SCX_PRIVATE_DIR: d('private'), SCX_UPLOAD_DIR: d('uploads'),
    SCX_SITE_DIR: d('site'), SCX_FORMS_DIR: d('files'), SCX_BACKUP_DIR: d('backups'), SCX_SMTP_URL: '', SCX_JOBS: '0',
    ...(process.env.SCX_SITE_DRAFT ? { SCX_SITE_DRAFT: process.env.SCX_SITE_DRAFT } : {}),
    SCX_TEST_NOW: `${date}T05:00:00Z`, SCX_TEST_FROM: String(Date.now()), NODE_OPTIONS: `--require ${JSON.stringify(path.join(__dirname, 'uiux1-j1-clock.js').replace(/\\/g, '/'))}`,
  };
  let log = '';
  const child = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (b) => { log += b; });
  child.stderr.on('data', (b) => { log += b; });
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      await gone;
    }
    fs.rmSync(data, { recursive: true, force: true });
  };
  await waitForServer(child, port, () => log, { tries: 3000 });
  const file = d('db/demo/db.json');
  const call = async (cookie, method, url, body) => {
    const r = await fetch(`${base}${url}`, { method, headers: { origin: base, cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const text = await r.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, json, text, cookie: set };
  };
  const sessions = new Map();
  const signIn = async (login) => {
    if (sessions.has(login)) return sessions.get(login);
    const password = /^\d/.test(login) ? 'scholaryx-demo' : `scholaryx-${login.split('-')[0]}`;
    const user = JSON.parse(fs.readFileSync(file, 'utf8')).users.find((u) => u.studentId === login);
    const { samplePasswordOf } = require(path.join(root, 'server', 'lib', 'demo-accounts'));
    let r = await call('', 'POST', '/api/auth/login', { identifier: login, password });
    if (r.status !== 200) r = await call('', 'POST', '/api/auth/login', { identifier: login, password: samplePasswordOf(user) });
    assert.equal(r.status, 200, `${login} signs in: ${r.text.slice(0, 200)}`);
    let { cookie } = r;
    if (r.json.demoPass) ({ cookie } = await call(cookie, 'POST', '/api/auth/2fa/demo-pass', {}));
    const as = async (url, body) => call(cookie, body ? 'POST' : 'GET', url, body);
    sessions.set(login, as);
    return as;
  };
  const ready = /demo_seed_failed|did not finish/.test(log) ? log.split('\n').filter((l) => /did not finish|demo_seed_failed/.test(l)).join(' ') : '';
  return { date, log: () => log, failed: ready, stop, signIn, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

function view(db) {
  const byId = new Map(db.users.map((u) => [u.id, u]));
  const who = (login) => db.users.find((u) => u.studentId === login);
  const students = db.users.filter((u) => u.role === 'student');
  const sections = new Map(db.academics.sections.map((s) => [s.id, s]));
  const courses = new Map(db.academics.courses.map((c) => [c.code, c]));
  const terms = [...db.academics.terms].sort((a, b) => a.id.localeCompare(b.id));
  const now = terms.find((t) => t.status === 'teaching');
  const last = terms.filter((t) => t.id < now.id).at(-1);
  const next = terms.find((t) => t.id > now.id);
  const enrolled = (userId, termId) => db.academics.enrollments.filter((e) => e.userId === userId && e.status === 'enrolled' && (!termId || sections.get(e.sectionId).termId === termId)).map((e) => sections.get(e.sectionId));
  const grades = (userId) => db.grades.filter((g) => g.userId === userId && g.status === 'current').sort((a, b) => a.termId.localeCompare(b.termId));
  const record = (userId) => (db.studentRecords || []).find((r) => r.userId === userId);
  return { db, byId, who, students, sections, courses, now, last, next, enrolled, grades, record };
}

const FAILED_LETTERS = new Set(['D', 'D+', 'F', 'W', 'U']);
const overlap = (a, b) => a.day === b.day && a.start < b.end && b.start < a.end;

async function uiux1J1Checks({ check, root }) {
  await check('uiux1 j1 learn-36: words that the demo puts in place of typed text read in both languages, and a place reads as a room', () => {
    const { sampleBody, sampleText } = require(path.join(root, 'server', 'lib', 'demo-text'));
    for (const typed of ['ข้อความที่ผู้ชมพิมพ์เองยาวพอสมควร', 'a note that the visitor typed here', 'x'.repeat(80)]) {
      const out = sampleBody('/api/thesis/x', { description: typed }).body.description;
      assert.ok(/[ก-๙]/.test(out) && /Sample/.test(out) && out.length <= typed.length + 10 && out.length <= 60, `${typed.length}: ${out}`);
    }
    for (const typed of ['ตึก 5 ชั้น 2', 'the old hall by the gate']) {
      const out = sampleBody('/api/thesis/office/x/events', { place: typed }).body.place;
      assert.ok(out.includes('ห้องตัวอย่าง') && out.includes('Sample room'), out);
    }
    assert.equal(sampleBody('/api/thesis/office/x/events', { place: 'IT-402' }).body.place, 'IT-402');
    assert.ok(sampleText('ab').length <= 8);
  });

  const demos = [];
  try {
    await check('uiux1 j1: the sample university is prepared on a day in the middle of a term and at the end of a term two years later, with no script giving up', async () => {
      demos.push(...await Promise.all(DATES.map((date) => startDemo(root, date))));
      for (const s of demos) assert.equal(s.failed, '', `${s.date}: ${s.failed}`);
    });
    if (demos.length !== DATES.length) return;
    const each = async (fn) => {
      for (const s of demos) await fn(s, view(s.read()));
    };

    await check('uiux1 j1 learn-01: every sample student has the curriculum of their own faculty, and a student other than the lead one can open the graduation check', () => each(async (s, v) => {
      const lacking = v.students.filter((u) => {
        const id = ((v.record(u.id) || {}).open || {}).curriculumId;
        return !v.db.academics.curricula.some((c) => c.id === id);
      }).map((u) => u.studentId);
      assert.deepEqual(lacking, [], s.date);
      const programmes = new Set(v.students.map((u) => `${u.faculty}|${v.record(u.id).open.curriculumId}`));
      assert.equal(programmes.size, new Set(v.students.map((u) => u.faculty)).size, 'one curriculum per faculty');
      assert.equal(new Set([...programmes].map((x) => x.split('|')[1])).size, programmes.size, 'faculties do not share one');
      const made = await s.signIn('68010015');
      const r = await made('/api/graduation/me');
      assert.equal(r.status, 200, r.text.slice(0, 200));
    }));

    await check('uiux1 j1 learn-02: nobody studies or registers for a course they have passed, a course is taken twice only after a poor grade, and no two courses of a student have the same subject', () => each((s, v) => {
      const bad = [];
      for (const u of v.students) {
        const rows = v.grades(u.id);
        const passed = new Set(rows.filter((g) => g.earn !== false && !FAILED_LETTERS.has(g.letter)).map((g) => g.courseCode));
        for (const section of [...v.enrolled(u.id, v.now.id), ...v.enrolled(u.id, v.next.id)]) if (passed.has(section.courseCode)) bad.push(`${u.studentId} takes ${section.courseCode} again`);
        const seen = new Map();
        for (const g of rows) {
          if (seen.has(g.courseCode) && !FAILED_LETTERS.has(seen.get(g.courseCode))) bad.push(`${u.studentId} repeats ${g.courseCode} after ${seen.get(g.courseCode)}`);
          seen.set(g.courseCode, g.letter);
        }
        const codes = new Set([...rows.map((g) => g.courseCode), ...v.enrolled(u.id, v.now.id).map((x) => x.courseCode)]);
        const names = [...codes].map((c) => (v.courses.get(c) || { name: { en: c } }).name.en);
        for (const subject of [/^Data Structures/, /^(Introduction to|Computer) Programming$/]) if (names.filter((n) => subject.test(n)).length > 1) bad.push(`${u.studentId} takes ${names.filter((n) => subject.test(n)).join(' and ')}`);
      }
      assert.deepEqual(bad.slice(0, 12), [], `${s.date}: ${bad.length} case(s)`);
    }));

    await check('uiux1 j1 learn-03: every class that was taken is on a day and time of the timetable and not on a holiday, and each class with enough meetings behind it has a student near the absence limit and the lead student is not one', () => each((s, v) => {
      const holidays = v.db.academics.events.filter((e) => e.kind === 'holiday');
      const sessions = v.db.attendanceSessions.filter((x) => x.termId === v.now.id);
      const sectionsNow = v.db.academics.sections.filter((x) => x.termId === v.now.id);
      const wrong = sessions.filter((x) => {
        const local = new Date(Date.parse(x.startsAt) + 7 * 36e5).toISOString();
        const day = ((new Date(`${x.date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
        return !v.sections.get(x.sectionId).schedule.some((m) => Number(m.day) === day && m.start === local.slice(11, 16)) || local.slice(0, 10) !== x.date
          || !(Date.parse(x.endsAt) > Date.parse(x.lateAfter) && Date.parse(x.lateAfter) > Date.parse(x.startsAt)) || holidays.some((h) => h.startsOn <= x.date && x.date <= h.endsOn);
      });
      assert.deepEqual(wrong.slice(0, 6).map((x) => `${x.sectionId} ${x.date}`), [], `${s.date}: ${wrong.length} of ${sessions.length}`);
      const me = v.who('64000001');
      let near = 0;
      for (const section of sectionsNow) {
        const held = sessions.filter((x) => x.sectionId === section.id);
        assert.ok(held.length, `${s.date} ${section.id}: no class taken`);
        const planned = 15 * section.schedule.length;
        const ids = new Set(held.map((x) => x.id));
        const absent = new Map();
        for (const m of v.db.attendanceMarks) if (ids.has(m.sessionId) && m.status === 'absent') absent.set(m.userId, (absent.get(m.userId) || 0) + 1);
        assert.ok(((absent.get(me.id) || 0) * 100) / planned < 15, `${section.id}: the lead student is near the limit`);
        if (held.length >= Math.ceil(planned * 0.3)) {
          assert.ok([...absent.values()].some((n) => (n * 100) / planned >= 15), `${s.date} ${section.id}: nobody near the limit`);
          near += 1;
        }
        assert.ok([...absent.values()].filter((n) => (n * 100) / planned >= 15).length <= 3, `${section.id}: too many near the limit`);
      }
      assert.ok(near >= 5, `${s.date}: ${near} classes with a student near the limit`);
    }));

    await check('uiux1 j1 office-03 office-21: the published exams of this term have no student or room clash and nothing outside the exam weeks of the calendar, and the room for special arrangements reads as a room number', () => each(async (s, v) => {
      const office = await s.signIn('staff-001');
      const r = await office(`/api/exams/conflicts?termId=${v.now.id}`);
      assert.equal(r.status, 200, r.text.slice(0, 200));
      const found = r.json.blocking || [];
      assert.deepEqual(found.slice(0, 4).map((x) => x.code), [], `${s.date}: ${found.length} clash(es)`);
      const outside = (r.json.warnings || []).filter((x) => x.code === 'outside_window');
      assert.equal(outside.length, 0, `${s.date}: ${outside.length} outside the exam weeks`);
      const slots = v.db.examSlots.filter((x) => x.termId === v.now.id);
      assert.equal(slots.length, v.db.academics.sections.filter((x) => x.termId === v.now.id).length * 2, 'two exams for each class');
      const odd = slots.flatMap((x) => x.rooms).filter((x) => !/^\d{3}$/.test(x.room));
      assert.deepEqual(odd.slice(0, 3).map((x) => x.room), []);
    }));

    await check('uiux1 j1 learn-04: the term before this one shows the classes and exams of the courses that have results in it', () => each(async (s, v) => {
      for (const login of ['64000001', '68010015']) {
        const u = v.who(login);
        const graded = v.grades(u.id).filter((g) => g.termId === v.last.id).map((g) => g.courseCode).sort();
        assert.ok(graded.length, `${login} has results in ${v.last.id}`);
        const me = await s.signIn(login);
        const r = await me(`/api/me/class-timetable?termId=${v.last.id}`);
        assert.equal(r.status, 200, r.text.slice(0, 200));
        assert.equal(r.json.termId, v.last.id, `${s.date} ${login}: no classes in ${v.last.id}`);
        assert.deepEqual([...new Set((r.json.sections || []).map((x) => x.code))].sort(), graded, `${s.date} ${login}`);
        assert.ok(v.db.examSlots.some((x) => x.termId === v.last.id && v.enrolled(u.id, v.last.id).some((sec) => sec.id === x.sectionId)), 'an exam of that term');
      }
      for (const u of v.students) {
        const meetings = v.enrolled(u.id, v.last.id).flatMap((x) => x.schedule.map((m) => ({ ...m, code: x.courseCode })));
        const clash = meetings.flatMap((a, i) => meetings.slice(i + 1).filter((b) => overlap(a, b)).map((b) => `${a.code} and ${b.code}`));
        assert.deepEqual(clash, [], `${s.date} ${u.studentId}`);
      }
    }));

    await check('uiux1 j1 learn-05: the term open for registration offers many courses of every faculty with teachers and rooms, one full group with a queue, two groups at the same hour and a plain term name', () => each(async (s, v) => {
      const offered = v.db.academics.sections.filter((x) => x.termId === v.next.id);
      const codes = new Set(offered.map((x) => x.courseCode));
      assert.ok(codes.size >= 15, `${s.date}: ${codes.size} course(s)`);
      for (const u of v.students) {
        const curriculum = v.db.academics.curricula.find((c) => c.id === ((v.record(u.id) || {}).open || {}).curriculumId);
        const mine = [...codes].filter((c) => curriculum && curriculum.courses.some((x) => x.courseCode === c));
        assert.ok(mine.length >= 4, `${u.studentId}: ${mine.join(' ')}`);
      }
      assert.deepEqual(offered.filter((x) => !x.teacherIds.length || !x.schedule.length || x.schedule.some((m) => !m.room || /demo/i.test(m.room))).map((x) => x.id), []);
      const taken = offered.flatMap((x) => x.schedule.flatMap((m) => [...x.teacherIds.map((t) => `${t} ${m.day} ${m.start}`), `${m.room} ${m.day} ${m.start}`]));
      assert.equal(new Set(taken).size, taken.length, 'no teacher or room twice at one time');
      const count = (id, status) => v.db.academics.enrollments.filter((e) => e.sectionId === id && e.status === status).length;
      assert.ok(offered.some((x) => count(x.id, 'enrolled') >= x.seats && count(x.id, 'waitlisted') > 0), 'a full group with a queue');
      assert.doesNotMatch(JSON.stringify(v.next.name), /demo|ตัวอย่าง/i);
      const me = await s.signIn('68010015');
      const found = await me(`/api/registration/sections?termId=${v.next.id}&q=CS`);
      assert.equal(found.status, 200, found.text.slice(0, 200));
      assert.ok(found.json.items.length >= 4, `${found.json.items.length} section(s) for CS`);
    }));

    await showCheck(root, check)('uiux1 j1 learn-32: one sample student may apply to graduate and hand in the project, one application waits for the approver and two are approved', () => each(async (s, v) => {
      const ready = await s.signIn('66010009');
      const g = await ready('/api/graduation/me');
      assert.equal(g.status, 200, g.text.slice(0, 200));
      assert.deepEqual([g.json.summary.passed, g.json.summary.credits.passed >= 128, g.json.summary.gpax.actual >= 3.25], [true, true, true], `${s.date}: ${JSON.stringify(g.json.summary).slice(0, 600)}`);
      const t = await ready('/api/thesis/me');
      assert.equal(t.status, 200, t.text.slice(0, 200));
      assert.deepEqual(t.json.items.map((x) => [x.status, x.can.submit, x.events.length]), [['defended', true, 2]], s.date);
      const apps = v.db.graduationApplications;
      assert.deepEqual(apps.map((a) => a.status).sort(), ['approved', 'approved', 'pending'], s.date);
      const approver = await s.signIn('approver-001');
      const inbox = await approver('/api/workflow/inbox?limit=100');
      assert.ok((inbox.json.items || inbox.json.cases).some((c) => c.type === 'graduation.apply'), 'an application waits for the approver');
    }));

    await check('uiux1 j1 office-16 words-08: no activity has more people marked present than signed up, the numbers differ, places are written in Thai and the blood drive is on a working day', () => each((s, v) => {
      const signed = (id) => (v.db.activitySignUps || []).filter((x) => x.activityId === id && x.status === 'signed_up').map((x) => x.userId);
      const open = v.db.activities.filter((a) => a.status !== 'draft');
      for (const a of open) {
        const came = (v.db.activityCheckins || []).filter((x) => x.activityId === a.id).map((x) => x.userId);
        assert.deepEqual(came.filter((id) => !signed(a.id).includes(id)), [], `${s.date} ${a.name.en}: present without signing up`);
        assert.ok(a.capacity === null || signed(a.id).length <= a.capacity, `${a.name.en}: over capacity`);
        assert.match(a.place, /[ก-๙]/, a.name.en);
      }
      assert.ok(new Set(open.map((a) => signed(a.id).length)).size >= 4, open.map((a) => signed(a.id).length).join(' '));
      const me = v.who('64000001');
      assert.ok(open.filter((a) => a.status === 'open' && !signed(a.id).includes(me.id)).length >= 2, 'the lead student can still sign up to some');
      const blood = v.db.activities.find((a) => a.name.en === 'Blood donation drive').sessions[0].date;
      assert.ok(![0, 6].includes(new Date(`${blood}T00:00:00Z`).getUTCDay()) && !['12-31', '01-01'].includes(blood.slice(5)), `${s.date}: blood drive on ${blood}`);
    }));

    await check('uiux1 j1 office-17 words-14: reports, feedback and bookings read in Thai, say nothing about scripts or tests, and bookings have many different purposes', () => each((s, v) => {
      const thai = /[ก-๙]/;
      const reports = v.db.issues.flatMap((x) => [x.title, x.place, x.description]);
      const said = (v.db.issueEvents || []).map((x) => x.text).filter(Boolean);
      const feedback = v.db.feedback.flatMap((x) => [x.subject, x.text, ...(x.replies || []).map((r) => r.text)]);
      for (const text of [...reports, ...said, ...feedback]) assert.match(text, thai, `${s.date}: ${text}`);
      assert.doesNotMatch(JSON.stringify([reports, said, feedback]), /demo script|Test message|เปิดห้องสมุดวันเสาร์/i);
      const purposes = v.db.bookings.filter((x) => x.kind === 'room').map((x) => x.purpose);
      assert.ok(purposes.every((p) => thai.test(p)), purposes.find((p) => !thai.test(p)));
      assert.ok(new Set(purposes).size >= 6, `${new Set(purposes).size} of ${purposes.length}`);
    }));

    await showCheck(root, check)('uiux1 j1 units: the sample organisation has a university name in two languages, departments under their faculties and the English unit names of the public website, and the administrator belongs to a unit the website has', () => each((s, v) => {
      const units = v.db.orgUnits.filter((u) => u.active !== false);
      const top = units.find((u) => !u.parentId);
      assert.deepEqual(top.name, { th: 'มหาวิทยาลัยตัวอย่าง', en: 'Example University' }, s.date);
      const site = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'units.json'), 'utf8'));
      const published = new Map((Array.isArray(site) ? site : site.units).map((u) => [u.name.th, u.name.en]));
      assert.deepEqual(units.filter((u) => /[ก-๙]/.test(u.name.en) || !u.name.en).map((u) => u.name.th), [], `${s.date}: units without an English name`);
      assert.deepEqual(units.filter((u) => published.has(u.name.th) && published.get(u.name.th) !== u.name.en).map((u) => `${u.name.th}: ${u.name.en}`), [], s.date);
      const spelled = v.db.users.filter((u) => published.has(u.faculty) && u.facultyEn && u.facultyEn !== published.get(u.faculty)).map((u) => `${u.studentId}: ${u.facultyEn}`);
      assert.deepEqual(spelled, [], `${s.date}: accounts that spell a unit differently`);
      for (const t of v.db.users.filter((u) => u.role === 'teacher' && u.teaching && u.teaching.department && /^teacher-0(0[4-9]|1)/.test(u.studentId))) {
        const unit = units.find((u) => u.kind === 'department' && u.name.th === t.teaching.department);
        assert.ok(unit, `${s.date}: no unit ${t.teaching.department}`);
        assert.equal(units.find((u) => u.id === unit.parentId).name.th, t.faculty, t.studentId);
      }
      const admin = v.who('admin');
      assert.ok(published.has(admin.faculty), `${s.date}: the administrator belongs to ${admin.faculty}`);
      assert.equal(admin.orgUnitId, units.find((u) => u.name.th === admin.faculty).id);
    }));

    await showCheck(root, check)('uiux1 j1 units-04 words-11 words-12: the dean account is the dean on the website, finance people belong to the office that runs finance and no sample surname spells a job', () => each((s, v) => {
      const eng = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'faculties', 'eng.json'), 'utf8'));
      const people = [];
      const walk = (node) => {
        if (Array.isArray(node)) node.forEach(walk);
        else if (node && typeof node === 'object') {
          if (node.name && node.role && node.role.en) people.push(node);
          Object.values(node).forEach(walk);
        }
      };
      walk(eng);
      const dean = people.find((p) => p.role.en === 'Dean');
      assert.equal(v.who('approver-002').name, dean.name.th, s.date);
      for (const login of ['staff-005', 'approver-005']) assert.equal(v.who(login).faculty, 'สำนักงานอธิการบดี', login);
      const jobs = /(รับคำร้อง|ช่วยเหลือ|ออมสิน|ใส่ใจดูแล|ห้องสมุดดี|การเงินมั่น|นำวิศวกรรม|ดูแลสาขา|ทะเบียนตรง|บัญชีชัด|วงศ์ช่าง|สายไฟ|รหัสดี|ข้อมูลงาม|เครือข่ายกว้าง|การตลาดดี|วิจัยเพียร)$/;
      assert.deepEqual(v.db.users.filter((u) => jobs.test(u.name)).map((u) => u.name), [], s.date);
    }));

    await showCheck(root, check)('uiux1 j1 words-08 scholarships: calls name their sponsor in Thai, say who may apply and what to attach, and a student can apply to several', () => each(async (s, v) => {
      const thai = /[ก-๙]/;
      const calls = v.db.scholarshipCalls;
      for (const c of calls) {
        assert.match(c.sponsor, thai, `${s.date} ${c.code}: ${c.sponsor}`);
        assert.ok(thai.test(c.description.th) && c.description.en, `${c.code}: no description`);
        assert.ok(c.documents.length >= 2, `${c.code}: nothing to attach`);
        assert.doesNotMatch(c.code, /DEMO/i);
      }
      assert.ok(calls.length >= 3, calls.map((c) => c.code).join(' '));
      assert.ok(v.db.scholarshipAwards.filter((a) => a.status === 'active').length >= 2, `${s.date}: decided applications`);
      const me = await s.signIn('68010015');
      const r = await me('/api/scholarships/calls');
      assert.equal(r.status, 200, r.text.slice(0, 200));
      assert.ok((r.json.items || r.json.calls).filter((c) => c.eligible).length >= 2, r.text.slice(0, 400));
    }));

    await showCheck(root, check)('uiux1 j1 words-13 fees: the engineering term fee is the one on the website, items read as real fees, balances differ and there are overdue bills, instalment plans and slips to confirm', () => each(async (s, v) => {
      const eng = fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'site', 'faculties', 'eng.json'), 'utf8');
      const published = Number(/ภาคเรียนละ ([0-9,]+) บาท/.exec(eng)[1].replace(/,/g, '')) * 100;
      const me = v.who('64000001');
      const mine = v.db.feeInvoices.filter((x) => x.studentId === me.id && x.termId === v.now.id);
      assert.equal(mine.length, 1, s.date);
      assert.ok(mine[0].lines.some((l) => l.amountSatang === published), `${s.date}: ${mine[0].lines.map((l) => l.amountSatang).join(' ')}`);
      assert.deepEqual(v.db.feeItems.filter((x) => /DEMO|SAMPLE/i.test(x.code) || /ตัวอย่าง|sample/i.test(`${x.name.th} ${x.name.en}`)).map((x) => x.code), []);
      const staff = await s.signIn('staff-001');
      const office = await staff('/api/fees/office/invoices?status=issued&limit=200');
      assert.equal(office.status, 200, office.text.slice(0, 200));
      const today = new Date(Date.parse(`${s.date}T05:00:00Z`) + 7 * 36e5).toISOString().slice(0, 10);
      const open = office.json.items.filter((x) => x.outstandingSatang > 0);
      assert.ok(open.filter((x) => x.dueOn < today && x.outstandingSatang === x.totalSatang).length >= 4, `${s.date}: overdue ${open.filter((x) => x.dueOn < today).length}`);
      assert.ok(new Set(open.map((x) => x.outstandingSatang)).size >= 6, open.map((x) => x.outstandingSatang).join(' '));
      assert.ok(v.db.feePlans.filter((p) => p.status === 'approved').length >= 2, `${s.date}: ${v.db.feePlans.map((p) => p.status).join(' ')}`);
      assert.ok(v.db.feePayments.filter((p) => p.channel === 'slip' && p.status === 'pending').length >= 3, `${s.date}: ${v.db.feePayments.filter((p) => p.channel === 'slip').map((p) => p.status).join(' ')}`);
    }));

    await check('uiux1 j1 learn-16 words-15: the lead student has courses open to evaluate, the term before shows results, and the registration notice says it is open', () => each(async (s, v) => {
      const me = await s.signIn('64000001');
      const mine = await me('/api/evaluation/me');
      assert.equal(mine.status, 200, mine.text.slice(0, 200));
      assert.ok(mine.json.items.filter((x) => x.state === 'open' && !x.done).length >= 2, `${s.date}: ${mine.text.slice(0, 300)}`);
      const rounds = v.db.evaluationRounds;
      assert.ok(rounds.some((r) => r.termId === v.last.id && r.status === 'closed'), rounds.map((r) => `${r.termId} ${r.status}`).join(', '));
      const tallies = v.db.evaluationTallies.filter((t) => t.termId === v.last.id);
      assert.ok(tallies.some((t) => t.n >= 5), `${s.date}: ${tallies.map((t) => t.n).join(' ')}`);
      const old = await me(`/api/evaluation/me?termId=${v.last.id}`);
      assert.deepEqual(old.json.items.filter((x) => x.gradeLocked).map((x) => x.courseCode), [], 'no grade of the term before is held back');
      const seen = (await me('/api/announcements')).json;
      const note = v.db.announcements.find((a) => a.idemKey === 'demo-announcement-0002');
      assert.match(note.body.th, /เปิดแล้ว/);
      assert.doesNotMatch(note.body.th + note.body.en, /สัปดาห์หน้า|next week/);
      assert.ok(seen);
    }));

    await check('uiux1 j1 learn-15: the note after a late evaluation does not claim the grade is shown when the term is still being taught', async () => {
      for (const [lang, claim] of [['th', /เกรดของรายวิชานี้แสดงแล้ว/], ['en', /grade of this course is now shown/]]) {
        const text = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'))['evaluation.sentLate'];
        assert.doesNotMatch(text, claim, lang);
      }
    });

    await check('uiux1 j1 records: every sample student has a class group of the year of entry next to the status and level', () => each((s, v) => {
      const bad = v.students.filter((u) => !String((v.record(u.id).open || {}).cohortGroup || '').endsWith(` ${u.studentId.slice(0, 2)}/1`)).map((u) => u.studentId);
      assert.deepEqual(bad, [], s.date);
    }));

    const thaiText = /[ก-๙]/;
    const localHour = (iso) => new Date(Date.parse(iso) + 7 * 36e5).toISOString();
    const weekendDay = (date) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());

    await check('uiux1 j1 internships: two teachers supervise, weekly notes read in Thai with hours of the days really worked, one placement is finished with a result and one can be marked now', () => each((s, v) => {
      const mine = v.db.internships.filter((i) => ['approved', 'done'].includes(i.status));
      for (const i of mine) assert.ok(thaiText.test(i.role) && thaiText.test(i.mentor.name), `${i.role} ${i.mentor.name}`);
      assert.ok(new Set(mine.map((i) => i.supervisorId)).size >= 2, s.date);
      assert.ok(mine.some((i) => i.supervisorId === v.who('teacher-001').id));
      for (const log of v.db.internLogs) {
        const i = v.db.internships.find((x) => x.id === log.internshipId);
        const days = Array.from({ length: 7 }, (_, k) => new Date(Date.parse(`${log.from}T00:00:00Z`) + k * 864e5).toISOString().slice(0, 10)).filter((d) => d >= i.fromDate && d <= i.toDate && !weekendDay(d));
        assert.ok(thaiText.test(log.text) && log.hours <= days.length * 8, `${s.date} week ${log.week}: ${log.hours} h for ${days.length} day(s), ${log.text}`);
      }
      const done = mine.filter((i) => i.status === 'done');
      assert.ok(done.length >= 1 && done.every((i) => i.result && i.supervisorEval && i.mentorEval), `${s.date}: ${done.length} finished`);
      const today = localHour(`${s.date}T05:00:00Z`).slice(0, 10);
      const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 864e5).toISOString().slice(0, 10);
      assert.ok(mine.some((i) => i.status === 'approved' && i.toDate <= soon && i.mentorEval && !i.supervisorEval), 'one waits for the marks of the teacher');
    }));

    await check('uiux1 j1 assignments: each course has its own titles with instructions, work is due at the end of a day and marked work has comments', () => each((s, v) => {
      const list = v.db.assignments.filter((a) => a.termId === v.now.id);
      assert.ok(list.length >= 9, `${list.length}`);
      assert.deepEqual(list.filter((a) => !thaiText.test(a.title) || !thaiText.test(a.instructions)).map((a) => a.title).slice(0, 3), [], s.date);
      assert.ok(new Set(list.map((a) => a.title)).size >= list.length * 0.9, 'titles are not the same in every course');
      assert.deepEqual(list.filter((a) => localHour(a.dueAt).slice(11, 16) !== '23:59').map((a) => a.dueAt).slice(0, 3), [], s.date);
      const sent = v.db.submissions.filter((x) => list.some((a) => a.id === x.assignmentId));
      assert.ok(!sent.some((x) => x.text === 'Sample answer'));
      assert.ok(sent.some((x) => x.status === 'scored' && thaiText.test(x.feedback)), 'a comment from the teacher');
    }));

    await check('uiux1 j1 advisors: notes and places read in Thai, meetings are on working days, every advisor has times and the warning labels follow the grades and attendance', () => each(async (s, v) => {
      const holidays = v.db.academics.events.filter((e) => e.kind === 'holiday');
      const appts = v.db.advisorAppointments;
      const off = appts.filter((a) => weekendDay(a.date) || holidays.some((h) => h.startsOn <= a.date && a.date <= h.endsOn));
      assert.deepEqual(off.map((a) => a.date).slice(0, 3), [], s.date);
      assert.deepEqual(appts.filter((a) => a.place && !thaiText.test(a.place)).map((a) => a.place).slice(0, 2), []);
      const without = [...new Set(v.students.map((u) => u.advisorId).filter(Boolean))].filter((id) => !appts.some((a) => a.advisorId === id));
      assert.deepEqual(without.map((id) => v.byId.get(id).studentId), [], s.date);
      const teacher = await s.signIn('teacher-001');
      const r = await teacher('/api/advisors/advisees?limit=100');
      assert.equal(r.status, 200, r.text.slice(0, 200));
      const low = v.db.advisorFlags.filter((f) => f.lowGpax);
      for (const f of low) assert.ok(v.grades(f.userId).some((g) => ['D', 'D+', 'F'].includes(g.letter)), `${s.date}: ${v.byId.get(f.userId).studentId} is labelled low without a poor grade`);
      const absentOf = (userId) => v.db.attendanceMarks.some((m) => m.userId === userId && m.status === 'absent');
      for (const f of v.db.advisorFlags.filter((x) => x.absence)) assert.ok(absentOf(f.userId), `${v.byId.get(f.userId).studentId} has never been absent`);
      assert.ok(low.length >= 1 && low.length <= 6, `${s.date}: ${low.length} low`);
      const warned = v.db.attendanceWarnings.filter((w) => w.termId === v.now.id);
      assert.ok(warned.length >= 3, `${s.date}: the dashboard has ${warned.length} absence warning(s) to count`);
    }));

    await check('uiux1 j1 requests: requests that need a signature say what is asked and carry a paper, and the notes of the office are in Thai', () => each((s, v) => {
      const waiting = v.db.requests.filter((r) => r.status === 'submitted' && (r.signers || []).some((x) => !x.decision));
      assert.ok(waiting.length >= 2, `${waiting.length}`);
      for (const r of waiting) {
        assert.ok((r.history || []).some((h) => h.type === 'message' && thaiText.test(h.text || h.note || '')), `${r.itemId}: ${JSON.stringify(r.history).slice(0, 300)}`);
        assert.ok(v.db.files.some((f) => f.requestId === r.id), `${r.itemId}: no file`);
      }
      const notes = v.db.requests.filter((r) => ['attention', 'rejected'].includes(r.status) && r.note).map((r) => r.note);
      assert.deepEqual(notes.filter((n) => !thaiText.test(n)), [], s.date);
    }));

    await check('uiux1 j1 access log: the people shown opening a record are those whose work needs it, at office hours on working days', () => each((s, v) => {
      const rows = v.db.dataAccess.filter((r) => r.id.startsWith('da_demo_'));
      assert.ok(rows.length >= 8, `${rows.length}`);
      for (const r of rows) {
        const at = localHour(r.at);
        assert.ok(!weekendDay(at.slice(0, 10)) && at.slice(11, 16) >= '08:30' && at.slice(11, 16) <= '16:30', `${s.date}: ${r.what} at ${at}`);
        const viewer = v.byId.get(r.viewerId).studentId;
        if (r.what === 'fees.student') assert.equal(viewer, 'staff-005');
        if (r.what === 'advisors.advisee') assert.equal(r.viewerId, v.byId.get(r.subjectId).advisorId, viewer);
        assert.notEqual(viewer, 'staff-007', 'the library has no reason to open these');
      }
    }));

    await showCheck(root, check)('uiux1 j1 website: the sample site answers common questions and the footer leads to requests, tracking and checking documents', () => each(async (s) => {
      const visitor = await s.signIn('64000001');
      const qa = await visitor('/qa');
      const links = (/class="st-foot__links">([\s\S]*?)<\/ul>/.exec(qa.text) || ['', ''])[1];
      assert.ok(qa.text.includes('หอพัก') && links.includes('href="/request"') && links.includes('href="/status"'), `${s.date}: ${qa.status} ${links}`);
    }));
  } finally {
    await Promise.all(demos.map((s) => s.stop()));
  }
}

module.exports = { uiux1J1Checks };
