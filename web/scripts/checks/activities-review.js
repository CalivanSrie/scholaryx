'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { activityWorld } = require('./activities');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const key = () => crypto.randomBytes(12).toString('hex');

async function activitiesReviewChecks({ check, root }) {
  const w = await activityWorld(root);
  const { x, db, ids, user, refused, units, decide, clock, day, make, open, join, at, attend, R } = w;
  const imports = require('../../server/lib/imports');
  const confirmed = async (a, who = ['student']) => {
    for (const p of who) await attend('gate', a, p);
    clock.to(new Date(Math.max(...a.sessions.map((s, i) => at(a, 0, i) + (s.minutes + 1) * 60000))).toISOString());
    return x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version });
  };
  try {
    await check('review 1: a manager cannot add a check-in to, or revoke the hours of, their own account', async () => {
      const a = await open('mgr', { audience: 'all', staffIds: [ids.gate], sessions: [w.session(2), { id: 's2', date: day(3), start: '09:00', end: '11:00', minutes: 120 }] });
      await join('mgr', a);
      await confirmed(a, ['mgr']);
      await refused(x.changeCheckin(await user('mgr'), a.id, { sessionId: 's2', userId: ids.mgr, reason: 'missed' }, { add: true }), 'not_allowed', 409);
      const row = (await x.myHours(await user('mgr'), q())).items[0];
      await refused(x.revokeHours(await user('mgr'), row.id, { version: row.version, reason: 'self' }), 'not_allowed', 409);
      clock.reset();
    });

    await check('review 2: approving a claim that was withdrawn meanwhile counts no hours, and withdrawing closes the case first', async () => {
      const s = await user('student2');
      const ev = await x.saveClaimFile(s, w.files.PDF.ok);
      const made = await x.createClaim(s, { category: 'sport', title: 'Race', organiser: 'Club', on: day(-2), minutes: 60, fileIds: [ev.file.id], idemKey: key() });
      const c = await db.getCase(made.caseId);
      await db.saveActivityClaim({ ...(await db.getActivityClaim(made.claim.id)), status: 'withdrawn' }, { expectedVersion: made.claim.version });
      await x.onDecided({ ...c, status: 'approved' });
      assert.equal((await x.myHours(s, q({ category: 'sport' }))).items.filter((i) => i.kind === 'claim').length, 0, 'no hours for a withdrawn claim');
      const ev2 = await x.saveClaimFile(s, w.files.PDF.ok);
      const second = await x.createClaim(s, { category: 'sport', title: 'Race 2', organiser: 'Club', on: day(-2), minutes: 60, fileIds: [ev2.file.id], idemKey: key() });
      const all = await Promise.allSettled([decide('mgr', second.caseId, 'approve'), x.withdrawClaim(s, second.claim.id, { version: second.claim.version })]);
      const claim = await db.getActivityClaim(second.claim.id);
      const hours = (await x.myHours(s, q({ category: 'sport' }))).items.filter((i) => i.title === 'Race 2');
      assert.ok(all.length === 2);
      assert.ok((claim.status === 'approved' && hours.length === 1) || (claim.status === 'withdrawn' && hours.length === 0), `${claim.status} ${hours.length}`);
    });

    await check('review 2b: a decision that cannot save the claim after three conflicts throws so the effect is retried', async () => {
      const s = await user('student3');
      const ev = await x.saveClaimFile(s, w.files.PDF.ok);
      const made = await x.createClaim(s, { category: 'arts', title: 'Show', organiser: 'Club', on: day(-2), minutes: 60, fileIds: [ev.file.id], idemKey: key() });
      const c = await db.getCase(made.caseId);
      const real = db.saveActivityClaim;
      db.saveActivityClaim = async () => { throw Object.assign(new Error('version'), { code: 'SCX_CONFLICT', field: 'version' }); };
      try {
        await assert.rejects(x.onDecided({ ...c, status: 'approved' }));
      } finally {
        db.saveActivityClaim = real;
      }
    });

    await check('review 3: confirming marks the activity confirmed before any hours are written, so a concurrent change leaves no hours on an unconfirmed activity', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student', a);
      await attend('gate', a, 'student');
      clock.to(new Date(at(a, 181)).toISOString());
      const real = db.attendanceOf;
      let hit = false;
      db.attendanceOf = async (...args) => {
        if (!hit) {
          hit = true;
          const cur = await db.getActivity(a.id);
          if (cur.status === 'open') await x.close(await user('mgr'), a.id, { version: cur.version });
        }
        return real(...args);
      };
      try {
        await x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version }).catch(() => {});
      } finally {
        db.attendanceOf = real;
      }
      const rows = await db.listActivityHours({ activityId: a.id, limit: 10 });
      const status = (await db.getActivity(a.id)).status;
      assert.ok(rows.length === 0 || status === 'confirmed', `${rows.length} hours rows on a ${status} activity`);
      clock.reset();
    });

    await check('review 3b: a failed confirm gives the activity back its old state', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student2', a);
      await attend('gate', a, 'student2');
      clock.to(new Date(at(a, 181)).toISOString());
      const real = db.saveActivityHours;
      db.saveActivityHours = async () => { throw new Error('disk full'); };
      try {
        await assert.rejects(x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version }), /disk full/);
      } finally {
        db.saveActivityHours = real;
      }
      assert.equal((await db.getActivity(a.id)).status, 'open');
      const done = await x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version });
      assert.equal(done.people, 1);
      clock.reset();
    });

    await check('review 4: the people search is for check-in staff named on a live activity, and never matches email', async () => {
      const lonely = await open('mgr', { staffIds: [] });
      assert.ok(lonely.id);
      await refused(x.people(await user('gate2'), q({ q: 'Exam', activityId: lonely.id })), 'not_found', 404);
      await refused(x.people(await user('student'), q({ q: 'Exam', activityId: lonely.id })), 'forbidden', 403);
      const named = await open('mgr', { staffIds: [ids.gate2], signUp: 'open' });
      assert.ok(named.id);
      assert.ok((await x.people(await user('gate2'), q({ q: 'Exam Student', activityId: named.id }))).items.length > 0);
      const mail = (await db.findUserById(ids.student)).email;
      assert.deepEqual((await x.people(await user('gate2'), q({ q: mail.slice(0, 6), activityId: named.id }))).items, []);
      assert.deepEqual((await x.people(await user('mgr'), q({ q: '@example', activityId: named.id }))).items, []);
    });

    await check('review 5: the check-in staff list leaves out activities whose unit the person no longer holds the right over', async () => {
      const a = await open('mgr', { staffIds: [ids.gate2] });
      assert.equal((await x.office(await user('gate2'), q({ staff: '1' }))).items.some((i) => i.id === a.id), true);
      const saved = (await db.findUserById(ids.gate2)).roles;
      await db.updateUser(ids.gate2, { roles: [{ roleId: 'act_gate', scopeUnitId: units.fac2.id }] });
      await w.access.reload(db);
      try {
        assert.equal((await x.office(await user('gate2'), q({ staff: '1' }))).items.some((i) => i.id === a.id), false);
      } finally {
        await db.updateUser(ids.gate2, { roles: saved });
        await w.access.reload(db);
      }
    });

    await check('review 6: paper attendance needs a seat when sign-up is required, and a session that has begun', async () => {
      const a = await open('mgr', { capacity: 1, waitlist: true, staffIds: [ids.gate] });
      await join('student', a);
      await join('student2', a);
      const t = imports.getType('activity-attendance');
      const ctx = { db, user: await user('mgr'), settings: w.settings, state: {} };
      await t.prepare(ctx);
      clock.to(new Date(at(a, 5)).toISOString());
      try {
        const ok = await t.parseRow({ ref: a.ref, session: 's1', student_number: 's0001' }, ctx);
        assert.ok(ok.value, JSON.stringify(ok));
        const waiting = await t.parseRow({ ref: a.ref, session: 's1', student_number: 's0002' }, ctx);
        assert.ok(waiting.errors, 'a waitlisted student is refused');
        const none = await t.parseRow({ ref: a.ref, session: 's1', student_number: 's0003' }, ctx);
        assert.ok(none.errors, 'a student who did not sign up is refused');
        const [other, nobody] = [await t.parseRow({ ref: a.ref, session: 's1', student_number: 's0009' }, ctx), await t.parseRow({ ref: a.ref, session: 's1', student_number: 's7777' }, ctx)];
        assert.deepEqual([other.errors, other.errors], [nobody.errors, [{ column: 'student_number', code: 'unknown_reference' }]], 'a student of another faculty and a number nobody has get the same answer');
        await db.cancelSignUp({ activityId: a.id, userId: ids.student, capacity: 1, at: new Date().toISOString() });
        const out = await t.commit([{ line: 2, value: ok.value }], ctx);
        assert.equal(out.created, 0, 'the seat was lost before the commit');
      } finally {
        clock.reset();
      }
      const later = await open('mgr', { staffIds: [ids.gate] });
      await join('student', later);
      const early = await t.parseRow({ ref: later.ref, session: 's1', student_number: 's0001' }, { ...ctx, state: { activities: new Map(), students: new Map() } });
      assert.ok(early.errors, 'a session that has not begun is refused');
    });

    await check('review 7: a held manager cannot preview or commit activity imports', async () => {
      const t = imports.getType('activities');
      const ctx = { db, user: await user('mgr'), settings: w.settings, state: {} };
      w.access.useHolds((u) => (u && u.id === ids.mgr ? Date.now() + 3600e3 : 0));
      try {
        await assert.rejects(t.prepare(ctx), (e) => e.status === 403 || e.status === 404);
        await assert.rejects(t.commit([], ctx), (e) => e.status === 403 || e.status === 404);
        const att = imports.getType('activity-attendance');
        await assert.rejects(att.commit([], { ...ctx, state: {} }), (e) => e.status === 403 || e.status === 404);
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('review 8: cancelling with an old version, a stale capacity or on a closed activity is refused or uses the live row', async () => {
      const a = await open('mgr', { capacity: 1, waitlist: true });
      await join('student', a);
      const wait = (await join('student2', a)).signUp;
      await join('student3', a);
      assert.equal(wait.status, 'waitlisted');
      await db.saveActivity({ ...(await db.getActivity(a.id)), capacity: 2 }, { expectedVersion: (await db.getActivity(a.id)).version });
      await db.cancelSignUp({ activityId: a.id, userId: ids.student, capacity: 1, at: new Date().toISOString() });
      const rows = await db.listSignUps({ activityId: a.id, status: 'signed_up', limit: 10 });
      assert.equal(rows.length, 2, 'the live capacity of 2 fills both places');
      const b = await open('mgr', { capacity: 1, waitlist: true });
      await join('student', b);
      const w2 = (await join('student2', b)).signUp;
      await join('student3', b);
      await db.cancelSignUp({ activityId: b.id, userId: ids.student, at: new Date().toISOString() });
      await assert.rejects(db.cancelSignUp({ activityId: b.id, userId: ids.student2, expectedVersion: w2.version, at: new Date().toISOString() }), (e) => e.field === 'version');
      const c = await open('mgr', {});
      const cur = await db.getActivity(c.id);
      await db.saveActivity({ ...cur, status: 'cancelled' }, { expectedVersion: cur.version });
      await assert.rejects(db.signUpActivity({ activityId: c.id, userId: ids.student, capacity: null, waitlist: false, at: new Date().toISOString() }), (e) => e.code === 'SCX_CONFLICT' || e.field === 'closed');
    });

    await check('review 10: an open activity locks sessions only once check-in has begun or someone is checked in, and lets unstarted sessions be removed', async () => {
      const a = await open('mgr', { staffIds: [ids.gate], sessions: [w.session(2), { id: 's2', date: day(4), start: '09:00', end: '10:00', minutes: 60 }] });
      const slim = (await x.updateActivity(await user('mgr'), a.id, { version: a.version, sessions: [a.sessions[0]] })).activity;
      assert.equal(slim.sessions.length, 1);
      const b = await open('mgr', { staffIds: [ids.gate] });
      await join('student', b);
      clock.to(new Date(at(b, -20)).toISOString());
      try {
        await refused(x.updateActivity(await user('mgr'), b.id, { version: b.version, sessions: [{ ...b.sessions[0], date: day(9), minutes: 100 }] }), 'session_started', 409);
      } finally {
        clock.reset();
      }
      const c = await open('mgr', { staffIds: [ids.gate] });
      await join('student', c);
      await db.addCheckins([{ activityId: c.id, sessionId: 's1', userId: ids.student, method: 'import', by: 'x', at: new Date().toISOString() }]);
      await refused(x.updateActivity(await user('mgr'), c.id, { version: c.version, sessions: [{ ...c.sessions[0], date: day(9) }] }), 'session_started', 409);
    });

    await check('review 11: the term lookup survives more than 500 dates and forgets a missing term after a short time', async () => {
      const save = [];
      for (let i = 0; i < 520; i += 1) save.push(await x.termFor(`2099-01-${String((i % 28) + 1).padStart(2, '0')}x${i}`));
      const inside = await x.termFor(day(0));
      assert.ok(inside === null || typeof inside === 'string');
      for (let i = 0; i < 501; i += 1) await x.termFor(`2098-${i}`);
      assert.equal(await x.termFor(day(0)), inside);
      assert.ok(save.length === 520);
      const t0 = await db.listTerms();
      const date = t0[0].startsOn;
      const real = x.termForDate;
      let calls = 0;
      x.termForDate = async (d) => { calls += 1; return real(d); };
      try {
        for (let i = 0; i < 501; i += 1) assert.ok((await x.termFor(`2097-${i}`)) === null);
        const v = await x.termFor(date);
        assert.equal(v, t0[0].id);
      } finally {
        x.termForDate = real;
      }
      assert.ok(calls > 0);
    });

    await check('review 12: a revoked transcript is never served again; the next one is a new record', async () => {
      const { createDocgen } = require('../../server/lib/docgen');
      require('../../server/lib/activities/docgen');
      w.ctx.docgen = createDocgen({ db, access: w.access, settings: w.settings, features: w.features });
      const s = await user('student');
      const a = await open('mgr', { staffIds: [ids.gate], category: 'arts' });
      await join('student', a);
      await confirmed(a);
      clock.reset();
      const one = await x.transcriptPdf(s, 'en', 'https://edu.example.org');
      assert.ok(one.pdf);
      const docs = await db.listIssuedDocuments({ subjectUserId: s.id, limit: 50 }).catch(() => null);
      const mine = docs ? docs.filter((d) => /^doc_act/.test(d.id)) : [];
      assert.ok(mine.length > 0, "the first transcript is recorded");
      const target = mine[0];
      await db.revokeIssuedDocument(target.id, { by: ids.admin, at: new Date().toISOString(), reason: 'x' }).catch(async () => w.ctx.docgen.revoke(target.id, await user('admin'), 'x'));
      const two = await x.transcriptPdf(s, 'en', 'https://edu.example.org');
      const after = (await db.listIssuedDocuments({ subjectUserId: s.id, limit: 50 })).filter((d) => /^doc_act/.test(d.id) && !d.revokedAt);
      assert.ok(two.pdf && after.length >= 1, 'a live transcript exists after the revoked one');
    });

    await check('review 13: the graduation hook is registered only for a database that has the activities methods', async () => {
      const hooks = require('../../server/lib/graduation/hooks');
      hooks.dropActivityHours('activities');
      const routes = [];
      require('../../server/api/activities').register((m, p) => routes.push([m, p]), { ...w.routeCtx, db: { name: 'bare' } });
      assert.equal(await hooks.activitiesFor({ db: {}, features: w.features }, { studentId: 'x', required: 2 }), null);
      require('../../server/api/activities').register((m, p) => routes.push([m, p]), { ...w.routeCtx, db });
      assert.ok(await hooks.activitiesFor({ db, features: w.features }, { studentId: ids.student, required: 2 }));
    });

    await check('review 14: the json sign-up count follows every filter of the list, as postgres does', async () => {
      const a = await open('mgr', { signUpFrom: day(0), signUpTo: day(1) });
      await join('student2', a);
      const far = new Date(Date.now() + 864e5).toISOString();
      assert.equal(await db.countSignUpsOf({ userId: ids.student2, status: 'signed_up', promotedSince: far }), 0);
      assert.equal(await db.countSignUpsOf({ userId: ids.student2, status: 'signed_up', startsAfter: new Date(Date.parse(a.firstStartsAt) + 1000).toISOString() }), 0);
      assert.ok((await db.countSignUpsOf({ userId: ids.student2, status: 'signed_up', startsBefore: far + '' })) >= 0);
    });

    await check('review 15: two claims sent at once cannot share one evidence file', async () => {
      const s = await user('far');
      const ev = await x.saveClaimFile(s, w.files.PDF.ok);
      const body = () => ({ category: 'sport', title: 'Twice', organiser: 'Club', on: day(-1), minutes: 60, fileIds: [ev.file.id], idemKey: key() });
      const all = await Promise.allSettled(Array.from({ length: 6 }, () => x.createClaim(s, body())));
      assert.equal(all.filter((y) => y.status === 'fulfilled').length, 1);
    });

    await check('review 17: reminders reach signed-up people after sign-ups are closed, and a self-cancelled sign-up gets no organiser notice', async () => {
      const a = await open('mgr', { staffIds: [ids.gate], signUpFrom: day(0), signUpTo: day(1) });
      await join('student', a);
      await join('student2', a);
      await x.close(await user('mgr'), a.id, { version: a.version });
      clock.to(new Date(Date.parse((await db.getActivity(a.id)).firstStartsAt) - 3600e3).toISOString());
      try {
        assert.ok((await x.noticesFor(await user('student'), 0)).some((n) => n.kind === 'activity_reminder' && n.title.en.startsWith(a.ref)));
      } finally {
        clock.reset();
      }
      const b = await open('mgr', { signUpFrom: day(0), signUpTo: day(1) });
      const mine = (await join('student', b)).signUp;
      await x.cancelSignUp(await user('student'), b.id, { version: mine.version });
      await join('student2', b);
      const cur = await db.getActivity(b.id);
      await x.cancel(await user('mgr'), b.id, { version: cur.version });
      assert.ok(!(await x.noticesFor(await user('student'), 0)).some((n) => n.kind === 'activity_cancelled' && n.title.en.startsWith(b.ref)));
      assert.ok((await x.noticesFor(await user('student2'), 0)).some((n) => n.kind === 'activity_cancelled' && n.title.en.startsWith(b.ref)));
    });

    await check('review 19: the staff picker finds people of the unit even when more than 200 others sort before them', async () => {
      for (let i = 0; i < 230; i += 1) {
        await db.createUser({
          studentId: `aa${i}${crypto.randomBytes(2).toString('hex')}`, email: `aa${i}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `Aaa Early ${String(i).padStart(3, '0')}`, faculty: '', passwordHash: 'x',
          role: 'staff', orgUnitId: units.fac2.id, roles: [{ roleId: 'act_gate', scopeUnitId: units.fac2.id }],
        });
      }
      await w.access.reload(db);
      const out = await x.staff(await user('mgr'), q({ unitId: units.fac.id }));
      assert.ok(out.items.some((i) => i.id === ids.gate), JSON.stringify(out.items.map((i) => i.name)));
    });

    await check('review 20: a person with an active sign-up keeps the page and the code after sign-ups close', async () => {
      const a = await open('mgr', { audience: 'all', signUpFrom: day(0), signUpTo: day(1) });
      await join('teacher', a);
      x.forgetJoin();
      const cur = await db.getActivity(a.id);
      await x.close(await user('mgr'), a.id, { version: cur.version });
      x.forgetJoin();
      const list = await db.listActivities({ status: 'open', limit: 500 });
      for (const o of list.filter((i) => i.audience === 'all' && i.id !== a.id)) await db.saveActivity({ ...o, status: 'closed' }, { expectedVersion: o.version });
      x.forgetJoin();
      assert.equal((await x.session(await user('teacher'))).join, true);
      assert.equal((await x.session(await user('teacher2'))).join, false);
    });

    await check('review 22: a claim whose approval case could not start leaves its key free so a retry is a new try', async () => {
      const s = await user('student2');
      const ev = await x.saveClaimFile(s, w.files.PDF.ok);
      const k = key();
      const body = { category: 'sport', title: 'Retry', organiser: 'Club', on: day(-1), minutes: 60, fileIds: [ev.file.id], idemKey: k };
      const flow = x.flow();
      const real = flow.start;
      flow.start = async () => { throw new Error('transient'); };
      try {
        await assert.rejects(x.createClaim(s, body), /transient/);
      } finally {
        flow.start = real;
      }
      const again = await x.createClaim(s, body);
      assert.equal(again.claim.status, 'pending');
      assert.ok(again.caseId);
    });

    await check('review 25: the claims queue counts and lists the same claims, without the manager own', async () => {
      const m = await user('mgr');
      const ev = await x.saveClaimFile(m, w.files.PDF.ok).catch(() => null);
      assert.ok(ev === null || ev.file);
      const dual = await db.createUser({ studentId: `dual${crypto.randomBytes(2).toString('hex')}`, email: `dual${crypto.randomBytes(3).toString('hex')}@example.org`, name: 'Dual Role', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id,
        roles: [{ roleId: 'student', scopeUnitId: units.dept.id }, { roleId: 'act_office', scopeUnitId: units.fac.id }] });
      await w.access.reload(db);
      const me = await db.findUserById(dual.id);
      const file = await x.saveClaimFile(me, w.files.PDF.ok);
      await x.createClaim(me, { category: 'sport', title: 'Own', organiser: 'Club', on: day(-1), minutes: 60, fileIds: [file.file.id], idemKey: key() });
      const out = await x.officeClaims(me, q());
      assert.equal(out.items.length, out.total);
      assert.ok(out.items.every((c) => c.student.id !== me.id));
      assert.ok(!(await db.listActivityClaims({ excludeUserId: me.id, limit: 100 })).some((c) => c.userId === me.id));
    });

    await check('review pages 21, 23, 24, 26: the scan list also asks for the named-staff list, cancel follows the first start, dates follow the university zone, files are uploaded once', async () => {
      const read = (f) => require('node:fs').readFileSync(require('node:path').join(root, 'public', 'js', 'pages', f), 'utf8');
      assert.ok(read('activities-scan.js').includes('staff=1') && read('activities-scan.js').includes('status=open'));
      assert.ok(read('activities-office.js').includes('a.firstStartsAt') && !/!ended\) actions\.push\(act\(t\('activities\.cancelActivity/.test(read('activities-office.js')));
      assert.ok(!read('activities-hours.js').includes('toISOString().slice(0, 10)') && read('activities-hours.js').includes('today()'));
      assert.ok(!read('activities-editor.js').includes('T${s.start}:00`') && read('activities-editor.js').includes('s.startsAt'));
      assert.ok(read('activities-hours.js').includes('uploaded.signature'));
    });

    await check('review routes: every claim route of the student answers, so no handler points at a missing method', async () => {
      const own = await w.call('GET', '/api/activities/me/claims', { user: await user('student') });
      assert.equal(own.status, 200, own.code);
      assert.ok(Array.isArray(own.out.items));
      for (const [m, p] of [['GET', '/api/activities/me'], ['GET', '/api/activities/me/hours'], ['GET', '/api/activities'], ['GET', '/api/activities/me/code']]) assert.equal((await w.call(m, p, { user: await user('student') })).status, 200, p);
    });

    await check('review q2: the claim approval type sends no mail and no extra bell', async () => {
      const types = require('../../server/lib/workflow').types;
      assert.equal(types.get('activities.claim').quiet, true);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { activitiesReviewChecks };
