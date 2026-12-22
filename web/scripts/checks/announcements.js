'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const BODY_MARK = 'BODY-MARKER-55120 private text';

async function announcementWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.createRole({ id: 'news_office', name: { en: 'News office', th: 'งานข่าว' }, permissions: ['announcements.post'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home, role = 'staff') => (await db.createUser({
    studentId: `an${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role, orgUnitId: home, roles,
  })).id;
  ids.poster = await person('Faculty Poster', [{ roleId: 'news_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.poster2 = await person('Faculty Poster Two', [{ roleId: 'news_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.posterFar = await person('Far Poster', [{ roleId: 'news_office', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.posterDept = await person('Department Poster', [{ roleId: 'news_office', scopeUnitId: units.dept.id }], units.dept.id);
  ids.content = await person('Content Root', [{ roleId: 'staff', scopeUnitId: units.top.id }], units.top.id);
  ids.adminOnly = await person('Admin Only', [{ roleId: 'admin', scopeUnitId: units.top.id }], units.top.id);
  ids.student4 = await person('Exam Student Four', [{ roleId: 'student', scopeUnitId: units.dept.id }], units.dept.id, 'student');
  await access.reload(db);
  const cur = { id: 'cur_ann_1', code: 'ANN-CUR-1', unitId: units.dept.id, name: { en: 'Curriculum One', th: 'หลักสูตรหนึ่ง' }, degree: {}, year: 2024, totalCredits: 120, categories: [], courses: [], active: true };
  await db.saveCurriculum(cur);
  const record = (key, open) => db.saveStudentRecord({ userId: ids[key], open, sealed: '' }, { expectedVersion: 0 });
  await record('student', { 'admission.year': 2024, curriculumId: cur.id });
  await record('student2', { 'admission.year': 2023, curriculumId: cur.id });
  await record('student3', { 'admission.year': 2024 });
  const { createAnnouncements } = require('../../server/lib/announcements');
  const x = createAnnouncements({ db, settings: w.settings, access, features: w.features, log: { warn() {}, error() {}, log() {} } });
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null };
  require('../../server/api/announcements').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const headers = {};
    const res = { statusCode: 200, writeHead(status, h) { this.statusCode = status; Object.assign(headers, h); }, end(b) { this.body = b; } };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode, res, headers };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const routed = require('../../server/lib/announcements').forCtx(ctx);
  routed.clock = () => x.clock();
  return { ...w, x, routed, call, routeCtx: ctx, cur };
}

async function announcementsChecks({ check, root }) {
  const w = await announcementWorld(root);
  const { x, db, ids, user, refused, units, audits, call, routeCtx } = w;
  const attention = require('../../server/lib/attention').forCtx(routeCtx);
  const groups = (over) => ({ kind: 'groups', roles: [], unitIds: [], admitYears: [], sectionIds: [], curriculumIds: [], ...over });
  const post = async (who, over = {}) => (await x.createAnnouncement(await user(who), { titleTh: 'ประกาศ', titleEn: 'Notice', bodyEn: BODY_MARK, ...over })).announcement;
  const seen = async (who) => (await x.mine(await user(who), q())).items.map((a) => a.id);
  try {
    const sec = await w.section('EX101', { teachers: ['teacher'], students: ['student', 'student2'] });

    await check('announcements: who posts — announcements.post holders only to groups inside their units, never everyone; admin and students refused; staff.content root may post to everyone; a protected-rights pause does not stop reading or posting', async () => {
      await refused(x.createAnnouncement(await user('poster'), { titleEn: 'All', titleTh: 'ทุกคน', audience: { kind: 'everyone' } }), 'everyone_not_allowed', 400);
      await refused(x.createAnnouncement(await user('poster'), { titleEn: 'All', titleTh: 'ทุกคน' }), 'everyone_not_allowed', 400);
      await refused(x.createAnnouncement(await user('poster'), { titleEn: 'Far', titleTh: 'ไกล', audience: groups({ unitIds: [units.dept2.id] }) }), 'audience_outside_scope', 400);
      await refused(x.createAnnouncement(await user('posterDept'), { titleEn: 'Up', titleTh: 'บน', audience: groups({ unitIds: [units.fac.id] }) }), 'audience_outside_scope', 400);
      await refused(x.createAnnouncement(await user('poster'), { titleEn: 'Roles only', titleTh: 'บทบาท', audience: groups({ roles: ['student'] }) }), 'audience_invalid', 400);
      await refused(x.createAnnouncement(await user('poster'), { titleEn: 'Bad', titleTh: 'ผิด', audience: groups({ unitIds: [units.dept.id], extra: 1 }) }), 'audience_invalid', 400);
      await refused(x.createAnnouncement(await user('admin'), { titleEn: 'Admin', titleTh: 'แอดมิน' }), 'forbidden', 403);
      await refused(x.createAnnouncement(await user('adminOnly'), { titleEn: 'Admin', titleTh: 'แอดมิน' }), 'forbidden', 403);
      await refused(x.createAnnouncement(await user('student'), { titleEn: 'Me', titleTh: 'ฉัน' }), 'forbidden', 403);
      await refused(x.createAnnouncement(await user('poster'), { titleEn: 'x', titleTh: 'x', audience: groups({ unitIds: [units.dept.id] }), colour: 'red' }), 'invalid_fields', 400);
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id] }) });
      assert.equal(a.unitId, units.fac.id);
      assert.equal(a.fanout, 'done');
      const b = await post('content');
      assert.equal(b.audience.kind, 'everyone');
      assert.equal(b.unitId, units.top.id);
      assert.equal(b.fanout, 'none');
      w.access.useHolds((u) => ([ids.student, ids.poster, ids.content].includes(u.id) ? Date.now() + 3600e3 : 0));
      try {
        assert.ok((await seen('student')).includes(b.id));
        assert.equal((await post('poster', { audience: groups({ unitIds: [units.dept.id] }) })).fanout, 'done');
        assert.equal((await post('content')).audience.kind, 'everyone');
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('announcements: audience — OR inside a list, AND across lists (units × roles × years × curricula), sections give their students and teachers', async () => {
      const ex = (aud) => x.expand(aud);
      const people = async (aud) => (await db.announcementAudience({ audience: ex(aud), limit: 2000 })).sort();
      const id = (k) => ids[k];
      const dept = await people(groups({ unitIds: [units.dept.id], roles: ['student'] }));
      assert.deepEqual(dept, [id('student'), id('student2'), id('student3'), id('student4')].sort());
      const both = await people(groups({ unitIds: [units.dept.id, units.dept2.id], roles: ['student'] }));
      assert.ok(both.includes(id('far')) && both.includes(id('student')));
      assert.deepEqual(await people(groups({ unitIds: [units.dept.id], admitYears: [2024] })), [id('student'), id('student3')].sort());
      assert.deepEqual(await people(groups({ unitIds: [units.dept.id], admitYears: [2023, 2024], curriculumIds: [w.cur.id] })), [id('student'), id('student2')].sort());
      assert.deepEqual(await people(groups({ sectionIds: [sec.id] })), [id('student'), id('student2'), id('teacher')].sort());
      assert.deepEqual(await people(groups({ sectionIds: [sec.id], roles: ['teacher'] })), [id('teacher')]);
      assert.deepEqual(await people(groups({ curriculumIds: [w.cur.id], roles: ['teacher'] })), []);
      assert.equal(await db.countAnnouncementAudience({ audience: ex(groups({ unitIds: [units.fac.id], roles: ['student'] })) }), 4);
      const count = await x.audienceCount(await user('poster'), { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }) });
      assert.equal(count.count, 4);
      await refused(x.audienceCount(await user('posterFar'), { audience: groups({ unitIds: [units.dept.id] }) }), 'audience_outside_scope', 400);
      const o = await x.audienceOptions(await user('poster'), q({ q: 'EX101' }));
      assert.ok(o.units.every((u) => [units.fac.id, units.dept.id].includes(u.id)));
      assert.ok(o.sections.some((s) => s.id === sec.id));
      assert.equal(o.everyone, false);
      assert.equal((await x.audienceOptions(await user('content'), q())).everyone, true);
    });

    await check('announcements: home, bell and list show only the own audience; others get 404 on the detail; a section audience reaches its teacher', async () => {
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }), titleEn: 'Dept students' });
      const s = await post('poster', { audience: groups({ sectionIds: [sec.id] }), titleEn: 'Section' });
      assert.ok((await seen('student')).includes(a.id));
      assert.ok(!(await seen('far')).includes(a.id));
      assert.ok(!(await seen('teacher')).includes(a.id));
      assert.ok((await seen('teacher')).includes(s.id));
      assert.ok(!(await seen('student3')).includes(s.id));
      await refused(x.detail(await user('far'), a.id), 'not_found', 404);
      const { listFor } = require('../../server/lib/announcements');
      assert.ok((await listFor({ db, settings: w.settings }, await user('student'), 50)).some((y) => y.id === a.id));
      assert.ok(!(await listFor({ db, settings: w.settings }, await user('far'), 50)).some((y) => y.id === a.id));
      assert.ok(!(await db.listAnnouncements({ limit: 100 })).some((y) => y.id === a.id || y.id === s.id));
      const list = await call('GET', '/api/announcements', { user: await user('far') });
      assert.equal(list.status, 200);
      assert.ok(!list.out.items.some((y) => y.id === a.id));
      assert.deepEqual(list.out.announcements, list.out.items);
    });

    await check('announcements: read once and acknowledge once, only recipients of a required acknowledgement; the attention item appears and goes after acknowledging', async () => {
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }), requireAck: true, ackBy: w.isoDay(5) });
      const stu = await user('student');
      const before = await attention.list(stu);
      assert.ok(before.some((i) => i.kind === 'announcement_ack' && i.id === a.id && i.href === `/announcements?id=${a.id}`));
      assert.ok(!JSON.stringify(before).includes(BODY_MARK));
      const r1 = await call('POST', `/api/announcements/${a.id}/read`, { user: stu });
      const r2 = await call('POST', `/api/announcements/${a.id}/read`, { user: stu });
      assert.equal(r1.out.readAt, r2.out.readAt);
      const k1 = await call('POST', `/api/announcements/${a.id}/ack`, { user: stu });
      assert.equal(k1.status, 200);
      const k2 = await call('POST', `/api/announcements/${a.id}/ack`, { user: stu });
      assert.equal(k1.out.ackAt, k2.out.ackAt);
      assert.ok(!(await attention.list(stu)).some((i) => i.id === a.id));
      const plain = await post('content', { titleEn: 'Plain' });
      assert.equal((await call('POST', `/api/announcements/${plain.id}/ack`, { user: stu })).code, 'not_recipient');
      assert.equal((await call('POST', `/api/announcements/${a.id}/ack`, { user: await user('far') })).status, 404);
      const detail = await x.detail(stu, a.id);
      assert.equal(detail.announcement.ackAt, k1.out.ackAt);
      assert.equal((await x.session(await user('student2'))).unacked >= 1, true);
      await db.updateUser(ids.student2, { active: false });
      await refused(x.acknowledge(await user('student2'), a.id), 'not_found', 404);
      await db.updateUser(ids.student2, { active: true });
      const sent = (await x.sentList(await user('poster'), q({ mine: '1' }))).items.find((y) => y.id === a.id);
      assert.deepEqual([sent.readCount, sent.ackCount, sent.audienceCount], [1, 1, 4]);
    });

    await check('announcements: editing — text only while nobody acknowledged, audience and acknowledgement never; withdraw keeps rows and hides it; delete only for everyone posts nobody read', async () => {
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }), requireAck: true });
      const poster = await user('poster');
      const e1 = await x.updateAnnouncement(poster, a.id, { version: a.version, titleEn: 'Notice v2', titleTh: 'ประกาศ 2', bodyEn: BODY_MARK });
      assert.ok(e1.announcement.editedAt);
      await refused(x.updateAnnouncement(poster, a.id, { version: a.version, titleEn: 'Old', titleTh: 'เก่า' }), 'announcement_changed', 409);
      await refused(x.updateAnnouncement(poster, a.id, { titleEn: 'x', titleTh: 'x', audience: groups({ unitIds: [units.fac.id] }) }), 'audience_locked', 409);
      await refused(x.updateAnnouncement(poster, a.id, { titleEn: 'x', titleTh: 'x', requireAck: false }), 'audience_locked', 409);
      await refused(x.updateAnnouncement(await user('poster2'), a.id, { titleEn: 'x', titleTh: 'x' }), 'forbidden', 403);
      await refused(x.updateAnnouncement(await user('posterFar'), a.id, { titleEn: 'x', titleTh: 'x' }), 'not_found', 404);
      await x.acknowledge(await user('student'), a.id);
      await refused(x.updateAnnouncement(poster, a.id, { titleEn: 'Changed', titleTh: 'เปลี่ยน' }), 'has_acknowledgements', 409);
      const keep = await x.updateAnnouncement(poster, a.id, { titleEn: 'Notice v2', titleTh: 'ประกาศ 2', bodyEn: BODY_MARK, important: true });
      assert.equal(keep.announcement.important, true);
      await refused(x.deleteAnnouncement(poster, a.id, {}), 'has_readers', 409);
      const cur = await db.getAnnouncement(a.id);
      await refused(x.withdrawAnnouncement(poster, a.id, {}), 'invalid_fields', 400);
      const wd = await x.withdrawAnnouncement(poster, a.id, { version: cur.version });
      assert.equal(wd.announcement.status, 'withdrawn');
      assert.equal(await db.countAnnouncementPeople({ id: a.id }), 4);
      assert.ok(!(await seen('student')).includes(a.id));
      await refused(x.detail(await user('student'), a.id), 'withdrawn', 409);
      await refused(x.updateAnnouncement(poster, a.id, { titleEn: 'x', titleTh: 'x' }), 'withdrawn', 409);
      const open = await post('content', { titleEn: 'Read me' });
      await x.markRead(await user('student'), open.id);
      await refused(x.deleteAnnouncement(await user('content'), open.id, {}), 'has_readers', 409);
      const fresh = await post('content', { titleEn: 'Delete me' });
      assert.deepEqual(await x.deleteAnnouncement(await user('content'), fresh.id, {}), { ok: true });
      assert.equal(await db.getAnnouncement(fresh.id), null);
      assert.equal((await call('POST', `/api/staff/announcements/${fresh.id}/delete`, { user: await user('content'), body: {} })).status, 404);
    });

    await check('announcements: who read — the poster, root content staff and posters over the unit see the people list; other units, students and admins get 404; the CSV is audited with ids and a count only', async () => {
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }) });
      await x.markRead(await user('student'), a.id);
      for (const who of ['poster', 'poster2', 'content']) {
        const p = await x.people(await user(who), a.id, q());
        assert.equal(p.total, 4);
      }
      assert.equal((await x.people(await user('poster'), a.id, q({ state: 'read' }))).total, 1);
      assert.equal((await x.people(await user('poster'), a.id, q({ state: 'unread', q: 'Four' }))).total, 1);
      await refused(x.people(await user('poster'), a.id, q({ state: 'nope' })), 'invalid_fields', 400);
      for (const who of ['posterFar', 'posterDept', 'student', 'admin', 'adminOnly']) await refused(x.people(await user(who), a.id, q()), 'not_found', 404);
      const csv = await call('GET', `/api/staff/announcements/${a.id}/people.csv`, { user: await user('poster') });
      assert.equal(csv.status, 200);
      assert.match(String(csv.res.body), /Exam Student One/);
      assert.equal(csv.headers['Cache-Control'], 'no-store');
      const row = audits.filter((e) => e.action === 'announcement_people_exported').pop();
      assert.equal(row.name, `${a.id} 4`);
      assert.equal((await x.people(await user('poster'), a.id, q({ limit: 9999 }))).items.length, 4);
    });

    await check('announcements: fan-out — a group audience stays hidden until every recipient row is written in chunks, the audience is frozen at publish', async () => {
      const R = require('../../server/lib/announcements/rules');
      const extra = [];
      for (let i = 0; i < 6; i += 1) {
        extra.push((await db.createUser({ studentId: `fan${i}${crypto.randomBytes(2).toString('hex')}`, email: `fan${i}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `Fan ${i}`, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] })).id);
      }
      await w.access.reload(db);
      const row = {
        id: `ann_${crypto.randomUUID()}`, title: { en: 'Chunked', th: 'เป็นชุด' }, body: null, important: false, publishedAt: new Date().toISOString(), unitId: units.fac2.id,
        audience: groups({ unitIds: [units.dept2.id], roles: ['student'] }), requireAck: false, ackBy: null, expiresOn: null, status: 'published', fanout: 'pending', fanoutAfter: '',
        audienceCount: 7, createdBy: ids.posterFar,
      };
      const saved = await db.saveAnnouncement(row, { expectedVersion: 0 });
      assert.ok(!(await seen('far')).includes(saved.id));
      const realChunk = R.CHUNK;
      const orig = db.announcementAudience;
      db.announcementAudience = (o) => orig({ ...o, limit: 3 });
      R.CHUNK = 3;
      try {
        let cur = await x.fanoutOne(saved, 1);
        assert.equal(cur.fanout, 'pending');
        assert.ok(!(await seen('far')).includes(saved.id));
        cur = await x.fanoutOne(cur, 10);
        assert.equal(cur.fanout, 'done');
      } finally {
        db.announcementAudience = orig;
        R.CHUNK = realChunk;
      }
      assert.ok((await seen('far')).includes(saved.id));
      assert.equal((await db.getAnnouncement(saved.id)).audienceCount, 7);
      const late = (await db.createUser({ studentId: `late${crypto.randomBytes(2).toString('hex')}`, email: `late${crypto.randomBytes(3).toString('hex')}@example.org`, name: 'Late Joiner', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept2.id, roles: [{ roleId: 'student', scopeUnitId: units.dept2.id }] })).id;
      await w.access.reload(db);
      assert.ok(!(await x.mine(await db.findUserById(late), q())).items.some((y) => y.id === saved.id));
      const job = await x.runFanout();
      assert.equal(job.pending, 0);
    });

    await check('announcements: idempotency — the same key gives one row, another body with the key 409; the daily post limit answers 429; limit is capped at 200', async () => {
      const key = crypto.randomBytes(12).toString('hex');
      const body = { titleTh: 'ซ้ำ', titleEn: 'Twice', audience: groups({ unitIds: [units.dept.id] }), idemKey: key };
      const one = await x.createAnnouncement(await user('poster'), body);
      const two = await x.createAnnouncement(await user('poster'), body);
      assert.equal(one.announcement.id, two.announcement.id);
      assert.equal(two.existing, true);
      await refused(x.createAnnouncement(await user('poster'), { ...body, titleEn: 'Other' }), 'idempotency_mismatch', 409);
      await refused(x.createAnnouncement(await user('poster2'), body), 'idempotency_mismatch', 409);
      const via = await call('POST', '/api/staff/announcements', { user: await user('poster'), body });
      assert.equal(via.status, 200);
      await refused(x.createAnnouncement(await user('poster'), { ...body, idemKey: 'short' }), 'invalid_fields', 400);
      w.settings.saveOverrides({ ...w.settings.getOverrides(), announcements: { maxAudienceItems: 20, ackReminderDays: 3, defaultExpiryDays: 60, postsPerDay: 1 } });
      await refused(x.createAnnouncement(await user('poster'), { titleTh: 'เกิน', titleEn: 'Over', audience: groups({ unitIds: [units.dept.id] }) }), 'too_many_posts', 429);
      w.settings.saveOverrides({ ...w.settings.getOverrides(), announcements: { maxAudienceItems: 1, ackReminderDays: 3, defaultExpiryDays: 60, postsPerDay: 100 } });
      await refused(x.createAnnouncement(await user('poster'), { titleTh: 'มาก', titleEn: 'Many', audience: groups({ unitIds: [units.dept.id], roles: ['student'] }) }), 'audience_invalid', 400);
      w.settings.saveOverrides({ ...w.settings.getOverrides(), announcements: { maxAudienceItems: 20, ackReminderDays: 3, defaultExpiryDays: 60, postsPerDay: 100 } });
      const page = x.pageOf(q({ limit: 9999 }));
      assert.equal(page.limit, 200);
      await refused(x.createAnnouncement(await user('poster'), { titleTh: 'วัน', titleEn: 'Day', audience: groups({ unitIds: [units.dept.id] }), expiresOn: w.isoDay(-1) }), 'invalid_fields', 400);
      await refused(x.createAnnouncement(await user('poster'), { titleTh: 'วัน', titleEn: 'Day', audience: groups({ unitIds: [units.dept.id] }), ackBy: w.isoDay(3) }), 'invalid_fields', 400);
      await refused(x.createAnnouncement(await user('poster'), { titleTh: 'วัน', titleEn: 'Day', audience: groups({ unitIds: [units.dept.id] }), requireAck: true, ackBy: w.isoDay(30), expiresOn: w.isoDay(10) }), 'invalid_fields', 400);
    });

    await check('announcements: notices — a due acknowledgement reminds the recipient, overdue counts reach the poster, both with dates and counts only', async () => {
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }), requireAck: true, ackBy: w.isoDay(1) });
      const since = Date.now() - 30 * 864e5;
      const mine = await x.noticesFor(await user('student3'), since);
      const due = mine.find((n) => n.kind === 'announcement_ack_due' && n.href === `/announcements?id=${a.id}`);
      assert.ok(due);
      const stored = await db.getAnnouncement(a.id);
      await db.saveAnnouncement({ ...stored, ackBy: w.isoDay(-1) }, { expectedVersion: stored.version });
      const late = await x.noticesFor(await user('poster'), since);
      const over = late.find((n) => n.kind === 'announcement_ack_overdue' && n.href.includes(encodeURIComponent(a.id)));
      assert.ok(over && over.count === 4);
      const text = JSON.stringify([...mine, ...late]);
      assert.ok(!text.includes(BODY_MARK) && !text.includes('Notice'));
    });

    await check('announcements: settings — staff.content over the whole university only, bounded, unknown keys refused, a password needed', async () => {
      assert.equal((await call('GET', '/api/announcements/settings', { user: await user('poster') })).status, 403);
      assert.equal((await call('GET', '/api/announcements/settings', { user: await user('adminOnly') })).status, 403);
      const got = await call('GET', '/api/announcements/settings', { user: await user('content') });
      assert.deepEqual(Object.keys(got.out.settings).sort(), ['ackReminderDays', 'defaultExpiryDays', 'maxAudienceItems', 'postsPerDay']);
      const unknown = await call('POST', '/api/announcements/settings', { user: await user('content'), body: { colour: 1, password: 'x' } });
      assert.equal(unknown.status, 400);
      const big = await call('POST', '/api/announcements/settings', { user: await user('content'), body: { postsPerDay: 1000, password: 'x' } });
      assert.equal(big.status, 400);
      const noPw = await call('POST', '/api/announcements/settings', { user: await user('content'), body: { postsPerDay: 5 } });
      assert.ok(noPw.status >= 400 && noPw.status < 500);
      assert.equal(x.config().postsPerDay, 100);
    });

    await check('announcements: privacy — audit rows carry ids, kinds and counts, never the announcement text; pages never use innerHTML; every new key exists in both languages', async () => {
      const text = JSON.stringify(audits.filter((e) => String(e.action).startsWith('announcement')));
      assert.ok(!text.includes(BODY_MARK) && !text.includes('Notice') && !text.includes('ประกาศ'));
      const read = (f) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
      for (const f of ['announcements.js', 'staff-news.js']) assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(read(f)), f);
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const keys = Object.keys(en).filter((k) => k.startsWith('announcements.'));
      assert.ok(keys.length > 50);
      assert.deepEqual(keys.filter((k) => !th[k]), []);
    });

    await check('announcements: off = gone — routes 404 before any rights check, no notices, no attention items, the job skips; on again the data is intact', async () => {
      const a = await post('poster', { audience: groups({ unitIds: [units.dept.id], roles: ['student'] }), requireAck: true });
      w.off.add('announcements');
      try {
        assert.equal(x.on(), false);
        for (const [m, u] of [['GET', '/api/announcements'], ['GET', `/api/announcements/${a.id}`], ['POST', `/api/announcements/${a.id}/ack`], ['GET', '/api/staff/announcements'],
          ['POST', '/api/staff/announcements'], ['GET', '/api/announcements/settings'], ['GET', `/api/staff/announcements/${a.id}/people`]]) {
          const r = await call(m, u, { user: await user('admin'), body: {} });
          assert.equal(r.status, 404, `${m} ${u}`);
        }
        assert.deepEqual(await x.noticesFor(await user('student'), 0), []);
        assert.deepEqual(await x.attentionFor(await user('student')), []);
        let got = [];
        for (const fn of routeCtx.attentionSources) got = got.concat(await fn(await user('student')));
        assert.deepEqual(got, []);
        assert.deepEqual(await x.runFanout(), { skipped: 'off' });
      } finally {
        w.off.delete('announcements');
      }
      assert.ok((await db.getAnnouncement(a.id)).id === a.id);
      assert.ok((await seen('student')).includes(a.id));
    });
  } finally {
    w.cleanup();
  }
}

async function announcementsScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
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
    await check(`announcements scale (postgres): 2,000 announcements and ${students * 50} person rows — listAnnouncementsFor, listSentAnnouncements and listAnnouncementPeople are one query each`, async () => {
      await client.query(`INSERT INTO scx_announcements (id, title, body, important, published_at, unit_id, audience, require_ack, status, fanout, audience_count, created_by)
        SELECT 'ann_' || $1 || '_' || n, '{"en":"Scale"}', NULL, false, now() - make_interval(mins => n), 'ou_' || $1 || (n % 10),
          CASE WHEN n % 4 = 0 THEN '{"kind":"everyone"}'::jsonb ELSE '{"kind":"groups","unitIds":["x"]}'::jsonb END, n % 3 = 0, 'published',
          CASE WHEN n % 4 = 0 AND n % 3 <> 0 THEN 'none' ELSE 'done' END, $2::int, $1 || 'poster' FROM generate_series(0, 1999) n`, [tag, students]);
      await client.query(`INSERT INTO scx_users (id, student_id, email, name, role, password_hash)
        SELECT $1 || 'u' || n, $1 || 's' || n, $1 || n || '@example.org', 'Scale ' || n, 'student', 'x' FROM generate_series(0, $2::int - 1) n`, [tag, students]);
      await client.query(`INSERT INTO scx_announcement_people (announcement_id, user_id, recipient, read_at, ack_at)
        SELECT 'ann_' || $1 || '_' || (a * 40), $1 || 'u' || u, true, CASE WHEN u % 2 = 0 THEN now() END, CASE WHEN u % 5 = 0 THEN now() END
        FROM generate_series(0, 49) a, generate_series(0, $2::int - 1) u`, [tag, students]);
      await client.query('ANALYZE scx_announcements; ANALYZE scx_announcement_people');
      const today = new Date().toISOString().slice(0, 10);
      const mine = await counted(() => db.listAnnouncementsFor({ userId: `${tag}u7`, today, limit: 50, offset: 0 }));
      assert.deepEqual([mine.n, mine.out.length], [1, 50]);
      const unacked = await counted(() => db.countAnnouncementsFor({ userId: `${tag}u7`, today, unacked: true }));
      assert.equal(unacked.n, 1);
      const sent = await counted(() => db.listSentAnnouncements({ unitIds: [`ou_${tag}0`], rootId: 'root', limit: 50, offset: 0 }));
      assert.deepEqual([sent.n, sent.out.length], [1, 50]);
      assert.ok(sent.out.some((a) => a.readCount === students / 2));
      const people = await counted(() => db.listAnnouncementPeople({ id: `ann_${tag}_0`, state: 'unacked', limit: 200, offset: 0 }));
      assert.deepEqual([people.n, people.out.length], [1, 200]);
      assert.ok(people.out.every((p) => p.name.startsWith('Scale ') && !p.ackAt));
      const count = await counted(() => db.countAnnouncementPeople({ id: `ann_${tag}_40`, state: 'acked' }));
      assert.deepEqual([count.n, count.out], [1, students / 5]);
      const plan = (await client.query(`EXPLAIN SELECT 1 FROM scx_announcement_people WHERE user_id = $1`, [`${tag}u7`])).rows.map((r) => r['QUERY PLAN']).join(' ');
      assert.match(plan, /Index/);
    });
  } finally {
    await client.query('DELETE FROM scx_announcements WHERE id LIKE $1', [`ann_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id LIKE $1', [`${tag}u%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { announcementsChecks, announcementsScaleChecks, announcementWorld };
