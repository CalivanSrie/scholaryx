// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { inProcessCtx, fakeRes } = require('./admissions-apply');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const wrongFor = (code) => (code === '000000' ? '111111' : '000000');

async function applyWorld(run) {
  const mailbox = [];
  const t = await inProcessCtx({ mailbox });
  const ctx = { ...t.ctx, messages: { tokenProblem: () => '', formToken: () => '' } };
  const codes = require('../../server/lib/admissions/codes');
  const ask = (email, ip, more = {}) => codes.requestCode(ctx, { email }, { ip, ...more });
  const signIn = (email, code, ip) => codeOf(codes.signIn(ctx, { email, code }, { ip, res: fakeRes() }));
  const lastCode = (email) => mailbox.filter((m) => m.to === email).at(-1).letter.rows[0].value;
  try {
    await run({ t, ctx, codes, mailbox, ask, signIn, lastCode });
  } finally {
    await t.stop();
  }
}

async function applyCodeChecks({ check }) {
  await check('harden1 H8-4: wrong codes from another address neither end an applicant\'s code nor stop the applicant from signing in', () => applyWorld(async (w) => {
    const email = 'victim@example.org';
    await w.ask(email, '10.20.0.1');
    const code = w.lastCode(email);
    for (let i = 0; i < 12; i += 1) assert.notEqual(await w.signIn(email, wrongFor(code), '203.0.113.5'), 'ok');
    assert.equal(await w.signIn(email, code, '10.20.0.1'), 'ok');
  }));

  await check('harden1 H8-4: codes asked for from another address do not use up the applicant\'s own', () => applyWorld(async (w) => {
    const email = 'victim2@example.org';
    for (let i = 0; i < 12; i += 1) await w.ask(email, '203.0.113.6');
    const before = w.mailbox.length;
    assert.equal(before, 3, 'one address gets three codes for one email in 15 minutes');
    await w.ask(email, '10.20.0.2');
    assert.equal(w.mailbox.length, before + 1, 'the applicant still gets a code');
    assert.equal(await w.signIn(email, w.lastCode(email), '10.20.0.2'), 'ok');
  }));

  await check('harden1 H8-4: guesses from many addresses still end the code after 15 tries and are stopped after 30 per email; one IPv6 /64 is one address', () => applyWorld(async (w) => {
    const email = 'guessed@example.org';
    await w.ask(email, '10.20.0.3');
    const code = w.lastCode(email);
    for (let i = 0; i < 15; i += 1) assert.equal(await w.signIn(email, wrongFor(code), `198.51.100.${i + 1}`), 'code_wrong');
    assert.equal(await w.signIn(email, code, '10.20.0.3'), 'code_wrong', 'the code has ended');
    let stopped = 0;
    for (let i = 0; i < 20 && !stopped; i += 1) if (await w.signIn(email, '222222', `198.51.100.${i + 100}`) === 'too_many_requests') stopped = i + 1;
    assert.equal(stopped, 15, 'the 31st wrong try of 15 minutes is stopped');
    const other = 'six@example.org';
    await w.ask(other, '2001:db8:1:1::1');
    const second = w.lastCode(other);
    for (let i = 0; i < 5; i += 1) await w.signIn(other, wrongFor(second), `2001:db8:1:2::${i + 1}`);
    assert.equal(await w.signIn(other, second, '2001:db8:1:2::99'), 'code_wrong', 'the same /64 has no tries left');
    assert.equal(await w.signIn(other, second, '2001:db8:1:1::2'), 'ok');
  }));

  await check('harden1 H8-3: a sign-in that worked is not counted, so counting the tries left does not tell who signed in', () => applyWorld(async (w) => {
    const email = 'recent@example.org';
    await w.ask(email, '10.20.0.4');
    assert.equal(await w.signIn(email, w.lastCode(email), '10.20.0.4'), 'ok');
    const triesLeft = async (who, net) => {
      for (let i = 1; i <= 60; i += 1) if (await w.signIn(who, '333333', `${net}.${i}`) === 'too_many_requests') return i;
      return 0;
    };
    const known = await triesLeft(email, '198.51.100');
    assert.ok(known > 1);
    assert.equal(known, await triesLeft('never.seen@example.org', '192.0.2'));
  }));

  await check('harden1 H8-4: with the bot check on, a sign-in without its answer is refused before anything is counted', () => applyWorld(async (w) => {
    const email = 'robot@example.org';
    await w.ask(email, '10.20.0.5');
    const code = w.lastCode(email);
    const ctx = { ...w.ctx, turnstile: { verify: async (answer) => answer === 'good' } };
    const go = (body) => codeOf(w.codes.signIn(ctx, { email, ...body }, { ip: '10.20.0.5', res: fakeRes() }));
    for (let i = 0; i < 12; i += 1) assert.equal(await go({ code: wrongFor(code) }), 'bot_check');
    assert.equal(await go({ code, turnstile: 'good' }), 'ok');
  }));

  await check('harden1 H8-5: the answer to a code request goes out before the email is looked up, for a new and a known email', () => applyWorld(async (w) => {
    const looked = [];
    const real = w.t.adb.getApplicantByEmailHash;
    w.t.adb.getApplicantByEmailHash = (...a) => {
      looked.push(1);
      return real.apply(w.t.adb, a);
    };
    for (const turn of ['new', 'known']) {
      looked.length = 0;
      const sent = w.mailbox.length;
      const res = new EventEmitter();
      assert.deepEqual(await w.ask('later@example.org', '10.20.0.6', { res }), { ok: true });
      assert.equal(looked.length, 0, `${turn}: nothing looked up before the answer`);
      assert.equal(w.mailbox.length, sent);
      res.emit('close');
      for (let i = 0; i < 100 && w.mailbox.length === sent; i += 1) await sleep(20);
      assert.equal(w.mailbox.length, sent + 1, `${turn}: the code is mailed afterwards`);
    }
  }));
}

async function resetWorld(run) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-harden1-'));
  try {
    const { register, forgetResetLinks } = require('../../server/api/reset');
    const { hashPassword, verifyPassword } = require('../../server/lib/password');
    const users = new Map([['u1', { id: 'u1', studentId: 's-0001', name: 'S', email: 's@example.ac.th', passwordHash: await hashPassword('the old password 2569') }]]);
    const settings = { privateDir: tmp, audit() {} };
    const hook = { finds: 0, at: 0, run: null };
    const db = {
      async findUserByLogin(id) { return [...users.values()].find((u) => u.studentId === id) || null; },
      async findUserById(id) {
        hook.finds += 1;
        if (hook.run && hook.finds === hook.at) await hook.run();
        return users.has(id) ? { ...users.get(id) } : null;
      },
      async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
    };
    let token = '';
    const routes = {};
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db, auth: { endAllSessions() {} }, settings, config: { app: { server: {} } },
      mail: { passwordResetReady: () => true, passwordReset(u, t) { token = t; } }, rateLimits: { take() {} },
    });
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    await routes['POST /api/auth/forgot']({ req, body: { identifier: 's-0001' } });
    assert.ok(token);
    const reset = (password) => codeOf(routes['POST /api/auth/reset']({ req, body: { token, password } }));
    const during = (at, fn) => Object.assign(hook, { finds: 0, at, run: fn });
    const has = (password) => verifyPassword(password, users.get('u1').passwordHash);
    await run({ users, reset, during, has, end: () => forgetResetLinks(settings, 'u1') });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function resetLinkChecks({ check }) {
  await check('harden1 H8-6: a reset link ended while a weak password is being refused does not come back', () => resetWorld(async (w) => {
    w.during(1, async () => w.end());
    await w.reset('short');
    w.during(0, null);
    assert.equal(await w.reset('someone else picks this 2569'), 'reset_link_expired');
    assert.ok(await w.has('the old password 2569'));
  }));

  await check('harden1 H8-6: a reset link ended while the new password is being saved sets nothing', () => resetWorld(async (w) => {
    w.during(2, async () => w.end());
    assert.equal(await w.reset('someone else picks this 2569'), 'reset_link_expired');
    assert.ok(await w.has('the old password 2569'));
  }));

  await check('harden1 H8-6: an email or password changed while the link is being used stops it, also before the links are ended', async () => {
    for (const patch of [{ email: 'new@example.ac.th' }, { passwordHash: 'changed-by-an-admin' }]) {
      await resetWorld(async (w) => {
        w.during(2, async () => { w.users.set('u1', { ...w.users.get('u1'), ...patch }); });
        assert.equal(await w.reset('someone else picks this 2569'), 'reset_link_expired');
        for (const [k, v] of Object.entries(patch)) assert.equal(w.users.get('u1')[k], v);
      });
    }
  });

  await check('harden1 H8-6: a weak password still leaves the link usable once', () => resetWorld(async (w) => {
    assert.equal(await w.reset('short'), 'weak_password');
    assert.equal(await w.reset('a brand new password 2569'), 'ok');
    assert.ok(await w.has('a brand new password 2569'));
    assert.equal(await w.reset('another new password 2569'), 'reset_link_expired');
  }));
}

async function signUpLimitChecks({ check }) {
  await check('harden1 H1b-Q4: the daily limit of activity sign-ups holds when they are sent at the same moment, and one that fails gives its place back', async () => {
    let made = 0;
    let broken = false;
    const fail = (status, code) => Object.assign(new Error(code), { status, code });
    const svc = {
      access: null, config: () => ({ dailySignUps: 3 }), clock: () => Date.now(), rights: { mayJoin: () => true },
      plain: (b) => b, idemOf() {}, today: () => '2026-12-23', nowIso: () => new Date().toISOString(), pubSignUp: (x) => x,
      forgetJoin() {}, conflict: () => false, fail, activityOf: async (id) => ({ id, firstStartsAt: '2099-01-01T00:00:00Z' }),
      db: {
        getSignUp: async () => null,
        signUpActivity: async () => {
          await sleep(5);
          if (broken) throw fail(503, 'db_down');
          made += 1;
          return {};
        },
      },
    };
    require('../../server/lib/activities/manage')(svc);
    const many = (user, n) => Promise.all(Array.from({ length: n }, (_, i) => codeOf(svc.signUp({ id: user }, `a${i}`, {}))));
    const answers = await many('u1', 10);
    assert.equal(answers.filter((a) => a === 'ok').length, 3, answers.join(' '));
    assert.equal(answers.filter((a) => a === 'too_many_changes').length, 7);
    assert.equal(made, 3);
    assert.deepEqual(await many('u1', 1), ['too_many_changes']);
    broken = true;
    assert.deepEqual(await many('u2', 3), ['db_down', 'db_down', 'db_down']);
    broken = false;
    assert.deepEqual(await many('u2', 3), ['ok', 'ok', 'ok'], 'failed sign-ups do not count');
    assert.deepEqual(await many('u2', 1), ['too_many_changes']);
  });
}

async function uploadWaitChecks({ check, root }) {
  const { startServer } = require('./bug-hunt-a');
  const s = await startServer(root, {});
  const held = [];
  try {
    await s.as('64000001', 'scholaryx-demo');
    await check('harden1 H1a-8: a third upload at once is told to wait seconds, not over an hour', async () => {
      const target = new URL(s.base);
      const headers = { 'User-Agent': 'node', 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'a.pdf', Cookie: s.jar.cookie };
      for (let i = 0; i < 2; i += 1) {
        const req = http.request({ host: target.hostname, port: target.port, method: 'POST', path: '/api/requests/none/files', headers: { ...headers, 'Content-Length': 5000 } });
        req.on('error', () => {});
        req.write('%PDF-');
        held.push(req);
      }
      await sleep(400);
      const third = await fetch(`${s.base}/api/requests/none/files`, { method: 'POST', headers, body: '%PDF-1.4' });
      assert.equal(third.status, 429);
      const wait = Number(third.headers.get('retry-after'));
      assert.ok(wait >= 1 && wait <= 60, `Retry-After ${wait}`);
    });
  } finally {
    for (const r of held) r.destroy();
    await s.stop();
  }
}

async function harden1FixChecks({ check, root }) {
  await applyCodeChecks({ check });
  await resetLinkChecks({ check });
  await signUpLimitChecks({ check });
  await uploadWaitChecks({ check, root });
}

module.exports = { harden1FixChecks };
