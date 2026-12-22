'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { bookingWorld } = require('./bookings');

async function bookingsRaceChecks({ check, root }) {
  const R = require('../../server/lib/bookings/rules');
  const w = await bookingWorld(root);
  const { x, db, units, user, resource, day } = w;
  try {
    const people = [];
    for (let i = 0; i < 50; i += 1) {
      people.push(await db.createUser({
        studentId: `race${i}${crypto.randomBytes(2).toString('hex')}`, email: `race${i}${crypto.randomBytes(2).toString('hex')}@example.org`, name: `Racer ${i}`, faculty: '', passwordHash: 'x',
        role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
      }));
    }
    await w.access.reload(db);
    const codeOf = (r) => (r.status === 'rejected' ? r.reason.code : 'ok');

    await check('bookings race: 50 people booking the same room time at once — exactly one wins, the other 49 get 409 slot_taken', async () => {
      const r = await resource('mgr', { code: 'RACE-1' });
      const all = await Promise.allSettled(people.map((p) => x.book(p, { resourceId: r.id, date: day(4), start: '10:00', end: '11:00', purpose: 'race' })));
      assert.equal(all.filter((y) => y.status === 'fulfilled').length, 1);
      assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(codeOf))], ['slot_taken']);
      assert.ok(all.filter((y) => y.status === 'rejected').every((y) => y.reason.status === 409));
      assert.equal((await db.busySlots({ resourceId: r.id, from: day(4), to: day(4) })).length, 4);
      assert.equal(await db.countBookings({ resourceId: r.id }), 1);
    });

    await check('bookings race: 50 overlapping hours shifted by 15 minutes at once — the winners never overlap and every loser overlaps a winner', async () => {
      const r = await resource('mgr', { code: 'RACE-2', rules: { days: [1, 2, 3, 4, 5, 6, 7], opensAt: '06:00', closesAt: '23:45', minMinutes: 15, maxMinutes: 720, leadDays: 365 } });
      const asks = people.map((p, i) => ({ p, start: R.clock(360 + i * 15), end: R.clock(420 + i * 15) }));
      const all = await Promise.allSettled(asks.map((a) => x.book(a.p, { resourceId: r.id, date: day(5), start: a.start, end: a.end, purpose: 'race' })));
      const won = asks.filter((a, i) => all[i].status === 'fulfilled');
      const lost = asks.filter((a, i) => all[i].status === 'rejected');
      assert.ok(won.length >= 8);
      assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(codeOf))], ['slot_taken']);
      for (let i = 0; i < won.length; i += 1) for (let j = i + 1; j < won.length; j += 1) assert.equal(R.overlaps(won[i].start, won[i].end, won[j].start, won[j].end), false);
      for (const a of lost) assert.ok(won.some((b) => R.overlaps(a.start, a.end, b.start, b.end)));
      const slots = await db.busySlots({ resourceId: r.id, from: day(5), to: day(5) });
      assert.equal(slots.length, new Set(slots.map((s) => s.slot)).size);
      assert.equal(slots.length, won.length * 4);
    });

    await check('bookings race: cancelled, rejected, expired and returned bookings free their slots for the next person', async () => {
      const r = await resource('mgr', { code: 'RACE-3' });
      const first = (await x.book(people[0], { resourceId: r.id, date: day(6), start: '10:00', end: '11:00', purpose: 'x' })).booking;
      await assert.rejects(x.book(people[1], { resourceId: r.id, date: day(6), start: '10:30', end: '11:30', purpose: 'x' }), (e) => e.code === 'slot_taken');
      for (const status of ['cancelled', 'rejected', 'expired']) {
        const cur = await db.getBooking(first.id);
        if (!['pending', 'approved'].includes(cur.status)) {
          const again = (await x.book(people[2], { resourceId: r.id, date: day(6), start: '10:00', end: '11:00', purpose: 'x' })).booking;
          await db.setBookingStatus({ id: again.id, expectedVersion: again.version, status, patch: {} });
        } else {
          await db.setBookingStatus({ id: cur.id, expectedVersion: cur.version, status, patch: {} });
        }
        assert.deepEqual(await db.busySlots({ resourceId: r.id, from: day(6), to: day(6) }), []);
      }
      const kit = await resource('mgr', { kind: 'equipment', code: 'RACE-KIT', room: '', building: '', capacity: null, rules: { days: [1, 2, 3, 4, 5, 6, 7], maxDays: 5, leadDays: 30 } });
      const loan = (await x.book(people[3], { resourceId: kit.id, fromDate: day(0), toDate: day(3), purpose: 'x' })).booking;
      const out = (await x.checkout(await user('mgr'), loan.id, { version: loan.version })).booking;
      await x.giveBack(await user('mgr'), loan.id, { version: out.version });
      assert.equal((await x.book(people[4], { resourceId: kit.id, fromDate: day(1), toDate: day(3), purpose: 'x' })).booking.status, 'approved');
    });

    await check('bookings race: one person sending 10 bookings at once with maxActivePerUser 3 — exactly 3 are kept, the rest too_many', async () => {
      w.settings.saveOverrides({ ...w.settings.getOverrides(), bookings: { maxActivePerUser: 3, maxLoanDays: 14 } });
      try {
        const r = await resource('mgr', { code: 'RACE-4' });
        const p = people[10];
        const all = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => x.book(p, { resourceId: r.id, date: day(7), start: R.clock(480 + i * 60), end: R.clock(510 + i * 60), purpose: 'x' })));
        assert.equal(all.filter((y) => y.status === 'fulfilled').length, 3);
        assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(codeOf))], ['too_many']);
      } finally {
        w.settings.saveOverrides({ ...w.settings.getOverrides(), bookings: { maxActivePerUser: 50, maxLoanDays: 14 } });
      }
    });
  } finally {
    w.cleanup();
  }
}

async function bookingsRacePostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const R = require('../../server/lib/bookings/rules');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const db = await createDb(config, { root });
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const date = '2031-03-03';
  const row = (i, resourceId, start, end, userId = `${tag}u${i}`) => ({
    id: `bk_${crypto.randomUUID()}`, resourceId, unitId: `ou_${tag}`, userId, kind: 'room', date, start, end, startsAt: R.instantOf(date, start, 'UTC'), endsAt: R.instantOf(date, end, 'UTC'),
    purpose: 'race', status: 'approved', caseId: null,
  });
  const book = (b) => db.createBooking(b, R.roomSlots(b.date, b.start, b.end), { maxActive: 10, now: '2031-01-01T00:00:00.000Z' });
  const codeOf = (r) => (r.status === 'rejected' ? r.reason.field : 'ok');
  try {
    await check('bookings race (postgres): 50 concurrent bookings of the same time — one wins, 49 slot_taken; 50 shifted by 15 minutes — winners never overlap', async () => {
      const same = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => book(row(i, `brs_${tag}_a`, '10:00', '11:00'))));
      assert.equal(same.filter((y) => y.status === 'fulfilled').length, 1);
      assert.deepEqual([...new Set(same.filter((y) => y.status === 'rejected').map(codeOf))], ['slot_taken']);
      assert.equal((await db.busySlots({ resourceId: `brs_${tag}_a`, from: date, to: date })).length, 4);
      const asks = Array.from({ length: 50 }, (_, i) => row(i, `brs_${tag}_b`, R.clock(360 + i * 15), R.clock(420 + i * 15)));
      const all = await Promise.allSettled(asks.map(book));
      const won = asks.filter((a, i) => all[i].status === 'fulfilled');
      assert.ok(won.length >= 8);
      assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(codeOf))], ['slot_taken']);
      for (let i = 0; i < won.length; i += 1) for (let j = i + 1; j < won.length; j += 1) assert.equal(R.overlaps(won[i].start, won[i].end, won[j].start, won[j].end), false);
      asks.forEach((a, i) => { if (all[i].status === 'rejected') assert.ok(won.some((w) => R.overlaps(a.start, a.end, w.start, w.end))); });
      assert.equal((await db.busySlots({ resourceId: `brs_${tag}_b`, from: date, to: date })).length, won.length * 4);
      const one = await db.listBookings({ resourceId: `brs_${tag}_a`, limit: 5 });
      await db.setBookingStatus({ id: one[0].id, expectedVersion: one[0].version, status: 'cancelled', patch: { cancelledBy: 'booker', cancelledAt: new Date().toISOString() } });
      assert.equal((await db.busySlots({ resourceId: `brs_${tag}_a`, from: date, to: date })).length, 0);
    });

    await check('bookings race (postgres): one person sending 20 bookings at once with maxActive 10 — exactly 10 kept, the rest too_many', async () => {
      const all = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => book(row(i, `brs_${tag}_c${i}`, '09:00', '10:00', `${tag}solo`))));
      assert.equal(all.filter((y) => y.status === 'fulfilled').length, 10);
      assert.deepEqual([...new Set(all.filter((y) => y.status === 'rejected').map(codeOf))], ['too_many']);
    });
  } finally {
    const pg = require('pg');
    const opts = config.postgres || {};
    const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
    await client.connect();
    await client.query('DELETE FROM scx_booking_slots WHERE resource_id LIKE $1', [`brs_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_bookings WHERE resource_id LIKE $1', [`brs_${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { bookingsRaceChecks, bookingsRacePostgresChecks };
