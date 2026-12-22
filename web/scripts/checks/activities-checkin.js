'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { activityWorld } = require('./activities');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function activitiesCheckinChecks({ check, root }) {
  const w = await activityWorld(root);
  const { x, db, ids, user, refused, units, clock, day, make, open, join, at, R } = w;
  const hooks = require('../../server/lib/graduation/hooks');
  try {
    const people = [];
    for (let i = 0; i < 50; i += 1) {
      people.push(await db.createUser({
        studentId: `act${i}${crypto.randomBytes(2).toString('hex')}`, email: `act${i}${crypto.randomBytes(2).toString('hex')}@example.org`, name: `Sign-up ${i}`, faculty: '', passwordHash: 'x',
        role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
      }));
    }
    await w.access.reload(db);
    const asUser = async (id) => db.findUserById(id);

    await check('activities race: 50 people signing up at once for 20 places with a waiting list — 20 signed up, 30 waiting with ranks 1 to 30 and no gaps', async () => {
      const a = await open('mgr', { capacity: 20, waitlist: true });
      const all = await Promise.allSettled(people.map((p) => x.signUp(p, a.id, { idemKey: crypto.randomBytes(12).toString('hex') })));
      assert.equal(all.filter((y) => y.status === 'rejected').length, 0, JSON.stringify(all.filter((y) => y.status === 'rejected').map((y) => y.reason.code)));
      const rows = await db.listSignUps({ activityId: a.id, status: ['signed_up', 'waitlisted'], limit: 200 });
      assert.deepEqual([rows.filter((r) => r.status === 'signed_up').length, rows.filter((r) => r.status === 'waitlisted').length], [20, 30]);
      assert.deepEqual(rows.filter((r) => r.status === 'waitlisted').map((r) => r.rank).sort((m, n) => m - n), Array.from({ length: 30 }, (_, i) => i + 1));
      assert.equal(await db.countSignUps({ activityId: a.id, status: 'signed_up' }), 20);
      const first = rows.filter((r) => r.status === 'waitlisted').sort((m, n) => m.rank - n.rank)[0];
      const leaver = rows.find((r) => r.status === 'signed_up');
      await x.cancelSignUp(await asUser(leaver.userId), a.id, { version: leaver.version });
      const after = await db.listSignUps({ activityId: a.id, status: ['signed_up', 'waitlisted'], limit: 200 });
      assert.equal(after.find((r) => r.userId === first.userId).status, 'signed_up');
      assert.deepEqual([after.filter((r) => r.status === 'signed_up').length, after.filter((r) => r.status === 'waitlisted').length], [20, 29]);
      assert.deepEqual(after.filter((r) => r.status === 'waitlisted').map((r) => r.rank).sort((m, n) => m - n), Array.from({ length: 29 }, (_, i) => i + 1));
      const notes = await x.noticesFor(await asUser(first.userId), 0);
      assert.ok(notes.some((n) => n.kind === 'activity_promoted'));
    });

    await check('activities race: the same person signing up 10 times at once ends with one row and the same answer', async () => {
      const a = await open('mgr', { capacity: 5, waitlist: true });
      const all = await Promise.allSettled(Array.from({ length: 10 }, () => x.signUp(people[0], a.id, { idemKey: crypto.randomBytes(12).toString('hex') })));
      assert.equal(all.filter((y) => y.status === 'fulfilled').length, 10);
      assert.equal(await db.countSignUps({ activityId: a.id, status: ['signed_up', 'waitlisted'] }), 1);
    });

    await check('activities check-in: personal code — current and previous window accepted, older, future, tampered, other person and rotated key refused', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student', a);
      await join('student2', a);
      const gate = await user('gate');
      const start = at(a, 5);
      const scan = (token, s = 's1') => x.checkin(gate, a.id, { sessionId: s, token });
      clock.to(new Date(start).toISOString());
      const code = x.personalCode(await user('student'));
      assert.match(code.token, /^scxa1\.[A-Za-z0-9_:-]+\.\d+\.[0-9A-HJKMNP-TV-Z]{16}$/);
      assert.ok(Date.parse(code.expiresAt) > x.clock());
      const ok = await scan(code.token);
      assert.deepEqual([ok.person.name, ok.person.studentId, ok.already], ['Exam Student One', 's0001', false]);
      assert.equal((await scan(code.token)).already, true);
      clock.to(new Date(start + 60e3).toISOString());
      assert.equal((await scan(code.token)).already, true, 'the previous window still counts');
      const stale = x.personalCode(await user('student2'));
      clock.to(new Date(start + 190e3).toISOString());
      await refused(scan(stale.token), 'code_expired', 409);
      clock.to(new Date(start + 600e3).toISOString());
      const future = x.personalCode(await user('student2'));
      clock.to(new Date(start).toISOString());
      await refused(scan(future.token), 'code_expired', 409);
      const mine = x.personalCode(await user('student2'));
      const parts = mine.token.split('.');
      const swap = (i, v) => parts.map((p, n) => (n === i ? v : p)).join('.');
      await refused(scan(swap(3, parts[3].replace(/.$/, parts[3].endsWith('0') ? '1' : '0'))), 'code_expired', 409);
      await refused(scan(swap(1, ids.student)), 'code_expired', 409);
      await refused(scan(swap(2, String(Number(parts[2]) + 1))), 'code_expired', 409);
      await refused(scan(`${mine.token}x`), 'code_expired', 409);
      await refused(scan('garbage'), 'code_expired', 409);
      await refused(scan('x'.repeat(500)), 'code_expired', 409);
      assert.equal((await scan(mine.token)).already, false);
      const third = x.personalCode(await user('student3'));
      await refused(scan(third.token), 'not_signed_up', 409);
      const before = x.personalCode(await user('student'));
      await x.rotateKey(await user('mgrRoot'));
      await refused(scan(before.token), 'code_expired', 409);
      const again = await scan(x.personalCode(await user('student')).token).catch((e) => e);
      assert.equal(again.already, true, again.code);
      assert.ok(w.audits.some((y) => y.action === 'activities_key_rotated'));
      clock.reset();
    });

    await check('activities check-in: the session window, sign-up rule, open activities, own scan and one person one row', async () => {
      const a = await open('mgr', { staffIds: [ids.gate], signUp: 'open' });
      const gate = await user('gate');
      const send = (who, body) => x.checkin(gate, a.id, { sessionId: 's1', userId: ids[who] || who, ...body });
      clock.to(new Date(at(a, -31)).toISOString());
      await refused(send('student'), 'outside_session', 409);
      clock.to(new Date(at(a, -29)).toISOString());
      assert.equal((await send('student')).already, false);
      assert.equal((await send('student')).already, true);
      assert.equal(await db.countAttendees({ activityId: a.id, q: '' }), 1);
      await refused(x.checkin(await user('student'), a.id, { sessionId: 's1', userId: ids.student2 }), 'not_found', 404);
      await refused(x.checkin(gate, a.id, { sessionId: 's1', userId: ids.gate }), 'not_allowed', 409);
      clock.to(new Date(at(a, 180 + 29)).toISOString());
      assert.equal((await send('student2')).already, false);
      clock.to(new Date(at(a, 180 + 31)).toISOString());
      await refused(send('student3'), 'outside_session', 409);
      const cancelled = await open('mgr', { staffIds: [ids.gate] });
      await x.cancel(await user('mgr'), cancelled.id, { version: cancelled.version });
      clock.to(new Date(at(cancelled, 5)).toISOString());
      await refused(x.checkin(gate, cancelled.id, { sessionId: 's1', userId: ids.student }), 'not_found', 404);
      await refused(x.checkin(await user('mgr'), cancelled.id, { sessionId: 's1', userId: ids.student }), 'outside_session', 409);
      clock.reset();
    });

    await check('activities check-in: confirming sums the checked-in sessions per person and the edit window recomputes one person', async () => {
      const a = await open('mgr', { staffIds: [ids.gate], sessions: [w.session(2), { id: 's2', date: day(3), start: '09:00', end: '11:00', minutes: 120 }] });
      await join('student', a);
      await join('student2', a);
      const gate = await user('gate');
      for (const [s, who] of [[0, 'student'], [1, 'student'], [0, 'student2']]) {
        clock.to(new Date(at(a, 5, s)).toISOString());
        await x.checkin(gate, a.id, { sessionId: a.sessions[s].id, userId: ids[who] });
      }
      const mgr = await user('mgr');
      clock.to(new Date(at(a, 130, 1)).toISOString());
      const done = await x.confirm(mgr, a.id, { version: (await db.getActivity(a.id)).version });
      assert.equal(done.people, 2);
      const mine = await db.getActivityHoursByKey(`hrs|${a.id}|${ids.student}`);
      const other = await db.getActivityHoursByKey(`hrs|${a.id}|${ids.student2}`);
      assert.deepEqual([mine.minutes, other.minutes, mine.on, other.on, mine.status], [300, 180, a.sessions[1].date, a.sessions[0].date, 'counted']);
      assert.equal((await x.myHours(await user('student'), q())).totals.time, '5:00');
      await x.changeCheckin(mgr, a.id, { sessionId: 's2', userId: ids.student2, reason: 'paper sheet' }, { add: true });
      assert.equal((await db.getActivityHoursByKey(`hrs|${a.id}|${ids.student2}`)).minutes, 300);
      await x.changeCheckin(mgr, a.id, { sessionId: 's1', userId: ids.student2, reason: 'wrong person' }, { add: false });
      await x.changeCheckin(mgr, a.id, { sessionId: 's2', userId: ids.student2, reason: 'wrong person' }, { add: false });
      assert.equal((await db.getActivityHoursByKey(`hrs|${a.id}|${ids.student2}`)).status, 'revoked');
      assert.equal((await db.listActivityHours({ activityId: a.id, limit: 10 })).length, 2);
      clock.reset();
    });

    await check('activities graduation: the activity line passes at exactly the required hours times 60 minutes', async () => {
      const s = await user('student3');
      const save = (minutes, n) => db.saveActivityHours([{ userId: s.id, activityId: null, claimId: `acl_edge${n}`, category: 'other', termId: null, on: day(-1), minutes, idemKey: `clm|edge${n}`, by: 'check', at: new Date().toISOString(), reason: '' }]);
      const ctx = { db, features: w.features };
      await save(119, 1);
      assert.deepEqual(await hooks.activitiesFor(ctx, { studentId: s.id, required: 2 }), { required: 2, done: 1, passed: false });
      await db.saveActivityHours([{ userId: s.id, activityId: null, claimId: 'acl_edge1', category: 'other', termId: null, on: day(-1), minutes: 120, idemKey: 'clm|edge1', by: 'check', at: new Date().toISOString(), reason: '' }]);
      assert.deepEqual(await hooks.activitiesFor(ctx, { studentId: s.id, required: 2 }), { required: 2, done: 2, passed: true });
    });

    await check('activities scale (json): 2,000 activities and 5,000 attendees — activitiesFor, attendanceOf pages and hoursMinutes answer in one call each', async () => {
      const base = await make('mgr', { category: 'arts' });
      for (let i = 0; i < 2000; i += 1) {
        await db.saveActivity({ ...base, id: `act_${crypto.randomUUID()}`, ref: R.newRef(), idemKey: null, idemHash: null, status: 'open', name: { en: `Bulk ${i}`, th: `ก ${i}` } }, { expectedVersion: 0 });
      }
      const wide = (await db.listActivities({ q: 'Bulk 1999', limit: 5 }))[0];
      const started = Date.now();
      const list = await db.activitiesFor({ unitIds: [units.fac.id, units.dept.id], student: true, from: new Date(0).toISOString(), limit: 50, offset: 0 });
      assert.equal(list.length, 50);
      assert.ok((await db.countActivitiesFor({ unitIds: [units.dept.id], student: true, from: new Date(0).toISOString() })) >= 2000);
      const rows = Array.from({ length: 5000 }, (_, i) => ({ activityId: wide.id, sessionId: 's1', userId: `bulk${String(i).padStart(5, '0')}`, method: 'import', by: 'check', at: new Date().toISOString() }));
      let added = 0;
      for (let i = 0; i < rows.length; i += 500) added += await db.addCheckins(rows.slice(i, i + 500));
      assert.equal(added, 5000);
      let after = '';
      let seen = 0;
      let pages = 0;
      for (;;) {
        const page = await db.attendanceOf({ activityId: wide.id, afterUserId: after, limit: 500 });
        if (!page.length) break;
        assert.ok(page.every((p) => p.minutes === 180));
        seen += page.length;
        pages += 1;
        after = page[page.length - 1].userId;
        if (page.length < 500) break;
      }
      assert.deepEqual([seen, pages], [5000, 10]);
      await db.saveActivityHours(rows.slice(0, 500).map((r) => ({ userId: r.userId, activityId: wide.id, claimId: null, category: 'arts', termId: null, on: day(2), minutes: 180, idemKey: `hrs|${wide.id}|${r.userId}`, by: 'check', at: r.at, reason: '' })));
      const map = await db.hoursMinutes({ userIds: rows.slice(0, 500).map((r) => r.userId) });
      assert.deepEqual([map.size, map.get('bulk00000')], [500, 180]);
      assert.ok(Date.now() - started < 60000, 'the bulk reads finish in reasonable time');
      assert.ok(typeof (await db.checkinCounts({ activityId: wide.id }))[0].count === 'number');
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { activitiesCheckinChecks };
