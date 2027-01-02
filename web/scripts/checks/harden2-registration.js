// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const fieldOf = (p) => p.then(() => 'ok', (e) => e.field || e.code || e.message);
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

function before(target, name, run) {
  const real = target[name];
  target[name] = async (...args) => {
    target[name] = real;
    await run();
    return real.apply(target, args);
  };
}

function after(target, name, run, when = () => true) {
  const real = target[name];
  target[name] = async (...args) => {
    const seen = await real.apply(target, args);
    if (target[name] === real || !when(...args)) return seen;
    target[name] = real;
    await run();
    return seen;
  };
}

async function flowChecks({ check, root }) {
  const { regWorld, inSteps } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, ids, reg, user, decide, status, sec, units, submit } = w;
  let n = 0;
  const section = async (seats) => {
    n += 1;
    const code = `HR${100 + n}`;
    await db.saveCourse({ code, name: { en: code, th: code }, credits: 1, creditPattern: '1(1-0-2)', unitId: units.dept.id, prerequisites: [], description: {}, active: true });
    return sec(code, { seats, schedule: [] });
  };
  const put = (s, who, value = 'enrolled') => db.setEnrollment({ sectionId: s.id, userId: ids[who], status: value, source: 'staff', by: 'check' });
  const join = async (s, who, value = true) => reg.join(await user(who), { sectionId: s.id, join: value });
  const move = async (s, who, to) => reg.move(await user('registrar'), s.id, { userId: ids[who], to, reason: 'check' });
  const offerOf = async (s, who) => (await db.listRegRequests({ userId: ids[who], source: 'waitlist', status: 'pending' })).find((r) => r.items.some((x) => x.sectionId === s.id)) || null;
  const holdsOf = (s, who) => db.listSeatHolds({ sectionId: s.id, userId: ids[who] });
  const leftRows = async (s, who) => (await db.listEnrolmentHistory({ sectionId: s.id, userId: ids[who] })).filter((h) => h.action === 'waitlist_left').length;
  const offered = async (s, who) => {
    await join(s, who);
    await reg.waitlistJob();
    const offer = await offerOf(s, who);
    assert.ok(offer, 'the free seat is offered');
    return offer;
  };
  const confirmed = async (s, who) => {
    const offer = await offered(s, who);
    const caseId = (await reg.confirm(await user(who), offer.id)).request.caseId;
    await decide('teacher', caseId);
    return { offer, caseId, approve: () => decide('registrar', caseId) };
  };
  const ofOffer = (filter) => Boolean(filter) && filter.source === 'waitlist';
  const ofQueue = (s) => (filter) => filter.sectionId === s.id && filter.status === 'waitlisted';

  try {
    await check('harden2 H3a-1: a student who leaves the waitlist while the seat is being approved keeps the approved place', async () => {
      const s = await section(1);
      const c = await confirmed(s, 'student');
      after(db, 'listRegRequests', c.approve, ofOffer);
      const answer = await codeOf(join(s, 'student', false));
      assert.equal(await status(s.id, 'student'), 'enrolled');
      assert.equal(answer, 'not_waitlisted');
      assert.equal(await leftRows(s, 'student'), 0);
      assert.equal((await db.getRegRequest(c.offer.id)).status, 'applied');
    });

    await check('harden2 H3a-1: when the approval comes in while the case is being cancelled the student is told so and keeps the place', async () => {
      const s = await section(1);
      const c = await confirmed(s, 'student');
      after(db, 'getCase', c.approve);
      const answer = await codeOf(join(s, 'student', false));
      assert.equal(await status(s.id, 'student'), 'enrolled');
      assert.equal(answer, 'case_closed');
      assert.equal(await leftRows(s, 'student'), 0);
    });

    await check('harden2 H3a-1: staff taking a student off the waitlist while the seat is being approved do not take away the approved place', async () => {
      const s = await section(1);
      const c = await confirmed(s, 'student');
      after(db, 'listSectionEnrollments', c.approve, ofQueue(s));
      const answer = await codeOf(move(s, 'student', 'remove'));
      assert.equal(await status(s.id, 'student'), 'enrolled');
      assert.equal(answer, 'not_found');
      assert.equal(await leftRows(s, 'student'), 0);
    });

    await check('harden2 H3a-2: moving a student in the waitlist while the seat is being approved does not put them back to waiting', async () => {
      for (const to of ['first', 'last']) {
        const s = await section(1);
        const c = await confirmed(s, 'student');
        after(db, 'listSectionEnrollments', c.approve, ofQueue(s));
        const answer = await codeOf(move(s, 'student', to));
        assert.equal(await status(s.id, 'student'), 'enrolled', to);
        assert.equal(answer, 'not_found', to);
      }
    });

    await check('harden2 H3a-2: joining the waitlist while the own request is being approved does not replace the place', async () => {
      const s = await section(5);
      const out = await submit('student', [{ action: 'add', sectionId: s.id }]);
      await decide('teacher', out.caseId);
      before(db, 'setEnrollment', () => decide('registrar', out.caseId));
      const answer = await codeOf(join(s, 'student'));
      assert.equal(await status(s.id, 'student'), 'enrolled');
      assert.equal(answer, 'already_enrolled');
    });

    await check('harden2 H3a-3: a student who gives an offered seat back is not offered it again by a waitlist run at that moment, and the next student gets it', async () => {
      const s = await section(1);
      const offer = await offered(s, 'student');
      await join(s, 'student2');
      before(db, 'removeEnrollment', () => reg.waitlistJob());
      await reg.withdraw(await user('student'), offer.id);
      assert.equal(await status(s.id, 'student'), null);
      assert.equal(await offerOf(s, 'student'), null);
      assert.equal((await holdsOf(s, 'student')).length, 0);
      await reg.waitlistJob();
      assert.ok(await offerOf(s, 'student2'));
    });

    await check('harden2 H3a-3: nor after the approval of the offered seat is rejected', async () => {
      const s = await section(1);
      const c = await confirmed(s, 'student');
      await join(s, 'student2');
      before(db, 'removeEnrollment', () => reg.waitlistJob());
      await decide('registrar', c.caseId, 'reject', 'no');
      assert.equal((await db.getRegRequest(c.offer.id)).status, 'rejected');
      assert.equal(await status(s.id, 'student'), null);
      assert.equal(await offerOf(s, 'student'), null);
      assert.equal((await holdsOf(s, 'student')).length, 0);
      await reg.waitlistJob();
      assert.ok(await offerOf(s, 'student2'));
    });

    await check('harden2 H3a-3: a waitlist run that read the queue before a student left offers that student nothing', async () => {
      const s = await section(2);
      const offer = await offered(s, 'student');
      await join(s, 'student2');
      after(db, 'listSectionEnrollments', async () => reg.withdraw(await user('student'), offer.id), ofQueue(s));
      await reg.waitlistJob();
      assert.equal(await offerOf(s, 'student'), null);
      assert.equal((await holdsOf(s, 'student')).length, 0);
      assert.ok(await offerOf(s, 'student2'), 'the free seat goes to the student still waiting');
    });

    await check('harden2 H3a-4: leaving the waitlist right after the offer is confirmed cancels the approval too', async () => {
      for (const leave of [(s) => join(s, 'student', false), (s) => move(s, 'student', 'remove')]) {
        const s = await section(1);
        const offer = await offered(s, 'student');
        let caseId = null;
        after(db, 'listRegRequests', async () => { caseId = (await reg.confirm(await user('student'), offer.id)).request.caseId; }, ofOffer);
        assert.equal(await codeOf(leave(s)), 'ok');
        assert.equal((await db.getCase(caseId)).status, 'cancelled');
        assert.equal((await db.getRegRequest(offer.id)).status, 'withdrawn');
        assert.equal((await holdsOf(s, 'student')).length, 0);
        assert.equal(await status(s.id, 'student'), null);
      }
    });

    for (const [how, bySteps] of [['', false], [' (an adapter that saves it in steps)', true]]) {
      await check(`harden2 H3a-4: confirming an offer while leaving the waitlist is refused, and no approval stays without its seat${how}`, async () => {
        const back = bySteps ? inSteps(db) : () => {};
        try {
          const s = await section(1);
          const offer = await offered(s, 'student');
          let confirming = null;
          before(db, bySteps ? 'saveRegRequest' : 'closeRegRequest', async () => {
            confirming = codeOf(reg.confirm(await user('student'), offer.id));
            await Promise.race([confirming, sleep(200)]);
          });
          const left = await codeOf(join(s, 'student', false));
          assert.equal(await confirming, 'case_closed');
          assert.equal(left, 'ok');
          const closed = await db.getRegRequest(offer.id);
          assert.deepEqual([closed.status, closed.caseId], ['withdrawn', null]);
          assert.equal((await holdsOf(s, 'student')).length, 0);
          assert.equal(await status(s.id, 'student'), null);
        } finally {
          back();
        }
      });

      await check(`harden2 H3a-4: an offer closed elsewhere while it is being confirmed answers that it is closed${how}`, async () => {
        const back = bySteps ? inSteps(db) : () => {};
        try {
          const s = await section(1);
          const offer = await offered(s, 'student');
          before(db, bySteps ? 'saveRegRequest' : 'sendRegRequest', () => db.saveRegRequest({ ...offer, status: 'withdrawn' }, { expectedVersion: offer.version }));
          assert.equal(await codeOf(reg.confirm(await user('student'), offer.id)), 'case_closed');
          await db.releaseSeats({ requestId: offer.id });
          await db.removeEnrollment(s.id, ids.student);
        } finally {
          back();
        }
      });
    }

    await check('harden2 H3a-5: a waitlist run at the moment a student is enrolled holds no second seat for them, and the next student gets the offer', async () => {
      const s = await section(3);
      await put(s, 'student3');
      const c = await confirmed(s, 'student');
      await join(s, 'student2');
      after(db, 'listSectionEnrollments', c.approve, ofQueue(s));
      await reg.waitlistJob();
      assert.equal(await status(s.id, 'student'), 'enrolled');
      assert.equal((await holdsOf(s, 'student')).length, 0);
      assert.equal(await offerOf(s, 'student'), null);
      assert.ok(await offerOf(s, 'student2'));
    });

    await check('harden2 H3a-6: the waitlist does not grow past its limit when someone joins while an approval puts another student on it', async () => {
      w.regSettings({ waitlist: { enabled: true, max: 2, offerHours: 48 } });
      try {
        const s = await section(0);
        await put(s, 'student3', 'waitlisted');
        const out = await submit('student', [{ action: 'add', sectionId: s.id }]);
        await decide('teacher', out.caseId);
        before(db, 'setEnrollment', () => decide('registrar', out.caseId));
        const answer = await codeOf(join(s, 'student2'));
        assert.equal(await status(s.id, 'student'), 'waitlisted');
        assert.equal((await db.listSectionEnrollments({ sectionId: s.id, status: 'waitlisted' })).length, 2);
        assert.equal(answer, 'waitlist_full');
      } finally {
        w.resetSettings();
      }
    });

    await check('harden2 H3a-7: when holding the seats fails part way the request is closed and the seats already held are given back', async () => {
      const back = inSteps(db);
      const s = await section(5);
      const row = (who) => ({ userId: ids[who], action: 'add', sectionId: s.id, courseCode: s.courseCode, credits: 1, baseStatus: null });
      const real = db.holdSeats;
      let calls = 0;
      db.holdSeats = async (...args) => {
        calls += 1;
        if (calls > 1) throw new Error('storage gone');
        return real.apply(db, args);
      };
      try {
        assert.equal(await codeOf(reg.startImport(await user('registrar'), [row('student'), row('student2')], { unitId: units.dept.id, termId: '2569-1' })), 'storage gone');
      } finally {
        db.holdSeats = real;
        back();
      }
      assert.equal(calls, 2);
      const [r] = (await db.listRegRequests({ source: 'import', userId: ids.registrar })).filter((x) => x.items.some((i) => i.sectionId === s.id));
      assert.equal(r.status, 'stale');
      assert.equal((await db.listSeatHolds({ sectionId: s.id })).length, 0);
    });

    await check('harden2 H3a-8: the office list does not give out carts that were not submitted', async () => {
      const s = await section(5);
      await w.cart('student2', [{ action: 'add', sectionId: s.id }]);
      const registrar = await user('registrar');
      const list = (query) => reg.officeList(registrar, new URLSearchParams(query));
      await w.refused(list('status=draft'), 'invalid_fields', 400);
      assert.ok((await list('status=applied')).items.every((r) => r.status === 'applied'));
      const all = await list('');
      assert.ok(all.items.length && !all.items.some((r) => r.status === 'draft'));
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

async function databases(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-harden2-reg-'));
  const list = [{
    name: 'json',
    db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }),
    cleanup: async () => fs.rmSync(tmp, { recursive: true, force: true }),
  }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    list.push({
      name: 'postgres',
      db: await createDb(config, { root }),
      cleanup: async (tag) => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        try {
          const term = `%${tag}%`;
          await client.query('DELETE FROM scx_registration_requests WHERE term_id LIKE $1', [term]);
          await client.query('DELETE FROM scx_enrollment_history WHERE term_id LIKE $1', [term]);
          for (const t of ['scx_seat_holds', 'scx_enrollments']) await client.query(`DELETE FROM ${t} WHERE section_id LIKE $1`, [term]);
          await client.query('DELETE FROM scx_sections WHERE id LIKE $1', [term]);
          await client.query('DELETE FROM scx_courses WHERE code LIKE $1', [term.toUpperCase()]);
          await client.query('DELETE FROM scx_terms WHERE id LIKE $1', [term]);
          await client.query('DELETE FROM scx_users WHERE student_id LIKE $1', [`hr${tag}%`]);
        } finally {
          await client.end();
        }
      },
    });
  }
  return list;
}

async function dataChecks({ check, root }) {
  for (const { name, db, cleanup } of await databases(root)) {
    const tag = crypto.randomBytes(3).toString('hex');
    const termId = `2997-${tag}`;
    const code = `HR${tag.toUpperCase()}`;
    const users = [];
    let n = 0;
    const section = async (seats) => {
      n += 1;
      const no = String(n).padStart(2, '0');
      return (await db.saveSection({ id: `${termId}|${code}|${no}`, termId, courseCode: code, section: no, teacherIds: [], seats, schedule: [], unitId: null })).id;
    };
    const rid = () => `rr_${crypto.randomUUID()}`;
    const statusOf = async (sectionId, userId) => ((await db.listSectionEnrollments({ sectionId, userId }))[0] || { status: null }).status;
    const put = (sectionId, userId, status, opts) => db.setEnrollment({ sectionId, userId, status, source: 'registration', by: 'check' }, opts);
    const request = async (sectionId, userId, baseStatus) => {
      const r = await db.saveRegRequest({
        id: rid(), userId, termId, status: 'pending', caseId: null, digest: '', source: 'waitlist', createdBy: 'system', unitId: null, expiresAt: null, exceptions: [],
        items: [{ itemId: 'i1', action: 'add', sectionId, courseCode: code, credits: 1, baseStatus, result: 'pending', code: null }],
      }, { expectedVersion: 0 });
      return () => db.applyRegistration({ requestId: r.id, expectedVersion: r.version, items: r.items, history: { source: 'waitlist', waitlist: true, waitlistMax: 2 }, by: 'check' });
    };
    try {
      await db.saveTerm({ id: termId, year: 2997, code: tag, name: { en: 'T', th: 'T' }, kind: 'regular', startsOn: null, endsOn: null, status: 'registration' });
      await db.saveCourse({ code, name: { en: 'C', th: 'C' }, credits: 1, creditPattern: '', unitId: null, prerequisites: [], description: {}, active: true });
      for (let i = 0; i < 4; i += 1) users.push((await db.createUser({ studentId: `hr${tag}${i}`, email: `hr${tag}${i}@example.org`, name: `Reg ${i}`, faculty: '', passwordHash: 'x', role: 'student' })).id);
      const [a, b, c, d] = users;

      await check(`harden2 H3a-1 (${name}): a waiting place is taken away only while the student still waits, also at the same moment as the approval`, async () => {
        const s = await section(5);
        await put(s, a, 'enrolled');
        assert.equal(await db.removeEnrollment(s, a, { status: 'waitlisted' }), false);
        assert.equal(await statusOf(s, a), 'enrolled');
        await put(s, b, 'waitlisted');
        assert.equal(await db.removeEnrollment(s, b, { status: 'waitlisted' }), true);
        assert.equal(await statusOf(s, b), null);
        assert.equal(await db.removeEnrollment(s, a), true, 'without the option any place is taken away');
        for (let i = 0; i < 12; i += 1) {
          const x = await section(5);
          await put(x, a, 'waitlisted');
          const apply = await request(x, a, 'waitlisted');
          const leave = () => db.removeEnrollment(x, a, { status: 'waitlisted' });
          await Promise.all(i % 2 ? [apply(), leave()] : [leave(), apply()]);
          assert.equal(await statusOf(x, a), 'enrolled');
        }
      });

      await check(`harden2 H3a-2 (${name}): a place is changed to waiting only from the statuses asked for, also at the same moment as the approval`, async () => {
        const s = await section(5);
        await put(s, a, 'enrolled');
        assert.equal(await fieldOf(put(s, a, 'waitlisted', { from: ['waitlisted'] })), 'status');
        assert.equal(await fieldOf(put(s, a, 'waitlisted', { from: [null, 'withdrawn'] })), 'status');
        assert.equal(await statusOf(s, a), 'enrolled');
        assert.equal(await fieldOf(put(s, b, 'waitlisted', { from: ['waitlisted'] })), 'status');
        assert.equal(await statusOf(s, b), null);
        assert.equal(await fieldOf(put(s, b, 'waitlisted', { from: [null, 'withdrawn'] })), 'ok');
        assert.equal(await fieldOf(put(s, b, 'waitlisted', { from: ['waitlisted'] })), 'ok');
        await put(s, c, 'withdrawn');
        assert.equal(await fieldOf(put(s, c, 'waitlisted', { from: [null, 'withdrawn'] })), 'ok');
        assert.equal(await fieldOf(put(`${s}x`, c, 'waitlisted', { from: [null] })), 'section');
        assert.equal(await fieldOf(put(s, a, 'waitlisted')), 'ok', 'without the option any status is replaced');
        for (let i = 0; i < 12; i += 1) {
          const x = await section(5);
          await put(x, a, 'waitlisted');
          const apply = await request(x, a, 'waitlisted');
          const reorder = () => fieldOf(put(x, a, 'waitlisted', { from: ['waitlisted'] }));
          await Promise.all(i % 2 ? [apply(), reorder()] : [reorder(), apply()]);
          assert.equal(await statusOf(x, a), 'enrolled');
        }
      });

      await check(`harden2 H3a-3 and H3a-5 (${name}): no seat is held for a student who has a place, nor for one who no longer waits when the seat is for the waitlist`, async () => {
        const s = await section(5);
        const hold = async (userId, more = {}) => (await db.holdSeats({ requestId: rid(), userId, sectionIds: [s], ...more })).map((x) => [x.ok, x.full]);
        await put(s, a, 'enrolled');
        await put(s, b, 'audit');
        await put(s, c, 'waitlisted');
        assert.deepEqual(await hold(a), [[false, false]]);
        assert.deepEqual(await hold(b, { waiting: true }), [[false, false]]);
        assert.deepEqual(await hold(d, { waiting: true }), [[false, false]]);
        assert.equal((await db.listSeatHolds({ sectionId: s })).length, 0);
        assert.deepEqual(await hold(c, { waiting: true }), [[true, false]]);
        assert.deepEqual(await hold(d), [[true, false]], 'a request of a student without a place holds one');
      });

      await check(`harden2 H3a-6 (${name}): joining and an approval at the same moment keep the waitlist within its limit`, async () => {
        const s = await section(0);
        await put(s, a, 'waitlisted');
        assert.equal(await fieldOf(put(s, b, 'waitlisted', { from: [null], waitlistMax: 1 })), 'waitlist_full');
        assert.equal(await statusOf(s, b), null);
        assert.equal(await fieldOf(put(s, b, 'waitlisted', { from: [null], waitlistMax: 2 })), 'ok');
        for (let i = 0; i < 12; i += 1) {
          const x = await section(0);
          await put(x, a, 'waitlisted');
          const apply = await request(x, b, null);
          const enter = (userId) => fieldOf(put(x, userId, 'waitlisted', { from: [null, 'withdrawn'], waitlistMax: 2 }));
          await Promise.all(i % 2 ? [apply(), enter(c), enter(d)] : [enter(c), enter(d), apply()]);
          assert.equal((await db.listSectionEnrollments({ sectionId: x, status: 'waitlisted' })).length, 2);
        }
      });
    } finally {
      await cleanup(tag);
      if (typeof db.close === 'function') await db.close();
    }
  }
}

async function harden2RegistrationChecks({ check, root }) {
  await flowChecks({ check, root });
  await dataChecks({ check, root });
}

module.exports = { harden2RegistrationChecks, databases };
