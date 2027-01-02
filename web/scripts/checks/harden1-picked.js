// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const MINUTE = 60 * 1000;
const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const fieldOf = (p) => p.then(() => 'ok', (e) => e.field || e.code || e.message);

async function atMinutes(run) {
  const real = Date.now;
  let shift = 0;
  Date.now = () => real() + shift;
  try {
    await run((minutes) => { shift = minutes * MINUTE; });
  } finally {
    Date.now = real;
  }
}

function once(target, name, before) {
  const real = target[name];
  target[name] = async (...args) => {
    target[name] = real;
    await before();
    return real.apply(target, args);
  };
}

async function linkWorld(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-harden1-picked-'));
  try {
    const { register } = require('../../server/api/reset');
    const { hashPassword } = require('../../server/lib/password');
    const user = { id: 'u1', studentId: 's-0001', name: 'S', email: 's@example.ac.th', mustChangePassword: true, passwordHash: await hashPassword('temporary words 2569') };
    const sent = [];
    const routes = {};
    const settings = { privateDir: tmp, audit() {} };
    const auth = { endAllSessions() {} };
    const db = {
      findUserByLogin: async () => ({ ...user }),
      findUserById: async () => ({ ...user }),
      updateUser: async (id, patch) => ({ ...Object.assign(user, patch) }),
    };
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db, auth, settings, config: { app: { server: {} } }, mail: { passwordResetReady: () => true, passwordReset(u, token) { sent.push(token); } }, rateLimits: { take() {} },
    });
    const req = (ip) => ({ headers: {}, socket: { remoteAddress: ip } });
    const ask = async (ip, times = 1) => {
      const before = sent.length;
      for (let i = 0; i < times; i += 1) await routes['POST /api/auth/forgot']({ req: req(ip), body: { identifier: 's-0001' } });
      return sent.length - before;
    };
    const use = (token) => codeOf(routes['POST /api/auth/reset']({ req: req('10.20.0.1'), body: { token, password: 'picked with the link 2569' } }));
    await run({ db, auth, settings, user, sent, ask, use });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function linkChecks({ check }) {
  await check('harden1 H9-2: a reset link sent while a temporary password is being dropped sets nothing afterwards', () => linkWorld(async (w) => {
    const { dropKnownSecrets } = require('../../server/lib/known-secrets');
    const real = w.db.findUserById;
    w.db.findUserById = async (id) => {
      w.db.findUserById = real;
      const seen = await real(id);
      await w.ask('10.20.0.1');
      return seen;
    };
    assert.equal(await dropKnownSecrets(w, 'u1', { id: 'admin', name: 'A' }), true);
    assert.equal(w.sent.length, 1);
    assert.equal(w.user.passwordHash, '');
    assert.equal(await w.use(w.sent[0]), 'reset_link_expired');
    assert.equal(w.user.passwordHash, '');
  }));

  await check('harden1 H9-4: asking while the hourly total of an account is used up does not count against the owner', () => atMinutes((later) => linkWorld(async (w) => {
    assert.equal(await w.ask('203.0.113.1', 3), 3);
    assert.equal(await w.ask('203.0.113.2', 3), 3);
    later(55);
    assert.equal(await w.ask('10.20.0.1', 3), 0);
    later(61);
    assert.equal(await w.ask('10.20.0.1', 4), 3, 'three links once the total is free again, and still no more');
  })));
}

async function applyChecks({ check }) {
  const { inProcessCtx, fakeRes } = require('./admissions-apply');
  const codes = require('../../server/lib/admissions/codes');
  const world = async (run) => {
    const mailbox = [];
    const t = await inProcessCtx({ mailbox });
    const ctx = { ...t.ctx, messages: { tokenProblem: () => '', formToken: () => '' } };
    const email = 'owner@example.org';
    try {
      await atMinutes((later) => run({
        later,
        ask: async (ip) => {
          const before = mailbox.length;
          await codes.requestCode(ctx, { email }, { ip });
          return mailbox.length - before;
        },
        signIn: (code, ip) => codeOf(codes.signIn(ctx, { email, code }, { ip, res: fakeRes() })),
        lastCode: () => mailbox.at(-1).letter.rows[0].value,
      }));
    } finally {
      await t.stop();
    }
  };

  await check('harden1 H9-4: codes asked for while the total of an email is used up do not count against the applicant', () => world(async (w) => {
    let used = 0;
    while (used < 100 && await w.ask(`198.51.100.${used + 1}`)) used += 1;
    assert.ok(used < 100, 'there is a total for one email');
    w.later(14);
    for (let i = 0; i < 3; i += 1) assert.equal(await w.ask('10.20.0.1'), 0);
    w.later(16);
    assert.equal(await w.ask('10.20.0.1'), 1);
  }));

  await check('harden1 H9-4: sign-in tries refused by the total of an email do not count against the applicant', () => world(async (w) => {
    let used = 0;
    while (used < 100 && await w.signIn('000000', `198.51.100.${used + 1}`) !== 'too_many_requests') used += 1;
    assert.ok(used < 100, 'there is a total for one email');
    w.later(14);
    for (let i = 0; i < 10; i += 1) assert.equal(await w.signIn('000000', '10.20.0.1'), 'too_many_requests');
    w.later(16);
    assert.equal(await w.ask('10.20.0.1'), 1);
    assert.equal(await w.signIn(w.lastCode(), '10.20.0.1'), 'ok');
  }));
}

async function ssoChecks({ check, root }) {
  const { withLinkWorld } = require('./pub1-links');
  const race = (run) => withLinkWorld(root, async (w) => {
    const person = await w.person(['student']);
    const first = await w.startSso();
    const second = await w.startSso();
    const real = w.db.findUserByLogin;
    const answers = {};
    w.db.findUserByLogin = async (login) => {
      w.db.findUserByLogin = real;
      const seen = { ...(await real.call(w.db, login)) };
      answers.second = await run.second(w, person, second);
      return seen;
    };
    w.comesAs(person, 'sub-first');
    answers.first = await w.finishSso(first);
    await run.after(w, answers, await w.db.findUserById(person.id));
  });

  await check('harden1 H7a-2: of two university accounts bound to one person at the same moment the first stays and the other is refused', () => race({
    second: async (w, person, start) => {
      w.comesAs(person, 'sub-second');
      return w.finishSso(start);
    },
    after: async (w, answers, user) => {
      assert.ok(user.ssoSubject.endsWith('|sub-second'), user.ssoSubject);
      assert.ok(answers.first.to.endsWith('sso=account_conflict'), answers.first.to);
      assert.deepEqual(answers.first.sessions, answers.second.sessions, 'only the first one is signed in');
      assert.equal(answers.second.sessions.length, 1);
      assert.ok(w.audit.some((e) => e.action === 'sso_account_conflict' && e.why === 'bound_to_another'));
    },
  }));

  await check('harden1 H7a-2: the same university account coming in twice at the same moment signs in both times', () => race({
    second: async (w, person, start) => {
      w.comesAs(person, 'sub-first');
      return w.finishSso(start);
    },
    after: async (w, answers, user) => {
      assert.ok(user.ssoSubject.endsWith('|sub-first'));
      assert.ok(!String(answers.first.to).includes('sso='), answers.first.to);
      assert.ok(!String(answers.second.to).includes('sso='), answers.second.to);
    },
  }));
}

async function bookingChecks({ check, root }) {
  const { bookingWorld } = require('./bookings');
  const w = await bookingWorld(root);
  try {
    await check('harden1 H3b-4: a request for a room that was turned off can still be refused, not approved', async () => {
      const r = await w.resource('mgr', { requiresApproval: true, managerIds: [w.ids.mgr] });
      const b = (await w.x.book(await w.user('student'), { resourceId: r.id, date: w.day(6), start: '09:00', end: '10:00', purpose: 'x' })).booking;
      await w.x.updateResource(await w.user('mgr'), r.id, { version: r.version, active: false });
      await w.refused(w.decide('mgr', b.caseId, 'approve'), 'booking_changed', 409);
      await w.decide('mgr', b.caseId, 'reject', 'The room is closed');
      assert.equal((await w.db.getBooking(b.id)).status, 'rejected');
      assert.deepEqual(await w.db.busySlots({ resourceId: r.id, from: w.day(6), to: w.day(6) }), []);
    });
  } finally {
    w.cleanup();
  }
}

async function scholarshipChecks({ check, root }) {
  const { scholarshipWorld } = require('./scholarships');
  const w = await scholarshipWorld(root);
  const { x, db, ids, user, decide, open, submitted, caseOf, score, refused } = w;
  const ready = async () => {
    const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
    const a = await submitted('student2', c);
    const k = await caseOf(a.id);
    await score('rev1', a.id, 70);
    await decide('rev1', k.id, 'approve');
    return { c, a, k, cancel: async () => x.callAction(await user('mgr'), c.id, 'cancel', { version: (await db.getScholarshipCall(c.id)).version }) };
  };
  try {
    await check('harden1 H5a-2: the last approval of a scholarship that is cancelled at the same moment gives no award', async () => {
      const s = await ready();
      let approval = null;
      const save = db.saveScholarshipCall;
      db.saveScholarshipCall = async (...args) => {
        db.saveScholarshipCall = save;
        let saved = null;
        once(db, 'createScholarshipAward', async () => { saved = await save.apply(db, args); });
        approval = await codeOf(decide('fin', s.k.id, 'approve'));
        return saved;
      };
      await s.cancel();
      assert.equal(await db.countScholarshipAwards({ callId: s.c.id, status: 'active' }), 0);
      assert.equal(approval, 'call_cancelled');
      assert.equal((await db.getScholarshipCall(s.c.id)).status, 'cancelled');
      assert.equal((await db.getScholarshipApplication(s.a.id)).status, 'withdrawn');
    });

    await check('harden1 H5a-2: a scholarship awarded while it is being cancelled is not cancelled', async () => {
      const s = await ready();
      once(db, 'saveScholarshipCall', () => decide('fin', s.k.id, 'approve'));
      await refused(s.cancel(), 'has_awards', 409);
      assert.notEqual((await db.getScholarshipCall(s.c.id)).status, 'cancelled');
      assert.equal(await db.countScholarshipAwards({ callId: s.c.id, status: 'active' }), 1);
    });
  } finally {
    w.sink.drop();
    w.cleanup();
  }
}

async function planChecks({ check, root }) {
  const { feesWorld } = require('./fees');
  const w = await feesWorld(root);
  const { x, db, item, invoice, pay, approve, today, key, user } = w;
  try {
    await check('harden1 H4-1: an installment plan whose invoice is paid in part while it is being approved is not approved, and the student can ask again', async () => {
      const it = await item('PLANRACE', 400000);
      const inv = await invoice('student3', [{ itemId: it.id }]);
      const ask = async (amounts) => x.askPlan(await user('student3'), { invoiceId: inv.id, parts: amounts.map((amountSatang, i) => ({ dueOn: x.addDays(today, 1 + i * 10), amountSatang })), idemKey: key() });
      const plan = (await ask([200000, 200000])).plan;
      const paid = await pay(inv.id, 100000);
      once(db, 'saveFeePlan', () => approve('confirmer', paid.caseId));
      await approve('confirmer', plan.caseId);
      assert.equal((await db.getFeeInvoice(inv.id)).outstandingSatang, 300000);
      assert.equal((await db.getFeePlan(plan.id)).status, 'rejected');
      const next = (await ask([150000, 150000])).plan;
      await approve('confirmer', next.caseId);
      assert.equal((await db.getFeePlan(next.id)).status, 'approved');
    });
  } finally {
    w.cleanup();
  }
}

async function harden1PickedPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const L = require('../../server/lib/fees/ledger');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const database = loadConfig().database;
  const opts = database.postgres || {};
  const db = await createDb({ ...database, adapter: 'postgres' }, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `hp${crypto.randomBytes(4).toString('hex')}`;
  const at = '2031-03-03T03:00:00.000Z';
  const scholarship = async (n) => {
    const call = await db.saveScholarshipCall({
      id: `sc_${tag}${n}`, unitId: tag, code: `${tag}${n}`, name: { en: 'x', th: 'x' }, kind: 'grant', amountSatang: 1000, currency: 'THB', awards: 5, opensOn: '2031-01-01', closesOn: '2031-12-31', minReviews: 1, status: 'open', createdBy: tag,
    });
    const app = await db.saveScholarshipApplication({ id: `sa_${tag}${n}`, callId: call.id, studentId: `${tag}s${n}`, status: 'submitted' });
    const award = () => db.createScholarshipAward({ award: { callId: call.id, applicationId: app.id, studentId: app.studentId, amountSatang: 1000, currency: 'THB', kind: 'grant', by: tag, at }, max: 5 });
    const cancel = () => db.saveScholarshipCall({ ...call, status: 'cancelled' }, { expectedVersion: call.version });
    return { call, award, cancel };
  };
  try {
    await check('harden1 H5a-2 (postgres): a cancelled scholarship gives no award, an awarded one is not cancelled, and of the two at once only one happens', async () => {
      const a = await scholarship('a');
      await a.cancel();
      assert.equal(await fieldOf(a.award()), 'call_cancelled');
      const b = await scholarship('b');
      await b.award();
      assert.equal(await fieldOf(b.cancel()), 'has_awards');
      for (let i = 0; i < 20; i += 1) {
        const s = await scholarship(`r${i}`);
        const both = await Promise.all(i % 2 ? [fieldOf(s.award()), fieldOf(s.cancel())] : [fieldOf(s.cancel()), fieldOf(s.award())]);
        assert.equal(both.filter((r) => r === 'ok').length, 1, both.join(' '));
      }
    });

    await check('harden1 H4-1 (postgres): a plan is approved only while its parts add up to what is still to pay', async () => {
      const number = (kind) => L.numberSpec(`${kind}${tag}-{seq:6}`, '2031-03-03');
      const planned = async (n) => {
        const { invoice } = await db.issueFeeInvoice({
          studentId: `${tag}s${n}`, unitId: null, termId: null, kind: 'other', dueOn: '2031-04-01', currency: 'THB', totalSatang: 100000, sourceKey: `hp|${tag}|${n}`, idemHash: '', number: number('I'), issuedBy: tag, issuedAt: at,
          lines: [{ itemId: `fi_${tag}`, code: 'HP', name: { en: 'x', th: 'x' }, quantity: 1, unitSatang: 100000, amountSatang: 100000 }],
        });
        const plan = await db.saveFeePlan({
          invoiceId: invoice.id, studentId: invoice.studentId, reason: null, status: 'pending', caseId: null, createdBy: tag, createdAt: at, decidedAt: null, idemKey: `pl|${tag}|${n}`, idemHash: 'h',
          parts: [{ n: 1, dueOn: '2031-05-01', amountSatang: 50000 }, { n: 2, dueOn: '2031-06-01', amountSatang: 50000 }],
        }, { expectedVersion: 0 });
        return { invoice, plan, approve: () => db.saveFeePlan({ ...plan, status: 'approved', decidedAt: at }, { expectedVersion: plan.version }) };
      };
      const whole = await planned('w');
      const saved = await whole.approve();
      assert.equal(saved.status, 'approved');
      assert.equal(saved.version, whole.plan.version + 1);
      assert.equal(saved.decidedAt, at);
      assert.equal(await fieldOf(whole.approve()), 'version');
      const part = await planned('p');
      const { payment } = await db.recordFeePayment({
        studentId: part.invoice.studentId, unitId: null, invoiceId: part.invoice.id, amountSatang: 30000, currency: 'THB', channel: 'cash', paidOn: '2031-03-03', reference: '', caseId: null,
        recordedBy: tag, recordedAt: at, idemKey: `st|${crypto.randomUUID()}`, idemHash: '',
      });
      await db.confirmFeePayment({ id: payment.id, expectedVersion: payment.version, by: tag, at, lang: 'th', number: number('R') });
      assert.equal(await fieldOf(part.approve()), 'plan_amount');
      assert.equal((await db.getFeePlan(part.plan.id)).status, 'pending');
    });
  } finally {
    const mine = [`${tag}%`];
    for (const t of ['scx_scholarship_awards', 'scx_scholarship_applications', 'scx_fee_plans', 'scx_fee_receipts', 'scx_fee_entries', 'scx_fee_payments', 'scx_fee_invoices']) {
      await client.query(`DELETE FROM ${t} WHERE student_id LIKE $1`, mine).catch(() => {});
    }
    await client.query('DELETE FROM scx_scholarship_calls WHERE unit_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_fee_counters WHERE prefix LIKE $1', [`%${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

async function harden1PickedChecks({ check, root }) {
  await linkChecks({ check });
  await applyChecks({ check });
  await ssoChecks({ check, root });
  await bookingChecks({ check, root });
  await scholarshipChecks({ check, root });
  await planChecks({ check, root });
  await harden1PickedPostgresChecks({ check, root });
}

module.exports = { harden1PickedChecks, harden1PickedPostgresChecks };
