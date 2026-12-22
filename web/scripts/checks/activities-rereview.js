'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { activityWorld } = require('./activities');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const key = () => crypto.randomBytes(12).toString('hex');

async function claimOrderSemantics(db, tag) {
  const base = { userId: `${tag}u`, unitId: `${tag}unit`, category: 'sport', title: 'T', organiser: 'O', on: '2030-01-02', minutes: 60, status: 'pending' };
  const f1 = `af_${crypto.randomBytes(16).toString('hex')}`;
  const f2 = `af_${crypto.randomBytes(16).toString('hex')}`;
  const idemKey = `${tag}${crypto.randomBytes(8).toString('hex')}`;
  const first = await db.saveActivityClaim({ ...base, fileIds: [f1], idemKey, idemHash: 'h' }, { expectedVersion: 0 });
  await assert.rejects(db.saveActivityClaim({ ...base, fileIds: [f1], idemKey, idemHash: 'h' }, { expectedVersion: 0 }), (e) => e.field === 'idem', 'a repeat with the same key is an idem conflict, not file_used');
  const second = await db.saveActivityClaim({ ...base, fileIds: [f2] }, { expectedVersion: 0 });
  await db.saveActivityClaim({ ...second, minutes: 90 }, { expectedVersion: second.version });
  await assert.rejects(db.saveActivityClaim({ ...second, fileIds: [f1] }, { expectedVersion: second.version }), (e) => e.field === 'version', 'a stale update is a version conflict, not file_used');
  return first;
}

async function activitiesRereviewChecks({ check, root }) {
  const w = await activityWorld(root);
  const { x, db, ids, user, refused, units, clock, day, make, open, join, at, attend } = w;
  const imports = require('../../server/lib/imports');
  const endOf = (a) => new Date(Math.max(...a.sessions.map((s, i) => at(a, 0, i) + (s.minutes + 1) * 60000))).toISOString();
  try {
    await check('rereview 3: a confirm that fails after a page of hours was written stays confirmed, and the close job writes the hours that are still missing', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student', a);
      await join('student2', a);
      await attend('gate', a, 'student');
      await attend('gate', a, 'student2');
      clock.to(endOf(a));
      const real = db.attendanceOf;
      let calls = 0;
      db.attendanceOf = async (o) => {
        calls += 1;
        if (calls === 1) {
          const first = await real({ ...o, limit: 1 });
          return [...first, ...Array.from({ length: 499 }, (_, i) => ({ userId: `zz_rr_${String(i).padStart(3, '0')}`, minutes: 60, lastDate: first[0].lastDate, sessions: 1 }))];
        }
        throw new Error('db gone');
      };
      try {
        await assert.rejects(x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version }), /db gone/);
      } finally {
        db.attendanceOf = real;
      }
      assert.equal((await db.getActivity(a.id)).status, 'confirmed', 'hours were written, so the activity stays confirmed');
      await x.closeDue();
      for (const who of ['student', 'student2']) {
        const h = await db.getActivityHoursByKey(`hrs|${a.id}|${ids[who]}`);
        assert.ok(h && h.status === 'counted' && h.minutes === 180, `${who} has counted hours`);
      }
      clock.reset();
    });

    await check('rereview 3b: a check-in that lands after the activity was confirmed is counted in the hours', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student3', a);
      clock.to(new Date(at(a, 5)).toISOString());
      const real = db.addCheckins;
      let once = false;
      db.addCheckins = async (list) => {
        if (!once) {
          once = true;
          clock.to(endOf(a));
          await x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version });
        }
        return real(list);
      };
      try {
        await x.checkin(await user('gate'), a.id, { sessionId: 's1', userId: ids.student3 });
      } finally {
        db.addCheckins = real;
      }
      const marks = await db.checkinsOf({ activityId: a.id, userId: ids.student3 });
      const h = await db.getActivityHoursByKey(`hrs|${a.id}|${ids.student3}`);
      assert.ok(marks.length === 0 || (h && h.minutes === 180), 'a stored check-in on a confirmed activity has its hours');
      clock.reset();
    });

    await check('rereview 3c: paper attendance committed while the activity is being confirmed is counted in the hours', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student', a);
      const t = imports.getType('activity-attendance');
      const ctx = { db, user: await user('mgr'), settings: w.settings, state: {} };
      await t.prepare(ctx);
      clock.to(new Date(at(a, 5)).toISOString());
      const row = await t.parseRow({ ref: a.ref, session: 's1', student_number: 's0001' }, ctx);
      assert.ok(row.value, JSON.stringify(row));
      const real = db.addCheckins;
      let once = false;
      db.addCheckins = async (list) => {
        if (!once) {
          once = true;
          clock.to(endOf(a));
          await x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version });
        }
        return real(list);
      };
      try {
        await t.commit([{ line: 2, value: row.value }], ctx);
      } finally {
        db.addCheckins = real;
      }
      const marks = await db.checkinsOf({ activityId: a.id, userId: ids.student });
      const h = await db.getActivityHoursByKey(`hrs|${a.id}|${ids.student}`);
      assert.ok(marks.length === 0 || (h && h.minutes === 180), 'an imported check-in on a confirmed activity has its hours');
      clock.reset();
    });

    await check('rereview NS2: check-in-only staff get 404 on a draft or cancelled activity, whatever session they send', async () => {
      const draft = await make('mgr', { staffIds: [ids.gate] });
      await refused(x.checkin(await user('gate'), draft.id, { sessionId: 's1', userId: ids.student }), 'not_found', 404);
      await refused(x.checkin(await user('gate'), draft.id, { sessionId: 'bad', userId: ids.student }), 'not_found', 404);
      const gone = await open('mgr', { staffIds: [ids.gate] });
      await x.cancel(await user('mgr'), gone.id, { version: gone.version });
      await refused(x.checkin(await user('gate'), gone.id, { sessionId: 's1', userId: ids.student }), 'not_found', 404);
    });

    await check('rereview 4/Q1: the people search works for one live activity the caller checks in for, and only finds people who fit it', async () => {
      const a = await open('mgr', { staffIds: [ids.gate2], signUp: 'open' });
      await refused(x.people(await user('gate2'), q({ q: 'Exam' })), 'not_found', 404);
      assert.ok((await x.people(await user('gate2'), q({ q: 'Exam Student One', activityId: a.id }))).items.some((p) => p.id === ids.student));
      const other = await open('mgr', { staffIds: [] });
      await refused(x.people(await user('gate2'), q({ q: 'Exam', activityId: other.id })), 'not_found', 404);
      const draft = await make('mgr', { staffIds: [ids.gate2] });
      await refused(x.people(await user('gate2'), q({ q: 'Exam', activityId: draft.id })), 'not_found', 404);
      const narrow = await open('mgr', { staffIds: [ids.gate2], signUp: 'open', unitIds: [units.dept2.id] });
      const found = (await x.people(await user('gate2'), q({ q: 'Exam', activityId: narrow.id }))).items.map((p) => p.id);
      assert.ok(found.includes(ids.far), 'a student of the eligible unit is found');
      assert.ok(!found.includes(ids.student) && !found.includes(ids.teacher), 'people outside the eligible units or audience are not');
      const seats = await open('mgr', { staffIds: [ids.gate2] });
      await join('student2', seats);
      const seated = (await x.people(await user('gate2'), q({ q: 'Exam', activityId: seats.id }))).items.map((p) => p.id);
      assert.deepEqual(seated, [ids.student2], 'with sign-up required only signed-up people are found');
      assert.ok((await x.people(await user('mgr'), q({ q: 'Exam Student Two', activityId: seats.id }))).items.length === 1);
    });

    await check('rereview new 2: the people search matches names and student numbers in the database, so many email or faculty matches never hide a person', async () => {
      for (let i = 0; i < 101; i += 1) {
        await db.createUser({ studentId: `rq${String(i).padStart(3, '0')}${crypto.randomBytes(2).toString('hex')}`, email: `zzqmail${i}${crypto.randomBytes(2).toString('hex')}@example.org`, name: `Aaa ${String(i).padStart(3, '0')}`, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] });
      }
      const target = await db.createUser({ studentId: `rq9${crypto.randomBytes(2).toString('hex')}`, email: `t${crypto.randomBytes(3).toString('hex')}@example.org`, name: 'Zed Zzqmail', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] });
      await w.access.reload(db);
      const a = await open('mgr', { staffIds: [ids.gate2], signUp: 'open' });
      const items = (await x.people(await user('gate2'), q({ q: 'zzqmail', activityId: a.id }))).items;
      assert.deepEqual(items.map((p) => p.id), [target.id]);
      const listed = await db.listUsers({ q: 'zzqmail', active: true, nameOrNumber: true, limit: 5 });
      assert.deepEqual(listed.map((u) => u.id), [target.id]);
    });

    await check('rereview new 1: a repeat claim save with the same key is an idem conflict and a stale save is a version conflict, before the file check (json)', async () => {
      await claimOrderSemantics(db, `rr${crypto.randomBytes(3).toString('hex')}`);
    });

    await check('rereview new 5: a transcript download that already has a live record, or skips revoked ones, renders no new PDF records', async () => {
      const { createDocgen } = require('../../server/lib/docgen');
      require('../../server/lib/activities/docgen');
      w.ctx.docgen = createDocgen({ db, access: w.access, settings: w.settings, features: w.features });
      const s = await user('student2');
      const a = await open('mgr', { staffIds: [ids.gate], category: 'sport' });
      await join('student2', a);
      await attend('gate', a, 'student2');
      clock.to(endOf(a));
      await x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version });
      clock.reset();
      const engine = w.ctx.docgen;
      const realIssue = engine.issue;
      let issued = 0;
      engine.issue = async (...args) => {
        issued += 1;
        return realIssue(...args);
      };
      try {
        assert.ok((await x.transcriptPdf(s, 'en', 'https://edu.example.org')).pdf);
        assert.equal(issued, 1);
        assert.ok((await x.transcriptPdf(s, 'en', 'https://edu.example.org')).pdf);
        assert.equal(issued, 1, 'a repeat download reuses the record');
        const live = (await db.listIssuedDocuments({ subjectUserId: s.id, limit: 50 })).filter((d) => /^doc_act/.test(d.id) && !d.revokedAt);
        await db.revokeIssuedDocument(live[0].id, { by: ids.admin, at: new Date().toISOString(), reason: 'x' });
        assert.ok((await x.transcriptPdf(s, 'en', 'https://edu.example.org')).pdf);
        assert.equal(issued, 2, 'the revoked slot is skipped without issuing into it');
        assert.ok((await x.transcriptPdf(s, 'en', 'https://edu.example.org')).pdf);
        assert.equal(issued, 2);
      } finally {
        engine.issue = realIssue;
      }
    });

    await check('rereview pages: the scan page sends the chosen activity with the people search', async () => {
      const src = require('node:fs').readFileSync(require('node:path').join(root, 'public', 'js', 'pages', 'activities-scan.js'), 'utf8');
      assert.ok(/office\/people\?q=\$\{enc\([^`]*\)\}&activityId=\$\{enc\(/.test(src));
    });
  } finally {
    w.cleanup();
  }
}

async function activitiesRereviewPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const db = await createDb(config, { root });
  try {
    await check('rereview new 1 (postgres): a repeat claim save with the same key is an idem conflict and a stale save is a version conflict, before the file check', async () => {
      await claimOrderSemantics(db, `rr${crypto.randomBytes(3).toString('hex')}`);
    });
    await check('rereview new 2 (postgres): listUsers with nameOrNumber matches only names and student numbers', async () => {
      const tag = `rq${crypto.randomBytes(3).toString('hex')}`;
      const byMail = await db.createUser({ studentId: `${tag}a`, email: `${tag}zz@example.org`, name: 'Mail Only', faculty: '', passwordHash: 'x', role: 'student' });
      const byName = await db.createUser({ studentId: `${tag}b`, email: `${tag}b@example.org`, name: `Name ${tag}x`, faculty: '', passwordHash: 'x', role: 'student' });
      const all = (await db.listUsers({ q: tag, active: true, limit: 10 })).map((u) => u.id);
      assert.ok(all.includes(byMail.id) && all.includes(byName.id));
      const named = (await db.listUsers({ q: `${tag}zz`, active: true, nameOrNumber: true, limit: 10 })).map((u) => u.id);
      assert.deepEqual(named, []);
      assert.deepEqual((await db.listUsers({ q: `${tag}b`, active: true, nameOrNumber: true, limit: 10 })).map((u) => u.id), [byName.id]);
    });
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { activitiesRereviewChecks, activitiesRereviewPostgresChecks };
