// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFailureLock, createRateLimiter } = require('../../server/lib/rate-limit');
const A = require('../../server/lib/attempts');

const hex = () => crypto.randomBytes(4).toString('hex');
const MINUTE = 60 * 1000;
const LOCK = { maxFailures: 3, firstWaitMinutes: 10, maxWaitMinutes: 60 };
const outcome = (p) => p.then(() => 'ok', (e) => (e.status === 429 ? 429 : e.code || e.message));
const count = (list, v) => list.filter((x) => x === v).length;

async function openPair(root) {
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const open = () => createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  return [await open(), await open()];
}

function signInSite(db, { privateDir, limits = {}, mails = [], audits = [] }) {
  const routes = {};
  const settings = { privateDir, get: () => ({}), audit: (e) => audits.push(e), secret: () => 'one key for both processes' };
  require('../../server/api/auth').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
    db, settings, config: { app: { server: {}, security: {} } }, auth: { async startSession() {} }, access: { homePath: () => '/' },
    secondStep: { begin() {} }, mail: { signInLocked: (user) => mails.push(user.id) },
    network: { limits: { loginPerAccount: () => 10, loginPerAddress: () => 100, loginAccountLock: () => LOCK, ...limits } },
  });
  return (address, identifier, password) => outcome(routes['POST /api/auth/login']({ req: { headers: {}, socket: { remoteAddress: address } }, res: {}, body: { identifier, password } }));
}

async function sameAsMemory(dbs) {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  try {
    const memory = createFailureLock({ settings: () => LOCK, windowMinutes: 15 });
    const here = A.createGuessLock({}, memory, { settings: () => LOCK, windowMinutes: 15 });
    const there = dbs.map((db) => A.createGuessLock(db, null, { settings: () => LOCK, windowMinutes: 15 }));
    const limits = { max: 3, windowMinutes: 15 };
    const counted = createRateLimiter(limits);
    const shared = dbs.map((db) => A.createGuessLimiter(db, `same-${hex()}`.slice(0, 5), limits));
    const keys = [`id:${hex()}`, `id:${hex()}`];
    const open = new Map(keys.map((k) => [k, 0]));
    const log = [];
    for (let i = 0; i < 320; i += 1) {
      const key = keys[crypto.randomInt(keys.length)];
      const at = crypto.randomInt(2);
      const does = ['begin', 'begin', 'fail', 'fail', 'fail', 'succeed', 'release', 'later'][crypto.randomInt(8)];
      if (does === 'later') {
        for (const k of keys) {
          for (; open.get(k) > 0; open.set(k, open.get(k) - 1)) await Promise.all([here.release(k), there[at].release(k)]);
        }
        now += [MINUTE, 11 * MINUTE, 16 * MINUTE, 70 * MINUTE, 25 * 60 * MINUTE][crypto.randomInt(5)] + 1;
        log.push(`later ${now}`);
      } else if (does === 'begin' || open.get(key) > 0) {
        const got = await there[at][does](key);
        const want = await here[does](key);
        log.push(`${does} ${key} ${JSON.stringify(want)}`);
        const seen = does === 'fail' ? [got.wait, got.wait ? got.trips : 0] : got;
        const right = does === 'fail' ? [want.wait, want.wait ? want.trips : 0] : want;
        if (does === 'begin' || does === 'fail') assert.deepEqual(seen, right, `${does}: database ${JSON.stringify(got)}, memory ${JSON.stringify(want)}, after\n${log.slice(-12).join('\n')}`);
        open.set(key, open.get(key) + (does === 'begin' ? (want === 0 ? 1 : 0) : -1));
      }
      const take = crypto.randomInt(4);
      if (take === 0) await Promise.all([shared[at].undo(key), counted.undo(key)]);
      else assert.equal(await shared[at].take(key), counted.take(key), `take after\n${log.slice(-6).join('\n')}`);
    }
  } finally {
    Date.now = real;
  }
}

async function multiProcessAttemptChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-attempts-'));
  const dbs = await openPair(root);
  const [a, b] = dbs;
  const { hashPassword } = require('../../server/lib/password');
  const PASSWORD = 'the right password 2569';
  const passwordHash = await hashPassword(PASSWORD);
  const person = (patch = {}) => {
    const tag = `at-${hex()}`;
    return a.createUser({ studentId: tag, email: `${tag}@example.org`, name: tag, faculty: '', role: 'student', passwordHash, ...patch });
  };
  const stops = [];
  try {
    await check('several processes: sign-in waits and known addresses in login-locks.json move into the database once, and the file is gone', async () => {
      const user = await person();
      const other = await person();
      const now = Date.now();
      fs.writeFileSync(path.join(tmp, 'login-locks.json'), JSON.stringify({
        locks: [[`id:${user.id}`, 0, now, 2, now + 30 * MINUTE, now], ['name:typed as it was', 0, now, 1, now + 30 * MINUTE, now], ['bad'], 7],
        known: [[user.id, [['198.51.100.7', now - 1000], ['198.51.100.8', now - 91 * 24 * 60 * MINUTE]]]],
      }));
      stops.push(await A.shareAttempts(a, { privateDir: tmp }), await A.shareAttempts(b, { privateDir: tmp }));
      assert.deepEqual(fs.readdirSync(tmp), []);
      const [one, two] = dbs.map((db) => signInSite(db, { privateDir: tmp }));
      assert.equal(await one('192.0.2.1', user.studentId, PASSWORD), 'invalid_credentials', 'the wait goes on: the right password does not get in, and the answer does not tell why');
      assert.equal(await two('198.51.100.7', user.studentId, PASSWORD), 'ok', 'a known address still gets in');
      assert.equal(await two('198.51.100.8', user.studentId, PASSWORD), 'invalid_credentials', 'one from more than 90 days ago does not');
      assert.equal(await one('192.0.2.1', user.studentId, PASSWORD), 429, 'after as many tries as any name has, the wait is shown');
      assert.equal(await one('192.0.2.1', other.studentId, PASSWORD), 'ok');
      assert.deepEqual(fs.readdirSync(tmp), [], 'nothing is written to the private folder');
    });

    await check('several processes: counts and waits in the database answer the same as the ones in memory, over random tries and times', () => sameAsMemory(dbs));

    await check('several processes: a limit holds in all of them together when the tries come at the same moment', async () => {
      const limiters = dbs.map((db) => A.createGuessLimiter(db, 'together', { max: 10, windowMinutes: 15 }));
      const key = hex();
      const got = await Promise.all(Array.from({ length: 80 }, (_, i) => limiters[i % 2].take(key)));
      assert.equal(count(got, 0), 10);
      assert.ok(got.every((w) => w >= 0 && w <= 900));
      const spreads = dbs.map((db) => A.createGuessSpread(db, 'together-names', { max: () => 10, windowMinutes: 60 }));
      const placed = await Promise.all(Array.from({ length: 60 }, (_, i) => spreads[i % 2].take(key, `n${i}`)));
      const kept = placed.map((p, i) => (p === 'new' ? i : -1)).filter((i) => i >= 0);
      assert.equal(kept.length, 10, 'as many different names as allowed, no more and no fewer');
      assert.equal(await spreads[1].take(key, 'one too many'), '');
      assert.equal(await spreads[1].take(key, `n${kept[0]}`), 'before');
      await Promise.all(spreads.map((s) => s.remove(key, `n${kept[0]}`)));
      assert.deepEqual([await spreads[0].take(key, 'in its place'), await spreads[1].take(key, 'one too many')], ['new', '']);
      const twice = await Promise.all(Array.from({ length: 10 }, (_, i) => spreads[i % 2].take(`${key}-again`, 'one name')));
      assert.deepEqual([count(twice, 'new'), count(twice, 'before')], [1, 9]);
      const rest = await Promise.all(Array.from({ length: 9 }, (_, i) => spreads[i % 2].take(`${key}-again`, `other ${i}`)));
      assert.equal(count(rest, 'new'), 9, 'the same name counted once');
    });

    await check('several processes: wrong passwords sent to both at once are checked no more often than one process would, the wait holds in both, and the owner hears once', async () => {
      const user = await person();
      const mails = [];
      const audits = [];
      const [one, two] = dbs.map((db) => signInSite(db, { privateDir: tmp, mails, audits }));
      assert.equal(await one('203.0.113.9', user.studentId, PASSWORD), 'ok', 'from home');
      const got = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? one : two)(`192.0.2.${i + 1}`, user.studentId, `guess ${i}`)));
      const checked = audits.filter((e) => e.action === 'login_failed').length;
      assert.equal(checked, 3, `${checked} passwords were checked: ${got}`);
      assert.deepEqual(mails, [user.id]);
      for (const site of [one, two]) assert.equal(await site('192.0.2.200', user.studentId, PASSWORD), 429);
      assert.equal(await two('203.0.113.9', user.studentId, PASSWORD), 'ok', 'home is known to the other process too');
      const pair = await person();
      const wide = dbs.map((db) => signInSite(db, { privateDir: tmp, limits: { loginAccountLock: () => ({ ...LOCK, maxFailures: 1000 }) } }));
      const same = await Promise.all(Array.from({ length: 50 }, (_, i) => wide[i % 2]('192.0.2.77', pair.studentId, `guess ${i}`)));
      assert.equal(count(same, 'invalid_credentials'), 10, `${same}`);
      const free = await person();
      assert.equal(await wide[0]('192.0.2.77', free.studentId, PASSWORD), 'ok', 'another account from there still signs in');
    });

    await check('several processes: wrong passwords for a sensitive change are counted together', async () => {
      const { createProof } = require('../../server/lib/proof');
      const user = await person();
      const proofs = dbs.map((db) => createProof({ db, auth: {}, audit() {} }));
      const got = await Promise.all(Array.from({ length: 30 }, (_, i) => outcome(proofs[i % 2].prove({}, user, { password: `wrong ${i}` }))));
      assert.equal(count(got, 'wrong_password'), 5, `${got}`);
      assert.equal(count(got, 429), 25);
    });

    await check('several processes: a temporary password made in one ends after 7 days in the other, also one noted in known-secrets.json before', async () => {
      const { keepLinksInDb } = require('../../server/lib/reset-links');
      const { noteSecret, temporaryPasswordExpired, dropKnownSecrets } = require('../../server/lib/known-secrets');
      const settings = ['one', 'two'].map((name) => ({ privateDir: path.join(tmp, name), audit() {} }));
      for (const s of settings) fs.mkdirSync(s.privateDir);
      const old = { ...(await person()), mustChangePassword: true };
      const print = crypto.createHash('sha256').update(passwordHash).digest('base64url').slice(0, 22);
      fs.writeFileSync(path.join(settings[0].privateDir, 'known-secrets.json'), JSON.stringify({ [old.id]: { by: 'boss', at: Date.now() - 8 * 24 * 60 * MINUTE, hash: print } }));
      stops.push(await keepLinksInDb(settings[0], a), await keepLinksInDb(settings[1], b));
      assert.deepEqual(fs.readdirSync(settings[0].privateDir), []);
      assert.equal(await temporaryPasswordExpired(settings[1], old), true);
      const fresh = { ...(await person()), mustChangePassword: true };
      await a.updateUser(fresh.id, { mustChangePassword: true });
      await noteSecret(settings[0], fresh.id, { id: 'boss' }, passwordHash);
      assert.equal(await temporaryPasswordExpired(settings[1], fresh), false);
      assert.equal(await temporaryPasswordExpired(settings[1], fresh, Date.now() + 8 * 24 * 60 * MINUTE), true);
      assert.equal(await dropKnownSecrets({ db: b, settings: settings[1] }, fresh.id, { id: 'boss' }), false, 'the person who made it keeps it working');
      assert.equal(await dropKnownSecrets({ db: b, settings: settings[1] }, fresh.id, { id: 'another' }), true);
      assert.equal((await a.findUserById(fresh.id)).passwordHash, '');
    });

    await check('several processes: old counts are removed, a try that never ended stops counting, and running waits stay', async () => {
      const key = crypto.randomBytes(32).toString('base64url');
      const t = Date.now();
      assert.equal(await a.beginGuess(key, { max: 1, now: t }), 0);
      assert.equal(await b.beginGuess(key, { max: 1, now: t + 1000 }), 1, 'one at a time');
      assert.equal(await b.beginGuess(key, { max: 1, now: t + 3 * MINUTE }), 0, 'the first process never answered');
      const { wait, trips } = await b.failGuess(key, { max: 1, windowMs: 15 * MINUTE, firstWaitMs: 60 * MINUTE, maxWaitMs: 60 * MINUTE, now: t + 3 * MINUTE });
      assert.deepEqual([wait, trips], [3600, 1]);
      await a.sweepAttempts({ now: t + 30 * MINUTE });
      assert.ok((await a.beginGuess(key, { max: 1, now: t + 30 * MINUTE })) > 60);
      assert.ok((await a.sweepAttempts({ now: t + 3 * 24 * 60 * MINUTE })) >= 1);
      assert.equal(await a.beginGuess(key, { max: 1, now: t + 3 * 24 * 60 * MINUTE }), 0);
    });
  } finally {
    for (const stop of stops) stop();
    for (const db of dbs) await db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { multiProcessAttemptChecks };
