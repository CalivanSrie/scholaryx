// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const fieldOf = (p) => p.then(() => 'ok', (e) => e.field || e.code || e.message);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function once(target, name, before) {
  const real = target[name];
  target[name] = async (...args) => {
    target[name] = real;
    await before();
    return real.apply(target, args);
  };
  return () => { target[name] = real; };
}

function onceAfter(target, name, after) {
  const real = target[name];
  target[name] = async (...args) => {
    target[name] = real;
    const saved = await real.apply(target, args);
    await after();
    return saved;
  };
}

function holdOnce(target, name) {
  const real = target[name];
  let arrived;
  let open;
  const reached = new Promise((resolve) => { arrived = resolve; });
  const gate = new Promise((resolve) => { open = resolve; });
  target[name] = async (...args) => {
    target[name] = real;
    arrived();
    await gate;
    return real.apply(target, args);
  };
  return { reached, open };
}

async function bookingChecks({ check, root }) {
  const { bookingWorld } = require('./bookings');
  const w = await bookingWorld(root);
  const { x, db, ids, user, decide, clock, day, resource, refused } = w;
  const asked = async (n) => {
    const r = await resource('mgr', { requiresApproval: true, managerIds: [ids.mgr] });
    const b = (await x.book(await user('student'), { resourceId: r.id, date: day(n), start: '09:00', end: '10:00', purpose: 'x' })).booking;
    return { r, b, now: async () => [(await db.getBooking(b.id)).status, (await db.getCase(b.caseId)).status], slots: () => db.busySlots({ resourceId: r.id, from: day(n), to: day(n) }) };
  };
  const afterStart = async (b, run) => {
    clock.add(Date.parse(b.startsAt) - x.clock() + 60e3);
    try {
      return await run();
    } finally {
      clock.reset();
    }
  };
  try {
    for (const who of ['student', 'mgr']) {
      await check(`harden2 H3b-1: a booking cancelled by the ${who === 'mgr' ? 'person in charge' : 'booker'} while it is being approved ends the same way as its approval case`, async () => {
        const first = await asked(6);
        const hold = holdOnce(db, 'updateCase');
        const approving = decide('mgr', first.b.caseId, 'approve');
        await hold.reached;
        once(db, 'getCase', async () => {
          hold.open();
          await approving;
        });
        const answer = await codeOf(x.cancel(await user(who), first.b.id, { version: first.b.version, note: 'power cut' }));
        assert.deepEqual(await first.now(), ['approved', 'approved']);
        assert.equal(answer, 'booking_changed');
        assert.equal((await first.slots()).length, 4);
        const s = await asked(6);
        let cancelled = null;
        once(db, 'updateCase', async () => { cancelled = await x.cancel(await user(who), s.b.id, { version: s.b.version, note: 'power cut' }); });
        assert.equal(await codeOf(decide('mgr', s.b.caseId, 'approve')), 'case_closed');
        assert.deepEqual(await s.now(), ['cancelled', 'cancelled']);
        assert.deepEqual([cancelled.booking.cancelledBy, cancelled.booking.note], who === 'mgr' ? ['manager', 'power cut'] : ['booker', '']);
        assert.deepEqual(await s.slots(), []);
      });
    }

    await check('harden2 H3b-1: a booking whose approval was given a moment earlier is not cancelled as if it still waited, and can be cancelled after a reload', async () => {
      const s = await asked(7);
      let answer = null;
      once(db, 'setBookingStatus', async () => { answer = await codeOf(x.cancel(await user('student'), s.b.id, { version: s.b.version })); });
      await decide('mgr', s.b.caseId, 'approve');
      assert.equal(answer, 'booking_changed');
      assert.deepEqual(await s.now(), ['approved', 'approved']);
      assert.equal((await s.slots()).length, 4);
      const again = await db.getBooking(s.b.id);
      assert.equal((await x.cancel(await user('student'), again.id, { version: again.version })).booking.status, 'cancelled');
    });

    await check('harden2 H3b-1: a booking that runs out of time while it is being approved ends expired with a cancelled case, or approved with an approved case', async () => {
      const early = await asked(1);
      once(db, 'updateCase', () => afterStart(early.b, () => x.expireDue()));
      assert.equal(await codeOf(decide('mgr', early.b.caseId, 'approve')), 'case_closed');
      assert.deepEqual(await early.now(), ['expired', 'cancelled']);
      assert.equal((await db.getBooking(early.b.id)).cancelledBy, 'system');
      const late = await asked(1);
      let expired = null;
      once(db, 'setBookingStatus', async () => { ({ expired } = await afterStart(late.b, () => x.expireDue())); });
      await decide('mgr', late.b.caseId, 'approve');
      assert.equal(expired, 0);
      assert.deepEqual(await late.now(), ['approved', 'approved']);
    });

    await check('harden2 H3b-2: a booking cancelled the moment it is saved with its approval case leaves no case waiting, in either order', async () => {
      const r = await resource('mgr', { requiresApproval: true, managerIds: [ids.mgr] });
      const student = await user('student');
      const latest = async () => (await db.listBookings({ resourceId: r.id, limit: 50 })).at(-1);
      const book = (n) => x.book(student, { resourceId: r.id, date: day(n), start: '09:00', end: '10:00', purpose: 'x' });
      onceAfter(db, 'saveTogether', async () => {
        const b = await latest();
        await x.cancel(student, b.id, { version: b.version });
      });
      const first = (await book(8)).booking;
      assert.equal(first.status, 'cancelled');
      assert.equal((await db.getCase(first.caseId)).status, 'cancelled');
      let cancel = null;
      let hold = null;
      onceAfter(db, 'saveTogether', async () => {
        const b = await latest();
        hold = holdOnce(db, 'setBookingStatus');
        cancel = x.cancel(student, b.id, { version: b.version });
        await hold.reached;
      });
      const second = (await book(9)).booking;
      hold.open();
      await cancel;
      assert.equal((await db.getBooking(second.id)).status, 'cancelled');
      assert.equal((await db.getCase(second.caseId)).status, 'cancelled');
    });

    await check('harden2 H3b-5: a room that is closed or starts to need approval while it is being booked is not booked under its old rules', async () => {
      for (const change of [{ active: false }, { requiresApproval: true, managerIds: [ids.mgr] }]) {
        const r = await resource('mgr');
        once(db, 'createBooking', async () => { await x.updateResource(await user('mgr'), r.id, { version: r.version, ...change }); });
        await refused(x.book(await user('student'), { resourceId: r.id, date: day(6), start: '09:00', end: '10:00', purpose: 'x' }), 'resource_changed', 409);
        assert.equal(await db.countBookings({ resourceId: r.id }), 0);
        assert.deepEqual(await db.busySlots({ resourceId: r.id, from: day(6), to: day(6) }), []);
      }
    });
  } finally {
    w.cleanup();
  }
}

async function scholarshipChecks({ check, root }) {
  const { scholarshipWorld } = require('./scholarships');
  const w = await scholarshipWorld(root);
  const { x, db, ids, user, decide, open, draft, submitted, caseOf, score, refused } = w;
  const casesOf = async (a) => (await db.listCases({ type: x.TYPE, limit: 500 })).filter((c) => c.payload.applicationId === a.id);
  const saveCall = async (c, patch) => {
    const cur = await db.getScholarshipCall(c.id);
    return db.saveScholarshipCall({ ...cur, ...patch }, { expectedVersion: cur.version });
  };
  const cancelCall = async (c) => x.callAction(await user('mgr'), c.id, 'cancel', { version: (await db.getScholarshipCall(c.id)).version });
  try {
    await check('harden2 H5a-1: an application is neither started nor sent when the scholarship closes, is cancelled or reaches its last day at the same moment', async () => {
      const ends = [(c) => saveCall(c, { status: 'closed' }), cancelCall];
      for (const end of ends) {
        const c = await open();
        const a = await draft('student', c);
        once(db, 'saveTogether', () => end(c));
        const answer = await codeOf(x.submit(await user('student'), a.id, { version: a.version }));
        assert.ok(['call_closed', 'application_changed'].includes(answer), answer);
        assert.ok(['draft', 'withdrawn'].includes((await db.getScholarshipApplication(a.id)).status));
        assert.deepEqual(await casesOf(a), []);
        const c2 = await open();
        once(db, 'saveScholarshipApplication', () => end(c2));
        await refused(draft('student2', c2), 'call_closed', 409);
        assert.equal(await db.countScholarshipApplications({ callId: c2.id }), 0);
      }
      const c = await open();
      const a = await draft('student', c);
      const real = { whyNot: x.whyNot, today: x.today };
      x.whyNot = async (...args) => {
        const why = await real.whyNot(...args);
        x.today = () => w.isoDay(31);
        return why;
      };
      try {
        await refused(x.submit(await user('student'), a.id, { version: a.version }), 'call_closed', 409);
      } finally {
        Object.assign(x, real);
      }
      assert.equal((await x.submit(await user('student'), a.id, { version: a.version })).application.status, 'submitted');
    });

    await check('harden2 H5a-5: a committee score saved while the application is withdrawn, returned or closed with its scholarship is kept', async () => {
      const review = (id, score) => ({ by: id, score, note: '', at: new Date().toISOString() });
      const during = async (run) => {
        const c = await open({ committeeIds: [ids.rev1, ids.rev2], minReviews: 2 });
        const a = await submitted('student', c);
        await score('rev1', a.id, 70);
        once(db, 'saveScholarshipApplication', async () => {
          const now = await db.getScholarshipApplication(a.id);
          await db.saveScholarshipReview({ id: a.id, expectedVersion: now.version, review: review(ids.rev2, 90), members: c.committeeIds });
        });
        await run(c, a);
        const after = await db.getScholarshipApplication(a.id);
        assert.deepEqual(after.reviews.map((r) => [r.by, r.score]), [[ids.rev1, 70], [ids.rev2, 90]]);
        return after.status;
      };
      assert.equal(await during(async (c, a) => x.withdraw(await user('student'), a.id, { version: a.version })), 'withdrawn');
      assert.equal(await during(async (c, a) => decide('rev1', (await caseOf(a.id)).id, 'return', 'More detail')), 'returned');
      assert.equal(await during((c) => cancelCall(c)), 'withdrawn');
    });

    await check('harden2 H5a-6: withdrawing a draft that is sent at the same moment asks to reload and leaves the sent application whole', async () => {
      const c = await open();
      const a = await draft('student', c);
      once(db, 'getScholarshipCall', async () => { await x.submit(await user('student'), a.id, { version: a.version }); });
      await refused(x.withdraw(await user('student'), a.id, { version: a.version }), 'application_changed', 409);
      const now = await db.getScholarshipApplication(a.id);
      assert.equal(now.status, 'submitted');
      assert.equal((await db.getCase(now.caseId)).status, 'pending');
      assert.equal((await x.withdraw(await user('student'), a.id, { version: now.version })).application.status, 'withdrawn');
      assert.equal((await db.getCase(now.caseId)).status, 'cancelled');
    });

    await check('harden2 H5a-6: an application withdrawn or closed the moment it is saved with its approval case leaves no case waiting, in either order', async () => {
      const student = await user('student');
      const withdraw = async (a) => x.withdraw(student, a.id, { version: (await db.getScholarshipApplication(a.id)).version });
      const settled = async (a) => assert.deepEqual([(await db.getScholarshipApplication(a.id)).status, ...(await casesOf(a)).map((k) => k.status)], ['withdrawn', 'cancelled']);
      for (const end of [(c, a) => withdraw(a), cancelCall]) {
        const c = await open();
        const a = await draft('student', c);
        onceAfter(db, 'saveTogether', () => end(c, a));
        const out = await x.submit(student, a.id, { version: a.version });
        assert.equal(out.application.status, 'withdrawn');
        await settled(a);
      }
      const c = await open();
      const a = await draft('student', c);
      let leaving = null;
      let hold = null;
      onceAfter(db, 'saveTogether', async () => {
        hold = holdOnce(db, 'saveScholarshipApplication');
        leaving = withdraw(a);
        await hold.reached;
      });
      await x.submit(student, a.id, { version: a.version });
      hold.open();
      await leaving;
      await settled(a);
    });
  } finally {
    w.sink.drop();
    w.cleanup();
  }
}

async function feeChecks({ check, root }) {
  const { feesWorld } = require('./fees');
  const w = await feesWorld(root);
  const { x, db, user, item, invoice, approve, key, refused } = w;
  const ask = async (body) => x.askCorrection(await user('collector'), { reason: 'error', idemKey: key(), ...body });
  try {
    await check('harden2 H4-4: a replacement invoice charges an added item at its price when the correction was asked for, never at a price sent along', async () => {
      const old = await item('FLOWA', 200000);
      const added = await item('FLOWB', 100000);
      const inv = await invoice('student3', [{ itemId: old.id }]);
      const fix = await ask({ kind: 'cancel_invoice', targetId: inv.id, replacement: { lines: [{ itemId: old.id }, { itemId: added.id, quantity: 2, unitSatang: 1 }] } });
      await x.saveItem(await user('feeRoot'), added.id, { defaultSatang: 500000, version: added.version });
      await x.saveItem(await user('feeRoot'), old.id, { defaultSatang: 900000, version: old.version });
      await approve('confirmer', fix.caseId);
      const made = await db.getFeeInvoice((await db.getFeeInvoice(inv.id)).replacedBy);
      assert.deepEqual(made.lines.map((l) => [l.itemId, l.quantity, l.unitSatang]), [[old.id, 1, 200000], [added.id, 2, 100000]]);
      assert.equal(made.totalSatang, 400000);
    });

    await check('harden2 H4-5: a correction of a kind that does not exist is refused as invalid', async () => {
      const it = await item('FLOWC', 1000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      for (const kind of ['toString', 'constructor', '__proto__', ['cancel_invoice'], 'other']) {
        const err = await refused(ask({ kind, targetId: inv.id }), 'invalid_fields', 400);
        assert.deepEqual(Object.keys(err.fields || {}), ['kind']);
      }
    });
  } finally {
    w.cleanup();
  }
}

async function postgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const R = require('../../server/lib/bookings/rules');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const database = loadConfig().database;
  const opts = database.postgres || {};
  const db = await createDb({ ...database, adapter: 'postgres' }, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `hf${crypto.randomBytes(4).toString('hex')}`;
  const at = '2031-03-03T03:00:00.000Z';
  const today = '2031-03-03';
  const sql = async (text, params) => (await client.query(text, params)).rows;
  const whileChanging = async (text, params, run) => {
    await sql('BEGIN');
    let going;
    try {
      await sql(text, params);
      going = fieldOf(run());
      await pause(300);
    } finally {
      await sql('COMMIT');
    }
    return going;
  };
  const room = (n) => db.saveBookingResource({ id: `brs_${tag}${n}`, unitId: tag, kind: 'room', code: `${tag}${n}`, name: { en: 'x', th: 'x' }, active: true, createdBy: tag });
  const book = (r, n, extra = {}, options = {}) => db.createBooking({
    resourceId: r.id, unitId: tag, userId: `${tag}u${n}`, kind: 'room', date: today, start: '09:00', end: '10:00', startsAt: R.instantOf(today, '09:00', 'UTC'), endsAt: R.instantOf(today, '10:00', 'UTC'), purpose: 'x', status: 'approved', ...extra,
  }, R.roomSlots(today, '09:00', '10:00'), { maxActive: 10, now: '2031-01-01T00:00:00.000Z', ...options });
  const call = (n, over = {}) => db.saveScholarshipCall({
    id: `sc_${tag}${n}`, unitId: tag, code: `${tag}${n}`, name: { en: 'x', th: 'x' }, kind: 'grant', amountSatang: 1000, currency: 'THB', awards: 50, opensOn: '2031-01-01', closesOn: '2031-12-31', minReviews: 1, status: 'open', createdBy: tag, ...over,
  });
  const application = (c, n, over = {}, options = {}) => db.saveScholarshipApplication({ id: `sa_${tag}${n}`, callId: c.id, studentId: `${tag}s${n}`, status: 'draft', ...over }, { expectedVersion: 0, ...options });
  const submit = (a, options = {}) => db.submitScholarshipApplication({ id: a.id, expectedVersion: a.version, maxOpen: 3, at, today, ...options });
  try {
    await check('harden2 H3b-3 (postgres): a booking approved at once keeps the time it was approved', async () => {
      const made = await book(await room('d'), 'd', { decidedAt: at });
      assert.equal(made.decidedAt, at);
      assert.equal((await db.getBooking(made.id)).decidedAt, at);
      assert.equal(await db.countBookings({ userId: `${tag}ud`, decidedSince: at }), 1);
    });

    await check('harden2 H3b-5 (postgres): a room changed or closed at the same moment is not booked under its old rules', async () => {
      const r = await room('v');
      assert.equal((await book(r, 'v0', {}, { resourceVersion: r.version })).status, 'approved');
      const other = await room('w');
      const answer = await whileChanging('UPDATE scx_booking_resources SET active = false, version = version + 1 WHERE id = $1', [other.id], () => book(other, 'v1', {}, { resourceVersion: other.version }));
      assert.equal(answer, 'resource');
      const closed = await db.getBookingResource(other.id);
      assert.equal(await fieldOf(book(other, 'v2', {}, { resourceVersion: closed.version })), 'resource');
      assert.equal(await db.countBookings({ resourceId: other.id }), 0);
    });

    await check('harden2 H5a-1 (postgres): an application is neither started nor sent when the scholarship closes at the same moment or is outside its dates', async () => {
      const c = await call('o');
      const a = await application(c, 'o1', {}, { today });
      const close = ["UPDATE scx_scholarship_calls SET status = 'closed', version = version + 1 WHERE id = $1", [c.id]];
      assert.equal(await whileChanging(...close, () => submit(a)), 'call_closed');
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'draft');
      const c2 = await call('p');
      close[1] = [c2.id];
      assert.equal(await whileChanging(...close, () => application(c2, 'p1', {}, { today })), 'call_closed');
      assert.equal(await db.countScholarshipApplications({ callId: c2.id }), 0);
      const b = await application(await call('q'), 'q1');
      assert.equal(await fieldOf(submit(b, { today: '2030-12-31' })), 'call_closed');
      assert.equal(await fieldOf(submit(b, { today: '2032-01-01' })), 'call_closed');
      assert.equal((await submit(b, { today: '2031-12-31' })).status, 'submitted');
    });

    await check('harden2 H5a-1 (postgres): sending, awarding and cancelling one scholarship at the same moment never block each other for good', async () => {
      const seen = [];
      for (let i = 0; i < 10; i += 1) {
        const c = await call(`m${i}`);
        const sent = await submit(await application(c, `m${i}a`));
        const drafts = [await application(c, `m${i}b`), await application(c, `m${i}c`)];
        const award = () => db.createScholarshipAward({ award: { callId: c.id, applicationId: sent.id, studentId: sent.studentId, amountSatang: 1000, currency: 'THB', kind: 'grant', by: tag, at }, max: 5 });
        seen.push(...await Promise.all([fieldOf(submit(drafts[0])), fieldOf(award()), fieldOf(db.saveScholarshipCall({ ...c, status: 'cancelled' }, { expectedVersion: c.version })), fieldOf(submit(drafts[1]))]));
      }
      assert.deepEqual(seen.filter((f) => !['ok', 'call_closed', 'call_cancelled', 'has_awards'].includes(f)), []);
    });

    await check('harden2 H5a-5 (postgres): saving an application without its scores keeps the scores saved meanwhile', async () => {
      const a = await submit(await application(await call('r'), 'r1'));
      await db.saveScholarshipReview({ id: a.id, expectedVersion: a.version, review: { by: `${tag}rev`, score: 80, note: '', at } });
      const saved = await db.saveScholarshipApplication({ ...a, reviews: undefined, status: 'withdrawn' }, { expectedVersion: a.version });
      assert.deepEqual([saved.status, saved.reviews.map((r) => r.score)], ['withdrawn', [80]]);
      assert.deepEqual((await db.saveScholarshipApplication({ ...saved, reviews: [] }, { expectedVersion: saved.version })).reviews, []);
    });

    await check('harden2 H5a-7 (postgres): the same request sent twice is known by its key, another request for the same scholarship is told it already applied', async () => {
      const c = await call('i');
      const once_ = (id, idemKey) => fieldOf(application(c, 'i', { id: `sa_${tag}${id}`, idemKey, idemHash: 'h' }));
      assert.deepEqual((await Promise.all([once_('i1', `${tag}k`), once_('i2', `${tag}k`)])).sort(), ['idem', 'ok']);
      assert.equal(await once_('i3', `${tag}other`), 'applied');
    });

    await check('harden2 H4-6 (postgres): two bank files that share students never stop each other, even when two students share a lock number', async () => {
      const [twins] = await sql(`SELECT min(u COLLATE "C") AS a, max(u COLLATE "C") AS c FROM (SELECT $1 || lpad(g::text, 7, '0') AS u FROM generate_series(1, 600000) AS g) AS t
        GROUP BY hashtext('fee|' || u) HAVING count(*) > 1 LIMIT 1`, [tag]);
      assert.ok(twins, 'two students with one lock number');
      const between = `${twins.a}x`;
      const file = (n, students) => fieldOf(db.addFeeBatch({ fileSha256: `${tag}${n}`, by: tag, at }, students.map((studentId) => ({ studentId, invoiceId: `inv_${tag}`, amountSatang: 100, currency: 'THB', channel: 'bank_file' }))));
      const waiting = async (n) => {
        for (let i = 0; i < 100; i += 1) {
          const [{ count }] = await sql(`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
            AND objid = ANY(ARRAY[(hashtext($1)::bigint & 4294967295)::oid, (hashtext($2)::bigint & 4294967295)::oid])`, [`fee|${twins.a}`, `fee|${between}`]);
          if (count >= n) return;
          await pause(50);
        }
        throw new Error('nobody waits');
      };
      await sql('SELECT pg_advisory_lock(hashtext($1))', [`fee|${between}`]);
      let files = [];
      try {
        files.push(file('two', [between, twins.c]));
        await waiting(1);
        files.push(file('one', [twins.a, between]));
        await waiting(2);
      } finally {
        await sql('SELECT pg_advisory_unlock(hashtext($1))', [`fee|${between}`]);
        files = await Promise.all(files);
      }
      assert.deepEqual(files, ['invoice', 'invoice']);
    });
  } finally {
    await client.query('DELETE FROM scx_booking_slots WHERE resource_id LIKE $1', [`brs_${tag}%`]).catch(() => {});
    for (const t of ['scx_bookings', 'scx_booking_resources', 'scx_scholarship_calls']) await client.query(`DELETE FROM ${t} WHERE unit_id = $1`, [tag]).catch(() => {});
    for (const t of ['scx_scholarship_awards', 'scx_scholarship_applications']) await client.query(`DELETE FROM ${t} WHERE student_id LIKE $1`, [`${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

async function codePostgresChecks({ check }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_ADMISSIONS_DB_URL) return;
  const pg = require('pg');
  const { ConflictError } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const createPg = require('../../server/db/admissions/admissions-postgres');
  const opts = loadConfig().database.postgres || {};
  const url = process.env.SCX_ADMISSIONS_DB_URL;
  const adb = await createPg({ url, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError });
  const client = new pg.Client({ connectionString: url, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `hf${crypto.randomBytes(4).toString('hex')}`;
  try {
    await check('harden2 H5b-5 (postgres): of sign-in codes asked for at the same moment only one works, and none is left once it is used', async () => {
      const expiresAt = new Date(Date.now() + 600e3).toISOString();
      for (let i = 0; i < 10; i += 1) {
        const p = await adb.saveApplicant({ emailHash: `${tag}${i}` });
        await Promise.all([1, 2, 3, 4].map((n) => adb.saveApplyCode({ applicantId: p.id, codeHash: `${tag}${i}-${n}`, expiresAt })));
        const newest = await adb.getApplyCode(p.id);
        assert.ok(newest);
        await adb.deleteApplyCode(newest.id);
        assert.equal(await adb.getApplyCode(p.id), null);
      }
    });
  } finally {
    await client.query('DELETE FROM adm_applicants WHERE email_hash LIKE $1', [`${tag}%`]).catch(() => {});
    await client.end();
    if (typeof adb.close === 'function') await adb.close();
  }
}

async function harden2FlowChecks({ check, root }) {
  await bookingChecks({ check, root });
  await scholarshipChecks({ check, root });
  await feeChecks({ check, root });
  await postgresChecks({ check, root });
  await codePostgresChecks({ check });
}

module.exports = { harden2FlowChecks };
