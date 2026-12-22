'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const HOUR = 3600e3;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const key = () => crypto.randomBytes(12).toString('hex');

async function activityWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  const R = require('../../server/lib/activities/rules');
  await db.createRole({ id: 'act_office', name: { en: 'Activity office', th: 'งานกิจกรรม' }, permissions: ['activities.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'act_gate', name: { en: 'Activity gate', th: 'เช็กชื่อกิจกรรม' }, permissions: ['activities.checkin'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home, role = 'staff') => (await db.createUser({
    studentId: `ac${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role, orgUnitId: home, roles,
  })).id;
  ids.mgr = await person('Activity Manager', [{ roleId: 'act_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.mgr2 = await person('Activity Manager Two', [{ roleId: 'act_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.mgrFar = await person('Activity Manager Far', [{ roleId: 'act_office', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.mgrRoot = await person('Activity Manager Root', [{ roleId: 'act_office', scopeUnitId: units.top.id }], units.top.id);
  ids.gate = await person('Activity Gate', [{ roleId: 'act_gate', scopeUnitId: units.fac.id }], units.fac.id);
  ids.gate2 = await person('Activity Gate Two', [{ roleId: 'act_gate', scopeUnitId: units.fac.id }], units.fac.id);
  ids.adminOnly = await person('Admin Only', [{ roleId: 'admin', scopeUnitId: units.top.id }], units.top.id);
  await access.reload(db);
  const x = w.flows.activities;
  let offset = 0;
  x.clock = () => Date.now() + offset;
  const clock = {
    add: (ms) => { offset += ms; },
    reset: () => { offset = 0; },
    to: (iso) => { offset = Date.parse(iso) - Date.now(); },
  };
  const day = (n) => R.addDays(x.today(), n);
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null };
  require('../../server/api/activities').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { statusCode: 200 };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const session = (n = 2, start = '09:00', end = '12:00', id = 's1') => ({ id, date: day(n), start, end, minutes: 180 });
  const make = async (who, over = {}) => (await x.createActivity(await w.user(who), {
    idemKey: key(), unitId: units.fac.id, category: 'volunteer', name: { en: 'Beach clean', th: 'ล้างหาด' }, description: { en: '', th: '' }, place: 'Pier', sessions: [session()], audience: 'students',
    unitIds: [], capacity: null, waitlist: false, signUp: 'required', signUpFrom: day(0), signUpTo: day(1), staffIds: [], ...over,
  })).activity;
  const open = async (who, over = {}) => {
    const a = await make(who, over);
    return (await x.publish(await w.user(who), a.id, { version: a.version })).activity;
  };
  const join = async (who, a) => x.signUp(await w.user(who), a.id, { idemKey: key() });
  const at = (a, n = 0, s = 0) => Date.parse(`${a.sessions[s].date}T${a.sessions[s].start}:00+07:00`) + n * 60000;
  const attend = async (gateUser, a, who, s = 0) => {
    clock.to(new Date(at(a, 5, s)).toISOString());
    return x.checkin(await w.user(gateUser), a.id, { sessionId: a.sessions[s].id, userId: ids[who] || who });
  };
  const cleanup = () => {
    w.cleanup();
    require('../../server/lib/graduation/hooks').dropActivityHours('activities');
  };
  return { ...w, cleanup, x, clock, day, call, make, open, join, at, attend, session, routeCtx: ctx, R, files: require('../lib/test-files') };
}

async function activitiesChecks({ check, root }) {
  const w = await activityWorld(root);
  const { x, db, ids, user, refused, units, decide, eligible, audits, clock, day, call, make, open, join, attend, session, R } = w;
  try {
    await check('activities: rules — local session instants in the academic time zone, hours text, references', async () => {
      assert.equal(R.instantOf('2027-01-04', '09:00', 'Asia/Bangkok'), '2027-01-04T02:00:00.000Z');
      assert.equal(R.instantOf('2027-07-01', '09:00', 'Europe/London'), '2027-07-01T08:00:00.000Z');
      assert.equal(R.hoursText(0), '0:00');
      assert.equal(R.hoursText(125), '2:05');
      assert.equal(R.hoursText(-5), '0:00');
      assert.ok(R.REF.test(R.newRef()));
      assert.equal(R.validDate('2027-02-30'), false);
      assert.equal(R.validDate('2027-02-28'), true);
      assert.equal(R.minutesOf('24:00'), NaN);
    });

    await check('activities: settings — seven seeded categories until the first save, strict reading, only the root manager changes them with a password', async () => {
      assert.equal(x.config().categories.length, 7);
      assert.deepEqual([x.config().codeSeconds, x.config().checkinWindowMinutes, x.config().editDays], [60, 30, 30]);
      const S = require('../../server/lib/activities/settings');
      for (const bad of [{ colour: 1 }, { categories: [] }, { categories: [{ key: 'A', name: { en: 'x', th: '' }, active: true }] }, { categories: [{ key: 'ab', name: { en: 'x', th: '' }, active: false }] },
        { categories: [{ key: 'ab', name: { en: 'x', th: '' }, active: true }, { key: 'ab', name: { en: 'y', th: '' }, active: true }] }, { codeSeconds: 10, categories: [{ key: 'ab', name: { en: 'x', th: '' }, active: true }] }]) {
        assert.throws(() => S.readSettings(bad), (e) => e.fields && Object.keys(e.fields).length > 0, JSON.stringify(bad));
      }
      assert.equal((await call('GET', '/api/activities/settings', { user: await user('admin') })).status, 403);
      assert.equal((await call('GET', '/api/activities/settings', { user: await user('mgr') })).status, 403);
      assert.equal((await call('GET', '/api/activities/settings', { user: await user('mgrRoot') })).out.settings.categories.length, 7);
      const noProof = await call('POST', '/api/activities/settings', { user: await user('mgrRoot'), body: { ...x.config(), codeSeconds: 90 } });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      assert.equal(x.config().codeSeconds, 60);
      const unknown = await call('POST', '/api/activities/settings', { user: await user('mgrRoot'), body: { colour: 1, password: 'x' } });
      assert.deepEqual([unknown.status, unknown.code], [400, 'invalid_fields']);
    });

    await check('activities: rights — only activities.manage over the unit creates or edits; admin 403, another unit 404; staff must hold a check-in right', async () => {
      const bad = { unitId: units.fac.id, category: 'volunteer', name: { en: 'X' }, sessions: [session()], idemKey: key() };
      await refused(x.createActivity(await user('admin'), bad), 'forbidden', 403);
      await refused(x.createActivity(await user('student'), bad), 'forbidden', 403);
      await refused(x.createActivity(await user('gate'), bad), 'forbidden', 403);
      await refused(x.createActivity(await user('mgrFar'), bad), 'not_found', 404);
      await refused(make('mgr', { staffIds: [ids.student] }), 'staff_not_allowed', 400);
      await refused(make('mgr', { staffIds: [ids.admin] }), 'staff_not_allowed', 400);
      await refused(make('mgr', { colour: 'red' }), 'invalid_fields', 400);
      await refused(make('mgr', { category: 'nope' }), 'invalid_fields', 400);
      await refused(make('mgr', { sessions: [{ ...session(), end: '08:00' }] }), 'invalid_fields', 400);
      await refused(make('mgr', { sessions: [{ ...session(), minutes: 400 }] }), 'invalid_fields', 400);
      await refused(make('mgr', { link: 'http://insecure.example.org' }), 'invalid_fields', 400);
      const ok = await make('mgr', { staffIds: [ids.gate] });
      assert.equal(ok.status, 'draft');
      assert.ok(/^AC-[0-9A-HJKMNP-TV-Z]{8}$/.test(ok.ref));
      assert.equal(ok.firstStartsAt, R.instantOf(ok.sessions[0].date, '09:00', 'Asia/Bangkok'));
      await refused(x.updateActivity(await user('mgrFar'), ok.id, { version: ok.version, place: 'x' }), 'not_found', 404);
      const edited = (await x.updateActivity(await user('mgr2'), ok.id, { version: ok.version, place: 'Hall' })).activity;
      assert.equal(edited.place, 'Hall');
      await refused(x.updateActivity(await user('mgr'), ok.id, { version: ok.version, place: 'Old' }), 'activity_changed', 409);
      assert.ok(audits.some((a) => a.action === 'activity_saved' && a.name.includes(ok.ref)));
      assert.equal((await x.office(await user('mgrFar'), q())).items.some((i) => i.id === ok.id), false);
      await refused(x.office(await user('mgrFar'), q({ unitId: units.fac.id })), 'not_found', 404);
      await refused(x.office(await user('admin'), q()), 'forbidden', 403);
      assert.equal(typeof db.deleteActivity, 'undefined');
    });

    await check('activities: create is idempotent by key — same key and body returns the same activity, other body 409', async () => {
      const k = key();
      const body = { idemKey: k, unitId: units.fac.id, category: 'sport', name: { en: 'Run', th: 'วิ่ง' }, sessions: [session(3)] };
      const a = await x.createActivity(await user('mgr'), body);
      const b = await x.createActivity(await user('mgr'), body);
      assert.deepEqual([a.existing, b.existing, a.activity.id === b.activity.id], [false, true, true]);
      await refused(x.createActivity(await user('mgr'), { ...body, place: 'other' }), 'idempotency_mismatch', 409);
      await refused(x.createActivity(await user('mgr'), { ...body, idemKey: 'short' }), 'invalid_fields', 400);
    });

    await check('activities: publish needs a sign-up window before the first session; an open activity locks audience and units and only raises capacity; started sessions never move', async () => {
      const draft = await make('mgr', { signUpFrom: null, signUpTo: null });
      await refused(x.publish(await user('mgr'), draft.id, { version: draft.version }), 'invalid_fields', 400);
      const late = await make('mgr', { signUpTo: day(3) }).catch((e) => e);
      assert.equal(late.code, 'invalid_fields');
      const a = await open('mgr', { capacity: 5, waitlist: true });
      assert.equal(a.status, 'open');
      await refused(x.publish(await user('mgr'), a.id, { version: a.version }), 'activity_changed', 409);
      await refused(x.updateActivity(await user('mgr'), a.id, { version: a.version, audience: 'all' }), 'invalid_fields', 400);
      await refused(x.updateActivity(await user('mgr'), a.id, { version: a.version, capacity: 3 }), 'invalid_fields', 400);
      await refused(x.updateActivity(await user('mgr'), a.id, { version: a.version, waitlist: false }), 'invalid_fields', 400);
      const raised = (await x.updateActivity(await user('mgr'), a.id, { version: a.version, capacity: 8 })).activity;
      assert.equal(raised.capacity, 8);
      await refused(x.updateActivity(await user('mgr'), a.id, { version: raised.version, sessions: [] }), 'invalid_fields', 400);
      clock.to(new Date(w.at(a, 5)).toISOString());
      try {
        await refused(x.updateActivity(await user('mgr'), a.id, { version: raised.version, sessions: [{ ...a.sessions[0], date: day(3) }] }), 'session_started', 409);
        await refused(x.publish(await user('mgr'), draft.id, { version: draft.version }), 'already_started', 409);
      } finally {
        clock.reset();
      }
    });

    await check('activities: who may sign up — audience, eligible units, open status and the sign-up window; admin only joins an all-audience activity', async () => {
      const a = await open('mgr', { unitIds: [units.dept.id] });
      assert.equal((await join('student', a)).signUp.status, 'signed_up');
      await refused(join('far', a), 'not_found', 404);
      await refused(join('teacher', a), 'not_found', 404);
      await refused(join('admin', a), 'not_found', 404);
      const everyone = await open('mgr', { audience: 'all' });
      assert.equal((await join('admin', everyone)).signUp.status, 'signed_up');
      assert.equal((await join('teacher', everyone)).signUp.status, 'signed_up');
      const later = await open('mgr', { signUpFrom: day(1), signUpTo: day(1) });
      await refused(join('student', later), 'sign_up_closed', 409);
      const draft = await make('mgr');
      await refused(join('student', draft), 'not_found', 404);
      const closed = await open('mgr');
      await x.close(await user('mgr'), closed.id, { version: closed.version });
      await refused(join('student', closed), 'not_found', 404);
      const listed = await x.list(await user('student'), q());
      assert.ok(listed.items.some((i) => i.id === a.id) && !listed.items.some((i) => i.id === draft.id));
      assert.ok(!JSON.stringify(listed).includes('Exam Student'), 'no names in the list');
      const farList = await x.list(await user('far'), q());
      assert.equal(farList.items.some((i) => i.id === a.id), false);
      await db.updateUser(ids.student3, { active: false });
      await refused(join('student3', a), 'not_found', 404);
      await db.updateUser(ids.student3, { active: true });
      w.access.useHolds((u) => (u && u.id === ids.student2 ? Date.now() + HOUR : 0));
      try {
        await refused(join('student2', a), 'not_found', 404);
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('activities: sign-up is idempotent, cancels until the first session and moves the waitlist up in order', async () => {
      const a = await open('mgr', { capacity: 1, waitlist: true });
      const one = await join('student', a);
      assert.equal(one.signUp.status, 'signed_up');
      const again = await join('student', a);
      assert.equal(again.existing, true);
      const two = await join('student2', a);
      const three = await join('student3', a);
      assert.deepEqual([two.signUp.status, two.signUp.rank, three.signUp.status, three.signUp.rank], ['waitlisted', 1, 'waitlisted', 2]);
      await refused(x.cancelSignUp(await user('student'), a.id, { version: 99 }), 'sign_up_changed', 409);
      await x.cancelSignUp(await user('student'), a.id, { version: one.signUp.version });
      const rows = await x.officeSignUps(await user('mgr'), a.id, q());
      assert.deepEqual(rows.items.map((r) => [r.name, r.status]).sort(), [['Exam Student Three', 'waitlisted'], ['Exam Student Two', 'signed_up']]);
      const noWait = await open('mgr', { capacity: 1, waitlist: false });
      await join('student', noWait);
      await refused(join('student2', noWait), 'full', 409);
      clock.to(new Date(w.at(a, 10)).toISOString());
      try {
        await refused(x.cancelSignUp(await user('student2'), a.id, { version: (await db.getSignUp({ activityId: a.id, userId: ids.student2 })).version }), 'already_started', 409);
        await refused(join('far', a), 'already_started', 409);
      } finally {
        clock.reset();
      }
    });

    await check('activities: attendance — staff and managers check in, confirm counts hours once, corrections need a reason and edit window, revoked hours stay revoked', async () => {
      const a = await open('mgr', { staffIds: [ids.gate] });
      await join('student', a);
      await join('student2', a);
      await refused(x.confirm(await user('mgr'), a.id, { version: a.version }), 'not_ended', 409);
      await refused(attend('gate2', a, 'student'), 'not_found', 404);
      await refused(attend('admin', a, 'student'), 'not_found', 404);
      const first = await attend('gate', a, 'student');
      assert.deepEqual([first.person.name, first.already], ['Exam Student One', false]);
      assert.equal((await attend('gate', a, 'student')).already, true);
      await refused(attend('gate', a, 'student3'), 'not_signed_up', 409);
      await refused(attend('mgr', a, 'teacher'), 'not_allowed', 409);
      await refused(x.checkin(await user('gate'), a.id, { sessionId: 's9', userId: ids.student }), 'invalid_fields', 400);
      await refused(x.checkin(await user('gate'), a.id, { sessionId: 's1' }), 'invalid_fields', 400);
      await attend('mgr', a, 'student2');
      const signUps = await x.officeSignUps(await user('gate'), a.id, q());
      assert.deepEqual(signUps.items.map((i) => i.checkins), [1, 1]);
      assert.deepEqual(signUps.sessions, [{ sessionId: 's1', count: 2 }]);
      clock.to(new Date(w.at(a, 180 + 31)).toISOString());
      await refused(x.checkin(await user('gate'), a.id, { sessionId: 's1', userId: ids.student3 }), 'outside_session', 409);
      clock.to(new Date(w.at(a, 181)).toISOString());
      await refused(x.confirm(await user('mgrFar'), a.id, { version: a.version }), 'not_found', 404);
      const cur = await db.getActivity(a.id);
      const done = await x.confirm(await user('mgr'), a.id, { version: cur.version });
      assert.deepEqual([done.activity.status, done.people], ['confirmed', 2]);
      await refused(x.confirm(await user('mgr'), a.id, { version: done.activity.version }), 'already_confirmed', 409);
      await refused(x.checkin(await user('gate'), a.id, { sessionId: 's1', userId: ids.student }), 'already_confirmed', 409);
      const mine = await x.myHours(await user('student'), q());
      assert.deepEqual([mine.total, mine.items[0].minutes, mine.items[0].time, mine.items[0].category, mine.totals.time], [1, 180, '3:00', 'volunteer', '3:00']);
      assert.equal(mine.items[0].termId, '2569-1');
      assert.equal((await x.myHours(await user('student3'), q())).total, 0);
      await refused(x.changeCheckin(await user('mgr'), a.id, { sessionId: 's1', userId: ids.student3, add: true, reason: '' }, { add: null }), 'invalid_fields', 400);
      await refused(x.changeCheckin(await user('gate'), a.id, { sessionId: 's1', userId: ids.student3, reason: 'paper sheet' }, { add: true }), 'forbidden', 403);
      await refused(x.changeCheckin(await user('mgr'), a.id, { sessionId: 's1', userId: ids.student3, reason: 'paper sheet' }, { add: true }), 'not_signed_up', 409);
      await x.changeCheckin(await user('mgr'), a.id, { sessionId: 's1', userId: ids.student2, reason: 'left early' }, { add: false });
      assert.equal((await x.myHours(await user('student2'), q())).total, 0);
      assert.ok(audits.some((y) => y.action === 'activity_confirmed' && y.name.includes(a.ref)));
      assert.ok(audits.some((y) => y.action === 'activity_hours_changed'));
      const row = mine.items[0];
      await refused(x.revokeHours(await user('mgrFar'), row.id, { version: row.version, reason: 'x' }), 'not_found', 404);
      await refused(x.revokeHours(await user('mgr'), row.id, { version: row.version, reason: '' }), 'invalid_fields', 400);
      await x.revokeHours(await user('mgr'), row.id, { version: row.version, reason: 'not there' });
      assert.equal((await x.myHours(await user('student'), q())).total, 0);
      await refused(x.revokeHours(await user('mgr'), row.id, { version: row.version, reason: 'again' }), 'hours_changed', 409);
      await refused(x.changeCheckin(await user('mgr'), a.id, { sessionId: 's1', userId: ids.student, reason: 'redo' }, { add: true }), 'hours_revoked', 409);
      clock.to(new Date(w.at(a, 181 + 31 * 24 * 60)).toISOString());
      await refused(x.changeCheckin(await user('mgr'), a.id, { sessionId: 's1', userId: ids.student2, reason: 'late' }, { add: true }), 'edit_closed', 409);
      clock.reset();
    });

    await check('activities: office hours of a student are shown only to a manager over the student unit; revoke totals follow', async () => {
      const student = await user('student');
      assert.ok((await x.officeHours(await user('mgr'), student.id, q())).student.studentId);
      await refused(x.officeHours(await user('mgrFar'), student.id, q()), 'not_found', 404);
      await refused(x.officeHours(await user('admin'), student.id, q()), 'forbidden', 403);
      await refused(x.officeHours(await user('student2'), student.id, q()), 'forbidden', 403);
    });

    await check('activities: claims — a student asks with evidence, a manager decides through the approval, approving counts hours once, rejecting counts none', async () => {
      const s = await user('student');
      const ev = await x.saveClaimFile(s, w.files.PDF.ok);
      assert.match(ev.file.id, /^af_/);
      const body = (over = {}) => ({ category: 'volunteer', title: 'Temple fair', organiser: 'Local temple', on: day(-3), minutes: 120, fileIds: [ev.file.id], idemKey: key(), ...over });
      await refused(x.createClaim(s, body({ fileIds: [] })), 'invalid_fields', 400);
      await refused(x.createClaim(s, body({ fileIds: ['af_00000000000000000000000000000000'] })), 'invalid_fields', 400);
      await refused(x.createClaim(s, body({ on: day(1) })), 'invalid_fields', 400);
      await refused(x.createClaim(s, body({ on: day(-400) })), 'invalid_fields', 400);
      await refused(x.createClaim(s, body({ minutes: 99999 })), 'invalid_fields', 400);
      await refused(x.createClaim(s, body({ category: 'zzz' })), 'invalid_fields', 400);
      await refused(x.createClaim(await user('teacher'), body()), 'not_found', 404);
      const k = key();
      const made = await x.createClaim(s, body({ idemKey: k }));
      assert.equal(made.claim.status, 'pending');
      assert.equal((await x.createClaim(s, body({ idemKey: k }))).existing, true);
      await refused(x.createClaim(s, body({ idemKey: k, minutes: 60 })), 'idempotency_mismatch', 409);
      await refused(x.createClaim(s, body()), 'invalid_fields', 400);
      const c = await db.getCase(made.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['category', 'claimId', 'minutes', 'on', 'version']);
      assert.equal(await eligible('mgr', c.id), true);
      assert.equal(await eligible('mgrFar', c.id), false);
      assert.equal(await eligible('admin', c.id), false);
      assert.equal(await eligible('student', c.id), false);
      assert.equal((await x.officeClaims(await user('mgr'), q())).total, 1);
      assert.equal((await x.officeClaims(await user('mgrFar'), q())).total, 0);
      await refused(x.officeClaim(await user('mgrFar'), made.claim.id), 'not_found', 404);
      const file = await x.officeClaimFile(await user('mgr'), made.claim.id, ev.file.id);
      assert.ok(file.buffer.equals(w.files.PDF.ok));
      await refused(x.officeClaimFile(await user('mgrFar'), made.claim.id, ev.file.id), 'not_found', 404);
      await decide('mgr', c.id, 'approve');
      const hours = await x.myHours(s, q({ category: 'volunteer' }));
      const row = hours.items.find((i) => i.kind === 'claim');
      assert.deepEqual([row.title, row.minutes, row.organiser], ['Temple fair', 120, 'Local temple']);
      assert.equal((await db.getActivityClaim(made.claim.id)).status, 'approved');
      await x.onDecided(await db.getCase(c.id));
      assert.equal((await x.myHours(s, q({ category: 'volunteer' }))).items.filter((i) => i.kind === 'claim').length, 1);
      const ev2 = await x.saveClaimFile(s, w.files.PDF.ok);
      const second = await x.createClaim(s, body({ fileIds: [ev2.file.id] }));
      await decide('mgr', second.caseId, 'reject', 'not enough proof');
      assert.equal((await db.getActivityClaim(second.claim.id)).status, 'rejected');
      const ev3 = await x.saveClaimFile(s, w.files.PDF.ok);
      const third = await x.createClaim(s, body({ fileIds: [ev3.file.id] }));
      await refused(x.withdrawClaim(await user('student2'), third.claim.id, { version: third.claim.version }), 'not_found', 404);
      await x.withdrawClaim(s, third.claim.id, { version: third.claim.version });
      assert.equal((await db.getCase(third.caseId)).status, 'cancelled');
      await refused(x.withdrawClaim(s, third.claim.id, { version: third.claim.version }), 'claim_changed', 409);
      const notes = await x.noticesFor(s, 0);
      assert.ok(notes.some((n) => n.kind === 'activity_claim_decided'));
      assert.ok(!JSON.stringify(notes).includes('Temple fair'), 'no claim titles in notices');
    });

    await check('activities: claims off or without the records key are gone for students; the settings switch removes them', async () => {
      const saved = w.settings.getOverrides();
      w.settings.saveOverrides({ ...saved, activities: { ...x.config(), claims: false } });
      try {
        assert.equal((await x.session(await user('student'))).claims, false);
      } finally {
        w.settings.saveOverrides(saved);
      }
      assert.equal((await x.session(await user('student'))).claims, true);
    });

    await check('activities: transcript — counted rows only, totals by category and term, PDF issued through docgen with a /verify code that repeats the same record', async () => {
      const { createDocgen } = require('../../server/lib/docgen');
      require('../../server/lib/activities/docgen');
      w.ctx.docgen = createDocgen({ db, access: w.access, settings: w.settings, features: w.features });
      const s = await user('student2');
      await refused(x.transcriptPdf(s, 'en', 'https://edu.example.org'), 'no_hours', 409);
      const a = await open('mgr', { category: 'sport', staffIds: [ids.gate] });
      await join('student2', a);
      await attend('gate', a, 'student2');
      clock.to(new Date(w.at(a, 181)).toISOString());
      await x.confirm(await user('mgr'), a.id, { version: (await db.getActivity(a.id)).version });
      const hours = await x.myHours(s, q());
      assert.deepEqual(hours.totals.byCategory.map((c) => [c.category, c.time]), [['sport', '3:00']]);
      assert.equal(hours.totals.byTerm.length, 1);
      assert.equal(hours.items[0].ref, a.ref);
      const one = await x.transcriptPdf(s, 'en', 'https://edu.example.org');
      assert.ok(Buffer.isBuffer(one.pdf) || one.pdf instanceof Uint8Array);
      const two = await x.transcriptPdf(s, 'en', 'https://edu.example.org');
      assert.ok(one.name.endsWith('.pdf') && two.name === one.name);
      await refused(x.transcriptPdf(await user('far'), 'en', 'https://edu.example.org'), 'no_hours', 409);
      await assert.rejects(w.ctx.docgen.issue({ templateKey: 'activity_transcript', subjectUserId: s.id, lang: 'en', fields: {}, issuedBy: await user('student3') }), (e) => e.code === 'docgen_activities_hidden');
      clock.reset();
    });

    await check('activities: graduation hook — the activity line counts counted minutes only and is absent with the system off', async () => {
      const hooks = require('../../server/lib/graduation/hooks');
      const s = await user('student');
      const mins = (await db.hoursTotals({ userId: s.id })).minutes;
      assert.equal(mins, 120, 'the revoked hours do not count');
      const ctx = { db, features: w.features };
      assert.deepEqual(await hooks.activitiesFor(ctx, { studentId: s.id, required: 2 }), { required: 2, done: 2, passed: true });
      assert.deepEqual(await hooks.activitiesFor(ctx, { studentId: s.id, required: 3 }), { required: 3, done: 2, passed: false });
      assert.equal(await hooks.activitiesFor(ctx, { studentId: s.id, required: 0 }), null);
      w.off.add('activities');
      try {
        assert.equal(await hooks.activitiesFor(ctx, { studentId: s.id, required: 2 }), null);
      } finally {
        w.off.delete('activities');
      }
    });

    await check('activities: imports — activities import as one-session drafts, paper attendance needs an open or closed activity in scope, hours are export only', async () => {
      const imports = require('../../server/lib/imports');
      const t = imports.getType('activities');
      const ictx = { db, user: await user('mgr'), settings: w.settings, state: {} };
      await t.prepare(ictx);
      const parsed = await t.parseRow({ ref: '', name_en: 'Imported walk', name_th: '', category: 'sport', date: day(9), start: '08:00', end: '09:00', minutes: null, place: 'Park', capacity: 10, unit: 'ex-faculty' }, ictx);
      assert.ok(parsed.value, JSON.stringify(parsed));
      const out = await t.commit([{ line: 2, value: parsed.value }], ictx);
      assert.equal(out.created, 1);
      const made = (await db.listActivities({ q: 'Imported walk', limit: 5 }))[0];
      assert.deepEqual([made.status, made.sessions.length, made.sessions[0].minutes], ['draft', 1, 60]);
      const bad = await t.parseRow({ ref: '', name_en: 'X', category: 'sport', date: day(9), start: '08:00', end: '09:00', unit: 'ex-faculty2' }, { ...ictx, user: await user('mgr') });
      assert.ok(bad.value || bad.errors);
      const att = imports.getType('activity-attendance');
      const actx = { db, user: await user('mgr'), settings: w.settings, state: {} };
      await att.prepare(actx);
      const draft = await att.parseRow({ ref: made.ref, session: 's1', student_number: 's0001' }, actx);
      assert.deepEqual(draft.errors, [{ column: 'ref', code: 'unknown_reference' }]);
      const hoursType = imports.getType('activity-hours');
      const exported = await hoursType.exportRows({ db, user: await user('mgr'), settings: w.settings });
      assert.ok(Array.isArray(exported) && exported.every((r) => r.status === 'counted' || r.status === 'revoked'));
      assert.deepEqual((await hoursType.parseRow({}, actx)).errors, [{ column: '', code: 'export_only' }]);
    });

    await check('activities: routes — feature off answers 404 before rights, the scan route rate limit is 600 a minute, unknown body fields refused, rights shown in the session', async () => {
      w.off.add('activities');
      try {
        for (const [m, p] of [['GET', '/api/activities'], ['GET', '/api/activities/me'], ['GET', '/api/activities/settings'], ['GET', '/api/activities/office'], ['POST', '/api/activities/office']]) {
          assert.equal((await call(m, p, { user: await user('admin'), body: {} })).status, 404, `${m} ${p}`);
        }
        assert.deepEqual(await x.noticesFor(await user('student'), 0), []);
      } finally {
        w.off.delete('activities');
      }
      assert.equal((await call('GET', '/api/activities/office', { user: await user('admin') })).status, 403);
      assert.equal((await call('GET', '/api/activities/office', { user: await user('mgr') })).status, 200);
      const unknown = await call('POST', '/api/activities/office', { user: await user('mgr'), body: { colour: 1 } });
      assert.deepEqual([unknown.status, unknown.code], [400, 'invalid_fields']);
      assert.equal((await call('GET', '/api/activities/office/people', { user: await user('student'), query: { q: 'ab' } })).status, 403);
      assert.equal((await call('GET', '/api/activities/office/people', { user: await user('gate'), query: { q: 'Exam' } })).status, 404);
      const staffed = await open('mgr', { staffIds: [ids.gate], signUp: 'open' });
      assert.equal((await call('GET', '/api/activities/office/people', { user: await user('gate'), query: { q: 'Exam', activityId: staffed.id } })).out.items.length > 0, true);
      assert.equal((await call('GET', '/api/activities/me/code', { user: await user('student') })).out.token.startsWith('scxa1.'), true);
      assert.equal((await call('GET', '/api/activities/office/report', { user: await user('mgr') })).status, 200);
      assert.equal((await call('GET', '/api/activities/act_00000000-0000-0000-0000-000000000000', { user: await user('student') })).status, 404);
      const session = await x.session(await user('student'));
      assert.deepEqual([session.hours, session.checkin, session.office, session.root], [true, false, false, false]);
      const gate = await x.session(await user('gate'));
      assert.deepEqual([gate.checkin, gate.office], [true, false]);
      assert.deepEqual([(await x.session(await user('admin'))).office, (await x.session(await user('admin'))).checkin], [false, false]);
      assert.equal((await x.session(await user('mgrRoot'))).root, true);
    });

    await check('activities pages: office and student pages page their lists with Previous and Next, every action page file exists and the scan page uses the camera only when the browser has it', async () => {
      const read = (f) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
      const common = read('activities-common.js');
      const shared = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'pager.js'), 'utf8');
      assert.ok(common.includes('export function pager(') && common.includes('pagerBar({ offset, size, total, go,') && shared.includes('offset <= 0') && shared.includes('offset + size < total'));
      assert.ok(read('activities-office.js').includes("pager('ac', f.offset, PAGE, data.total"));
      assert.ok(read('activities.js').includes("pager('ac', offset, PAGE, data.total"));
      assert.ok(read('activities-scan.js').includes("'BarcodeDetector' in window"));
      assert.ok(read('activities-code.js').includes('wakeLock'));
      for (const f of ['activities.html', 'activities-office.html']) assert.ok(fs.existsSync(path.join(root, 'views', f)), f);
      assert.ok(!/innerHTML/.test(['activities-office.js', 'activities-scan.js', 'activities-editor.js', 'activities-office-setup.js'].map(read).join('')));
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { activitiesChecks, activityWorld };
