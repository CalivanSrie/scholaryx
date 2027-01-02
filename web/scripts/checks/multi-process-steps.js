// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { softDevice } = require('../lib/soft-device');
const { startMockOidc } = require('../lib/mock-oidc');

const hex = () => crypto.randomBytes(4).toString('hex');
const keyOf = () => crypto.randomBytes(32).toString('base64url');
const outcome = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const count = (list, v) => list.filter((x) => x === v).length;
const MINUTE = 60 * 1000;
const ADDRESS = '192.0.2.10';

function browser() {
  const jar = new Map();
  return {
    res() {
      const headers = {};
      return {
        headers,
        getHeader: (name) => headers[name.toLowerCase()],
        setHeader(name, value) {
          headers[name.toLowerCase()] = value;
          if (name.toLowerCase() !== 'set-cookie') return;
          for (const line of [].concat(value)) {
            const [pair] = line.split(';');
            const at = pair.indexOf('=');
            jar.set(pair.slice(0, at), pair.slice(at + 1));
          }
        },
        writeHead(status, given = {}) {
          this.statusCode = status;
          for (const [name, value] of Object.entries(given)) this.setHeader(name, value);
          return this;
        },
        end() {},
      };
    },
    req: (headers = {}) => ({
      headers: { host: 'localhost', cookie: [...jar].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; '), ...headers },
      socket: { remoteAddress: ADDRESS },
    }),
  };
}

const locationOf = (url) => new Promise((resolve, reject) => {
  http.get(url, (res) => {
    res.resume();
    resolve(new URL(res.headers.location));
  }).on('error', reject);
});

async function multiProcessStepChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const { createSecondStep } = require('../../server/lib/second-step');
  const { createPendingStarts } = require('../../server/lib/pending-starts');
  const { createProof, registerProofPurpose, TOKEN_HEADER } = require('../../server/lib/proof');
  const { createNetwork } = require('../../server/lib/network');
  const { hashPassword } = require('../../server/lib/password');
  const { knowsAddress, rememberAddress } = require('../../server/lib/attempts');
  const { shareSteps } = require('../../server/lib/signin-steps');
  const open = () => createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  const dbs = [await open(), await open()];
  const [a, b] = dbs;
  const stops = dbs.map((db) => shareSteps(db));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-steps-'));
  const PASSWORD = 'the right password 2569';
  const passwordHash = await hashPassword(PASSWORD);
  const person = (patch = {}) => {
    const tag = `st-${hex()}`;
    return a.createUser({ studentId: tag, email: `${tag}@example.org`, name: tag, faculty: '', role: 'student', passwordHash, ...patch });
  };

  function site(db, { auth = {}, secondStep = {}, secrets = {}, sessions = [] } = {}) {
    const routes = {};
    const settings = { privateDir: tmp, get: () => ({ auth }), audit() {}, secret: (name) => secrets[name] || '' };
    const ctx = {
      db, settings, secondStep, config: { app: { server: {}, security: {} }, branding: {} }, network: createNetwork({ settings }), secureCookies: () => false,
      auth: { async startSession(res, user) { sessions.push(user.id); }, async listSessions() { return [{ id: 'here', current: true, createdAt: Date.now() }]; } },
      access: { homePath: () => '/home', holdsRole: () => true, heldPermissions: () => [], holdsPrivileged: () => false },
    };
    const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
    for (const name of ['passkey', 'sso', 'twofactor']) require(`../../server/api/${name}`).register(route, ctx);
    return routes;
  }

  try {
    await check('several processes: a step started in one is used once by any of them, only by its owner, and only until it ends', async () => {
      const t = Date.now();
      const step = (extra = {}) => ({ key: keyOf(), kind: 'proof', userId: `u-${hex()}`, data: { a: 1 }, expiresAt: t + MINUTE, ...extra });
      const one = step();
      assert.equal(await a.startSignInStep(one), 0);
      assert.equal(await b.useSignInStep('proof', one.key, { userId: 'someone-else' }), null);
      assert.equal(await b.useSignInStep('sso', one.key), null, 'another kind');
      assert.equal(await b.useSignInStep('proof', one.key, { now: t + MINUTE }), null, 'ended');
      const got = await Promise.all(Array.from({ length: 12 }, (_, i) => dbs[i % 2].useSignInStep('proof', one.key)));
      assert.deepEqual(got.filter(Boolean), [one]);
      const old = step({ expiresAt: t + 1000 });
      const kept = step();
      for (const s of [old, kept]) await a.startSignInStep(s);
      assert.ok((await b.sweepSignInSteps({ now: t + 2000 })) >= 1);
      assert.equal(await a.useSignInStep('proof', old.key, { now: t }), null);
      assert.ok(await a.useSignInStep('proof', kept.key));
    });

    await check('several processes: starts from one place are limited in all of them together, the oldest gives way when asked, and a full list says how long to wait', async () => {
      const kind = `t${hex()}`;
      const [one, two] = dbs.map((db) => createPendingStarts({ ttlMs: MINUTE, maxTotal: 5, db, kind }));
      const at = (slot, max, extra = {}) => ({ slot, max, ...extra });
      assert.equal(await one.add('1', { n: 1 }, at('x', 2)), 0);
      assert.equal(await two.add('2', { n: 2 }, at('x', 2)), 0);
      const wait = await one.add('3', {}, at('x', 2));
      assert.ok(wait > 50 && wait <= 60, `${wait}`);
      assert.equal(await two.add('4', { n: 4 }, at('x', 2, { replaceOldest: true })), 0);
      assert.deepEqual([await two.take('1'), await one.take('2'), await one.take('4'), await two.take('4')], [null, { n: 2 }, { n: 4 }, null]);
      for (let i = 0; i < 5; i += 1) assert.equal(await dbs.map((_, j) => [one, two][j])[i % 2].add(`y${i}`, {}, at(`y${i}`, 2)), 0);
      assert.ok((await one.add('z', {}, at('z', 2))) > 0, 'no more than 5 in all');
    });

    await check('several processes: the second step goes on in another process, five wrong codes in all end it, and it is finished once', async () => {
      const remembered = [];
      const [one, two] = dbs.map((db) => createSecondStep({ secure: false, db, remember: async (id, req) => { remembered.push([id, req.socket.remoteAddress]); } }));
      const user = await person();
      const start = async (step, options) => {
        const w = browser();
        await step.begin(w.res(), user, options);
        return w;
      };
      const first = await start(one, { done() {} });
      assert.equal(await two.peek(first.req()), user.id);
      const at = first.req();
      const done = await Promise.all([one, two, one, two].map((s) => s.finish(at, browser().res())));
      assert.deepEqual([count(done, true), count(done, false)], [1, 3]);
      assert.deepEqual(remembered, [[user.id, ADDRESS]]);
      assert.equal(await one.peek(at), null);

      const guessed = (await start(two)).req();
      const looks = await Promise.all(Array.from({ length: 30 }, (_, i) => [one, two][i % 2].peek(guessed)));
      assert.equal(count(looks, user.id), 5, 'no more than five are checked at the same time');
      assert.equal(await one.fail(guessed, { counts: false }), false);
      assert.equal(await two.peek(guessed), user.id, 'a try that was not checked is given back');
      const over = [];
      for (let i = 0; i < 5; i += 1) over.push(await [one, two][i % 2].fail(guessed));
      assert.deepEqual(over, [false, false, false, false, true]);
      assert.equal(await two.finish(guessed, browser().res()), false);

      const waits = [await start(one), await start(two)];
      const other = await person();
      const kept = browser();
      await one.begin(kept.res(), other);
      await two.dropUser(user.id);
      for (const w of waits) assert.equal(await one.peek(w.req()), null, 'signed out everywhere');
      assert.equal(await two.peek(kept.req()), other.id);

      const demo = await start(one, { demo: true });
      assert.equal(await two.peek(demo.req()), null, 'a demo pass is not a wait for a code');
      assert.equal(await two.takeDemo(kept.req(), browser().res()), null, 'nor the other way round');
      assert.equal(await two.takeDemo(demo.req(), browser().res()), user.id);
      assert.equal(await one.takeDemo(demo.req(), browser().res()), null);
      assert.equal(remembered.length, 1);
    });

    await check('several processes: a passkey is added and used with a challenge from another process, and one answer sent to both signs in once', async () => {
      const auth = { passkey: { enabled: true } };
      const sessions = [];
      const [one, two] = dbs.map((db) => site(db, { auth, sessions }));
      const user = await person();
      const device = softDevice('localhost', 'http://localhost');
      const w = browser();
      const asked = await one['POST /api/passkeys/register/options']({ req: w.req(), user, body: { password: PASSWORD } });
      const answer = device.register(asked.publicKey.challenge);
      const stranger = await person();
      const other = await one['POST /api/passkeys/register/options']({ req: w.req(), user: stranger, body: { password: PASSWORD } });
      assert.equal(await outcome(two['POST /api/passkeys/register/verify']({ req: w.req(), res: w.res(), user, body: softDevice('localhost', 'http://localhost').register(other.publicKey.challenge) })), 'passkey_expired');
      assert.equal(await outcome(two['POST /api/passkeys/register/verify']({ req: w.req(), res: w.res(), user, body: answer })), 'ok');
      const verify = (routes, body) => outcome(routes['POST /api/auth/passkey/verify']({ req: w.req(), res: w.res(), body }));
      const challenge = async (routes) => (await routes['POST /api/auth/passkey/options']({ req: w.req() })).publicKey.challenge;
      assert.equal(await verify(two, device.signIn(await challenge(one))), 'ok');
      const same = device.signIn(await challenge(two));
      const got = await Promise.all([one, two].map((routes) => verify(routes, same)));
      assert.deepEqual([...got].sort(), ['ok', 'passkey_expired']);
      assert.deepEqual(sessions, [user.id, user.id]);
      const forAdding = await one['POST /api/passkeys/register/options']({ req: w.req(), user, body: { password: PASSWORD } });
      assert.equal(await verify(two, device.signIn(forAdding.publicKey.challenge)), 'passkey_expired', 'a challenge for adding one does not sign in');
    });

    await check('several processes: signing in with the university account starts in one and ends in another, once, only in the browser that started it, and then asks for the code', async () => {
      const idp = await startMockOidc();
      try {
        const auth = { sso: { enabled: true, provider: 'custom', issuer: idp.issuer, clientId: idp.clientId, matchBy: 'email' } };
        const sessions = [];
        const steps = dbs.map((db) => createSecondStep({ secure: false, db }));
        const [one, two] = dbs.map((db, i) => site(db, { auth, sessions, secondStep: steps[i], secrets: { SCX_SSO_CLIENT_SECRET: idp.clientSecret } }));
        const user = await person();
        idp.state.user = { email: user.email, name: user.name, sub: `sub-${user.id}` };
        const start = async (routes, w) => {
          const res = w.res();
          await routes['GET /api/auth/sso']({ req: w.req(), res });
          return locationOf(res.headers.location);
        };
        const end = async (routes, w, back) => {
          const res = w.res();
          await routes['GET /api/auth/sso/callback']({ req: w.req(), res, query: back.searchParams, user: null });
          return res.headers.location;
        };
        const w = browser();
        const back = await start(one, w);
        const { rows: saved } = await rowsOf("SELECT key, user_id FROM scx_signin_steps WHERE kind = 'sso'");
        assert.ok(saved.length >= 1 && saved.every((r) => r.key !== back.searchParams.get('state') && !r.user_id.includes(ADDRESS)), 'neither the state nor the address is saved as it is');
        assert.equal(await end(two, w, back), '/home');
        assert.deepEqual(sessions, [user.id]);
        assert.match(await end(one, w, back), /sso=expired/, 'used');
        assert.match(await end(two, browser(), await start(one, browser())), /sso=expired/, 'another browser');
        await a.updateUser(user.id, { twoFactor: { enabled: true, secret: 'x', lastStep: 0, backup: [] } });
        const again = browser();
        assert.match(await end(two, again, await start(one, again)), /step=2fa/);
        assert.equal(await steps[0].peek(again.req()), user.id);
        assert.equal(sessions.length, 1);
      } finally {
        idp.close();
      }
    });

    await check('several processes: a proof made in one is used once in another, not for another purpose, person or session, nor after the password changed', async () => {
      registerProofPurpose('steps_check');
      registerProofPurpose('steps_other');
      let session = 'here';
      const auth = { async listSessions() { return [{ id: session, current: true, createdAt: Date.now() }]; } };
      const [one, two] = dbs.map((db) => createProof({ db, auth, audit() {} }));
      const user = await person();
      const stranger = await person();
      const issue = async (proof = one) => (await proof.issueToken({ headers: {} }, user, { purpose: 'steps_check', password: PASSWORD })).token;
      const use = (proof, token, { who = user, purpose = 'steps_check' } = {}) => outcome(proof.proveWithToken({ headers: { [TOKEN_HEADER]: token } }, who, purpose));
      const token = await issue();
      const { rows: saved } = await rowsOf("SELECT key, data::text AS data FROM scx_signin_steps WHERE kind = 'proof' AND user_id = $1", [user.id]);
      assert.equal(saved.length, 1);
      assert.ok(!saved[0].data.includes(passwordHash) && saved[0].key !== token, 'neither the token nor the password hash is saved');
      assert.equal(await use(two, token, { who: stranger }), 'proof_needed');
      const got = await Promise.all(Array.from({ length: 8 }, (_, i) => use([one, two][i % 2], token)));
      assert.deepEqual([count(got, 'ok'), count(got, 'proof_needed')], [1, 7]);
      assert.equal(await use(two, await issue(), { purpose: 'steps_other' }), 'proof_needed');
      const moved = await issue();
      session = 'elsewhere';
      assert.equal(await use(two, moved), 'proof_needed');
      session = 'here';
      const many = [];
      for (let i = 0; i < 6; i += 1) many.push(await issue([one, two][i % 2]));
      assert.deepEqual([await use(two, many[0]), await use(one, many[1])], ['proof_needed', 'ok'], 'five at a time');
      await b.updateUser(user.id, { passwordHash: await hashPassword('a newer password 2569') });
      assert.equal(await use(two, many[5]), 'sign_in_again');
    });

    await check('several processes: the address is known after the second step also when another process finished it', async () => {
      const { shareAttempts } = require('../../server/lib/attempts');
      const stop = [await shareAttempts(a), await shareAttempts(b)];
      try {
        const [one, two] = dbs.map((db) => createSecondStep({ secure: false, db, remember: (id, req) => rememberAddress(db, id, req.socket.remoteAddress) }));
        const user = await person();
        const w = browser();
        await one.begin(w.res(), user, { done() {} });
        assert.equal(await knowsAddress(a, user.id, ADDRESS), false);
        assert.equal(await two.finish(w.req(), w.res()), true);
        assert.equal(await knowsAddress(a, user.id, ADDRESS), true);
      } finally {
        for (const s of stop) s();
      }
    });

    await check('several processes: each one is noticed while it runs, and System health warns only when there is more than one', async () => {
      const { noticeProcess, processesSeen } = require('../../server/lib/processes');
      const { createHealth } = require('../../server/lib/health');
      const health = createHealth({ db: a, settings: { get: () => ({}) }, access: {}, privateDir: '', env: {} });
      const probe = health.probes.get('runtime');
      assert.equal(await processesSeen(a), null, 'not counted before it starts');
      const first = await noticeProcess(a);
      try {
        const before = await processesSeen(a);
        const second = await noticeProcess(b);
        assert.equal(await processesSeen(a), before + 1);
        const seen = await health.probes.runOne(probe, health);
        assert.deepEqual([seen.status, seen.value.processes, seen.detail.includes('several_processes')], ['warn', before + 1, true]);
        await second();
        assert.equal(await processesSeen(a), before);
        if (before === 1) {
          const alone = await health.probes.runOne(probe, health);
          assert.deepEqual([alone.value.processes, alone.detail.includes('several_processes')], [undefined, false]);
        }
      } finally {
        await first();
      }
    });
  } finally {
    for (const stop of stops) stop();
    for (const db of dbs) await db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function rowsOf(sql, params = []) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: process.env.SCX_DB_URL });
  await client.connect();
  try {
    return await client.query(sql, params);
  } finally {
    await client.end();
  }
}

module.exports = { multiProcessStepChecks };
