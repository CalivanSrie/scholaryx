'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const HOUR = 3600e3;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function bookingWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.createRole({ id: 'rooms_office', name: { en: 'Rooms office', th: 'งานห้อง' }, permissions: ['bookings.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `bk${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.mgr = await person('Rooms Manager', [{ roleId: 'rooms_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.mgr2 = await person('Rooms Manager Two', [{ roleId: 'rooms_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.mgrFar = await person('Rooms Manager Far', [{ roleId: 'rooms_office', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.mgrRoot = await person('Rooms Manager Root', [{ roleId: 'rooms_office', scopeUnitId: units.top.id }], units.top.id);
  ids.adminOnly = await person('Admin Only', [{ roleId: 'admin', scopeUnitId: units.top.id }], units.top.id);
  await access.reload(db);
  w.settings.saveOverrides({ ...w.settings.getOverrides(), bookings: { maxActivePerUser: 50, maxLoanDays: 14 } });
  const x = w.flows.bookings;
  let offset = 0;
  x.clock = () => Date.now() + offset;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const day = (n) => require('../../server/lib/bookings/rules').addDays(x.today(), n);
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null };
  require('../../server/api/bookings').register((method, pattern, handler) => {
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
  const resource = async (who, over = {}) => (await x.createResource(await w.user(who), {
    unitId: units.fac.id, kind: 'room', code: `R${crypto.randomBytes(3).toString('hex')}`, name: { en: 'Seminar room', th: 'ห้องสัมมนา' }, room: 'R101', building: 'B1', capacity: 40,
    audience: 'all', requiresApproval: false, managerIds: [], rules: { days: [1, 2, 3, 4, 5, 6, 7], opensAt: '07:00', closesAt: '22:00', minMinutes: 15, maxMinutes: 720, leadDays: 365, noticeHours: 0 },
    ...over,
  })).resource;
  return { ...w, x, clock, day, call, resource, routeCtx: ctx };
}

async function bookingsChecks({ check, root }) {
  const R = require('../../server/lib/bookings/rules');
  const w = await bookingWorld(root);
  const { x, db, ids, user, refused, units, decide, eligible, audits, clock, day, call, resource } = w;
  const MARK = 'PURPOSE-MARKER-7731 board meeting';
  try {
    await check('bookings: rules — 15-minute slots, equipment days, local instants in the academic time zone, busy spans merge', async () => {
      assert.deepEqual(R.roomSlots('2027-01-04', '09:00', '10:00'), ['2027-01-04T09:00', '2027-01-04T09:15', '2027-01-04T09:30', '2027-01-04T09:45']);
      assert.deepEqual(R.daySlots('2027-01-30', '2027-02-02'), ['2027-01-30', '2027-01-31', '2027-02-01', '2027-02-02']);
      assert.equal(R.instantOf('2027-01-04', '09:00', 'Asia/Bangkok'), '2027-01-04T02:00:00.000Z');
      assert.equal(R.instantOf('2027-07-01', '09:00', 'Europe/London'), '2027-07-01T08:00:00.000Z');
      assert.equal(R.weekday('2027-01-03'), 7);
      assert.deepEqual(R.spans([{ slot: '2027-01-04T09:00', status: 'approved' }, { slot: '2027-01-04T09:15', status: 'checked_out' }, { slot: '2027-01-04T09:30', status: 'pending' }], 'room'),
        [{ from: '2027-01-04T09:00', to: '2027-01-04T09:30', status: 'held' }, { from: '2027-01-04T09:30', to: '2027-01-04T09:45', status: 'pending' }]);
    });

    await check('bookings: resources — only bookings.manage over the unit creates or edits; admin 403, another unit 404, code unique per unit, managers must hold the right; never deleted', async () => {
      const r = await resource('mgr', { code: 'SEM-1' });
      assert.equal(r.version, 1);
      await refused(x.createResource(await user('admin'), { unitId: units.fac.id, kind: 'room', code: 'X1', name: { en: 'X' } }), 'forbidden', 403);
      await refused(x.officeResources(await user('admin'), q()), 'forbidden', 403);
      await refused(x.createResource(await user('mgrFar'), { unitId: units.fac.id, kind: 'room', code: 'X1', name: { en: 'X' } }), 'not_found', 404);
      await refused(x.updateResource(await user('mgrFar'), r.id, { version: r.version, active: false }), 'not_found', 404);
      await refused(resource('mgr', { code: 'sem-1' }), 'code_taken', 409);
      await refused(resource('mgr', { code: 'SEM-2', requiresApproval: true, managerIds: [] }), 'invalid_fields', 400);
      await refused(resource('mgr', { code: 'SEM-2', requiresApproval: true, managerIds: [ids.mgrFar] }), 'manager_not_allowed', 400);
      await refused(resource('mgr', { code: 'SEM-2', requiresApproval: true, managerIds: [ids.admin] }), 'manager_not_allowed', 400);
      await refused(resource('mgr', { code: 'SEM-2', rules: { opensAt: '07:10' } }), 'invalid_fields', 400);
      await refused(resource('mgr', { code: 'SEM-2', colour: 'red' }), 'invalid_fields', 400);
      const edited = (await x.updateResource(await user('mgr2'), r.id, { version: r.version, capacity: 30 })).resource;
      assert.equal(edited.capacity, 30);
      assert.deepEqual((await db.getBookingResource(r.id)).editors.sort(), [ids.mgr, ids.mgr2].sort());
      await refused(x.updateResource(await user('mgr'), r.id, { version: r.version, capacity: 20 }), 'resource_changed', 409);
      await refused(x.updateResource(await user('mgr'), r.id, { version: edited.version, kind: 'equipment' }), 'invalid_fields', 400);
      assert.ok(audits.some((a) => a.action === 'booking_resource_saved' && a.name === `${r.id} SEM-1`));
      const list = await x.officeResources(await user('mgrFar'), q());
      assert.equal(list.items.some((i) => i.id === r.id), false);
      await refused(x.officeResources(await user('mgrFar'), q({ unitId: units.fac.id })), 'not_found', 404);
      assert.equal(typeof db.deleteBookingResource, 'undefined');
    });

    await check('bookings: who may book — audience, unitOnly and active; a held or inactive account gets 404; availability shows no names or purposes', async () => {
      const staffOnly = await resource('mgr', { code: 'STAFF-1', audience: 'staff' });
      const unitOnly = await resource('mgr', { code: 'UNIT-1', unitOnly: true });
      const student = await user('student');
      const far = await user('far');
      await refused(x.book(student, { resourceId: staffOnly.id, date: day(3), start: '09:00', end: '10:00', purpose: 'x' }), 'not_found', 404);
      assert.equal((await x.resources(student, q())).items.some((i) => i.id === staffOnly.id), false);
      assert.equal((await x.resources(await user('teacher'), q())).items.some((i) => i.id === staffOnly.id), true);
      const adminOnly = await user('adminOnly');
      assert.equal((await x.resources(adminOnly, q())).items.some((i) => i.id === staffOnly.id), false);
      await refused(x.book(adminOnly, { resourceId: staffOnly.id, date: day(3), start: '09:00', end: '10:00', purpose: 'x' }), 'not_found', 404);
      await refused(x.book(far, { resourceId: unitOnly.id, date: day(3), start: '09:00', end: '10:00', purpose: 'x' }), 'not_found', 404);
      const ok = await x.book(student, { resourceId: unitOnly.id, date: day(3), start: '09:00', end: '10:00', purpose: MARK });
      assert.equal(ok.booking.status, 'approved');
      const admin = await user('admin');
      await refused(x.book(admin, { resourceId: unitOnly.id, date: day(3), start: '11:00', end: '12:00', purpose: 'admin seminar' }), 'not_found', 404);
      const open = await resource('mgr', { code: 'OPEN-1' });
      assert.equal((await x.book(admin, { resourceId: open.id, date: day(3), start: '11:00', end: '12:00', purpose: 'admin seminar' })).booking.status, 'approved');
      await x.book(await user('student2'), { resourceId: unitOnly.id, date: day(3), start: '11:00', end: '12:00', purpose: 'other' });
      const view = await x.availability(far, staffOnly.id, q()).catch((e) => e);
      assert.equal(view.code, 'not_found');
      const avail = await x.availability(await user('student2'), unitOnly.id, q({ from: day(3), to: day(3) }));
      assert.deepEqual(avail.busy, [{ from: `${day(3)}T09:00`, to: `${day(3)}T10:00`, status: 'held' }, { from: `${day(3)}T11:00`, to: `${day(3)}T12:00`, status: 'held' }]);
      const text = JSON.stringify(avail);
      assert.ok(!text.includes('PURPOSE-MARKER') && !text.includes('Exam Student One') && !text.includes(ids.student));
      await refused(x.availability(student, unitOnly.id, q({ from: day(0), to: day(40) })), 'invalid_fields', 400);
      w.access.useHolds((u) => (u && u.id === ids.student ? Date.now() + HOUR : 0));
      try {
        await refused(x.book(await user('student'), { resourceId: unitOnly.id, date: day(4), start: '09:00', end: '10:00', purpose: 'x' }), 'not_found', 404);
        await refused(x.cancel(await user('student'), ok.booking.id, { version: ok.booking.version }), 'not_found', 404);
      } finally {
        w.access.useHolds(() => 0);
      }
      await db.updateUser(ids.student2, { active: false });
      await refused(x.book(await user('student2'), { resourceId: unitOnly.id, date: day(4), start: '09:00', end: '10:00', purpose: 'x' }), 'not_found', 404);
      await db.updateUser(ids.student2, { active: true });
      await x.updateResource(await user('mgr'), unitOnly.id, { version: (await db.getBookingResource(unitOnly.id)).version, active: false });
      await refused(x.book(student, { resourceId: unitOnly.id, date: day(5), start: '09:00', end: '10:00', purpose: 'x' }), 'not_found', 404);
    });

    await check('bookings: grid, hours, lead days, notice hours, length and capacity are enforced', async () => {
      const r = await resource('mgr', { code: 'RULES-1', capacity: 10, rules: { days: [1, 2, 3, 4, 5, 6, 7], opensAt: '08:00', closesAt: '18:00', minMinutes: 30, maxMinutes: 120, leadDays: 14, noticeHours: 2 } });
      const s = await user('student');
      const book = (b) => x.book(s, { resourceId: r.id, purpose: 'study group', ...b });
      await refused(book({ date: day(3), start: '09:10', end: '10:00' }), 'off_grid', 400);
      await refused(book({ date: day(3), start: '09:00', end: '12:00' }), 'too_long', 400);
      await refused(book({ date: day(3), start: '09:00', end: '09:15' }), 'invalid_fields', 400);
      await refused(book({ date: day(3), start: '07:00', end: '08:00' }), 'outside_hours', 409);
      await refused(book({ date: day(3), start: '17:30', end: '18:15' }), 'outside_hours', 409);
      await refused(book({ date: day(15), start: '09:00', end: '10:00' }), 'too_far', 409);
      await refused(book({ date: day(-1), start: '09:00', end: '10:00' }), 'too_soon', 409);
      await refused(book({ date: day(3), start: '09:00', end: '10:00', attendees: 11 }), 'invalid_fields', 400);
      await refused(book({ date: day(3), start: '09:00', end: '10:00', purpose: '' }), 'invalid_fields', 400);
      const r2 = await resource('mgr', { code: 'NOTICE-1', rules: { days: [1, 2, 3, 4, 5, 6, 7], opensAt: '00:00', closesAt: '23:45', minMinutes: 15, maxMinutes: 720, leadDays: 30, noticeHours: 168 } });
      await refused(x.book(s, { resourceId: r2.id, date: day(2), start: '09:00', end: '10:00', purpose: 'x' }), 'too_soon', 409);
      const weekdayOnly = await resource('mgr', { code: 'DAYS-1', rules: { days: [R.weekday(day(4))], opensAt: '08:00', closesAt: '18:00', minMinutes: 15, maxMinutes: 120, leadDays: 30 } });
      await refused(x.book(s, { resourceId: weekdayOnly.id, date: day(5), start: '09:00', end: '10:00', purpose: 'x' }), 'outside_hours', 409);
      assert.equal((await x.book(s, { resourceId: weekdayOnly.id, date: day(4), start: '09:00', end: '10:00', purpose: 'x', attendees: 5 })).booking.attendees, 5);
    });

    await check('bookings: class clash only on the same weekday inside the term and the same room; another building or campus is no clash; exam clash only with examTimetable on', async () => {
      const target = day(10);
      const meeting = { day: R.weekday(target), start: '09:00', end: '12:00', room: 'r101 ', building: 'B1' };
      await w.section('EX104', { students: [], schedule: [meeting] });
      const room = await resource('mgr', { code: 'TT-1', timetableRoom: true, room: 'R101', building: 'B1' });
      const other = await resource('mgr', { code: 'TT-2', timetableRoom: true, room: 'R101', building: 'B2' });
      const plain = await resource('mgr', { code: 'TT-3', timetableRoom: false, room: 'R101', building: 'B1' });
      const s = await user('student');
      const err = await refused(x.book(s, { resourceId: room.id, date: target, start: '11:00', end: '13:00', purpose: 'x' }), 'class_clash', 409);
      assert.deepEqual(JSON.parse(err.detail), { courseCode: 'EX104', section: '01', start: '09:00', end: '12:00' });
      assert.equal((await x.book(s, { resourceId: room.id, date: target, start: '12:00', end: '13:00', purpose: 'x' })).booking.status, 'approved');
      assert.equal((await x.book(s, { resourceId: room.id, date: day(11), start: '09:00', end: '10:00', purpose: 'x' })).booking.status, 'approved');
      assert.equal((await x.book(s, { resourceId: other.id, date: target, start: '09:00', end: '10:00', purpose: 'x' })).booking.status, 'approved');
      assert.equal((await x.book(s, { resourceId: plain.id, date: target, start: '09:00', end: '10:00', purpose: 'x' })).booking.status, 'approved');
      let outside = day(91);
      while (R.weekday(outside) !== R.weekday(target)) outside = R.addDays(outside, 1);
      if (outside < (await db.listTerms()).find((t) => t.id === '2569-2').startsOn) {
        assert.equal((await x.book(s, { resourceId: room.id, date: outside, start: '09:00', end: '10:00', purpose: 'x' })).booking.status, 'approved');
      }
      const avail = await x.availability(s, room.id, q({ from: target, to: target }));
      assert.deepEqual(avail.classes.map((c) => [c.date, c.start, c.end]), [[target, '09:00', '12:00']]);
      const examDay = day(12);
      const sec = await db.getSection('2569-1|EX104|01');
      await db.saveExamSlot({ termId: '2569-1', sectionId: sec.id, unitId: sec.unitId, kind: 'final', date: examDay, start: '13:00', end: '16:00', rooms: [{ room: 'R101', building: 'B1', capacity: 30 }],
        status: 'published', published: { date: examDay, start: '13:00', end: '16:00', rooms: [{ room: 'R101', building: 'B1', capacity: 30 }] } }, { expectedVersion: 0 });
      await refused(x.book(s, { resourceId: room.id, date: examDay, start: '15:00', end: '17:00', purpose: 'x' }), 'exam_clash', 409);
      w.off.add('examTimetable');
      try {
        assert.equal((await x.book(s, { resourceId: room.id, date: examDay, start: '15:00', end: '17:00', purpose: 'x' })).booking.status, 'approved');
      } finally {
        w.off.delete('examTimetable');
      }
      const office = await x.officeBookings(await user('mgr'), q({ resourceId: room.id }));
      assert.ok(office.items.some((b) => b.date === examDay && b.clash === 'exam'));
    });

    await check('bookings: approval only by the live managers named on the resource, never the booker or the admin; guard 409 after a change or a new clash; reject frees the slots', async () => {
      const r = await resource('mgr', { code: 'APP-1', requiresApproval: true, managerIds: [ids.mgr, ids.mgrRoot], timetableRoom: true, room: 'R202', building: 'B1' });
      const s = await user('student');
      const made = (await x.book(s, { resourceId: r.id, date: day(6), start: '09:00', end: '10:00', purpose: MARK })).booking;
      assert.equal(made.status, 'pending');
      const c = await db.getCase(made.caseId);
      assert.equal(c.type, 'bookings.request');
      assert.deepEqual(c.context.managers.sort(), [ids.mgr, ids.mgrRoot].sort());
      assert.equal(await eligible('mgr', c.id), true);
      assert.equal(await eligible('mgr2', c.id), false);
      assert.equal(await eligible('student', c.id), false);
      assert.equal(await eligible('admin', c.id), false);
      const res = await db.getBookingResource(r.id);
      await db.saveBookingResource({ ...res, managerIds: [ids.mgrRoot] }, { expectedVersion: res.version });
      assert.equal(await eligible('mgr', c.id), false);
      const res2 = await db.getBookingResource(r.id);
      await db.saveBookingResource({ ...res2, managerIds: [ids.mgr, ids.mgrRoot] }, { expectedVersion: res2.version });
      assert.equal(await eligible('mgr', c.id), true);
      const role = (await db.listRoles()).find((y) => y.id === 'rooms_office');
      await db.updateRole('rooms_office', { permissions: [] });
      await w.access.reload(db);
      assert.equal(await eligible('mgr', c.id), false);
      await db.updateRole('rooms_office', { permissions: role.permissions });
      await w.access.reload(db);
      w.access.useHolds((u) => (u && u.id === ids.mgr ? Date.now() + HOUR : 0));
      assert.equal(await eligible('mgr', c.id), false);
      w.access.useHolds(() => 0);
      const self = (await x.book(await user('mgr'), { resourceId: r.id, date: day(6), start: '11:00', end: '12:00', purpose: 'own' })).booking;
      assert.equal(await eligible('mgr', self.caseId), false);
      assert.equal(await eligible('mgrRoot', self.caseId), true);
      await refused(decide('mgr2', c.id), 'not_found', 404);
      const b0 = await db.getBooking(made.id);
      await db.setBookingStatus({ id: made.id, expectedVersion: b0.version, status: 'pending', patch: { note: '' } });
      await refused(decide('mgr', c.id), 'booking_changed', 409);
      const second = (await x.book(await user('student2'), { resourceId: r.id, date: day(7), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      await w.section('EX105', { students: [], schedule: [{ day: R.weekday(day(7)), start: '09:30', end: '11:00', room: 'R202', building: 'B1' }] });
      await refused(decide('mgr', second.caseId), 'booking_clash', 409);
      await decide('mgr', second.caseId, 'reject', 'room is under repair');
      const rejected = await db.getBooking(second.id);
      assert.equal(rejected.status, 'rejected');
      assert.deepEqual(await db.busySlots({ resourceId: r.id, from: day(7), to: day(7) }), []);
      const third = (await x.book(await user('student3'), { resourceId: r.id, date: day(8), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      await decide('mgrRoot', third.caseId, 'approve');
      assert.equal((await db.getBooking(third.id)).status, 'approved');
      const text = JSON.stringify([await db.getCase(made.caseId), await db.getCase(third.caseId), audits]);
      assert.ok(!text.includes('PURPOSE-MARKER'));
      const def = require('../../server/lib/workflow').types.get('bookings.request');
      assert.deepEqual(def.requiredSteps, ['manager']);
      assert.ok(!JSON.stringify(def.describe(await db.getCase(made.caseId))).includes('PURPOSE-MARKER'));
    });

    await check('bookings: cancel by the booker until the start, by a manager until the end with a note; a pending case is cancelled; expiry cancels the case and frees the slots', async () => {
      const r = await resource('mgr', { code: 'CAN-1', requiresApproval: true, managerIds: [ids.mgr] });
      const s = await user('student');
      const p = (await x.book(s, { resourceId: r.id, date: day(5), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      await refused(x.cancel(s, p.id, { version: p.version + 1 }), 'booking_changed', 409);
      await refused(x.cancel(await user('student2'), p.id, { version: p.version }), 'not_found', 404);
      await refused(x.cancel(await user('mgrFar'), p.id, { version: p.version }), 'not_found', 404);
      const done = (await x.cancel(s, p.id, { version: p.version })).booking;
      assert.deepEqual([done.status, done.cancelledBy], ['cancelled', 'booker']);
      assert.equal((await db.getCase(p.caseId)).status, 'cancelled');
      assert.deepEqual(await db.busySlots({ resourceId: r.id, from: day(5), to: day(5) }), []);
      const plain = await resource('mgr', { code: 'CAN-2' });
      const a = (await x.book(s, { resourceId: plain.id, date: day(1), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      clock.add(Date.parse(a.startsAt) - x.clock() + 60e3);
      try {
        await refused(x.cancel(s, a.id, { version: a.version }), 'too_late', 409);
        await refused(x.cancel(await user('mgr'), a.id, { version: a.version }), 'invalid_fields', 400);
        const m = (await x.cancel(await user('mgr'), a.id, { version: a.version, note: 'power cut' })).booking;
        assert.deepEqual([m.status, m.cancelledBy, m.note], ['cancelled', 'manager', 'power cut']);
        assert.ok(audits.some((e) => e.action === 'booking_cancelled_by_manager' && e.name === `${a.id} CAN-2`));
      } finally {
        clock.reset();
      }
      const n = (await x.noticesFor(s, Date.now() - HOUR)).filter((y) => y.kind === 'booking_cancelled');
      assert.ok(n.some((y) => y.title.en === 'CAN-2: booking cancelled by the person in charge' && y.href === `/bookings?id=${a.id}`));
      const e = (await x.book(s, { resourceId: r.id, date: day(1), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      clock.add(Date.parse(e.startsAt) - x.clock() + 60e3);
      try {
        assert.ok((await x.expireDue()).expired >= 1);
      } finally {
        clock.reset();
      }
      const ex = await db.getBooking(e.id);
      assert.deepEqual([ex.status, ex.cancelledBy], ['expired', 'system']);
      assert.equal((await db.getCase(e.caseId)).status, 'cancelled');
      assert.deepEqual(await db.busySlots({ resourceId: r.id, from: day(1), to: day(1) }), []);
      assert.ok((await x.noticesFor(s, Date.now() - HOUR)).some((y) => y.kind === 'booking_expired'));
    });

    await check('bookings: equipment loans — check-out from the first day, return frees later days, due-back and overdue notices for the booker and a daily count for managers', async () => {
      const kit = await resource('mgr', { kind: 'equipment', code: 'PROJ-01', room: '', building: '', capacity: null, name: { en: 'Projector', th: 'โปรเจกเตอร์' }, rules: { days: [1, 2, 3, 4, 5, 6, 7], maxDays: 5, leadDays: 30 } });
      const s = await user('student');
      await refused(x.book(s, { resourceId: kit.id, fromDate: day(0), toDate: day(6), purpose: 'x' }), 'too_long', 400);
      const later = (await x.book(s, { resourceId: kit.id, fromDate: day(3), toDate: day(4), purpose: 'x' })).booking;
      await refused(x.checkout(await user('mgr'), later.id, { version: later.version }), 'not_started', 409);
      await refused(x.book(await user('student2'), { resourceId: kit.id, fromDate: day(4), toDate: day(5), purpose: 'x' }), 'slot_taken', 409);
      const now = (await x.book(s, { resourceId: kit.id, fromDate: day(0), toDate: day(2), purpose: 'x' })).booking;
      await refused(x.checkout(await user('student'), now.id, { version: now.version }), 'not_found', 404);
      await refused(x.checkout(await user('admin'), now.id, { version: now.version }), 'not_found', 404);
      const out = (await x.checkout(await user('mgr'), now.id, { version: now.version })).booking;
      assert.equal(out.status, 'checked_out');
      clock.add(Date.parse(out.endsAt) - x.clock() - 2 * HOUR);
      try {
        assert.ok((await x.noticesFor(s, Date.now() - 7 * 24 * HOUR)).some((y) => y.kind === 'booking_due_back' && y.title.en.startsWith('PROJ-01')));
      } finally {
        clock.reset();
      }
      clock.add(Date.parse(out.endsAt) - x.clock() + HOUR);
      try {
        const mine = await x.noticesFor(s, Date.now() - 7 * 24 * HOUR);
        assert.ok(mine.some((y) => y.kind === 'booking_overdue'));
        const office = await x.noticesFor(await user('mgr'), Date.now() - 7 * 24 * HOUR);
        assert.ok(office.some((y) => y.kind === 'bookings_overdue' && y.title.en === 'Loans overdue: 1'));
        assert.equal((await x.noticesFor(await user('mgrFar'), Date.now() - 7 * 24 * HOUR)).some((y) => y.kind === 'bookings_overdue'), false);
        assert.equal((await x.officeBookings(await user('mgr'), q({ status: 'overdue' }))).total, 1);
      } finally {
        clock.reset();
      }
      const back = (await x.giveBack(await user('mgr'), now.id, { version: out.version })).booking;
      assert.equal(back.status, 'returned');
      const left = (await db.busySlots({ resourceId: kit.id, from: day(0), to: day(2) })).map((y) => y.slot);
      assert.deepEqual(left, []);
      assert.equal((await x.book(await user('student2'), { resourceId: kit.id, fromDate: day(0), toDate: day(2), purpose: 'x' })).booking.status, 'approved');
    });

    await check('bookings: notices, audit and case payloads never hold the purpose; the office sees purpose and booker, other bookers do not', async () => {
      const r = await resource('mgr', { code: 'PRIV-1', requiresApproval: true, managerIds: [ids.mgr] });
      const b = (await x.book(await user('student'), { resourceId: r.id, date: day(9), start: '09:00', end: '10:00', purpose: MARK })).booking;
      await decide('mgr', b.caseId, 'approve');
      const notes = await x.noticesFor(await user('student'), Date.now() - HOUR);
      assert.ok(notes.some((y) => y.kind === 'booking_approved' && y.title.en === 'PRIV-1: booking approved'));
      const text = JSON.stringify([notes, audits, await db.getCase(b.caseId), await x.noticesFor(await user('mgr'), Date.now() - HOUR)]);
      assert.ok(!text.includes('PURPOSE-MARKER'));
      const office = await x.officeBookings(await user('mgr'), q({ resourceId: r.id }));
      assert.equal(office.items[0].purpose, MARK);
      assert.equal(office.items[0].booker.id, ids.student);
      const viaCase = await x.officeBookings(await user('mgr'), q({ case: b.caseId }));
      assert.equal(viaCase.total, 1);
      assert.equal((await x.officeBookings(await user('mgrFar'), q({ case: b.caseId }))).total, 0);
      await refused(x.officeBookings(await user('mgrFar'), q({ resourceId: r.id })), 'not_found', 404);
      await refused(x.officeBookings(await user('student'), q()), 'forbidden', 403);
      await refused(x.mine(await user('student2'), b.id), 'not_found', 404);
      const me = await x.me(await user('student'), q({ limit: 1000 }));
      assert.ok(me.items.length <= 200 && me.total >= me.items.length);
    });

    await check('bookings: equipment from today stays open through its first day — the booker may cancel, a manager may approve, expiry waits until the day ends', async () => {
      const kit = await resource('mgr', { kind: 'equipment', code: 'KIT-T0', room: '', building: '', capacity: null, requiresApproval: true, managerIds: [ids.mgr], rules: { days: [1, 2, 3, 4, 5, 6, 7], maxDays: 5, leadDays: 30 } });
      const s = await user('student');
      const s2 = await user('student2');
      const a = (await x.book(s, { resourceId: kit.id, fromDate: day(0), toDate: day(1), purpose: 'x' })).booking;
      assert.equal(a.status, 'pending');
      assert.equal((await x.cancel(s, a.id, { version: a.version })).booking.status, 'cancelled');
      const b = (await x.book(s, { resourceId: kit.id, fromDate: day(0), toDate: day(1), purpose: 'x' })).booking;
      await x.expireDue();
      assert.equal((await db.getBooking(b.id)).status, 'pending');
      await decide('mgr', b.caseId, 'approve');
      assert.equal((await db.getBooking(b.id)).status, 'approved');
      const c = (await x.book(s2, { resourceId: kit.id, fromDate: day(2), toDate: day(2), purpose: 'x' })).booking;
      const room = await resource('mgr', { code: 'ROOM-T0', requiresApproval: true, managerIds: [ids.mgr] });
      const r1 = (await x.book(s, { resourceId: room.id, date: day(2), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      clock.add(Date.parse(R.instantOf(day(2), '23:00', x.timezone())) - x.clock());
      try {
        await x.expireDue();
        assert.equal((await db.getBooking(c.id)).status, 'pending');
        assert.equal((await db.getBooking(r1.id)).status, 'expired');
        assert.equal((await x.cancel(s2, c.id, { version: c.version })).booking.status, 'cancelled');
      } finally {
        clock.reset();
      }
      const d = (await x.book(s2, { resourceId: kit.id, fromDate: day(3), toDate: day(3), purpose: 'x' })).booking;
      clock.add(Date.parse(R.instantOf(day(4), '00:00', x.timezone())) - x.clock() + 60e3);
      try {
        await refused(x.cancel(s2, d.id, { version: d.version }), 'too_late', 409);
        await refused(decide('mgr', d.caseId, 'approve'), 'booking_changed', 409);
        await x.expireDue();
        assert.equal((await db.getBooking(d.id)).status, 'expired');
      } finally {
        clock.reset();
      }
    });

    await check('bookings: the workflow cancel route refuses a held booker and a booker past the start; held accounts see none of their bookings; no approval after the start', async () => {
      const r = await resource('mgr', { code: 'WFC-1', requiresApproval: true, managerIds: [ids.mgr] });
      const s = await user('student');
      const p = (await x.book(s, { resourceId: r.id, date: day(2), start: '09:00', end: '10:00', purpose: MARK })).booking;
      w.access.useHolds((u) => (u && u.id === ids.student ? Date.now() + HOUR : 0));
      try {
        await refused(w.engine.cancel(p.caseId, await user('student')), 'not_found', 404);
        assert.equal((await db.getBooking(p.id)).status, 'pending');
        assert.deepEqual(await x.me(await user('student'), q({ status: 'all' })), { items: [], total: 0 });
        await refused(x.mine(await user('student'), p.id), 'not_found', 404);
      } finally {
        w.access.useHolds(() => 0);
      }
      assert.ok((await x.me(s, q({ status: 'all' }))).total >= 1);
      assert.equal((await x.mine(s, p.id)).booking.id, p.id);
      clock.add(Date.parse(p.startsAt) - x.clock() + 60e3);
      try {
        await refused(w.engine.cancel(p.caseId, s), 'too_late', 409);
        await refused(decide('mgr', p.caseId, 'approve'), 'booking_changed', 409);
        assert.equal((await db.getBooking(p.id)).status, 'pending');
        await decide('mgr', p.caseId, 'reject', 'too late now');
        assert.equal((await db.getBooking(p.id)).status, 'rejected');
      } finally {
        clock.reset();
      }
      const p2 = (await x.book(s, { resourceId: r.id, date: day(2), start: '11:00', end: '12:00', purpose: 'x' })).booking;
      await w.engine.cancel(p2.caseId, s);
      const after = await db.getBooking(p2.id);
      assert.deepEqual([after.status, after.cancelledBy], ['cancelled', 'booker']);
    });

    await check('bookings: an exam slot with an unpublished draft edit still blocks its published time; class clashes need academics on', async () => {
      const target = day(20);
      const room = await resource('mgr', { code: 'EXD-1', timetableRoom: true, room: 'R909', building: 'B9' });
      const sec = await db.getSection('2569-1|EX104|01');
      const pub = { date: target, start: '09:00', end: '12:00', rooms: [{ room: 'R909', building: 'B9', capacity: 30 }] };
      await db.saveExamSlot({ termId: '2569-1', sectionId: sec.id, unitId: sec.unitId, kind: 'midterm', date: R.addDays(target, 1), start: '13:00', end: '15:00', rooms: [{ room: 'R1', building: 'B1', capacity: 30 }],
        status: 'draft', published: pub }, { expectedVersion: 0 });
      const s = await user('student');
      await refused(x.book(s, { resourceId: room.id, date: target, start: '10:00', end: '11:00', purpose: 'x' }), 'exam_clash', 409);
      const avail = await x.availability(s, room.id, q({ from: target, to: target }));
      assert.deepEqual(avail.exams.map((e) => [e.date, e.start, e.end]), [[target, '09:00', '12:00']]);
      const cls = day(21);
      await w.section('EX103', { students: [], schedule: [{ day: R.weekday(cls), start: '09:00', end: '12:00', room: 'R909', building: 'B9' }] });
      await refused(x.book(s, { resourceId: room.id, date: cls, start: '10:00', end: '11:00', purpose: 'x' }), 'class_clash', 409);
      w.off.add('academics');
      try {
        assert.deepEqual((await x.availability(s, room.id, q({ from: cls, to: cls }))).classes, []);
        assert.equal((await x.book(s, { resourceId: room.id, date: cls, start: '10:00', end: '11:00', purpose: 'x' })).booking.status, 'approved');
      } finally {
        w.off.delete('academics');
      }
    });

    await check('bookings: roomMeetings filters building and campus before its limit — 600 meetings in another building do not hide the ones asked for', async () => {
      await w.section('EX101', { students: [], schedule: Array.from({ length: 600 }, (_, i) => ({ day: (i % 7) + 1, start: '08:00', end: '09:00', room: 'Z101', building: 'BA' })) });
      await w.section('EX102', { students: [], schedule: [{ day: 1, start: '10:00', end: '11:00', room: ' z101', building: 'bb' }, { day: 2, start: '10:00', end: '11:00', room: 'Z101', building: 'BB', campusId: 'cX' },
        { day: 3, start: '10:00', end: '11:00', room: 'Z101', building: 'BB', campusId: 'cY' }] });
      const found = await db.roomMeetings({ termIds: ['2569-1'], rooms: [{ room: 'Z101', building: 'BB', campusId: 'cX' }] });
      assert.deepEqual(found.map((m) => m.day).sort(), [1, 2]);
      assert.deepEqual((await db.roomMeetings({ termIds: ['2569-1'], rooms: [{ room: 'Z101', building: 'bb', campusId: '' }] })).map((m) => m.day).sort(), [1, 2, 3]);
      assert.equal((await db.roomMeetings({ termIds: ['2569-1'], rooms: [{ room: 'Z101', building: '' }] })).length, 500);
    });

    await check('bookings: office clash marks cover every date on the page, not only the first 31', async () => {
      const room = await resource('mgr', { code: 'MARK-1', timetableRoom: true, room: 'R777', building: 'B7' });
      const s = await user('student3');
      const dates = Array.from({ length: 33 }, (_, i) => day(30 + i * 2));
      for (const d of dates) await x.book(s, { resourceId: room.id, date: d, start: '09:00', end: '10:00', purpose: 'x' });
      const last = dates[dates.length - 1];
      const sec = await db.getSection('2569-1|EX105|01');
      await db.saveExamSlot({ termId: '2569-1', sectionId: sec.id, unitId: sec.unitId, kind: 'final', date: last, start: '08:00', end: '11:00', rooms: [{ room: 'R777', building: 'B7', capacity: 30 }],
        status: 'published', published: { date: last, start: '08:00', end: '11:00', rooms: [{ room: 'R777', building: 'B7', capacity: 30 }] } }, { expectedVersion: 0 });
      const office = await x.officeBookings(await user('mgr'), q({ resourceId: room.id, limit: 200 }));
      assert.equal(office.items.length, 33);
      assert.deepEqual(office.items.filter((b) => b.clash).map((b) => [b.date, b.clash]), [[last, 'exam']]);
    });

    await check('bookings: a lowered maxLoanDays limits only equipment — a room with the form default maxDays still saves', async () => {
      const before = w.settings.getOverrides();
      w.settings.saveOverrides({ ...before, bookings: { maxActivePerUser: 50, maxLoanDays: 5 } });
      try {
        const roomRules = { days: [1, 2, 3, 4, 5], opensAt: '08:00', closesAt: '18:00', minMinutes: 30, maxMinutes: 240, maxDays: 7, leadDays: 30, noticeHours: 0 };
        const made = await resource('mgr', { code: 'LOW-R1', rules: roomRules });
        assert.equal(made.kind, 'room');
        assert.equal((await x.updateResource(await user('mgr'), made.id, { version: made.version, rules: roomRules })).resource.kind, 'room');
        await refused(resource('mgr', { kind: 'equipment', code: 'LOW-K1', room: '', building: '', capacity: null, rules: { ...roomRules, maxDays: 7 } }), 'invalid_fields', 400);
        assert.equal((await resource('mgr', { kind: 'equipment', code: 'LOW-K2', room: '', building: '', capacity: null, rules: { ...roomRules, maxDays: 5 } })).rules.maxDays, 5);
      } finally {
        w.settings.saveOverrides(before);
      }
    });

    await check('bookings pages: both office tabs page with Previous and Next that stop at the ends; the booker cancel button follows the cancel cutoff', async () => {
      const read = (f) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
      const cal = read('bookings-calendar.js');
      const shared = fs.readFileSync(path.join(root, 'public', 'js', 'components', 'pager.js'), 'utf8');
      assert.ok(cal.includes('export function pager(') && cal.includes('pagerBar({ offset, size, total, go,') && shared.includes('offset <= 0') && shared.includes('offset + size < total'));
      assert.ok(read('bookings-office-resources.js').includes('pager(filters.offset, PAGE, data.total'));
      assert.ok(read('bookings-office.js').includes('pager(f.offset, PAGE, data.total'));
      assert.ok(read('bookings.js').includes('b.cancelUntil'));
      const a = (await x.book(await user('student'), { resourceId: (await resource('mgr', { code: 'PAGE-1' })).id, date: day(3), start: '13:00', end: '14:00', purpose: 'x' })).booking;
      assert.equal(a.cancelUntil, a.startsAt);
    });

    await check('bookings: expiry closes the approval case even when the booker was switched off meanwhile', async () => {
      const r = await resource('mgr', { code: 'OFF-1', requiresApproval: true, managerIds: [ids.mgr] });
      const p = (await x.book(await user('student2'), { resourceId: r.id, date: day(1), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      await db.updateUser(ids.student2, { active: false });
      clock.add(Date.parse(p.startsAt) - x.clock() + 60e3);
      try {
        await x.expireDue();
      } finally {
        clock.reset();
        await db.updateUser(ids.student2, { active: true });
      }
      assert.equal((await db.getBooking(p.id)).status, 'expired');
      const c = await db.getCase(p.caseId);
      assert.equal(c.status, 'cancelled');
      assert.ok(c.history.some((h) => h.action === 'cancelled' && h.by === ids.student2), JSON.stringify(c.history));
      const q2 = (await x.book(await user('student2'), { resourceId: r.id, date: day(1), start: '11:00', end: '12:00', purpose: 'x' })).booking;
      await refused(w.engine.cancel(q2.caseId, ids.student, { authorised: true, inactiveSubject: true }), 'not_found', 404);
      await db.updateUser(ids.student2, { active: false });
      try {
        await refused(w.engine.cancel(q2.caseId, ids.student2, { authorised: true }), 'not_found', 404);
        await refused(w.engine.cancel(q2.caseId, ids.student2, { inactiveSubject: true }), 'not_found', 404);
        assert.equal((await db.getCase(q2.caseId)).status, 'pending');
      } finally {
        await db.updateUser(ids.student2, { active: true });
      }
    });

    await check('bookings: routes — feature off answers 404 before rights, settings need the root right and the password, unknown keys refused, 429 after 30 bookings an hour', async () => {
      w.off.add('bookings');
      try {
        for (const [m, p] of [['GET', '/api/bookings/resources'], ['POST', '/api/bookings'], ['GET', '/api/bookings/settings'], ['GET', '/api/bookings/office/resources']]) {
          assert.equal((await call(m, p, { user: await user('admin'), body: {} })).status, 404);
        }
        assert.deepEqual(await x.noticesFor(await user('student'), 0), []);
      } finally {
        w.off.delete('bookings');
      }
      assert.equal((await call('GET', '/api/bookings/settings', { user: await user('admin') })).status, 403);
      assert.equal((await call('GET', '/api/bookings/settings', { user: await user('mgr') })).status, 403);
      assert.deepEqual((await call('GET', '/api/bookings/settings', { user: await user('mgrRoot') })).out.settings, { maxActivePerUser: 50, maxLoanDays: 14 });
      const unknown = await call('POST', '/api/bookings/settings', { user: await user('mgrRoot'), body: { colour: 1, password: 'x' } });
      assert.deepEqual([unknown.status, unknown.code], [400, 'invalid_fields']);
      const noProof = await call('POST', '/api/bookings/settings', { user: await user('mgrRoot'), body: { maxActivePerUser: 5 } });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      assert.equal(x.config().maxActivePerUser, 50);
      assert.equal((await call('POST', '/api/bookings/settings', { user: await user('admin'), body: { maxActivePerUser: 5, password: 'x' } })).status, 403);
      assert.equal((await call('PUT', '/api/bookings/office/resources/brs_00000000-0000-0000-0000-000000000000', { user: await user('admin'), body: {} })).status, 404);
      const u = await user('student3');
      let last = null;
      for (let i = 0; i < 31; i += 1) last = await call('POST', '/api/bookings', { user: u, body: { resourceId: 'nope' } });
      assert.equal(last.status, 429);
      const session = await x.session(await user('student'));
      assert.deepEqual([session.book, session.managing], [true, false]);
      assert.deepEqual((await x.session(await user('admin'))).managing, false);
      assert.equal((await x.session(await user('mgrRoot'))).root, true);
    });
  } finally {
    w.cleanup();
  }
}

async function bookingsScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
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
    await check('bookings scale (postgres): 2,000 resources and 200,000 bookings — busySlots, listBookings and roomMeetings are one query each', async () => {
      await client.query(`INSERT INTO scx_booking_resources (id, unit_id, kind, code, name, room, building, timetable_room, audience, rules, created_by)
        SELECT 'brs_' || $1 || '_' || n, 'ou_' || $1 || (n % 10), 'room', 'R' || n, '{"en":"Room"}', 'R' || n, 'B1', TRUE, 'all', '{}', 'fx' FROM generate_series(0, 1999) n`, [tag]);
      await client.query(`INSERT INTO scx_bookings (id, resource_id, unit_id, user_id, kind, on_date, start_time, end_time, starts_at, ends_at, purpose, status)
        SELECT 'bk_' || $1 || '_' || n, 'brs_' || $1 || '_' || (n % 2000), 'ou_' || $1 || ((n % 2000) % 10), $1 || 'u' || (n % 10000), 'room',
          to_char(DATE '2031-01-01' + (n / 2000), 'YYYY-MM-DD'), '09:00', '10:00',
          (DATE '2031-01-01' + (n / 2000)) + TIME '02:00', (DATE '2031-01-01' + (n / 2000)) + TIME '03:00', 'x', CASE WHEN n % 7 = 0 THEN 'cancelled' ELSE 'approved' END
        FROM generate_series(0, 199999) n`, [tag]);
      await client.query(`INSERT INTO scx_booking_slots (resource_id, slot, booking_id)
        SELECT b.resource_id, b.on_date || 'T' || to_char(TIME '09:00' + make_interval(mins => k * 15), 'HH24:MI'), b.id
        FROM scx_bookings b, generate_series(0, 3) k WHERE b.id LIKE $1 AND b.status = 'approved'`, [`bk_${tag}_%`]);
      await client.query(`INSERT INTO scx_terms (id, year, code, name, kind, starts_on, ends_on, status) VALUES ($1, 2999, '1', '{}', 'regular', '2030-12-01', '2031-06-01', 'teaching') ON CONFLICT DO NOTHING`, [tag]);
      await client.query('ANALYZE scx_bookings; ANALYZE scx_booking_slots; ANALYZE scx_booking_resources');
      const busy = await counted(() => db.busySlots({ resourceId: `brs_${tag}_5`, from: '2031-01-01', to: '2031-01-31' }));
      assert.equal(busy.n, 1);
      assert.ok(busy.out.length > 0 && busy.out.every((s) => s.status === 'approved'));
      const list = await counted(() => db.listBookings({ unitIds: [`ou_${tag}1`], status: 'approved', from: '2031-01-01T00:00:00Z', limit: 50, offset: 0 }));
      assert.deepEqual([list.n, list.out.length], [1, 50]);
      const count = await counted(() => db.countBookings({ unitIds: [`ou_${tag}1`], status: 'approved' }));
      assert.equal(count.n, 1);
      const meetings = await counted(() => db.roomMeetings({ termIds: [tag], rooms: [{ room: 'R5', building: 'B1' }, { room: 'R6', building: '' }] }));
      assert.equal(meetings.n, 1);
    });

    await check('bookings scale (postgres): roomMeetings filters building and campus before its limit — 600 meetings in another building do not hide the ones asked for', async () => {
      await client.query(`INSERT INTO scx_courses (code, name) VALUES ($1, '{}') ON CONFLICT DO NOTHING`, [`C${tag}`]);
      const many = JSON.stringify(Array.from({ length: 600 }, (_, i) => ({ day: (i % 7) + 1, start: '08:00', end: '09:00', room: '101', building: 'BA' })));
      const few = JSON.stringify([{ day: 1, start: '10:00', end: '11:00', room: ' 101', building: 'bb' }, { day: 2, start: '10:00', end: '11:00', room: '101', building: 'BB', campusId: 'cX' }, { day: 3, start: '10:00', end: '11:00', room: '101', building: 'BB', campusId: 'cY' }]);
      await client.query(`INSERT INTO scx_sections (id, term_id, course_code, section, schedule) VALUES ($1, $2, $3, '01', $4::jsonb), ($5, $2, $3, '02', $6::jsonb)`, [`${tag}|a`, tag, `C${tag}`, many, `${tag}|b`, few]);
      const found = await db.roomMeetings({ termIds: [tag], rooms: [{ room: '101', building: 'BB', campusId: 'cX' }] });
      assert.deepEqual(found.map((m) => m.day).sort(), [1, 2]);
      const any = await db.roomMeetings({ termIds: [tag], rooms: [{ room: '101', building: 'bb', campusId: '' }] });
      assert.deepEqual(any.map((m) => m.day).sort(), [1, 2, 3]);
      assert.equal((await db.roomMeetings({ termIds: [tag], rooms: [{ room: '101', building: '' }] })).length, 500);
    });
  } finally {
    await client.query('DELETE FROM scx_booking_slots WHERE booking_id LIKE $1', [`bk_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_bookings WHERE id LIKE $1', [`bk_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_booking_resources WHERE id LIKE $1', [`brs_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_sections WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_courses WHERE code = $1', [`C${tag}`]).catch(() => {});
    await client.query('DELETE FROM scx_terms WHERE id = $1', [tag]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { bookingsChecks, bookingsScaleChecks, bookingWorld };
