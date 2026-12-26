// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const files = require('../lib/test-files');

const DAY = 24 * 3600e3;
const WAIT = 600;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);

async function meanwhile(target, name, match, { before = false, act }, run) {
  const real = target[name];
  let other = null;
  target[name] = async (...args) => {
    if (other || !match(...args)) return real.apply(target, args);
    const out = before ? null : await real.apply(target, args);
    other = codeOf(act());
    await Promise.race([other, sleep(WAIT)]);
    return before ? real.apply(target, args) : out;
  };
  try {
    const first = await codeOf(run());
    assert.ok(other, `${name} was reached`);
    return [first, await other];
  } finally {
    target[name] = real;
  }
}

async function later(x, run) {
  const real = x.clock;
  x.clock = () => real() + 2 * DAY;
  try {
    return await run();
  } finally {
    x.clock = real;
  }
}

async function keepsAttached({ x, db, upload, attach, sweep, read, save, stored }) {
  const swept = await upload();
  const [cleaned, sent] = await later(x, () => meanwhile(db, read.name, read.match || (() => true), { act: () => attach(swept) }, sweep));
  assert.equal(cleaned, 'ok');
  assert.equal(sent, 'ok');
  assert.ok(await stored(swept), 'a file attached while old files are being cleaned up is still there');
  const saved = await upload();
  const [made, cleanedToo] = await later(x, () => meanwhile(db, save, () => true, { before: true, act: sweep }, () => attach(saved)));
  assert.equal(made, 'ok');
  assert.equal(cleanedToo, 'ok');
  assert.ok(await stored(saved), 'a clean-up that starts while the file is being attached leaves it');
  const unused = await upload();
  await later(x, sweep);
  assert.ok(!(await stored(unused)), 'a file nobody attached is still cleaned up');
}

async function issueChecks({ check, root }) {
  const w = await require('./issues').issuesWorld(root);
  const { x, db, user } = w;
  const { cleanup } = require('../../server/lib/issues/jobs');
  try {
    const me = await user('student');
    const upload = async () => (await x.upload(me, files.WEBP.lossy, 'a.webp')).file.id;
    const stored = (id) => x.files.read(me.id, id);
    const report = (photoIds) => x.create(me, { category: 'it', place: 'Room 301', title: 'Projector', description: 'Broken', photoIds });
    await check('next1 files: a photo sent with a problem report stays when old photos are cleaned up at the same moment', () => keepsAttached({
      x, db, upload, stored, sweep: () => cleanup(x), read: { name: 'issuePhotoUse' }, save: 'addIssue', attach: (id) => report([id]),
    }));
    await check('next1 files: a photo sent with a comment stays when old photos are cleaned up at the same moment', async () => {
      const { issue } = await report([]);
      await keepsAttached({
        x, db, upload, stored, sweep: () => cleanup(x), read: { name: 'issuePhotoUse' }, save: 'saveIssue', attach: (id) => x.comment(me, issue.id, { text: 'See photo', photoIds: [id] }),
      });
    });
  } finally {
    w.cleanup();
  }
}

async function assignmentChecks({ check, root }) {
  const w = await require('./assignments').assignmentsWorld(root);
  const { x, db, user, section, iso } = w;
  const { cleanup } = require('../../server/lib/assignments/jobs');
  const body = (extra = {}) => ({ title: 'Work', instructions: 'Write.', dueAt: iso(10 * DAY), lateUntil: null, latePenaltyPercent: 0, maxScore: 20, maxFiles: 2, allowText: true, ...extra });
  try {
    const s = await section('AS101', { students: ['student'], teachers: ['teacher'] });
    const teacher = await user('teacher');
    const me = await user('student');
    const uploadBy = (who) => async () => (await x.upload(who, s.id, files.PDF.ok, 'a.pdf')).file.id;
    const storedBy = (who) => (id) => x.files.read(s.id, who.id, id);
    const ofSection = (f) => Boolean(f) && f.sectionId === s.id;
    const sweep = () => cleanup(x);
    await check('next1 files: a file put on a new assignment stays when old files are cleaned up at the same moment', () => keepsAttached({
      x, db, sweep, upload: uploadBy(teacher), stored: storedBy(teacher), read: { name: 'listAssignments', match: ofSection }, save: 'saveAssignment',
      attach: (id) => x.create(teacher, s.id, body({ attachmentIds: [id] })),
    }));
    await check('next1 files: a file put on an assignment that is being changed stays when old files are cleaned up at the same moment', async () => {
      let a = (await x.create(teacher, s.id, body())).assignment;
      await keepsAttached({
        x, db, sweep, upload: uploadBy(teacher), stored: storedBy(teacher), read: { name: 'listAssignments', match: ofSection }, save: 'saveAssignment',
        attach: async (id) => { a = (await x.update(teacher, a.id, { version: a.version, attachmentIds: [...(a.attachmentIds || []), id] })).assignment; },
      });
    });
    await check('next1 files: work handed in stays when old files are cleaned up at the same moment', async () => {
      const a = (await x.create(teacher, s.id, body())).assignment;
      await x.publish(teacher, a.id, { version: a.version });
      const had = [];
      await keepsAttached({
        x, db, sweep, upload: uploadBy(me), stored: storedBy(me), read: { name: 'listSubmissions' }, save: 'saveSubmission',
        attach: async (id) => {
          const now = await db.getSubmission(a.id, me.id);
          await x.submitWork(me, a.id, { version: now ? now.version : 0, fileIds: [...had, id] });
          had.push(id);
        },
      });
    });
    await check('next1 files: a file stays when its draft is deleted while another assignment takes it', async () => {
      const id = await uploadBy(teacher)();
      const first = (await x.create(teacher, s.id, body({ attachmentIds: [id] }))).assignment;
      let gone = false;
      const answers = await meanwhile(db, 'listAssignments', (f) => ofSection(f) && gone, { act: () => x.create(teacher, s.id, body({ attachmentIds: [id] })) }, async () => {
        gone = true;
        await x.remove(teacher, first.id, { version: first.version });
      });
      assert.equal(answers[0], 'ok');
      assert.equal(answers[1] === 'ok', Boolean(await storedBy(teacher)(id)), `the other assignment: ${answers[1]}`);
    });
  } finally {
    w.cleanup();
  }
}

async function activityChecks({ check, root }) {
  const w = await require('./activities').activityWorld(root);
  const { x, db, user } = w;
  try {
    const me = await user('student');
    const claim = (id) => x.createClaim(me, { category: 'volunteer', title: 'Fair', organiser: 'Temple', on: w.day(-3), minutes: 60, fileIds: [id], idemKey: crypto.randomUUID() });
    await check('next1 files: evidence of activity hours stays when old files are cleaned up at the same moment', () => keepsAttached({
      x, db, sweep: () => x.cleanup(), upload: async () => (await x.saveClaimFile(me, files.PDF.ok)).file.id, stored: (id) => x.files.read(me.id, id),
      read: { name: 'claimFileUse' }, save: 'saveActivityClaim', attach: claim,
    }));
  } finally {
    w.cleanup();
  }
}

async function feeChecks({ check, root }) {
  const w = await require('./fees').feesWorld(root);
  const { x, db, user, item, invoice, today, key } = w;
  try {
    const me = await user('student3');
    const it = await item('NX1', 2500);
    const bills = [await invoice('student3', [{ itemId: it.id }]), await invoice('student3', [{ itemId: it.id }])];
    await check('next1 files: a payment slip stays when old files are cleaned up at the same moment', () => keepsAttached({
      x, db, sweep: () => x.cleanupFiles(), upload: async () => (await x.uploadSlip(me, files.PDF.ok)).file.id, stored: (id) => x.files.read(me.id, id),
      read: { name: 'listFeePayments', match: (f) => Boolean(f) && f.slip === true }, save: 'recordFeePayment',
      attach: (id) => x.sendSlip(me, { invoiceId: bills.shift().id, amountSatang: 2500, paidOn: today, fileId: id, idemKey: key() }),
    }));
  } finally {
    w.cleanup();
  }
}

async function seatFlowChecks({ check, root }) {
  const w = await require('./registration-flow').regWorld(root);
  const { db, ids, reg, user, decide, status, sec, units, submit } = w;
  let n = 0;
  const section = async (seats) => {
    n += 1;
    const code = `NX${100 + n}`;
    await db.saveCourse({ code, name: { en: code, th: code }, credits: 1, creditPattern: '1(1-0-2)', unitId: units.dept.id, prerequisites: [], description: {}, active: true });
    return sec(code, { seats, schedule: [] });
  };
  const offered = async (s) => {
    await reg.join(await user('student'), { sectionId: s.id, join: true });
    await reg.waitlistJob();
    const offer = (await db.listRegRequests({ userId: ids.student, source: 'waitlist', status: 'pending' })).find((r) => r.items.some((i) => i.sectionId === s.id));
    assert.ok(offer, 'the free seat is offered');
    return offer;
  };
  const ownRequest = async (s) => {
    const { caseId } = await submit('student', [{ action: 'add', sectionId: s.id }]);
    await decide('teacher', caseId);
    await decide('registrar', caseId);
  };
  const seatsOf = async (s) => (await db.seatCounts([s.id]))[0];
  try {
    await check('next1 seats: a student who holds an offered seat and gets a place through a request of their own takes one seat, and the offer is closed', async () => {
      const s = await section(2);
      const offer = await offered(s);
      await ownRequest(s);
      assert.equal(await status(s.id, 'student'), 'enrolled');
      const c = await seatsOf(s);
      assert.deepEqual([c.enrolled, c.held], [1, 0]);
      assert.equal((await db.getRegRequest(offer.id)).status, 'stale');
      assert.equal(await codeOf(reg.confirm(await user('student'), offer.id)), 'case_closed');
      assert.equal(await status(s.id, 'student'), 'enrolled');
    });

    await check('next1 seats: the last seat, offered to a student, is the one their own approved request takes', async () => {
      const s = await section(1);
      await offered(s);
      await ownRequest(s);
      assert.equal(await status(s.id, 'student'), 'enrolled');
      const c = await seatsOf(s);
      assert.deepEqual([c.enrolled, c.held], [1, 0]);
    });

    await check('next1 seats: an offer already sent for approval gives its seat back when the student gets the place through another request', async () => {
      const s = await section(2);
      const offer = await offered(s);
      const { caseId } = (await reg.confirm(await user('student'), offer.id)).request;
      await ownRequest(s);
      const c = await seatsOf(s);
      assert.deepEqual([c.enrolled, c.held], [1, 0]);
      await reg.withdraw(await user('student'), offer.id);
      assert.equal((await db.getCase(caseId)).status, 'cancelled');
      assert.equal(await status(s.id, 'student'), 'enrolled');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

async function seatDataChecks({ check, root }) {
  for (const { name, db, cleanup } of await require('./harden2-registration').databases(root)) {
    const tag = crypto.randomBytes(3).toString('hex');
    const termId = `2996-${tag}`;
    const code = `HR${tag.toUpperCase()}`;
    const users = [];
    let n = 0;
    const section = async (seats) => {
      n += 1;
      return (await db.saveSection({ id: `${termId}|${code}|${n}`, termId, courseCode: code, section: String(n), teacherIds: [], seats, schedule: [], unitId: null })).id;
    };
    const request = (sectionId, userId, action = 'add') => db.saveRegRequest({
      id: `rr_${crypto.randomUUID()}`, userId, termId, status: 'pending', caseId: null, digest: '', source: 'student', createdBy: userId, unitId: null, expiresAt: null, exceptions: [],
      items: [{ itemId: 'i1', action, sectionId, courseCode: code, credits: 1, baseStatus: null, result: 'pending', code: null }],
    }, { expectedVersion: 0 });
    const apply = async (r) => (await db.applyRegistration({ requestId: r.id, expectedVersion: r.version, items: r.items, history: { source: 'student', waitlist: false }, by: 'check' })).results[0].result;
    const hold = (r, userId, sectionId) => db.holdSeats({ requestId: r.id, userId, sectionIds: [sectionId] });
    const seats = async (s) => {
      const c = (await db.seatCounts([s]))[0];
      return [c.enrolled + c.audit, c.held];
    };
    try {
      await db.saveTerm({ id: termId, year: 2996, code: tag, name: { en: 'T', th: 'T' }, kind: 'regular', startsOn: null, endsOn: null, status: 'registration' });
      await db.saveCourse({ code, name: { en: 'C', th: 'C' }, credits: 1, creditPattern: '', unitId: null, prerequisites: [], description: {}, active: true });
      for (let i = 0; i < 2; i += 1) users.push((await db.createUser({ studentId: `hr${tag}${i}`, email: `hr${tag}${i}@example.org`, name: `Reg ${i}`, faculty: '', passwordHash: 'x', role: 'student' })).id);
      const [a, b] = users;
      await check(`next1 seats (${name}): a seat held for a person by another request is theirs when they are enrolled, and nobody else's`, async () => {
        for (const action of ['add', 'audit']) {
          const s = await section(1);
          const other = await section(1);
          const first = await request(s, a);
          await hold(first, a, s);
          await hold(first, a, other);
          assert.equal(await apply(await request(s, b)), 'refused', 'the seat is not given to another person');
          assert.deepEqual(await seats(s), [0, 1]);
          assert.equal(await apply(await request(s, a, action)), 'applied');
          assert.deepEqual(await seats(s), [1, 0]);
          assert.deepEqual(await seats(other), [0, 1], 'a seat held in another section stays');
          assert.equal(await apply(await request(s, b)), 'refused');
        }
      });
    } finally {
      await cleanup(tag);
      if (typeof db.close === 'function') await db.close();
    }
  }
}

async function next1RaceChecks({ check, root }) {
  await issueChecks({ check, root });
  await assignmentChecks({ check, root });
  await activityChecks({ check, root });
  await feeChecks({ check, root });
  await seatFlowChecks({ check, root });
  await seatDataChecks({ check, root });
}

module.exports = { next1RaceChecks };
