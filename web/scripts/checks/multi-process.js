// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const totp = require('../../server/lib/totp');

const hex = () => crypto.randomBytes(4).toString('hex');
const keyOf = () => crypto.randomBytes(32).toString('base64url');
const codeOf = (promise) => promise.then(() => 'ok', (e) => e.code || e.message);

async function openPair(root, kind, tmp) {
  const { createDb } = require('../../server/db');
  if (kind === 'json') {
    const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json') }, file: path.join(tmp, 'db.json') }, { root });
    return { a: db, b: db, close: async () => { if (typeof db.close === 'function') await db.close(); } };
  }
  const { loadConfig } = require('../../server/lib/config');
  const open = () => createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
  const a = await open();
  const b = await open();
  return { a, b, close: async () => { await a.close(); await b.close(); } };
}

const together = (db) => new Proxy({}, { get: (_, name) => (typeof db[name] === 'function' ? (...args) => db[name](...args) : db[name]) });

function meetingAt(name, dbs) {
  let waiting = [];
  return dbs.map((db) => {
    const own = together(db);
    let used = false;
    return new Proxy({}, {
      get(_, key) {
        if (key !== name) return own[key];
        return async (...args) => {
          const out = await db[name](...args);
          if (used) return out === null || out === undefined ? out : JSON.parse(JSON.stringify(out));
          used = true;
          const copy = out === null || out === undefined ? out : JSON.parse(JSON.stringify(out));
          await new Promise((resolve) => {
            waiting.push(resolve);
            if (waiting.length === dbs.length) {
              for (const go of waiting) go();
              waiting = [];
            }
          });
          return copy;
        };
      },
    });
  });
}

function resetSite(db, settings, mails) {
  const { register } = require('../../server/api/reset');
  const routes = {};
  register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
    db, auth: { endAllSessions() {} }, settings, config: { app: { server: {} } },
    mail: { passwordResetReady: () => true, passwordReset(u, token) { mails.push(token); } }, rateLimits: { take() {} },
  });
  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
  return {
    ask: (identifier) => routes['POST /api/auth/forgot']({ req, body: { identifier } }),
    use: (token, password) => codeOf(routes['POST /api/auth/reset']({ req, body: { token, password } })),
  };
}

async function multiProcessChecks({ check, root }) {
  const kinds = ['json', ...(process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL ? ['postgres'] : [])];
  for (const kind of kinds) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-multi-'));
    const { a, b, close } = await openPair(root, kind, tmp);
    const person = async (patch = {}) => {
      const tag = `mp-${hex()}`;
      const user = await a.createUser({ studentId: tag, email: `${tag}@example.org`, name: tag, faculty: '', role: 'student', passwordHash: patch.passwordHash || 'x' });
      if (patch.twoFactor) await a.updateUser(user.id, { twoFactor: patch.twoFactor });
      return a.findUserById(user.id);
    };
    try {
      await check(`several processes (${kind}): an account change that names the value it read is saved only while that value is still there`, async () => {
        const first = { enabled: true, secret: 's', lastStep: 5, backup: ['h1', 'h2'] };
        const user = await person({ twoFactor: first });
        const both = await Promise.all([a, b].map((db, i) => db.updateUser(user.id, { twoFactor: { ...first, lastStep: 6 + i } }, { expect: { twoFactor: first } })));
        assert.equal(both.filter((r) => r !== null).length, 1);
        const now = (await b.findUserById(user.id)).twoFactor;
        assert.ok([6, 7].includes(now.lastStep));
        assert.equal(await b.updateUser(user.id, { twoFactor: null }, { expect: { twoFactor: null } }), null);
        assert.ok(await b.updateUser(user.id, { twoFactor: null }, { expect: { twoFactor: now } }));
        assert.ok(await a.updateUser(user.id, { twoFactor: first }, { expect: { twoFactor: null } }), 'nothing stored is a value too');
        assert.equal(await a.updateUser(user.id, { passwordHash: 'y' }, { expect: { passwordHash: 'other' } }), null);
        assert.ok(await a.updateUser(user.id, { passwordHash: 'y' }, { expect: { passwordHash: 'x' } }));
        await assert.rejects(a.updateUser(user.id, { name: 'n' }, { expect: { email: 'e' } }), TypeError);
      });

      await check(`several processes (${kind}): one two-step code, or one backup code, checked by two processes at the same moment works once`, async () => {
        const { createCodeCheck } = require('../../server/lib/second-step');
        const secret = totp.newSecret();
        const { codes, hashes } = totp.backupCodes();
        for (const code of [totp.codeAt(secret), codes[0]]) {
          const user = await person({ twoFactor: { enabled: true, secret: `plain:${secret}`, lastStep: totp.stepAt() - 2, backup: hashes } });
          const checkers = meetingAt('findUserById', [a, b]).map((db) => createCodeCheck(db, { openSecret: (s) => s.slice(6) }));
          const got = await Promise.all(checkers.map((c) => c.use(user, code)));
          assert.equal(got.filter((r) => r.used).length, 1, JSON.stringify(got));
        }
      });

      await check(`several processes (${kind}): wrong two-step codes sent to two processes at the same moment are all counted`, async () => {
        const { createCodeCheck } = require('../../server/lib/second-step');
        const user = await person({ twoFactor: { enabled: true, secret: `plain:${totp.newSecret()}`, lastStep: 0, backup: [] } });
        const checkers = meetingAt('findUserById', [a, b]).map((db) => createCodeCheck(db, { openSecret: (s) => s.slice(6) }));
        await Promise.all(checkers.map((c) => c.use(user, 'wrong-backup-code')));
        assert.equal((await a.findUserById(user.id)).twoFactor.guard.count, 2);
      });

      await check(`several processes (${kind}): a one-time step is taken by one caller, can be given back, and does not come back once ended`, async () => {
        const t = Date.now();
        const who = `u-${hex()}`;
        const step = (extra = {}) => ({ key: keyOf(), kind: 'link', userId: who, data: { kind: 'invite', by: 'boss' }, expiresAt: t + 60e3, ...extra });
        const one = step();
        assert.equal(await a.saveSignInStep(one), true);
        assert.equal(await b.saveSignInStep({ ...one, userId: 'someone-else' }), false);
        const got = await Promise.all([a, b, a, b].map((db) => db.takeSignInStep('link', one.key)));
        assert.equal(got.filter(Boolean).length, 1);
        assert.deepEqual(got.find(Boolean), one);
        assert.equal(await b.returnSignInStep('link', one.key), true);
        assert.ok(await b.takeSignInStep('link', one.key));
        assert.equal(await a.endSignInSteps('link', who), 1);
        assert.equal(await b.returnSignInStep('link', one.key), false);
        assert.equal(await b.finishSignInStep('link', one.key), false);
        const [mine, own, plain] = [step(), step(), step({ data: {} })];
        for (const s of [mine, own, plain]) await a.saveSignInStep(s);
        assert.equal(await b.takeSignInStep('other', mine.key), null, 'another kind');
        assert.equal(await b.takeSignInStep('link', mine.key, { now: t + 60e3 }), null, 'ended');
        assert.equal(await a.endSignInSteps('link', who, { exceptData: { kind: 'invite', by: 'nobody' }, exceptKey: own.key }), 2);
        assert.deepEqual((await b.listSignInSteps('link', who)).map((s) => s.key), [own.key]);
        assert.equal(await a.endSignInSteps('link', who, { exceptData: { kind: 'invite', by: 'boss' } }), 0);
        assert.equal(await a.finishSignInStep('link', own.key), false, 'not taken');
        assert.equal(await a.endSignInSteps('link', who), 1);
      });

      await check(`several processes (${kind}): a password link works once across two processes, survives a weak password, and stops when another process ends it`, async () => {
        const { hashPassword, verifyPassword } = require('../../server/lib/password');
        const { keepLinksInDb, forgetResetLinks, resetLinks, hashOf } = require('../../server/lib/reset-links');
        const settingsOf = (name) => ({ privateDir: path.join(tmp, name), audit() {} });
        const [one, two] = ['one', 'two'].map(settingsOf);
        for (const s of [one, two]) fs.mkdirSync(s.privateDir, { recursive: true });
        const OLD = 'the old password 2569';
        const user = await person({ passwordHash: await hashPassword(OLD) });
        const early = 'a link from the file, sent before the update';
        resetLinks(one).set(hashOf(early), { userId: user.id, expires: Date.now() + 60e3 });
        resetLinks(one).flush();
        const stops = [await keepLinksInDb(one, a), await keepLinksInDb(two, b)];
        try {
          assert.equal(fs.existsSync(path.join(one.privateDir, 'password-resets.json')), false, 'moved out of the private folder');
          const mails = [];
          const sites = [resetSite(a, one, mails), resetSite(b, two, mails)];
          assert.equal(await sites[1].use(early, 'a password from the old link 2569'), 'ok');
          assert.ok(await verifyPassword('a password from the old link 2569', (await a.findUserById(user.id)).passwordHash));
          await sites[0].ask(user.studentId);
          assert.equal(await sites[1].use(mails[0], 'short'), 'weak_password');
          const both = await Promise.all(sites.map((s, i) => s.use(mails[0], `a brand new password ${i} 2569`)));
          assert.deepEqual([...both].sort(), ['ok', 'reset_link_expired']);
          assert.ok(await verifyPassword(`a brand new password ${both.indexOf('ok')} 2569`, (await b.findUserById(user.id)).passwordHash));
          await sites[0].ask(user.studentId);
          await forgetResetLinks(two, user.id);
          assert.equal(await sites[0].use(mails[1], 'yet another password 2569'), 'reset_link_expired');
          assert.equal((await a.listSignInSteps('link', user.id)).length, 0);
        } finally {
          for (const stop of stops) stop();
        }
      });
    } finally {
      await close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

module.exports = { multiProcessChecks };
