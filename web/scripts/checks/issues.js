'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');
const testFiles = require('../lib/test-files');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function issuesWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, units } = w;
  const P = require('../../server/lib/permissions');
  const make = (id, permissions) => db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await make('helpdesk', ['issues.handle']);
  await make('help_manager', ['issues.handle', 'issues.manage']);
  await make('issues_root', ['issues.manage']);
  assert.ok(P.KEYS.has('issues.handle') && P.KEYS.has('issues.manage'));
  let n = 0;
  const added = {};
  const person = async (key, label, roleId, unitId, kind = 'staff') => {
    n += 1;
    const sid = `is${n}${crypto.randomBytes(2).toString('hex')}`;
    const u = await db.createUser({
      studentId: sid, email: `${sid}@example.org`, name: label, faculty: '', passwordHash: 'x', role: kind, orgUnitId: unitId, roles: [{ roleId, scopeUnitId: unitId }],
    });
    added[key] = u.id;
    w.ids[key] = u.id;
    return u.id;
  };
  await person('handler', 'Help Handler', 'helpdesk', units.fac.id);
  await person('handler2', 'Help Handler Two', 'helpdesk', units.fac.id);
  await person('handlerFar', 'Help Handler Far', 'helpdesk', units.fac2.id);
  await person('manager', 'Help Manager', 'help_manager', units.fac.id);
  await person('rootManager', 'Help Root Manager', 'issues_root', units.top.id);
  await person('rootHandler', 'Help Root Handler', 'helpdesk', units.top.id);
  await access.reload(db);
  let offset = 0;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; }, now: () => Date.now() + offset };
  const routes = [];
  const jobs = new Map();
  const ctx = { ...w.ctx, auth: {}, jobs: { has: (k) => jobs.has(k), every: (name, opts2, fn) => jobs.set(name, { opts: opts2, fn }) } };
  const x = require('../../server/lib/issues').forCtx(ctx);
  x.clock = clock.now;
  require('../../server/api/issues').register((method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler, options });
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
      return { out, status: res.statusCode, headers, sent, options: r.options };
    } catch (err) {
      return { err, status: err.status, headers, options: r.options };
    }
  };
  const base = x.readSettings({
    ...x.config(),
    categories: x.config().categories.map((c) => ({ ...c, unitId: c.key === 'it' || c.key === 'building' ? units.fac.id : c.key === 'utilities' ? units.fac2.id : c.unitId })),
  });
  x.saveConfig(base);
  return { ...w, x, clock, call, routes, jobs, ctx, base };
}

async function issueChecks({ check, root }) {
  const R = require('../../server/lib/issues/rules');
  const { inspect, POLICIES } = require('../../server/lib/uploads');
  const w = await issuesWorld(root);
  const { x, db, ids, user, refused, clock, call, audits, mails, units } = w;
  const SEEN = [];
  const keep = (v) => {
    SEEN.push(JSON.stringify(v));
    return v;
  };
  const MARK = 'zz-secret-marker-zz';
  const draft = (extra = {}) => ({ category: 'it', place: 'Room 301', title: `Projector ${MARK}`, description: `Broken ${MARK}`, ...extra });
  const report = async (who = 'student', extra = {}) => {
    const out = await x.create(await user(who), draft(extra));
    keep(out);
    return out.issue;
  };
  const photo = async (who, name = 'p.webp') => (await x.upload(await user(who), testFiles.WEBP.lossy, name)).file;
  const sets = (v) => JSON.parse(JSON.stringify(v));
  try {
    await check('issues: the photo policy accepts WebP only and refuses the unsafe WebP samples and other types', async () => {
      assert.deepEqual(POLICIES.issuePhoto.types, ['webp']);
      assert.equal(POLICIES.issuePhoto.maxBytes, 5 * 1024 * 1024);
      assert.equal(POLICIES.issuePhoto.maxSide, 2560);
      assert.equal(inspect(testFiles.WEBP.lossy, 'issuePhoto').ext, 'webp');
      assert.equal(inspect(testFiles.WEBP.lossless, 'issuePhoto').ext, 'webp');
      for (const bad of [testFiles.WEBP.animated, testFiles.WEBP.withExif, testFiles.WEBP.withTail]) {
        assert.throws(() => inspect(bad, 'issuePhoto'), (err) => err.status >= 400 && err.status < 500);
      }
      for (const other of [testFiles.PDF.ok, testFiles.DOCX.ok, testFiles.PNG, testFiles.JPEG]) assert.throws(() => inspect(other, 'issuePhoto'), (err) => err.code === 'file_type_not_allowed');
      for (const bad of [testFiles.PDF.javascript, testFiles.DOCX.macro]) assert.throws(() => inspect(bad, 'issuePhoto'), (err) => err.status >= 400 && err.status < 500);
      const rules = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'upload-rules.js'), 'utf8');
      assert.ok(/issuePhoto: \{ files: \[\], photos: PHOTOS[^\n]*maxPhotoIn: 30 \* MB, maxBytes: 5 \* MB, maxSide: 2560, rulesKey: 'issues.photoRules'/.test(rules));
      const up = w.routes.find((r) => r.method === 'POST' && r.re.test('/api/issues/uploads'));
      assert.equal(up.options.upload, 'issuePhoto');
    });

    await check('issues: a photo upload is private to its owner, mode 0600, refuses non-WebP, and an account may keep 20 unused files', async () => {
      const student = await user('student');
      const up = await call('POST', '/api/issues/uploads', { user: student, body: testFiles.WEBP.lossy, headers: { 'x-file-name': 'wall.jpg.webp' } });
      assert.equal(up.status, 201, JSON.stringify(up.err && up.err.message));
      assert.match(up.out.file.id, /^ip_[a-f0-9]{32}$/);
      assert.equal(up.out.file.name, 'wall.webp');
      assert.equal(up.out.file.type, 'webp');
      const folder = path.join(w.tmp, 'uploads', 'step9', 'issues', ids.student);
      const hex = up.out.file.id.slice(3);
      assert.ok(fs.existsSync(path.join(folder, `${hex}.webp`)));
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(folder, `${hex}.webp`)).mode & 0o777, 0o600);
      const bad = await call('POST', '/api/issues/uploads', { user: student, body: testFiles.PDF.ok, headers: { 'x-file-name': 'a.pdf' } });
      assert.equal(bad.err.code, 'file_type_not_allowed');
      assert.equal((await call('POST', '/api/issues/uploads', { user: student, body: testFiles.WEBP.animated, headers: { 'x-file-name': 'a.webp' } })).status >= 400, true);
      const other = await user('student2');
      await refused(x.create(other, draft({ photoIds: [up.out.file.id] })), 'invalid_fields', 400);
      for (let i = 0; i < 19; i += 1) await photo('student3');
      assert.equal(await x.unusedCount(await user('student3')), 19);
      await photo('student3');
      await refused(x.upload(await user('student3'), testFiles.WEBP.lossy, 'x.webp'), 'too_many_files', 409);
      assert.ok((await x.upload(await user('admin'), testFiles.WEBP.lossy, 'x.webp')).file.id, 'any signed-in account may upload a photo to report');
    });

    await check('issues: a report needs a title and a place or room, an active category, own unused photos; priority is normal or urgent for the reporter; unknown keys are refused', async () => {
      const student = await user('student');
      const fields = async (body) => (await refused(x.create(student, body), 'invalid_fields', 400)).fields;
      assert.equal((await fields(draft({ title: ' ' }))).title, 'invalid');
      assert.equal((await fields(draft({ place: '', room: '' }))).place, 'required');
      assert.equal((await fields(draft({ category: 'nope' }))).category, 'invalid');
      assert.equal((await fields(draft({ priority: 'high' }))).priority, 'invalid');
      assert.equal((await fields(draft({ priority: 'low' }))).priority, 'invalid');
      assert.equal((await fields(draft({ campusId: 'ou_missing' }))).campusId, 'invalid');
      assert.equal((await fields(draft({ campusId: units.fac.id }))).campusId, 'invalid');
      assert.equal((await fields(draft({ building: 'b'.repeat(41) }))).building, 'invalid');
      assert.equal((await fields(draft({ title: 't'.repeat(121) }))).title, 'invalid');
      assert.equal((await fields(draft({ description: 'd'.repeat(3001) }))).description, 'invalid');
      assert.equal((await fields(draft({ photoIds: ['ip_nothing'] }))).photoIds, 'invalid');
      assert.equal((await fields(draft({ photoIds: Array.from({ length: 6 }, () => `ip_${'a'.repeat(32)}`) }))).photoIds, 'invalid');
      assert.equal((await fields(draft({ reporterId: 'x' }))).reporterId, 'unknown_setting');
      assert.equal((await fields(draft({ status: 'closed' }))).status, 'unknown_setting');
      const i = await report('student', { room: '301', building: 'A', campusId: units.campus.id, priority: 'urgent' });
      assert.match(i.ref, /^IS-[0-9A-HJKMNP-TV-Z]{8}$/);
      assert.equal(i.status, 'new');
      assert.equal(i.priority, 'urgent');
      assert.equal(Date.parse(i.dueAt) - Date.parse(i.createdAt), 4 * HOUR);
      assert.equal(i.reopened, 0);
      assert.equal(i.rating, null);
      const stored = await db.getIssue(i.id);
      assert.equal(stored.unitId, units.fac.id);
      assert.equal(stored.reporterId, ids.student);
      assert.equal(stored.campusId, units.campus.id);
      const normal = await report('student');
      assert.equal(Date.parse(normal.dueAt) - Date.parse(normal.createdAt), 72 * HOUR);
      const any = await x.create(await user('handler'), draft({ priority: 'low' }));
      assert.equal(Date.parse(any.issue.dueAt) - Date.parse(any.issue.createdAt), 168 * HOUR);
      const other = (await x.options(student)).categories.map((c) => c.key);
      assert.deepEqual(other.sort(), ['building', 'cleaning', 'it', 'other', 'safety', 'utilities']);
      assert.deepEqual((await x.options(student)).priorities, ['normal', 'urgent']);
      assert.equal((await x.options(student)).campuses.length, 1);
      const events = await db.listIssueEvents({ issueId: i.id });
      assert.deepEqual(events.map((e) => [e.what, e.to, e.by, e.internal]), [['created', 'new', ids.student, false]]);
    });

    await check('issues: who sees a report — the reporter (public events), handlers and managers of its unit; others, the admin and held or inactive accounts get 404', async () => {
      const i = await report('student');
      const photoFile = await photo('student');
      const withPhoto = (await x.create(await user('student'), draft({ photoIds: [photoFile.id] }))).issue;
      const mine = await x.view(await user('student'), i.id);
      assert.equal(mine.viewer.staff, false);
      assert.equal(mine.issue.reporter, undefined);
      assert.equal(mine.issue.unitId, undefined);
      const staff = await x.view(await user('handler'), i.id);
      assert.equal(staff.viewer.staff, true);
      assert.equal(staff.issue.reporter.name, 'Exam Student One');
      assert.ok(staff.issue.reporter.email.endsWith('@example.org'));
      assert.equal((await x.view(await user('manager'), i.id)).viewer.manager, true);
      assert.equal((await x.view(await user('rootManager'), i.id)).viewer.staff, true);
      for (const who of ['student2', 'handlerFar', 'admin', 'teacher', 'officer']) await refused(x.view(await user(who), i.id), 'not_found', 404);
      for (const who of ['student2', 'handlerFar', 'admin']) await refused(x.download(await user(who), withPhoto.id, photoFile.id), 'not_found', 404);
      await refused(x.view(await user('student'), 'iss_nothing'), 'not_found', 404);
      await refused(x.view(await user('student'), 'iss_00000000-0000-0000-0000-000000000000'), 'not_found', 404);
      const held = { ...(await user('student')), active: false };
      await refused(x.view(held, i.id), 'not_found', 404);
      await refused(x.create(held, draft()), 'not_found', 404);
      await refused(x.me(held, q()), 'not_found', 404);
      const heldStaff = { ...(await user('handler')), active: false };
      await refused(x.view(heldStaff, i.id), 'not_found', 404);
      await refused(x.assign(heldStaff, i.id, { version: 1, assigneeId: ids.handler }), 'not_found', 404);
      await refused(x.comment(held, i.id, { text: 'hello' }), 'not_found', 404);
      const dl = await x.download(await user('student'), withPhoto.id, photoFile.id);
      assert.equal(dl.mime, 'image/webp');
      const route = await call('GET', `/api/issues/${withPhoto.id}/photos/${photoFile.id}`, { user: await user('handler') });
      assert.equal(route.status, 200);
      assert.match(route.headers['content-disposition'], /^attachment/);
      assert.equal(route.headers['x-content-type-options'], 'nosniff');
      await refused(x.download(await user('student'), withPhoto.id, `ip_${'0'.repeat(32)}`), 'not_found', 404);
    });

    await check('issues: handlers take or assign a report to another handler of the unit, change status with a note, and every change is checked against the version', async () => {
      const i = await report('student');
      const h = await user('handler');
      await refused(x.assign(h, i.id, { version: 1, assigneeId: ids.handlerFar }), 'not_a_handler', 400);
      await refused(x.assign(h, i.id, { version: 1, assigneeId: ids.student }), 'not_a_handler', 400);
      await refused(x.assign(h, i.id, { version: 1, assigneeId: 'u-missing' }), 'not_a_handler', 400);
      await refused(x.assign(h, i.id, { assigneeId: ids.handler }), 'invalid_fields', 400);
      const a = (await x.assign(h, i.id, { version: i.version, assigneeId: ids.handler })).issue;
      assert.equal(a.status, 'assigned');
      assert.equal(a.assignee.id, ids.handler);
      await refused(x.assign(h, i.id, { version: i.version, assigneeId: ids.handler2 }), 'issue_changed', 409);
      const b = (await x.assign(h, i.id, { version: a.version, assigneeId: ids.handler2 })).issue;
      assert.equal(b.assignee.id, ids.handler2);
      await refused(x.setStatus(h, i.id, { version: b.version, status: 'waiting', text: '' }), 'note_required', 400);
      await refused(x.setStatus(h, i.id, { version: b.version, status: 'resolved', text: '' }), 'note_required', 400);
      await refused(x.setStatus(h, i.id, { version: b.version, status: 'rejected', text: '   ' }), 'note_required', 400);
      await refused(x.setStatus(h, i.id, { version: b.version, status: 'closed', text: 'x' }), 'invalid_fields', 400);
      await refused(x.setStatus(h, i.id, { version: b.version, status: 'new', text: 'x' }), 'invalid_fields', 400);
      const p = (await x.setStatus(h, i.id, { version: b.version, status: 'in_progress' })).issue;
      assert.equal(p.status, 'in_progress');
      await refused(x.setStatus(h, i.id, { version: p.version, status: 'in_progress' }), 'invalid_fields', 400);
      const wait = (await x.setStatus(h, i.id, { version: p.version, status: 'waiting', text: 'waiting for a part' })).issue;
      const done = (await x.setStatus(h, i.id, { version: wait.version, status: 'resolved', text: 'replaced the lamp' })).issue;
      assert.equal(done.status, 'resolved');
      assert.ok(done.resolvedAt);
      await refused(x.assign(h, i.id, { version: done.version, assigneeId: ids.handler }), 'closed', 409);
      const taken = await report('student');
      const self = (await x.setStatus(await user('handler2'), taken.id, { version: taken.version, status: 'in_progress' })).issue;
      assert.equal(self.assignee.id, ids.handler2, 'starting work takes the report');
      const rejected = await report('student');
      const no = (await x.setStatus(h, rejected.id, { version: rejected.version, status: 'rejected', text: 'not ours' })).issue;
      assert.equal(no.status, 'rejected');
      assert.ok(no.closedAt);
      await refused(x.setStatus(h, rejected.id, { version: no.version, status: 'in_progress' }), 'closed', 409);
      assert.ok(audits.some((e) => e.action === 'issue_rejected' && e.name === `${rejected.ref} ${units.fac.id}`));
      const mgr = await user('manager');
      const viaManager = await x.assign(mgr, (await report('student')).id, { version: 1, assigneeId: ids.handler });
      assert.equal(viaManager.issue.status, 'assigned');
      const moved = await x.assign(mgr, viaManager.issue.id, { version: viaManager.issue.version, assigneeId: ids.handler2 });
      const shownTo = (await x.view(await user('student'), moved.issue.id)).events.filter((e) => e.what === 'assigned');
      assert.deepEqual(shownTo.map((e) => e.to), [{ staff: true }, moved.issue.assignee.name]);
      assert.equal(typeof (await x.view(mgr, moved.issue.id)).events.filter((e) => e.what === 'assigned')[0].to, 'string');
    });

    await check('issues: internal notes and their photos never reach the reporter; the reporter cannot write internal notes; closed reports take no comments', async () => {
      const i = await report('student');
      const h = await user('handler');
      const s = await user('student');
      const internalPhoto = await photo('handler');
      const publicPhoto = await photo('handler');
      await refused(x.comment(s, i.id, { text: 'private?', internal: true }), 'invalid_fields', 400);
      await refused(x.comment(s, i.id, { text: ' ' }), 'invalid_fields', 400);
      await refused(x.comment(s, i.id, { text: 'x'.repeat(2001) }), 'invalid_fields', 400);
      await refused(x.comment(s, i.id, { text: 'hi', photoIds: Array.from({ length: 4 }, () => `ip_${'b'.repeat(32)}`) }), 'invalid_fields', 400);
      await x.comment(s, i.id, { text: `from the student ${MARK}` });
      const note = (await x.comment(h, i.id, { text: `internal ${MARK}`, internal: true, photoIds: [internalPhoto.id] })).event;
      assert.equal(note.internal, true);
      await x.comment(h, i.id, { text: 'we are looking', photoIds: [publicPhoto.id] });
      const seen = await x.view(s, i.id);
      assert.deepEqual(seen.events.map((e) => e.what), ['created', 'comment', 'comment']);
      assert.ok(seen.events.every((e) => !e.internal));
      assert.ok(!JSON.stringify(seen).includes(`internal ${MARK}`));
      assert.equal((await x.view(h, i.id)).events.length, 4);
      await refused(x.download(s, i.id, internalPhoto.id), 'not_found', 404);
      assert.equal((await x.download(s, i.id, publicPhoto.id)).mime, 'image/webp');
      assert.equal((await x.download(h, i.id, internalPhoto.id)).mime, 'image/webp');
      assert.equal(seen.events.find((e) => e.what === 'comment' && e.photos.length).by.staff, true, 'staff authors are not named to the reporter');
      await refused(x.comment(s, i.id, { text: 'hi', photoIds: [internalPhoto.id] }), 'invalid_fields', 400);
      const fresh = await x.view(h, i.id);
      const rejected = await x.setStatus(h, i.id, { version: fresh.issue.version, status: 'rejected', text: 'no' });
      assert.equal(rejected.issue.status, 'rejected');
      await refused(x.comment(s, i.id, { text: 'hello?' }), 'closed', 409);
      await refused(x.comment(h, i.id, { text: 'hello?' }), 'closed', 409);
      const c = await call('POST', `/api/issues/${(await report('student')).id}/comment`, { user: await user('student'), body: { text: 'ok' } });
      assert.equal(c.status, 200);
    });

    await check('issues: managers change priority (the due time is recomputed from the creation time) and reassign to any existing unit — the previous unit loses sight', async () => {
      const i = await report('student');
      const h = await user('handler');
      const m = await user('manager');
      await refused(x.setPriority(h, i.id, { version: i.version, priority: 'high' }), 'forbidden', 403);
      await refused(x.reassign(h, i.id, { version: i.version, unitId: units.fac2.id, text: 'move' }), 'forbidden', 403);
      await refused(x.setPriority(await user('handlerFar'), i.id, { version: i.version, priority: 'high' }), 'not_found', 404);
      await refused(x.setPriority(m, i.id, { version: i.version, priority: 'huge' }), 'invalid_fields', 400);
      const high = (await x.setPriority(m, i.id, { version: i.version, priority: 'high' })).issue;
      assert.equal(Date.parse(high.dueAt) - Date.parse(i.createdAt), 24 * HOUR);
      const urgent = (await x.setPriority(m, i.id, { version: high.version, priority: 'urgent' })).issue;
      assert.equal(Date.parse(urgent.dueAt) - Date.parse(i.createdAt), 4 * HOUR);
      const low = (await x.setPriority(m, i.id, { version: urgent.version, priority: 'low' })).issue;
      assert.equal(Date.parse(low.dueAt) - Date.parse(i.createdAt), 168 * HOUR);
      const view = await x.view(await user('student'), i.id);
      assert.ok(!view.events.some((e) => e.what === 'priority'), 'priority changes are internal');
      await refused(x.reassign(m, i.id, { version: low.version, unitId: 'ou_nothing', text: 'move' }), 'invalid_fields', 400);
      await refused(x.reassign(m, i.id, { version: low.version, unitId: units.fac.id, text: 'move' }), 'invalid_fields', 400);
      await refused(x.reassign(m, i.id, { version: low.version, unitId: units.fac2.id, text: '' }), 'note_required', 400);
      const taken = (await x.assign(h, i.id, { version: low.version, assigneeId: ids.handler })).issue;
      const moved = (await x.reassign(m, i.id, { version: taken.version, unitId: units.fac2.id, text: 'belongs to the other faculty' })).issue;
      assert.equal(moved.status, 'new');
      assert.equal((await db.getIssue(i.id)).unitId, units.fac2.id);
      assert.equal((await db.getIssue(i.id)).assigneeId, null);
      for (const who of ['handler', 'manager']) await refused(x.view(await user(who), i.id), 'not_found', 404);
      assert.equal((await x.view(await user('handlerFar'), i.id)).viewer.staff, true);
      assert.equal((await x.view(await user('rootManager'), i.id)).viewer.staff, true);
      assert.equal((await x.view(await user('student'), i.id)).issue.status, 'new');
      assert.equal(audits.filter((e) => e.action === 'issue_reassigned').pop().name, `${i.ref} ${units.fac.id} ${units.fac2.id}`);
      assert.ok(!JSON.stringify(audits).includes('belongs to'), 'the note stays out of the audit');
    });

    await check('issues: the office list filters in the database, pages with a total, is scoped to the unit, and lists overdue reports as overdue only while open', async () => {
      const h = await user('handler');
      const a = await report('student', { title: 'Alpha lamp' });
      const b = await report('student2', { title: 'Beta door', category: 'building', priority: 'urgent' });
      const far = await report('student', { category: 'utilities', title: 'Gamma water' });
      const all = await x.office(h, q());
      const refs = all.items.map((r) => r.ref);
      assert.ok(refs.includes(a.ref) && refs.includes(b.ref) && !refs.includes(far.ref));
      assert.ok(all.counts.new >= 2 && all.counts.open >= 2);
      assert.equal((await x.office(h, q({ q: 'beta' }))).items.length, 1);
      assert.equal((await x.office(h, q({ q: a.ref.toLowerCase() }))).items.length, 1);
      assert.equal((await x.office(h, q({ priority: 'urgent', category: 'building' }))).items[0].ref, b.ref);
      const none = await x.office(h, q({ assignee: 'none' }));
      assert.ok(none.total >= 2 && none.total <= all.total && none.items.every((r) => r.assignee === null));
      { const o = await x.office(h, q({ overdue: '1' })); assert.equal(o.total, 0, JSON.stringify(o.items)); }
      await refused(x.office(h, q({ unitId: units.fac2.id })), 'not_found', 404);
      await refused(x.office(h, q({ status: 'weird' })), 'invalid_fields', 400);
      await refused(x.office(h, q({ priority: 'weird' })), 'invalid_fields', 400);
      await refused(x.office(h, q({ from: '2026-13-40' })), 'invalid_fields', 400);
      await refused(x.office(await user('student'), q()), 'forbidden', 403);
      await refused(x.office(await user('admin'), q()), 'forbidden', 403);
      assert.equal((await x.office(await user('handlerFar'), q({ q: 'gamma' }))).items.length, 1);
      assert.equal((await x.office(await user('rootManager'), q({ q: 'gamma' }))).items.length, 1);
      const page = await x.office(h, q({ limit: 1, offset: 1 }));
      assert.equal(page.items.length, 1);
      assert.equal(page.total, all.total);
      assert.equal((await x.office(h, q({ limit: 5000 }))).items.length, all.items.length);
      assert.equal((await x.office(h, q({ overdue: '1' }))).total, 0);
      clock.add(5 * HOUR);
      const late = await x.office(h, q({ overdue: '1' }));
      assert.ok(late.items.some((r) => r.ref === b.ref && r.overdue === true) && !late.items.some((r) => r.ref === a.ref));
      assert.equal(late.counts.overdue, late.total);
      clock.add(80 * HOUR);
      assert.equal((await x.office(h, q({ overdue: 'true' }))).total, (await x.office(h, q({ overdue: '1' }))).total);
      const stillOpen = await x.office(h, q({ overdue: '1' }));
      assert.ok(stillOpen.items.every((r) => ['new', 'assigned', 'in_progress', 'waiting'].includes(r.status)));
      const inProgress = (await x.setStatus(h, a.id, { version: a.version, status: 'resolved', text: 'done' })).issue;
      assert.equal(inProgress.overdue, false, 'a resolved report is not overdue');
      assert.ok(!(await x.office(h, q({ overdue: '1' }))).items.some((r) => r.ref === a.ref));
      clock.reset();
      const day = x.today();
      assert.ok((await x.office(h, q({ from: day, to: day }))).total >= 3 - 1);
      assert.equal((await x.office(h, q({ from: '2001-01-01', to: '2001-01-02' }))).total, 0);
    });

    await check('issues: the handlers list holds only active handlers of the unit (≤ 20), and only handlers or managers of that unit may ask', async () => {
      const h = await user('handler');
      const list = (await x.handlers(h, q({ unitId: units.fac.id }))).items.map((r) => r.id).sort();
      assert.deepEqual(list, [ids.handler, ids.handler2, ids.manager, ids.rootHandler].sort());
      assert.ok(!list.includes(ids.handlerFar));
      assert.deepEqual((await x.handlers(h, q({ unitId: units.fac.id, q: 'two' }))).items.map((r) => r.id), [ids.handler2]);
      await refused(x.handlers(h, q({ unitId: units.fac2.id })), 'not_found', 404);
      await refused(x.handlers(h, q({})), 'invalid_fields', 400);
      await refused(x.handlers(await user('student'), q({ unitId: units.fac.id })), 'forbidden', 403);
      await db.updateUser(ids.handler2, { active: false });
      assert.ok(!(await x.handlers(h, q({ unitId: units.fac.id }))).items.some((r) => r.id === ids.handler2));
      await db.updateUser(ids.handler2, { active: true });
    });

    await check('issues: the reporter confirms a resolved report, or reopens it up to 3 times inside the window; reopening needs a note', async () => {
      const s = await user('student');
      const h = await user('handler');
      const i = await report('student');
      await refused(x.confirm(s, i.id, { version: i.version }), 'issue_changed', 409);
      await refused(x.reopen(s, i.id, { version: i.version, text: 'again' }), 'issue_changed', 409);
      let cur = i;
      for (let n = 1; n <= 3; n += 1) {
        cur = (await x.setStatus(h, i.id, { version: cur.version, status: 'resolved', text: `fixed ${n}` })).issue;
        await refused(x.reopen(await user('student2'), i.id, { version: cur.version, text: 'x' }), 'not_found', 404);
        await refused(x.reopen(s, i.id, { version: cur.version, text: '' }), 'invalid_fields', 400);
        await refused(x.reopen(s, i.id, { version: cur.version + 5, text: 'again' }), 'issue_changed', 409);
        cur = (await x.reopen(s, i.id, { version: cur.version, text: `still broken ${n}` })).issue;
        assert.equal(cur.status, 'in_progress');
        assert.equal(cur.reopened, n);
        assert.equal(cur.resolvedAt, null);
      }
      cur = (await x.setStatus(h, i.id, { version: cur.version, status: 'resolved', text: 'fixed again' })).issue;
      await refused(x.reopen(s, i.id, { version: cur.version, text: 'a fourth time' }), 'reopen_closed', 409);
      const closed = (await x.confirm(s, i.id, { version: cur.version })).issue;
      assert.equal(closed.status, 'closed');
      assert.ok(closed.closedAt);
      await refused(x.confirm(s, i.id, { version: closed.version }), 'issue_changed', 409);
      const w2 = await report('student');
      const r2 = (await x.setStatus(h, w2.id, { version: w2.version, status: 'resolved', text: 'ok' })).issue;
      clock.add(15 * DAY);
      await refused(x.reopen(s, w2.id, { version: r2.version, text: 'too late' }), 'reopen_closed', 409);
      assert.equal((await x.confirm(s, w2.id, { version: r2.version })).issue.status, 'closed');
      clock.reset();
      assert.deepEqual((await db.listIssueEvents({ issueId: w2.id })).map((e) => e.what), ['created', 'status', 'status']);
    });

    await check('issues: the reporter rates once, 1 to 5 with a note, within the window after the report is resolved or closed', async () => {
      const s = await user('student');
      const h = await user('handler');
      const i = await report('student');
      await refused(x.rate(s, i.id, { version: i.version, rating: 5 }), 'issue_changed', 409);
      const r = (await x.setStatus(h, i.id, { version: i.version, status: 'resolved', text: 'fixed' })).issue;
      await refused(x.rate(s, i.id, { version: r.version, rating: 0 }), 'invalid_fields', 400);
      await refused(x.rate(s, i.id, { version: r.version, rating: 6 }), 'invalid_fields', 400);
      await refused(x.rate(s, i.id, { version: r.version, rating: 4.5 }), 'invalid_fields', 400);
      await refused(x.rate(s, i.id, { version: r.version, rating: 4, note: 'n'.repeat(501) }), 'invalid_fields', 400);
      await refused(x.rate(await user('handler'), i.id, { version: r.version, rating: 5 }), 'not_found', 404);
      const rated = (await x.rate(s, i.id, { version: r.version, rating: 4, note: `quick ${MARK}` })).issue;
      assert.equal(rated.rating, 4);
      assert.ok(rated.ratedAt);
      await refused(x.rate(s, i.id, { version: rated.version, rating: 5 }), 'already_rated', 409);
      assert.equal((await x.view(h, i.id)).issue.ratingNote, `quick ${MARK}`);
      const events = await db.listIssueEvents({ issueId: i.id });
      assert.equal(events.find((e) => e.what === 'rated').text, '', 'the note is not copied into the timeline');
      const late = await report('student');
      const lr = (await x.setStatus(h, late.id, { version: late.version, status: 'resolved', text: 'fixed' })).issue;
      clock.add(31 * DAY);
      await refused(x.rate(s, late.id, { version: lr.version, rating: 5 }), 'rate_closed', 409);
      clock.reset();
      const rej = await report('student');
      const rr = (await x.setStatus(h, rej.id, { version: rej.version, status: 'rejected', text: 'no' })).issue;
      await refused(x.rate(s, rej.id, { version: rr.version, rating: 5 }), 'issue_changed', 409);
    });

    await check('issues: the close job closes resolved reports older than autoCloseDays with a system event; the cleanup job removes unused photos older than 24 hours', async () => {
      const jobs = require('../../server/lib/issues/jobs');
      const h = await user('handler');
      const old = await report('student');
      const oldR = (await x.setStatus(h, old.id, { version: old.version, status: 'resolved', text: 'ok' })).issue;
      clock.add(3 * DAY);
      const fresh = await report('student');
      const freshR = (await x.setStatus(h, fresh.id, { version: fresh.version, status: 'resolved', text: 'ok' })).issue;
      clock.add(5 * DAY);
      assert.ok((await jobs.close(x)).closed >= 1);
      assert.equal((await db.getIssue(old.id)).status, 'closed');
      assert.equal((await db.getIssue(fresh.id)).status, 'resolved');
      const ev = (await db.listIssueEvents({ issueId: old.id })).pop();
      assert.deepEqual([ev.what, ev.from, ev.to, ev.by], ['status', 'resolved', 'closed', 'system']);
      assert.equal((await db.getIssue(old.id)).version, oldR.version + 1);
      assert.equal(freshR.status, 'resolved');
      assert.deepEqual(await jobs.close(x), { closed: 0 });
      clock.reset();
      const s = await user('teacher');
      const loose = await photo('teacher');
      const used = await photo('teacher');
      await x.create(s, draft({ photoIds: [used.id] }));
      assert.deepEqual(await jobs.cleanup(x), { removed: 0 });
      clock.add(25 * HOUR);
      const removed = await jobs.cleanup(x);
      assert.ok(removed.removed >= 1);
      assert.equal(await x.files.meta(s.id, loose.id), null);
      assert.ok(await x.files.meta(s.id, used.id));
      clock.reset();
    });

    await check('issues: a clash on the reference retries with a new one (up to 3 times); the reference stays unique', async () => {
      const first = await report('student');
      const real = R.newRef;
      const given = [first.ref, first.ref, 'IS-ABCDEFGH'];
      R.newRef = () => given.shift() || real();
      try {
        const out = await x.create(await user('student'), draft());
        assert.equal(out.issue.ref, 'IS-ABCDEFGH');
        const dup = [first.ref, first.ref, first.ref];
        R.newRef = () => dup.shift() || real();
        await refused(x.create(await user('student'), draft()), 'try_again', 503);
      } finally {
        R.newRef = real;
      }
      assert.equal((await db.listIssues({ q: first.ref, limit: 10 })).length, 1);
      assert.equal((await db.getIssueByRef(first.ref.toLowerCase())).id, first.id);
      for (let i = 0; i < 200; i += 1) assert.match(R.newRef(), /^IS-[0-9A-HJKMNP-TV-Z]{8}$/);
    });

    await check('issues: settings are validated — unknown keys, SLA order and range, duplicate and unknown categories refused; a removed unit falls back to the root; the seed is the six categories', async () => {
      const cfg = JSON.parse(JSON.stringify(x.config()));
      const bad = async (mutate, field) => {
        const next = JSON.parse(JSON.stringify(cfg));
        mutate(next);
        const e = await refused(Promise.resolve().then(() => x.readSettings(next)), 'invalid_fields', 400);
        assert.ok(Object.keys(e.fields).some((k) => k.startsWith(field)), `${field} in ${JSON.stringify(e.fields)}`);
      };
      await bad((c) => { c.colour = 1; }, 'colour');
      await bad((c) => { c.categories[0].slaHours = { low: 10, normal: 20, high: 5, urgent: 1 }; }, 'categories.0.slaHours');
      await bad((c) => { c.categories[0].slaHours.urgent = 0; }, 'categories.0.slaHours');
      await bad((c) => { c.categories[0].slaHours.low = 2161; }, 'categories.0.slaHours');
      await bad((c) => { c.categories[1].key = c.categories[0].key; }, 'categories.1.key');
      await bad((c) => { c.categories[0].key = 'Bad Key'; }, 'categories.0.key');
      await bad((c) => { c.categories[0].unitId = 'ou_gone'; }, 'categories.0.unitId');
      await bad((c) => { c.categories[0].extra = 1; }, 'categories.0.extra');
      await bad((c) => { c.categories[0].name.en = 'n'.repeat(61); }, 'categories.0.name');
      await bad((c) => { c.categories[0].name.en = ''; }, 'categories.0.name');
      await bad((c) => { c.categories = []; }, 'categories');
      await bad((c) => { c.categories = Array.from({ length: 31 }, (_, i) => ({ ...c.categories[0], key: `k${i}x` })); }, 'categories');
      await bad((c) => { c.autoCloseDays = 0; }, 'autoCloseDays');
      await bad((c) => { c.reopenDays = 1.5; }, 'reopenDays');
      await bad((c) => { c.dailyLimit = 51; }, 'dailyLimit');
      await bad((c) => { c.rateDays = 'x'; }, 'rateDays');
      const next = JSON.parse(JSON.stringify(cfg));
      next.categories.push({ key: 'lab', name: { en: 'Labs', th: 'ห้องปฏิบัติการ' }, unitId: units.fac.id, slaHours: { low: 100, normal: 50, high: 20, urgent: 2 }, active: true });
      x.saveConfig(x.readSettings(next));
      assert.equal(x.categoryOf('lab').slaHours.urgent, 2);
      assert.ok(w.ctx.settings.getOverrides().issuesSetup.handled);
      const l = await report('student', { category: 'lab' });
      assert.equal(Date.parse(l.dueAt) - Date.parse(l.createdAt), 50 * HOUR);
      const tree = x.access.tree();
      const parked = JSON.parse(JSON.stringify(x.config()));
      parked.categories.find((c) => c.key === 'lab').unitId = units.dept.id;
      x.saveConfig(x.readSettings(parked));
      const ghost = { ...x.config(), categories: x.config().categories.map((c) => (c.key === 'lab' ? { ...c, unitId: 'ou_removed' } : c)) };
      w.ctx.settings.saveOverrides({ ...w.ctx.settings.getOverrides(), issues: ghost });
      assert.equal(x.categoryOf('lab').unitId, tree.rootId, 'a removed unit falls back to the root');
      x.saveConfig(w.base);
      const fresh = require('../../server/lib/issues/settings').defaults('ou_root');
      assert.deepEqual(fresh.categories.map((c) => c.key), ['it', 'building', 'utilities', 'cleaning', 'safety', 'other']);
      assert.ok(fresh.categories.every((c) => c.slaHours.low === 168 && c.slaHours.normal === 72 && c.slaHours.high === 24 && c.slaHours.urgent === 4 && c.unitId === 'ou_root'));
      assert.deepEqual([fresh.autoCloseDays, fresh.reopenDays, fresh.rateDays, fresh.dailyLimit], [7, 14, 30, 10]);
      const get = await call('GET', '/api/issues/settings', { user: await user('rootManager') });
      assert.equal(get.out.settings.categories.length, w.base.categories.length);
      for (const who of ['manager', 'handler', 'student', 'admin', 'rootHandler']) {
        assert.equal((await call('GET', '/api/issues/settings', { user: await user(who) })).status, 403, who);
        assert.equal((await call('POST', '/api/issues/settings', { user: await user(who), body: { ...w.base, password: 'x' } })).status, 403, who);
      }
      const set = await call('POST', '/api/issues/settings', { user: await user('rootManager'), body: { ...w.base, colour: 1, password: 'x' } });
      assert.equal(set.err.code, 'invalid_fields');
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'issues-office-settings.js'), 'utf8');
      assert.ok(page.includes('withProof') && page.includes("api('/issues/settings', { method: 'POST'"), 'the settings form sends the password');
    });

    await check('issues: notices carry the reference, status word or count only; the reporter hears of staff changes, handlers of new, assigned and overdue reports', async () => {
      const s = await user('student3');
      const h = await user('handler');
      const since = new Date(clock.now()).toISOString();
      const i = await report('student3', { title: `Leaky ${MARK}` });
      assert.deepEqual((await x.noticesFor(s, since)).filter((n) => n.kind === 'issue_update'), []);
      const staffNotes = await x.noticesFor(await user('handler2'), since);
      await x.assign(await user('manager'), i.id, { version: i.version, assigneeId: ids.handler });
      const cur = await db.getIssue(i.id);
      await x.setStatus(h, i.id, { version: cur.version, status: 'in_progress' });
      await x.comment(h, i.id, { text: `internal ${MARK}`, internal: true });
      await x.comment(h, i.id, { text: `public ${MARK}` });
      await x.comment(s, i.id, { text: 'me' });
      const mine = (await x.noticesFor(s, since)).filter((n) => n.kind === 'issue_update');
      assert.equal(mine.length, 2);
      assert.ok(mine.some((n) => n.title.en === `Problem report ${i.ref}: in progress`));
      assert.ok(mine.some((n) => n.title.en === `Problem report ${i.ref}: new reply`));
      assert.ok(mine.every((n) => n.href === `/issues?id=${i.id}` && n.title.th));
      assert.deepEqual((await x.noticesFor(await user('student2'), since)).filter((n) => n.kind === 'issue_update'), []);
      assert.ok(staffNotes.some((n) => n.kind === 'issue_new' && /new problem report/.test(n.title.en)));
      assert.ok(staffNotes.every((n) => n.kind !== 'issue_update'));
      const assigned = await report('student');
      await x.assign(await user('handler'), assigned.id, { version: assigned.version, assigneeId: ids.handler2 });
      const got = (await x.noticesFor(await user('handler2'), since)).filter((n) => n.kind === 'issue_assigned');
      assert.equal(got.length, 1);
      assert.ok(got[0].title.en.includes(assigned.ref));
      assert.deepEqual((await x.noticesFor(h, since)).filter((n) => n.kind === 'issue_assigned' && n.title.en.includes(assigned.ref)), [], 'nobody is told about their own assignment');
      assert.deepEqual((await x.noticesFor(await user('handlerFar'), since)).filter((n) => n.kind === 'issue_new' && /report/.test(n.title.en) && n.title.en.startsWith('0')), []);
      assert.equal((await x.noticesFor(h, since)).filter((n) => n.kind === 'issues_overdue').length, 0);
      clock.add(100 * HOUR);
      const overdue = (await x.noticesFor(h, new Date(clock.now() - 2 * DAY).toISOString())).filter((n) => n.kind === 'issues_overdue');
      assert.equal(overdue.length, 1);
      assert.match(overdue[0].title.en, /^\d+ problem reports? (is|are) overdue$/);
      clock.reset();
      assert.deepEqual(await x.noticesFor(await user('admin'), since), []);
      const everything = JSON.stringify([mine, staffNotes, got, overdue]);
      assert.ok(!everything.includes(MARK) && !everything.includes('Leaky') && !everything.includes('Projector'));
    });

    await check('issues: reports can be counted by unit and category in one call — totals, overdue, mean rating and mean hours; unit scope applies', async () => {
      const m = await user('manager');
      const s = await user('student');
      const h = await user('handler');
      const a = await report('student', { category: 'it' });
      const a1 = (await x.setStatus(h, a.id, { version: a.version, status: 'resolved', text: 'done' })).issue;
      await x.rate(s, a.id, { version: a1.version, rating: 5 });
      const rep = await x.report(m, q());
      const row = rep.rows.find((r) => r.unitId === units.fac.id && r.category === 'it');
      assert.ok(row.total >= 1 && row.ratingCount >= 1 && row.meanRating !== null && row.meanHours !== null);
      assert.ok(!rep.rows.some((r) => r.unitId === units.fac2.id));
      assert.ok((await x.report(await user('rootManager'), q())).rows.some((r) => r.unitId === units.fac2.id));
      await refused(x.report(h, q()), 'forbidden', 403);
      await refused(x.report(await user('admin'), q()), 'forbidden', 403);
      await refused(x.report(m, q({ unitId: units.fac2.id })), 'not_found', 404);
      const rows = await db.issueCounts({ unitIds: [units.fac.id], now: new Date().toISOString() });
      assert.ok(rows.every((r) => r.unitId === units.fac.id));
      assert.equal(rows.reduce((n, r) => n + r.count, 0), await db.countIssues({ unitIds: [units.fac.id] }));
      assert.equal((await db.issueCounts({ from: '2001-01-01T00:00:00Z', to: '2001-01-02T00:00:00Z' })).length, 0);
    });

    await check('issues: the admin role holds none of the new rights and may only report; every office write and settings route answers 403 or 404 for it', async () => {
      const admin = await user('admin');
      assert.equal(w.access.can(admin, 'issues.handle'), false);
      assert.equal(w.access.can(admin, 'issues.manage'), false);
      const i = await report('student');
      assert.deepEqual(await x.session(admin), { report: true, handling: false, office: false, root: false });
      for (const [method, url, body] of [
        ['POST', `/api/issues/${i.id}/assign`, { version: 1, assigneeId: ids.handler }], ['POST', `/api/issues/${i.id}/status`, { version: 1, status: 'in_progress' }],
        ['POST', `/api/issues/${i.id}/priority`, { version: 1, priority: 'high' }], ['POST', `/api/issues/${i.id}/reassign`, { version: 1, unitId: units.fac2.id, text: 'x' }],
      ]) {
        const r = await call(method, url, { user: admin, body });
        assert.ok(r.status === 403 || r.status === 404, url);
      }
      for (const url of ['/api/issues/office', '/api/issues/office/report', '/api/issues/settings']) assert.equal((await call('GET', url, { user: admin })).status, 403, url);
      assert.equal((await call('GET', '/api/issues/handlers', { user: admin, query: { unitId: units.fac.id } })).status, 403);
      const own = await call('POST', '/api/issues', { user: admin, body: draft() });
      assert.equal(own.status, 201);
      assert.equal((await call('GET', '/api/issues/me', { user: admin })).out.items.length, 1);
      assert.deepEqual(await x.session(await user('handler')), { report: true, handling: true, office: false, root: false });
      assert.deepEqual(await x.session(await user('manager')), { report: true, handling: true, office: true, root: false });
      assert.deepEqual(await x.session(await user('rootManager')), { report: true, handling: false, office: true, root: true });
      const heldHandler = { ...(await user('handler')), active: false };
      assert.deepEqual(await x.session(heldHandler), { report: false, handling: false, office: false, root: false });
    });

    await check('issues: rate limits answer 429; own list pages with a total and the limit is capped at 200', async () => {
      const burst = await user('student3');
      let last = null;
      for (let n = 0; n < 12; n += 1) last = await call('POST', '/api/issues', { user: burst, body: draft({ title: `burst ${n}` }) });
      assert.equal(last.status, 429);
      assert.equal(last.err.code === 'too_many_requests' || last.err.code === 'too_many_reports', true);
      const own = await x.me(burst, q({ limit: 1000 }));
      assert.ok(own.items.length <= 200 && own.total >= 10);
      const small = await x.me(burst, q({ limit: 3, offset: 2 }));
      assert.equal(small.items.length, 3);
      assert.equal(small.total, own.total);
      assert.equal((await x.me(burst, q({ status: 'done' }))).total, 0);
      assert.equal((await x.me(burst, q({ status: 'open' }))).total, own.total);
      await refused(x.me(burst, q({ status: 'weird' })), 'invalid_fields', 400);
      const comments = await user('student2');
      const target = await report('student2');
      let c = null;
      for (let n = 0; n < 32; n += 1) c = await call('POST', `/api/issues/${target.id}/comment`, { user: comments, body: { text: `c${n}` } });
      assert.equal(c.status, 429);
      const up = await user('student2');
      let u = null;
      for (let n = 0; n < 32; n += 1) u = await call('POST', '/api/issues/uploads', { user: up, body: testFiles.WEBP.lossy, headers: { 'x-file-name': 'a.webp' } });
      assert.ok(u.status === 429 || u.status === 409);
    });

    await check('issues: off = gone — the service is off, notices empty, no session key; jobs are registered under the feature; data stays and comes back', async () => {
      const i = await report('student');
      assert.ok(w.jobs.has('issues.close') && w.jobs.has('issues.cleanup'));
      assert.equal(w.jobs.get('issues.close').opts.feature, 'issues');
      assert.equal(w.jobs.get('issues.close').opts.minutes, 60);
      assert.equal(w.jobs.get('issues.cleanup').opts.minutes, 1440);
      assert.ok(w.routes.every((r) => r.options.feature === 'issues'), 'every route is tied to the feature');
      w.off.add('issues');
      try {
        assert.equal(x.on(), false);
        const r = await call('GET', '/api/issues/me', { user: await user('student') });
        assert.equal(r.status, 404);
        assert.equal((await call('GET', '/api/issues/office', { user: await user('handler') })).status, 404);
        assert.equal((await call('GET', '/api/issues/settings', { user: await user('rootManager') })).status, 404);
        assert.deepEqual(await x.noticesFor(await user('student'), new Date(Date.now() - DAY).toISOString()), []);
        assert.equal((await w.jobs.get('issues.close').fn()).skipped, 'off');
        assert.equal((await w.jobs.get('issues.cleanup').fn()).skipped, 'off');
      } finally {
        w.off.delete('issues');
      }
      assert.equal(x.on(), true);
      assert.equal((await x.view(await user('student'), i.id)).issue.ref, i.ref);
      assert.ok((await x.me(await user('student'), q())).total > 0);
      for (const k of ['issues.handle', 'issues.manage']) assert.equal(require('../../server/lib/permissions').byKey.get(k).feature, 'issues');
    });

    await check('issues: no marker text — title, description, comments, notes, rating notes — reaches notices, audit entries, mails or case payloads; the session answer holds four flags only', async () => {
      const text = JSON.stringify([audits, mails]);
      assert.ok(!text.includes(MARK) && !text.includes('Projector') && !text.includes('Leaky'));
      assert.ok(SEEN.length > 5);
      const i = await report('student', { title: `Another ${MARK}`, description: MARK });
      const m = await user('manager');
      const moved = await x.reassign(m, i.id, { version: i.version, unitId: units.fac2.id, text: `note ${MARK}` });
      assert.equal(moved.issue.status, 'new');
      assert.ok(!JSON.stringify([audits, mails]).includes(MARK));
      const s = await x.session(await user('student'));
      assert.deepEqual(Object.keys(s).sort(), ['handling', 'office', 'report', 'root']);
    });

    await check('issues: i18n keys exist in English and Thai, pages build text with textContent only, the pages and menu rows are registered', async () => {
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const need = ['error.code.too_many_reports', 'issues.pageTitle', 'issues.officeTitle', 'issues.nav', 'issues.navOffice', 'issues.photoRules', 'issues.error.issue_changed', 'issues.error.reopen_closed',
        'issues.error.already_rated', 'issues.error.rate_closed', 'issues.error.not_a_handler', 'issues.error.note_required', 'issues.error.closed', 'issues.error.too_many_files',
        'admin.audit.issues_settings_changed', 'admin.audit.issue_reassigned', 'admin.audit.issue_rejected'];
      for (const k of need) assert.ok(en[k] && th[k], k);
      for (const s of R.STATUSES) assert.ok(en[`issues.status.${s}`] && th[`issues.status.${s}`], s);
      for (const p of R.PRIORITIES) assert.ok(en[`issues.priority.${p}`] && th[`issues.priority.${p}`], p);
      for (const f of ['issues.js', 'issues-office.js', 'issues-office-settings.js', 'issues-common.js', 'issues-detail.js']) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
        assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(src), `${f} builds no HTML from text`);
      }
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.ok(menus.includes("id: 'issues', href: '/issues', icon: 'alert', label: 'issues.nav'") && menus.includes("id: 'issues-office', href: '/issues-office', icon: 'clipboard', label: 'issues.navOffice'"));
      const shell = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'app-shell.js'), 'utf8');
      assert.ok(shell.includes("'/issues'") && shell.includes("'/issues-office'"));
      const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
      assert.ok(index.includes("'/issues': { view: 'issues'") && index.includes("'/issues-office': { view: 'issues-office'"));
      for (const page of ['issues', 'issues-office']) assert.ok(fs.existsSync(path.join(root, 'views', `${page}.html`)));
      const guard = fs.readFileSync(path.join(root, 'server', 'lib', 'demo-guard.js'), 'utf8');
      assert.ok(guard.includes('issues\\/settings'));
    });

    await check('issues: specific routes are registered before the report id, and every route is tied to the feature', async () => {
      const detail = w.routes.findIndex((r) => r.method === 'GET' && r.keys.length === 1 && r.keys[0] === 'id');
      assert.ok(detail > 0);
      for (const p of ['/api/issues/options', '/api/issues/me', '/api/issues/office', '/api/issues/handlers', '/api/issues/settings', '/api/issues/office/report']) {
        const first = w.routes.findIndex((r) => r.method === 'GET' && r.re.test(p));
        assert.ok(first >= 0 && first < detail, p);
      }
      assert.ok(sets(w.routes.map((r) => r.options.feature)).every((f) => f === 'issues'));
    });
  } finally {
    w.cleanup();
  }
}

async function issueScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const total = Math.max(10000, students * 10);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`issues scale (postgres): ${total} reports from ${students} students — a unit list, a count, the overdue filter, issueCounts and the photo lookup are one query each`, async () => {
      await client.query(`INSERT INTO scx_issues (id, ref, reporter_id, category, unit_id, title, priority, status, due_at, created_at, updated_at, photo_ids, rating, resolved_at)
        SELECT 'iss_' || $1 || '_' || n, 'IS-' || upper(substr(md5($1), 1, 2)) || lpad(n::text, 6, '0'), $1 || 'u' || (n % $3::int), (ARRAY['it','building','utilities','cleaning','safety','other'])[1 + n % 6],
          'ou_' || $1 || (n % 20), 'Report ' || n, (ARRAY['low','normal','high','urgent'])[1 + n % 4], (ARRAY['new','assigned','in_progress','waiting','resolved','closed','rejected'])[1 + n % 7],
          now() + ((n % 9) - 4) * interval '1 day', now() - (n % 90) * interval '1 day', now(), CASE WHEN n % 50 = 0 THEN jsonb_build_array('ip_' || $1 || n) ELSE '[]'::jsonb END,
          CASE WHEN n % 7 IN (4, 5) THEN 1 + n % 5 END, CASE WHEN n % 7 IN (4, 5) THEN now() - interval '1 day' END
        FROM generate_series(1, $2::int) n`, [tag, total, students]);
      await client.query('ANALYZE scx_issues');
      const unit = `ou_${tag}3`;
      const list = await counted(() => db.listIssues({ unitIds: [unit], status: ['new', 'assigned'], limit: 50, offset: 0 }));
      assert.equal(list.n, 1);
      assert.equal(list.out.length, 50);
      const count = await counted(() => db.countIssues({ unitIds: [unit], overdueAt: new Date().toISOString() }));
      assert.equal(count.n, 1);
      const late = await counted(() => db.listIssues({ unitIds: [unit], overdueAt: new Date().toISOString(), limit: 50 }));
      assert.equal(late.n, 1);
      assert.ok(late.out.every((i) => ['new', 'assigned', 'in_progress', 'waiting'].includes(i.status) && Date.parse(i.dueAt) < Date.now()));
      const counts = await counted(() => db.issueCounts({ unitIds: [unit], now: new Date().toISOString() }));
      assert.equal(counts.n, 1);
      assert.ok(counts.out.length >= 1 && counts.out.every((r) => r.unitId === unit));
      const mine = await counted(() => db.listIssues({ reporterId: `${tag}u7`, limit: 50 }));
      assert.equal(mine.n, 1);
      const use = await counted(() => db.issuePhotoUse({ ids: [`ip_${tag}50`, `ip_${tag}51`] }));
      assert.equal(use.n, 1);
      assert.deepEqual(use.out, [`ip_${tag}50`]);
    });
  } finally {
    await client.query('DELETE FROM scx_issues WHERE id LIKE $1', [`iss_${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { issueChecks, issueScaleChecks, issuesWorld };
