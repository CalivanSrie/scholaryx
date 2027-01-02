// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const GONE = 'the database went away';
const MOST_CALLS = 200;

function goneAfter(db, calls) {
  const real = {};
  let n = 0;
  for (const name of Object.keys(db)) {
    if (typeof db[name] !== 'function') continue;
    real[name] = db[name];
    db[name] = async (...args) => {
      n += 1;
      if (n > calls) throw new Error(GONE);
      return real[name].apply(db, args);
    };
  }
  return { back: () => Object.assign(db, real), reached: () => n > calls };
}

async function everyPoint({ db, prepare, act, look, settle = async () => {} }) {
  const seen = new Set();
  for (let calls = 0; calls < MOST_CALLS; calls += 1) {
    const at = await prepare();
    const before = await look(at);
    const cut = goneAfter(db, calls);
    try {
      await act(at).catch(() => {});
    } finally {
      cut.back();
    }
    const reached = cut.reached();
    if (reached) await settle(at);
    const after = JSON.stringify(await look(at));
    if (after !== JSON.stringify(before)) seen.add(after);
    if (!reached) {
      assert.notEqual(after, JSON.stringify(before), 'without a fault it is done');
      assert.deepEqual([...seen], [after], `cut off at one of ${calls} calls it was half done`);
      return calls;
    }
  }
  throw new Error('never ended');
}

async function flowChecks({ check, root }) {
  const { regWorld } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, ids, reg, user, decide, status, sec, units, cart } = w;
  const warn = console.warn;
  console.warn = () => {};
  let n = 0;
  const section = async (seats = 5) => {
    n += 1;
    const code = `OS${1000 + n}`;
    await db.saveCourse({ code, name: { en: code, th: code }, credits: 0, creditPattern: '0(0-0-0)', unitId: units.dept.id, prerequisites: [], description: {}, active: true });
    return sec(code, { seats, schedule: [] });
  };
  const requestsOf = async (s) => (await db.listRegRequests({ limit: 5000 })).filter((r) => r.items.some((x) => x.sectionId === s.id));
  const look = (who) => async ({ s }) => {
    const list = await requestsOf(s);
    return {
      requests: (await Promise.all(list.map(async (r) => [r.status, Boolean(r.caseId), r.caseId ? Boolean(await db.getCase(r.caseId)) : false].join(' ')))).sort(),
      seats: (await db.listSeatHolds({ sectionId: s.id })).length,
      place: await status(s.id, who),
      history: (await db.listEnrolmentHistory({ sectionId: s.id, userId: ids[who] })).map((h) => h.action),
    };
  };
  const clearCart = async (who) => {
    const draft = (await db.listRegRequests({ userId: ids[who], termId: '2569-1', status: 'draft', limit: 1 }))[0];
    if (draft) await reg.saveCart(await user(who), { termId: '2569-1', version: draft.version, items: [] });
    for (const r of await db.listRegRequests({ userId: ids[who], status: 'pending', limit: 500 })) await reg.withdraw(await user(who), r.id).catch(() => {});
    for (const e of await db.listSectionEnrollments({ userId: ids[who], status: 'waitlisted' })) await db.removeEnrollment(e.sectionId, ids[who]);
  };
  const waiting = async (who) => {
    await clearCart(who);
    const s = await section(1);
    await reg.join(await user(who), { sectionId: s.id, join: true });
    return { s };
  };
  const offered = async (who) => {
    const { s } = await waiting(who);
    await reg.waitlistJob();
    const [offer] = await requestsOf(s);
    assert.equal(offer.status, 'pending');
    return { s, offer };
  };
  const effects = () => w.engine.runEffects();

  try {
    await check('registration in one step: wherever the database goes away while a request is sent, the status, the seat and the approval are all there or none is', async () => {
      const calls = await everyPoint({
        db,
        prepare: async () => {
          await clearCart('student');
          const s = await section();
          const out = await cart('student', [{ action: 'add', sectionId: s.id }]);
          return { s, cart: out.cart };
        },
        act: async (at) => reg.submit(await user('student'), { termId: '2569-1', version: at.cart.version, digest: at.cart.digest }),
        look: look('student'),
      });
      assert.ok(calls > 5, `${calls} calls`);
    });

    await check('registration in one step: a request that takes the place of a returned one closes it in the same step', async () => {
      await everyPoint({
        db,
        prepare: async () => {
          await clearCart('student');
          const s = await section();
          const out = await w.submit('student', [{ action: 'add', sectionId: s.id }]);
          await decide('teacher', out.caseId, 'return', 'again');
          const again = await reg.revise(await user('student'), out.request.id);
          return { s, cart: again.cart };
        },
        act: async (at) => reg.submit(await user('student'), { termId: '2569-1', version: at.cart.version, digest: at.cart.digest }),
        look: look('student'),
      });
    });

    await check('registration in one step: an import holds the seats of every row or of none', async () => {
      const row = (s, who) => ({ userId: ids[who], action: 'add', sectionId: s.id, courseCode: s.courseCode, credits: 0, baseStatus: null });
      await everyPoint({
        db,
        prepare: async () => ({ s: await section() }),
        act: async ({ s }) => reg.startImport(await user('registrar'), ['student', 'student2', 'student3'].map((x) => row(s, x)), { unitId: units.dept.id, termId: '2569-1' }),
        look: look('student'),
      });
    });

    await check('registration in one step: an offer from the waiting list is saved with its seat', async () => {
      await everyPoint({
        db,
        prepare: () => waiting('student2'),
        act: () => reg.waitlistJob(),
        look: look('student2'),
      });
    });

    await check('registration in one step: taking an offered seat starts the approval with it or changes nothing', async () => {
      await everyPoint({
        db,
        prepare: () => offered('student2'),
        act: async ({ offer }) => reg.confirm(await user('student2'), offer.id),
        look: look('student2'),
      });
    });

    await check('registration in one step: turning an offer down gives back the seat and the place in the queue together', async () => {
      await everyPoint({
        db,
        prepare: () => offered('student2'),
        act: async ({ offer }) => reg.withdraw(await user('student2'), offer.id),
        look: look('student2'),
      });
    });

    await check('registration in one step: joining and leaving the waiting list are written with their history', async () => {
      await everyPoint({
        db,
        prepare: async () => {
          await clearCart('student3');
          return { s: await section(1) };
        },
        act: async ({ s }) => reg.join(await user('student3'), { sectionId: s.id, join: true }),
        look: look('student3'),
      });
      await everyPoint({
        db,
        prepare: () => waiting('student3'),
        act: async ({ s }) => reg.join(await user('student3'), { sectionId: s.id, join: false }),
        look: look('student3'),
      });
    });

    await check('registration in one step: a decision that is cut off is finished by the next run, with the status, the seat and the queue together', async () => {
      const sent = async () => {
        await clearCart('student');
        const s = await section();
        const out = await w.submit('student', [{ action: 'add', sectionId: s.id }]);
        return { s, caseId: out.caseId };
      };
      const taken = async () => {
        const { s, offer } = await offered('student2');
        return { s, caseId: (await reg.confirm(await user('student2'), offer.id)).request.caseId };
      };
      const settle = async ({ caseId }) => {
        await effects();
        const c = await db.getCase(caseId);
        if (c.status === 'pending') return;
        assert.equal(w.engine.effectOf ? w.engine.effectOf(c).state : 'done', 'done');
      };
      await everyPoint({ db, prepare: sent, act: ({ caseId }) => decide('teacher', caseId, 'reject', 'no'), look: look('student'), settle });
      await everyPoint({ db, prepare: taken, act: ({ caseId }) => decide('teacher', caseId, 'reject', 'no'), look: look('student2'), settle });
    });

    await check('registration in one step: an approved place closes the open offer for the same section in the same step', async () => {
      const { s, offer } = await offered('student3');
      const request = { id: `rr_${crypto.randomUUID()}`, userId: ids.student3, termId: '2569-1', status: 'pending', caseId: null, source: 'staff', createdBy: ids.registrar, unitId: null, expiresAt: null, exceptions: [], digest: '', items: [{ itemId: 'ri_1', action: 'add', sectionId: s.id, courseCode: s.courseCode, credits: 0, baseStatus: 'waitlisted', result: 'pending', code: null }] };
      const saved = await db.saveRegRequest(request, { expectedVersion: 0 });
      const out = await db.applyRegistration({ requestId: saved.id, expectedVersion: saved.version, items: saved.items, by: 'check' });
      assert.equal(out.request.status, 'applied');
      assert.deepEqual([(await db.getRegRequest(offer.id)).status, (await db.listSeatHolds({ sectionId: s.id })).length, await status(s.id, 'student3')], ['stale', 0, 'enrolled']);
    });
  } finally {
    console.warn = warn;
    if (typeof w.close === 'function') await w.close();
  }
}

async function dataChecks({ check, root }) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-one-step-'));
  const defer = process.env.SCX_JSON_DEFER;
  delete process.env.SCX_JSON_DEFER;
  const list = [];
  try {
    list.push({ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }) });
  } finally {
    if (defer !== undefined) process.env.SCX_JSON_DEFER = defer;
  }
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    list.push({ name: 'postgres', db: await createDb({ ...loadConfig().database, adapter: 'postgres' }, { root }) });
  }

  const failing = {
    json: async (point, run) => {
      const real = fsp.writeFile;
      let n = 0;
      fsp.writeFile = async (file, ...rest) => {
        if (String(file).startsWith(tmp)) {
          n += 1;
          if (n > point) throw new Error(GONE);
        }
        return real.call(fsp, file, ...rest);
      };
      try {
        await run().catch(() => {});
      } finally {
        fsp.writeFile = real;
      }
      return n > point;
    },
    postgres: async (point, run) => {
      const { Client } = require('pg');
      const real = Client.prototype.query;
      let n = 0;
      Client.prototype.query = function query(text, ...rest) {
        const ends = typeof text === 'string' && /^(?:ROLLBACK|BEGIN)/.test(text);
        if (!ends && rest.every((x) => typeof x !== 'function') && typeof (text && text.submit) !== 'function') {
          n += 1;
          if (n > point) return Promise.reject(new Error(GONE));
        }
        return real.call(this, text, ...rest);
      };
      try {
        await run().catch(() => {});
      } finally {
        Client.prototype.query = real;
      }
      return n > point;
    },
  };

  for (const { name, db } of list) {
    try {
      await check(`registration in one step (${name}): when saving fails part way the request, the seats, the case, the queue and the history all stay as they were`, async () => {
        const tag = crypto.randomBytes(3).toString('hex');
        const termId = `2997-${tag}`;
        const code = `OS${tag.toUpperCase()}`;
        await db.saveTerm({ id: termId, year: 2997, code: tag, name: { en: 'T', th: 'T' }, kind: 'regular', startsOn: null, endsOn: null, status: 'registration' });
        await db.saveCourse({ code, name: { en: 'C', th: 'C' }, credits: 3, creditPattern: '', unitId: null, prerequisites: [], description: {}, active: true });
        const person = (await db.createUser({ studentId: `os${tag}`, email: `os${tag}@example.org`, name: `One ${tag}`, faculty: '', passwordHash: 'x', role: 'student' })).id;
        let n = 0;
        const round = async (point) => {
          n += 1;
          const s = `${termId}|${code}|${String(n).padStart(3, '0')}`;
          await db.saveSection({ id: s, termId, courseCode: code, section: String(n).padStart(3, '0'), teacherIds: [], seats: 1, schedule: [], unitId: null });
          const id = `rr_${crypto.randomUUID()}`;
          const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
          const r = { id, userId: person, termId, items: [{ itemId: 'i', action: 'add', sectionId: s, courseCode: code, credits: 3, baseStatus: null, result: 'pending', code: null }], exceptions: [], status: 'pending', caseId, digest: '', source: 'waitlist', createdBy: person, unitId: null, expiresAt: null };
          const now = new Date().toISOString();
          const newCase = { id: caseId, reference: `OS-${tag}-${n}`, type: 'registration.request', subjectUserId: person, createdBy: person, unitId: null, title: { en: 'x', th: 'x' }, payload: { requestId: id }, context: {}, version: 'v', status: 'pending', round: 1, steps: [{ stepId: 'a', status: 'active', assignees: [person] }], history: [], participants: [], createdAt: now, updatedAt: now };
          const state = async () => {
            const q = await db.getRegRequest(id);
            return [q ? q.status : null, (await db.listSeatHolds({ requestId: id })).length, Boolean(await db.getCase(caseId)), (await db.listSectionEnrollments({ sectionId: s })).map((e) => e.status).join(), (await db.listEnrolmentHistory({ sectionId: s })).length];
          };
          await db.setEnrollment({ sectionId: s, userId: person, status: 'waitlisted', source: 'registration', at: now, by: person });
          const cutSend = await failing[name](point, () => db.sendRegRequest(r, { seats: [{ userId: person, sectionIds: [s], waiting: true }], allSeats: true, newCase }));
          const sent = await state();
          if (cutSend) assert.deepEqual(sent, [null, 0, false, 'waitlisted', 0], `sending, cut at ${point}`);
          else assert.deepEqual(sent, ['pending', 1, true, 'waitlisted', 0]);
          if (cutSend) await db.sendRegRequest(r, { seats: [{ userId: person, sectionIds: [s], waiting: true }], newCase });
          const history = { userId: person, termId, sectionId: s, courseCode: code, credits: 3, action: 'waitlist_left', fromStatus: 'waitlisted', toStatus: null, batchId: id, source: 'waitlist', at: now, by: 'system' };
          const cutClose = await failing[name](point, () => db.closeRegRequest(id, { expectedVersion: 1, status: 'withdrawn', leave: [{ sectionId: s, userId: person, history }] }));
          assert.deepEqual(await state(), cutClose ? ['pending', 1, true, 'waitlisted', 0] : ['withdrawn', 0, true, '', 1], `closing, cut at ${point}`);
          const put = (status) => db.setEnrollment({ sectionId: s, userId: person, status, source: 'staff', at: now, by: person }, { history: { ...history, action: 'staff_set', fromStatus: null, toStatus: status } });
          const was = await state();
          const cutPut = await failing[name](point, () => put('withdrawn'));
          if (cutPut && name === 'postgres') assert.deepEqual(await state(), was, `a place set by staff, cut at ${point}`);
          return cutSend || cutClose || cutPut;
        };
        let point = 0;
        while (await round(point)) point += 1;
        assert.ok(point >= 1 && (name === 'json' || point > 8), `${point} points`);
      });

      await check(`registration in one step (${name}): a seat that is not free leaves no offer, and an older version changes nothing`, async () => {
        const tag = crypto.randomBytes(3).toString('hex');
        const termId = `2997-${tag}`;
        const code = `OT${tag.toUpperCase()}`;
        await db.saveTerm({ id: termId, year: 2997, code: tag, name: { en: 'T', th: 'T' }, kind: 'regular', startsOn: null, endsOn: null, status: 'registration' });
        await db.saveCourse({ code, name: { en: 'C', th: 'C' }, credits: 3, creditPattern: '', unitId: null, prerequisites: [], description: {}, active: true });
        const s = `${termId}|${code}|01`;
        await db.saveSection({ id: s, termId, courseCode: code, section: '01', teacherIds: [], seats: 1, schedule: [], unitId: null });
        const people = [];
        for (let i = 0; i < 6; i += 1) people.push((await db.createUser({ studentId: `ot${tag}${i}`, email: `ot${tag}${i}@example.org`, name: `Two ${tag} ${i}`, faculty: '', passwordHash: 'x', role: 'student' })).id);
        const request = (userId) => ({ id: `rr_${crypto.randomUUID()}`, userId, termId, items: [], exceptions: [], status: 'pending', caseId: null, digest: '', source: 'student', createdBy: userId, unitId: null, expiresAt: null });
        const all = people.map(request);
        const out = await Promise.all(all.map((r) => db.sendRegRequest(r, { seats: [{ userId: r.userId, sectionIds: [s] }], allSeats: true })));
        assert.equal(out.filter((x) => x.request).length, 1, 'one seat, one request');
        assert.equal((await db.listRegRequests({ termId })).length, 1);
        assert.equal((await db.listSeatHolds({ sectionId: s })).length, 1);
        const kept = out.find((x) => x.request).request;
        assert.deepEqual(out.find((x) => x.request).seats, [{ sectionId: s, ok: true, full: false, userId: kept.userId }]);
        await assert.rejects(db.closeRegRequest(kept.id, { expectedVersion: 9, status: 'withdrawn' }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'version');
        assert.equal((await db.listSeatHolds({ sectionId: s })).length, 1);
        const other = await db.sendRegRequest(request(people[0]), { seats: [{ userId: people.find((p) => p !== kept.userId), sectionIds: [s] }] });
        assert.deepEqual([other.request.status, other.seats[0].full], ['pending', true], 'without the option the request stands and tells that the section is full');
      });
    } finally {
      if (name === 'json' && typeof db.close === 'function') await db.close().catch(() => {});
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

async function placeChecks({ check, root }) {
  await check('registration in one step: an approved enrolment takes a seat only while one is free, counted as it is written', async () => {
    const { createEnrolmentFlow } = require('../../server/lib/approvals/enrolment');
    const asked = [];
    const db = {
      getSection: async () => ({ id: 's', seats: 1, termId: 't', courseCode: 'C' }),
      listSectionEnrollments: async () => [],
      setEnrollment: async (e, options) => {
        asked.push(options);
        if (options && options.seats) throw Object.assign(new Error('full'), { code: 'SCX_CONFLICT', field: 'seats' });
      },
    };
    const flow = createEnrolmentFlow({ db, settings: { audit() {} } });
    const c = { status: 'approved', payload: { sectionId: 's' }, subjectUserId: 'u', history: [{ action: 'approve', by: 'x' }], steps: [{ decisions: [{ action: 'approve' }] }] };
    await assert.rejects(flow.onDecided(c), (e) => (e.code || e.message) === 'section_full');
    assert.deepEqual(asked, [{ seats: true }]);
  });
}

async function registrationOneStepChecks({ check, root }) {
  await flowChecks({ check, root });
  await placeChecks({ check, root });
  await dataChecks({ check, root });
}

module.exports = { registrationOneStepChecks, everyPoint, GONE };
