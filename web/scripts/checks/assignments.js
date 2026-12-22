'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');
const testFiles = require('../lib/test-files');

const HOUR = 3600e3;
const DAY = 24 * HOUR;

async function assignmentsWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access } = w;
  const roles = await db.listRoles();
  const add = async (id, keys) => {
    const r = roles.find((x) => x.id === id);
    await db.updateRole(id, { permissions: [...new Set([...r.permissions, ...keys])] });
  };
  await add('teacher', ['assignments.teach', 'grades.enter']);
  await access.reload(db);
  for (const code of ['AS101', 'AS102', 'AS201']) {
    await db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits: 3, creditPattern: '3(3-0-6)', unitId: w.units.dept.id, prerequisites: [], description: {}, active: true });
  }
  let offset = 0;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; }, now: () => Date.now() + offset };
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null };
  const x = require('../../server/lib/assignments').forCtx(ctx);
  x.clock = clock.now;
  require('../../server/api/assignments').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {}, headers: reqHeaders = {} } = {}) => {
    const r = routes.find((r2) => r2.method === method && r2.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const headers = {};
    let sent = null;
    const res = {
      statusCode: 200, getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      writeHead: (status, h) => { res.statusCode = status; for (const [k, v] of Object.entries(h || {})) headers[k.toLowerCase()] = v; }, end: (b) => { sent = b; },
    };
    try {
      const out = await r.handler({ req: { headers: reqHeaders }, res, user, body, params, query: { get: (k) => (query[k] === undefined ? null : String(query[k])) } });
      return { out, status: res.statusCode, headers, sent };
    } catch (err) {
      return { err, status: err.status, headers };
    }
  };
  const iso = (ms) => new Date(clock.now() + ms).toISOString();
  return { ...w, x, clock, call, routeCtx: ctx, iso };
}

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function assignmentChecks({ check, root }) {
  const R = require('../../server/lib/assignments/rules');
  const { inspect } = require('../../server/lib/uploads');
  const { useLock, dropLock } = require('../../server/lib/grades/lock');
  const w = await assignmentsWorld(root);
  const { x, db, ids, user, refused, section, audits, clock, call, iso } = w;
  const SEEN = [];
  const keep = (v) => {
    SEEN.push(JSON.stringify(v));
    return v;
  };
  const FEEDBACK = 'Good structure, weak conclusion';
  try {
    const s1 = await section('AS101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
    const s2 = await section('AS102', { students: ['student2'], teachers: ['teacher2'] });
    const draftBody = (extra = {}) => ({ title: 'Essay 1', instructions: 'Write 500 words.', dueAt: iso(2 * DAY), lateUntil: iso(4 * DAY), latePenaltyPercent: 10, maxScore: 20, maxFiles: 2, allowText: true, ...extra });

    await check('assignments: the submission policy accepts PDF, DOCX and WebP and refuses the unsafe samples and other types', async () => {
      assert.equal(inspect(testFiles.PDF.ok, 'submission').ext, 'pdf');
      assert.equal(inspect(testFiles.DOCX.ok, 'submission').ext, 'docx');
      assert.equal(inspect(testFiles.WEBP.lossy, 'submission').ext, 'webp');
      for (const bad of [testFiles.PDF.javascript, testFiles.PDF.launch, testFiles.PDF.attachment, testFiles.DOCX.macro, testFiles.DOCX.dde, testFiles.DOCX.pathTrick]) {
        assert.throws(() => inspect(bad, 'submission'), (err) => err.status >= 400 && err.status < 500);
      }
      assert.throws(() => inspect(testFiles.PNG, 'submission'), (err) => err.code === 'file_type_not_allowed');
      const rules = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'upload-rules.js'), 'utf8');
      assert.ok(/submission: \{[^\n]*maxBytes: 20 \* MB[^\n]*rulesKey: 'assignments.fileRules'/.test(rules));
    });

    await check('assignments: teachers of the section only — another teacher, the admin, a student, a teacher removed from teacherIds or without the right get 404', async () => {
      await refused(x.create(await user('teacher2'), s1.id, draftBody()), 'not_found', 404);
      await refused(x.create(await user('admin'), s1.id, draftBody()), 'not_found', 404);
      await refused(x.create(await user('student'), s1.id, draftBody()), 'not_found', 404);
      await refused(x.sectionView(await user('admin'), s1.id, q()), 'not_found', 404);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher2] });
      await refused(x.create(await user('teacher'), s1.id, draftBody()), 'not_found', 404);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher] });
      const role = (await db.listRoles()).find((r) => r.id === 'teacher');
      await db.updateRole('teacher', { permissions: role.permissions.filter((p) => p !== 'assignments.teach') });
      await w.access.reload(db);
      await refused(x.create(await user('teacher'), s1.id, draftBody()), 'not_found', 404);
      assert.equal((await x.session(await user('teacher'))).teaching, false);
      await db.updateRole('teacher', { permissions: [...role.permissions] });
      await w.access.reload(db);
      assert.deepEqual(await x.session(await user('teacher')), { own: false, teaching: true });
      assert.deepEqual(await x.session(await user('student')), { own: true, teaching: false });
    });

    await check('assignments: drafts are validated — late window after the due time and at most 60 days, something to hand in, two-decimal scores, unknown keys refused', async () => {
      const t = await user('teacher');
      const fields = async (body) => (await refused(x.create(t, s1.id, body), 'invalid_fields', 400)).fields;
      assert.equal((await fields(draftBody({ lateUntil: iso(DAY) }))).lateUntil, 'invalid');
      assert.equal((await fields(draftBody({ lateUntil: iso(70 * DAY) }))).lateUntil, 'invalid');
      assert.equal((await fields(draftBody({ maxFiles: 0, allowText: false }))).maxFiles, 'nothing_to_hand_in');
      assert.equal((await fields(draftBody({ maxScore: 1.234 }))).maxScore, 'invalid');
      assert.equal((await fields(draftBody({ title: ' ' }))).title, 'invalid');
      assert.equal((await fields(draftBody({ gradeComponentId: 'mid' }))).gradeComponentId, 'invalid');
      assert.equal((await fields(draftBody({ status: 'published' }))).status, 'unknown_setting');
      assert.equal((await fields(draftBody({ opensAt: iso(3 * DAY) }))).opensAt, 'invalid');
    });

    let a1;
    let fileA;
    await check('assignments: publish needs a future due time; the draft stays hidden from students; publishing is audited by id only', async () => {
      const t = await user('teacher');
      const past = keep((await x.create(t, s1.id, draftBody({ title: 'Old one', dueAt: iso(-HOUR), lateUntil: null }))).assignment);
      await refused(x.publish(t, past.id, { version: past.version }), 'due_in_past', 409);
      await x.remove(t, past.id, { version: past.version });
      const up = keep(await x.upload(t, s1.id, testFiles.PDF.ok, 'brief.pdf'));
      a1 = keep((await x.create(t, s1.id, draftBody({ attachmentIds: [up.file.id] }))).assignment);
      assert.equal(a1.status, 'draft');
      assert.deepEqual(a1.attachments.map((f) => f.name), ['brief.pdf']);
      await refused(x.view(await user('student'), a1.id), 'not_found', 404);
      assert.equal((await x.me(await user('student'), q({ status: 'all' }))).total, 0);
      a1 = keep((await x.publish(t, a1.id, { version: a1.version })).assignment);
      assert.equal(a1.status, 'published');
      await refused(x.remove(t, a1.id, { version: a1.version }), 'not_draft', 409);
      const audit = audits.find((e) => e.action === 'assignment_published');
      assert.ok(audit && audit.name.includes(a1.id) && !audit.name.includes('Essay'));
      const own = keep(await x.view(await user('student'), a1.id));
      assert.equal(own.teacher, false);
      assert.equal(own.assignment.attachments.length, 1);
      assert.equal(own.assignment.gradeComponentId, undefined);
    });

    await check('assignments: a published assignment keeps its hand-in rules; due and late times only move later; files only reach enrolled students and teachers, as attachments', async () => {
      const t = await user('teacher');
      assert.equal((await refused(x.update(t, a1.id, { version: a1.version, maxFiles: 5 }), 'invalid_fields')).fields.maxFiles, 'locked');
      assert.equal((await refused(x.update(t, a1.id, { version: a1.version, dueAt: iso(DAY) }), 'invalid_fields')).fields.dueAt, 'not_earlier');
      await refused(x.update(t, a1.id, { version: a1.version - 1, title: 'x' }), 'assignment_changed', 409);
      a1 = (await x.update(t, a1.id, { version: a1.version, title: 'Essay one', dueAt: new Date(Date.parse(a1.dueAt) + HOUR).toISOString() })).assignment;
      assert.equal(a1.title, 'Essay one');
      const fid = a1.attachmentIds[0];
      const got = await call('GET', `/api/assignments/${a1.id}/files/${fid}`, { user: await user('student') });
      assert.equal(got.status, 200);
      assert.ok(String(got.headers['content-disposition']).startsWith('attachment;'));
      assert.ok(Buffer.isBuffer(got.sent) && got.sent.equals(testFiles.PDF.ok));
      assert.equal((await call('GET', `/api/assignments/${a1.id}/files/${fid}`, { user: await user('far') })).status, 404);
      assert.equal((await call('GET', `/api/assignments/${a1.id}/files/${fid}`, { user: await user('teacher2') })).status, 404);
      assert.equal((await call('GET', `/api/assignments/${a1.id}/files/${fid}`, { user: await user('teacher') })).status, 200);
    });

    await check('assignments: uploads go only to students and teachers of the section, unsafe files are refused, at most 20 unused files each', async () => {
      await refused(x.upload(await user('far'), s1.id, testFiles.PDF.ok, 'a.pdf'), 'not_found', 404);
      await refused(x.upload(await user('admin'), s1.id, testFiles.PDF.ok, 'a.pdf'), 'not_found', 404);
      await refused(x.upload(await user('student'), s1.id, testFiles.PDF.javascript, 'a.pdf'), 'file_unsafe', 422);
      fileA = keep((await x.upload(await user('student'), s1.id, testFiles.DOCX.ok, 'my essay.docx')).file);
      assert.deepEqual([fileA.name, fileA.type], ['my essay.docx', 'docx']);
      for (let i = 0; i < 19; i += 1) await x.upload(await user('student3'), s1.id, testFiles.WEBP.lossy, `p${i}.webp`);
      await x.upload(await user('student3'), s1.id, testFiles.WEBP.lossy, 'p19.webp');
      await refused(x.upload(await user('student3'), s1.id, testFiles.WEBP.lossy, 'p20.webp'), 'too_many_files', 409);
    });

    await check('assignments: hand-in rules — own files only, text only when allowed, versions, on time then late with the late flag, closed after the late window', async () => {
      const st = await user('student');
      const other = (await x.upload(await user('student2'), s1.id, testFiles.PDF.ok, 'b.pdf')).file;
      assert.equal((await refused(x.submitWork(st, a1.id, { version: 0, fileIds: [other.id] }), 'invalid_fields')).fields.fileIds, 'invalid');
      assert.equal((await refused(x.submitWork(st, a1.id, { version: 0 }), 'invalid_fields')).fields.text, 'empty');
      await refused(x.submitWork(st, a1.id, { version: 3, text: 'hi' }), 'submission_changed', 409);
      const first = keep((await x.submitWork(st, a1.id, { version: 0, fileIds: [fileA.id], text: 'My answer' })).submission);
      assert.deepEqual([first.status, first.late, first.attempt, first.files.length], ['submitted', false, 1, 1]);
      const own = await call('GET', `/api/assignments/${a1.id}/files/${fileA.id}`, { user: st });
      assert.equal(own.status, 200);
      assert.equal((await call('GET', `/api/assignments/${a1.id}/files/${fileA.id}`, { user: await user('student2') })).status, 404);
      assert.equal((await call('GET', `/api/assignments/${a1.id}/files/${fileA.id}`, { user: await user('teacher') })).status, 200);
      clock.add(2 * DAY + 2 * HOUR);
      const second = (await x.submitWork(st, a1.id, { version: first.version, fileIds: [fileA.id] })).submission;
      assert.deepEqual([second.late, second.attempt], [true, 2]);
      const s2v = (await x.submitWork(await user('student2'), a1.id, { version: 0, text: 'late text' })).submission;
      assert.equal(s2v.late, true);
      clock.add(3 * DAY);
      await refused(x.submitWork(await user('student3'), a1.id, { version: 0, text: 'too late' }), 'closed', 409);
      clock.reset();
      const noText = (await x.create(await user('teacher'), s1.id, draftBody({ allowText: false, maxFiles: 1 }))).assignment;
      const p = (await x.publish(await user('teacher'), noText.id, { version: noText.version })).assignment;
      assert.equal((await refused(x.submitWork(st, p.id, { version: 0, text: 'x' }), 'invalid_fields')).fields.text, 'invalid');
      const later = (await x.create(await user('teacher'), s1.id, draftBody({ opensAt: iso(DAY), dueAt: iso(3 * DAY), lateUntil: null }))).assignment;
      await x.publish(await user('teacher'), later.id, { version: later.version });
      await refused(x.view(st, later.id), 'not_found', 404);
      await refused(x.submitWork(st, later.id, { version: 0, text: 'x' }), 'not_found', 404);
      clock.add(DAY + HOUR);
      assert.equal((await x.view(st, later.id)).submission.open, true);
      clock.reset();
    });

    await check('assignments: scores stay hidden until released and while the section is locked for the student; stale versions are refused per row; withdrawn students are read only', async () => {
      const t = await user('teacher');
      const list = keep(await x.submissionsView(t, a1.id, q()));
      const row = (id) => list.items.find((r) => r.userId === id);
      assert.equal(row(ids.student).status, 'submitted');
      assert.equal(row(ids.student3).status, 'none');
      const res = keep(await x.saveScores(t, a1.id, { items: [
        { userId: ids.student, version: row(ids.student).version, score: 18.5, feedback: FEEDBACK },
        { userId: ids.student2, version: 0, score: 10 },
        { userId: ids.student3, version: 0, score: 5 },
      ] }));
      assert.deepEqual(res.results.map((r) => [r.userId, r.ok]), [[ids.student, true], [ids.student2, false], [ids.student3, true]]);
      assert.equal(res.results[1].error, 'submission_changed');
      assert.equal((await db.getSubmission(a1.id, ids.student3)).status, 'scored');
      assert.equal((await refused(x.saveScores(t, a1.id, { items: [{ userId: ids.student, version: 9, score: 21 }] }), 'invalid_fields')).fields['items.0.score'], 'invalid');
      const st = await user('student');
      let mine = (await x.view(st, a1.id)).submission;
      assert.deepEqual([mine.score, mine.feedback, mine.locked], [null, null, false]);
      await refused(x.submitWork(st, a1.id, { version: mine.version, text: 'again' }), 'already_scored', 409);
      a1 = (await x.release(t, a1.id, { version: a1.version, released: true })).assignment;
      mine = (await x.view(st, a1.id)).submission;
      assert.deepEqual([mine.score, mine.feedback], [18.5, FEEDBACK]);
      useLock({ key: 'test_assignments', locked: async ({ sectionIds }) => new Set(sectionIds) });
      try {
        mine = keep(await x.view(st, a1.id)).submission;
        assert.deepEqual([mine.score, mine.feedback, mine.locked], [null, null, true]);
        const listed = keep(await x.me(st, q({ status: 'all' })));
        const item = listed.items.find((i) => i.id === a1.id);
        assert.deepEqual([item.submission.score, item.submission.locked], [null, true]);
        assert.ok(!JSON.stringify(listed).includes(FEEDBACK));
        const n = await x.noticesFor(st, Date.now() - DAY);
        assert.ok(!n.some((e) => e.kind === 'assignment_scores'), 'no score notice while locked');
      } finally {
        dropLock('test_assignments');
      }
      const n = keep(await x.noticesFor(st, Date.now() - DAY));
      assert.ok(n.some((e) => e.kind === 'assignment_scores'));
      assert.ok(n.some((e) => e.kind === 'assignment_new' && e.href === `/assignments?id=${a1.id}`));
      await db.setEnrollment({ sectionId: s1.id, userId: ids.student2, status: 'withdrawn', source: 'staff', by: 'check' });
      const after = await x.submissionsView(t, a1.id, q());
      const w2 = after.items.find((r) => r.userId === ids.student2);
      assert.deepEqual([w2.readOnly, w2.enrollment, w2.status], [true, 'withdrawn', 'submitted']);
      assert.equal((await refused(x.saveScores(t, a1.id, { items: [{ userId: ids.student2, version: w2.version, score: 3 }] }), 'invalid_fields')).fields['items.0.userId'], 'read_only');
      await refused(x.view(await user('student2'), a1.id), 'not_found', 404);
      await db.setEnrollment({ sectionId: s1.id, userId: ids.student2, status: 'enrolled', source: 'staff', by: 'check' });
    });

    await check('assignments: return for revision sets a personal hand-in time (at most 30 days); work handed in again by then is not late', async () => {
      const t = await user('teacher');
      const a = (await x.create(t, s1.id, draftBody({ title: 'Lab', dueAt: iso(HOUR), lateUntil: null }))).assignment;
      await x.publish(t, a.id, { version: a.version });
      const st = await user('student3');
      const sub = (await x.submitWork(st, a.id, { version: 0, text: 'draft lab' })).submission;
      assert.equal((await refused(x.returnWork(t, a.id, ids.student3, { version: sub.version, note: 'Add the graph', resubmitUntil: iso(31 * DAY) }), 'invalid_fields')).fields.resubmitUntil, 'invalid');
      await refused(x.returnWork(t, a.id, ids.student, { version: 1, note: 'x', resubmitUntil: iso(DAY) }), 'not_submitted', 409);
      const back = keep(await x.returnWork(t, a.id, ids.student3, { version: sub.version, note: 'Add the graph', resubmitUntil: iso(3 * DAY) })).submission;
      assert.equal(back.status, 'returned');
      clock.add(2 * DAY);
      const view = (await x.view(st, a.id)).submission;
      assert.deepEqual([view.status, view.note, view.open], ['returned', 'Add the graph', true]);
      const again = (await x.submitWork(st, a.id, { version: view.version, text: 'lab with graph' })).submission;
      assert.deepEqual([again.status, again.late, again.attempt], ['submitted', false, 2]);
      clock.reset();
      const notes = keep(await x.noticesFor(st, Date.now() - DAY));
      assert.ok(notes.some((e) => e.kind === 'assignment_returned'));
      const events = await db.listSubmissionEvents({ assignmentId: a.id, limit: 10 });
      assert.deepEqual(events.map((e) => e.what).sort(), ['resubmitted', 'returned', 'submitted']);
    });

    await check('assignments: the close and delete actions, the counts and the 24-hour notice before the last allowed time', async () => {
      const t = await user('teacher');
      const a = (await x.create(t, s1.id, draftBody({ title: 'Quiz', dueAt: iso(20 * HOUR), lateUntil: null }))).assignment;
      const p = (await x.publish(t, a.id, { version: a.version })).assignment;
      const due = keep(await x.noticesFor(await user('student'), Date.now() - DAY));
      assert.ok(due.some((e) => e.kind === 'assignment_due' && e.href.includes(p.id)));
      const view = await x.sectionView(t, s1.id, q({ status: 'published' }));
      const row = view.items.find((i) => i.id === a1.id);
      assert.equal(row.counts.students, 3);
      assert.ok(row.counts.submitted >= 2 && row.counts.late >= 1);
      assert.equal(view.components, null);
      const closed = (await x.closeAssignment(t, p.id, { version: p.version })).assignment;
      assert.equal(closed.status, 'closed');
      await refused(x.submitWork(await user('student'), p.id, { version: 0, text: 'x' }), 'closed', 409);
      const counts = await db.submissionCounts([a1.id, 'asg_00000000-0000-0000-0000-000000000000']);
      assert.equal(counts.length, 2);
      assert.equal(counts[1].submitted, 0);
    });

    await check('assignments: unused uploads older than a day are removed by the cleanup job, used ones stay', async () => {
      const { cleanup } = require('../../server/lib/assignments/jobs');
      const st = await user('student');
      const loose = (await x.upload(st, s1.id, testFiles.PDF.ok, 'loose.pdf')).file;
      assert.ok(await x.files.meta(s1.id, ids.student, loose.id));
      assert.equal((await cleanup(x)).removed, 0);
      clock.add(25 * HOUR);
      const out = await cleanup(x);
      clock.reset();
      assert.ok(out.removed >= 20);
      assert.equal(await x.files.meta(s1.id, ids.student, loose.id), null);
      assert.ok(await x.files.meta(s1.id, ids.student, fileA.id), 'a handed-in file stays');
      assert.ok(await x.files.meta(s1.id, ids.teacher, a1.attachmentIds[0]), 'an attachment stays');
    });

    await check('assignments: student writes are rate limited (429), the admin gets 404 on every write, and other teachers never see the section', async () => {
      const admin = await user('admin');
      for (const [m, url, body] of [['POST', `/api/assignments/sections/${encodeURIComponent(s1.id)}`, draftBody()], ['PUT', `/api/assignments/${a1.id}`, { version: a1.version, title: 'x' }],
        ['POST', `/api/assignments/${a1.id}/publish`, { version: a1.version }], ['PUT', `/api/assignments/${a1.id}/scores`, { items: [{ userId: ids.student, version: 1, score: 1 }] }],
        ['POST', `/api/assignments/${a1.id}/submissions/${ids.student}/return`, { version: 1, note: 'x', resubmitUntil: iso(DAY) }], ['POST', `/api/assignments/${a1.id}/release`, { version: a1.version, released: false }],
        ['POST', `/api/assignments/sections/${encodeURIComponent(s1.id)}/to-grades`, { sheetVersion: 0 }]]) {
        assert.equal((await call(m, url, { user: admin, body })).status, 404, `${m} ${url}`);
      }
      assert.equal((await call('GET', `/api/assignments/sections/${encodeURIComponent(s2.id)}`, { user: await user('teacher') })).status, 404);
      const st = await user('student');
      let last = null;
      for (let i = 0; i < 21; i += 1) last = await call('PUT', `/api/assignments/${a1.id}/me`, { user: st, body: { version: 0, text: 'x' } });
      assert.equal(last.status, 429);
    });

    await check('assignments: off = gone — the service is off, routes answer 404, notices are empty; data stays and comes back', async () => {
      w.off.add('assignments');
      try {
        assert.equal(x.on(), false);
        assert.equal((await call('GET', '/api/assignments/me', { user: await user('student3') })).status, 404);
        assert.equal((await call('GET', `/api/assignments/${a1.id}`, { user: await user('teacher') })).status, 404);
        for (const fn of w.routeCtx.noticeSources || []) assert.deepEqual(await fn(await user('student'), Date.now() - DAY), []);
      } finally {
        w.off.delete('assignments');
      }
      assert.equal((await x.view(await user('teacher'), a1.id)).assignment.id, a1.id);
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.ok(menus.includes("id: 'assignments', href: '/assignments'") && menus.includes("feature: 'assignments'"));
    });

    await check('assignments: no notice, audit row or event carries feedback or written answers; every text is in both languages; pages never put user text in innerHTML', async () => {
      const blob = JSON.stringify([audits, await x.noticesFor(await user('student'), 0), await db.listSubmissionEvents({ limit: 500 })]);
      for (const secret of [FEEDBACK, 'My answer', 'Add the graph', 'Write 500 words']) assert.ok(!blob.includes(secret), secret);
      for (const n of await x.noticesFor(await user('student'), 0)) assert.ok(/^(New assignment|Assignment)/.test(n.title.en) && n.title.en.endsWith('AS101'), n.title.en);
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const ek = Object.keys(en).filter((k) => k.startsWith('assignments.'));
      const tk = Object.keys(th).filter((k) => k.startsWith('assignments.'));
      assert.ok(ek.length > 80);
      assert.deepEqual(ek.slice().sort(), tk.slice().sort());
      for (const a of ['assignment_published', 'assignment_scores_to_grades']) assert.ok(en[`admin.audit.${a}`] && th[`admin.audit.${a}`], a);
      for (const f of ['assignments.js', 'assignments-common.js', 'assignments-teach.js', 'assignments-scoring.js']) {
        assert.ok(!fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8').includes('innerHTML'), f);
      }
      assert.ok(SEEN.length > 5);
      assert.ok(R.FILE_ID.test(fileA.id));
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { assignmentChecks, assignmentsWorld };
