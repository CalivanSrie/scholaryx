// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const MIN = 60 * 1000;
const ADMIN_PASSWORD = 'an admin password 2569';
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);
const copy = (value) => JSON.parse(JSON.stringify(value));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const requestFrom = (address, headers = {}) => ({ method: 'POST', headers, socket: { remoteAddress: address } });

function fakeRes() {
  const headers = {};
  return { statusCode: 200, headers, getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; } };
}

const cookieOf = (res) => [].concat(res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');

function openVault() {
  require('../../server/lib/vault').initVault({ secret: () => 'pub1-signin-key', setSecret() {} });
  return require('../../server/lib/vault');
}

async function countScrypt(fn) {
  const real = crypto.scrypt;
  let calls = 0;
  crypto.scrypt = (...args) => {
    calls += 1;
    return real(...args);
  };
  try {
    const value = await fn();
    return { calls, value };
  } finally {
    crypto.scrypt = real;
  }
}

function peopleDb(list, { slow = 0 } = {}) {
  const users = new Map(list.map((u) => [u.id, u]));
  const io = () => (slow ? pause(slow) : Promise.resolve());
  return {
    users,
    async findUserById(id) {
      await io();
      return users.has(id) ? copy(users.get(id)) : null;
    },
    async findUserByLogin(text) {
      await io();
      const found = [...users.values()].find((u) => u.studentId === text || u.email === text);
      return found ? copy(found) : null;
    },
    async updateUser(id, patch) {
      await io();
      users.set(id, { ...users.get(id), ...copy(patch) });
      return copy(users.get(id));
    },
  };
}

async function twoStepPerson(id, extra = {}) {
  const vault = openVault();
  const totp = require('../../server/lib/totp');
  const secret = totp.newSecret();
  const { codes, hashes } = totp.backupCodes();
  const twoFactor = { enabled: true, secret: vault.sealText('twoFactor', secret), lastStep: 0, backup: hashes };
  return { secret, codes, totp, user: { id, studentId: `s-${id}`, email: `${id}@example.edu`, name: id, role: 'student', active: true, twoFactor, ...extra } };
}

function twoStepRoutes(db, { secondStep = { peek: () => null, fail: () => false, finish() {} }, sessions = [] } = {}) {
  const routes = {};
  require('../../server/api/twofactor').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
    db, config: { app: { server: {} }, branding: {} }, settings: { audit() {} }, access: { twoFactorRequired: () => false },
    auth: { async startSession(res, user) { sessions.push(user.id); }, async endAllSessions() {} }, secondStep,
  });
  return routes;
}

async function campus() {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { hashPassword } = require('../../server/lib/password');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const root = path.resolve(__dirname, '..', '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-pub1-signin-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(dir, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  const place = (kind, parentId, code, name) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: name, th: name }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 1 });
  const top = (await db.listOrgUnits()).find((x) => x.kind === 'university' && !x.parentId) || await place('university', null, 'university', 'University');
  const main = await place('campus', top.id, 'pub1-campus', 'Main campus');
  const faculty = await place('faculty', main.id, 'pub1-faculty', 'Faculty of Checks');
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const person = async (studentId, role, scope) => db.createUser({
    studentId, email: `${studentId}@example.edu`, name: studentId, faculty: 'Faculty of Checks', role, staffFaculties: null, orgUnitId: scope.id,
    roles: [{ roleId: role, scopeUnitId: scope.id }], passwordHash: await hashPassword(ADMIN_PASSWORD),
  });
  const admin = await person('pub1-admin', 'admin', top);
  const spare = await person('pub1-spare', 'admin', top);
  const settings = { privateDir: dir, audit() {}, get: () => ({ auth: { passkey: { enabled: true } } }), getOverrides: () => ({}), saveOverrides() {} };
  const access = createAccess({});
  await access.reload(db);
  return { db, access, settings, admin, spare, top, faculty, person, stop: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function onCampus(fn) {
  const w = await campus();
  try {
    await fn(w);
  } finally {
    w.stop();
  }
}

function waitingPasskeySignIn(w, live) {
  return {
    async listSessions() { return []; },
    async startSession() {},
    async endAllSessions(id) {
      live.delete(id);
      await pause(1);
      if ((await w.db.listPasskeys(id)).length) live.add(id);
    },
  };
}

const passkeyFor = (userId) => ({ id: `key-${userId}`, userId, publicKey: {}, alg: -7, signCount: 0, transports: [], label: 'Phone', backedUp: false, createdAt: new Date().toISOString(), lastUsedAt: null });

async function signInChecks({ check }) {
  await check('sign-in limits: five codes at most are checked for one waiting sign-in, also when many are sent at the same moment', async () => {
    const { createSecondStep } = require('../../server/lib/second-step');
    const { user, codes } = await twoStepPerson('many-codes');
    const db = peopleDb([user], { slow: 2 });
    const secondStep = createSecondStep({ secure: false });
    const sessions = [];
    const routes = twoStepRoutes(db, { secondStep, sessions });
    const started = fakeRes();
    secondStep.begin(started, user);
    const cookie = cookieOf(started);
    const send = (code) => codeOf(routes['POST /api/auth/2fa']({ req: requestFrom('198.51.100.1', { cookie }), res: fakeRes(), body: { code } }));
    const out = await Promise.all(Array.from({ length: 9 }, (_, i) => send(`00000${i}`)));
    assert.equal(db.users.get(user.id).twoFactor.guard.count, 5, `answers ${out}`);
    assert.equal(await send(codes[0]), 'two_factor_expired', 'then it starts again from the password');
    assert.deepEqual(sessions, []);
  });

  await check('sign-in limits: a code refused because codes are paused does not use up a try, so a backup code still gets in', async () => {
    const { createSecondStep } = require('../../server/lib/second-step');
    const { user, codes, secret, totp } = await twoStepPerson('paused-codes');
    user.twoFactor.guard = { count: 20, lastAt: Date.now(), lockedUntil: Date.now() + 15 * MIN };
    const db = peopleDb([user]);
    const secondStep = createSecondStep({ secure: false });
    const sessions = [];
    const routes = twoStepRoutes(db, { secondStep, sessions });
    const started = fakeRes();
    secondStep.begin(started, user);
    const cookie = cookieOf(started);
    const send = (code) => codeOf(routes['POST /api/auth/2fa']({ req: requestFrom('198.51.100.1', { cookie }), res: fakeRes(), body: { code } }));
    for (let i = 0; i < 7; i += 1) assert.equal(await send(totp.codeAt(secret)), 'two_factor_locked');
    assert.equal(await send(codes[0]), 'ok');
    assert.deepEqual(sessions, [user.id]);
  });

  await check('two-step pause: wrong backup codes during a pause make it longer once at most, not up to a day', async () => {
    const { createCodeCheck, codeWait } = require('../../server/lib/second-step');
    const { user, secret, totp } = await twoStepPerson('long-pause');
    const db = peopleDb([user]);
    let now = 2e12;
    const checker = createCodeCheck(db, { now: () => now });
    for (let i = 0; i < 20; i += 1) await checker.use(user, '000000');
    const guard = () => db.users.get(user.id).twoFactor.guard;
    assert.equal(codeWait(guard(), now), 15 * 60);
    for (let i = 0; i < 12; i += 1) assert.equal((await checker.use(user, 'aaaa-bbbb')).used, null);
    assert.ok(codeWait(guard(), now) <= 30 * 60, `the pause is ${codeWait(guard(), now) / 60} minutes`);
    now += 31 * MIN;
    assert.equal((await checker.use(user, totp.codeAt(secret, now))).used, 'code', 'the owner gets in with the app after that');
  });

  await check('two-step: a text too short to be a backup code is refused without the slow hash', async () => {
    const totp = require('../../server/lib/totp');
    const { codes, hashes } = await totp.newBackupCodes();
    const short = await countScrypt(() => totp.matchBackupCode('x', hashes));
    assert.deepEqual(short, { calls: 0, value: null });
    assert.equal(await totp.matchBackupCode(codes[2], hashes), hashes[2]);
  });

  await check('two-step: new backup codes are only worked out after a right code, so refused requests cost no slow hashing', async () => {
    const { user, secret, totp } = await twoStepPerson('new-codes');
    const db = peopleDb([user]);
    const routes = twoStepRoutes(db);
    const renew = async (code) => routes['POST /api/me/2fa/backup-codes']({ req: requestFrom('198.51.100.1'), user: await db.findUserById(user.id), body: { code } });
    const wrong = await countScrypt(() => codeOf(renew('000000')));
    assert.deepEqual(wrong, { calls: 0, value: 'wrong_code' });
    user.twoFactor.guard = { count: 20, lastAt: Date.now(), lockedUntil: Date.now() + 15 * MIN };
    db.users.set(user.id, user);
    const paused = await countScrypt(async () => {
      const out = [];
      for (let i = 0; i < 12; i += 1) out.push(await codeOf(renew(totp.codeAt(secret))));
      return [...new Set(out)];
    });
    assert.deepEqual(paused, { calls: 0, value: ['two_factor_locked'] });
    db.users.set(user.id, { ...user, twoFactor: null });
    const off = await countScrypt(() => codeOf(renew('000000')));
    assert.deepEqual(off, { calls: 0, value: 'wrong_code' }, 'two-step sign-in is off');
    db.users.set(user.id, { ...user, twoFactor: { ...user.twoFactor, guard: undefined } });
    const { backupCodes } = await renew(totp.codeAt(secret));
    assert.equal(backupCodes.length, 10);
    assert.ok(await totp.matchBackupCode(backupCodes[9], db.users.get(user.id).twoFactor.backup), 'the new codes are the ones saved');
  });

  await check('two-step: a reset by an admin while new backup codes are being made is not undone by them', async () => {
    const { user, secret, totp } = await twoStepPerson('reset-meanwhile');
    const db = peopleDb([user]);
    const routes = twoStepRoutes(db);
    const real = crypto.scrypt;
    crypto.scrypt = (...args) => {
      db.users.set(user.id, { ...db.users.get(user.id), twoFactor: null });
      return real(...args);
    };
    let answer;
    try {
      answer = await codeOf(routes['POST /api/me/2fa/backup-codes']({ req: requestFrom('198.51.100.1'), user: copy(user), body: { code: totp.codeAt(secret) } }));
    } finally {
      crypto.scrypt = real;
    }
    assert.notEqual(answer, 'ok');
    assert.equal(db.users.get(user.id).twoFactor, null);
  });

  await check('sign-in lock: an address counts as known only after the whole sign-in, not after the password alone', async () => {
    const { createSecondStep } = require('../../server/lib/second-step');
    const { createNetwork } = require('../../server/lib/network');
    const { hashPassword } = require('../../server/lib/password');
    const password = 'right password 2569';
    const passwordHash = await hashPassword(password);
    const bench = async () => {
      const person = await twoStepPerson('known-place', { passwordHash });
      const db = peopleDb([person.user]);
      const secondStep = createSecondStep({ secure: false });
      const settings = { privateDir: '', audit() {}, secret: () => '', get: () => ({ security: { loginMaxAttempts: 100, loginAccountLock: { maxFailures: 3, firstWaitMinutes: 10, maxWaitMinutes: 60 } } }) };
      const routes = twoStepRoutes(db, { secondStep });
      require('../../server/api/auth').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db, settings, secondStep, auth: { async startSession() {} }, config: { app: { server: {}, security: {} } }, access: { homePath: () => '/' }, network: createNetwork({ settings }),
      });
      const login = async (address, given = password) => {
        const res = fakeRes();
        const answer = await codeOf(routes['POST /api/auth/login']({ req: requestFrom(address), res, body: { identifier: person.user.studentId, password: given } }));
        return { answer, cookie: cookieOf(res) };
      };
      const code = (address, cookie) => codeOf(routes['POST /api/auth/2fa']({ req: requestFrom(address, { cookie }), res: fakeRes(), body: { code: person.totp.codeAt(person.secret) } }));
      const lockOut = async () => {
        for (let i = 1; i <= 3; i += 1) await login(`192.0.2.${i}`, `guess ${i}`);
        assert.equal((await login('192.0.2.9')).answer, 'too_many_attempts', 'a new address waits');
      };
      return { login, code, lockOut };
    };
    const stranger = await bench();
    assert.equal((await stranger.login('198.51.100.10')).answer, 'ok', 'the password is right, the code never comes');
    await stranger.lockOut();
    assert.equal((await stranger.login('198.51.100.10')).answer, 'too_many_attempts', 'the password alone gives no place among the known addresses');

    const owner = await bench();
    const { cookie } = await owner.login('198.51.100.20');
    assert.equal(await owner.code('198.51.100.20', cookie), 'ok');
    await owner.lockOut();
    assert.equal((await owner.login('198.51.100.20')).answer, 'ok', 'the owner\'s own address still gets in');
  });

  await check('rate limits: the number of keys kept has a ceiling, and keys at their limit stay blocked when others are dropped', async () => {
    const { createRateLimiter } = require('../../server/lib/rate-limit');
    const limiter = createRateLimiter({ max: 2, windowMinutes: 60 });
    assert.equal(limiter.take('quiet'), 0);
    limiter.take('busy');
    limiter.take('busy');
    for (let i = 0; i < 50000; i += 1) limiter.take(`flood-${i}`);
    assert.ok(limiter.take('busy') > 0, 'still blocked');
    assert.equal(limiter.isBlocked('busy'), true);
    assert.equal(limiter.take('quiet'), 0);
    assert.ok(limiter.take('quiet') > 0, 'the use before the flood still counts');
    assert.ok(limiter.kept() <= 50000 + 1024, `${limiter.kept()} counts kept`);
  });

  await check('rate limits: with every count in use, new keys share a fixed number of counts, so more addresses do not give more tries, and room comes back when the window ends', async () => {
    const { createRateLimiter } = require('../../server/lib/rate-limit');
    const real = Date.now;
    let now = real();
    Date.now = () => now;
    try {
      const limiter = createRateLimiter({ max: 2, windowMinutes: 10, maxKeys: 100 });
      for (let i = 0; i < 100; i += 1) limiter.take(`first-${i}`);
      let given = 0;
      for (let i = 0; i < 40000; i += 1) if (!limiter.take(`later-${i}`)) given += 1;
      assert.ok(given <= 1024 * 10 * 2, `${given} tries for 40000 new addresses`);
      assert.ok(limiter.kept() <= 100 + 1024, `${limiter.kept()} counts kept`);
      now += 10 * 60000 + 1000;
      assert.deepEqual([limiter.take('later-1'), limiter.take('later-1')], [0, 0]);
      assert.ok(limiter.take('later-1') > 0, 'counted on its own again');

      const wide = createRateLimiter({ max: 3, windowMinutes: 10, maxKeys: 50 });
      const from = (n) => `2001:db8:77:${n.toString(16)}::1`;
      for (let i = 0; i < 50; i += 1) wide.take(from(i));
      let more = 0;
      for (let i = 50; i < 5000; i += 1) if (!wide.take(from(i))) more += 1;
      assert.equal(more, 30, 'the networks of one provider line share one count');
      const others = Array.from({ length: 20 }, (_, i) => wide.take(`203.0.113.${i + 1}`));
      assert.ok(others.filter((w) => w === 0).length >= 15, 'people elsewhere still get in');
      wide.undo(from(4999));
      assert.equal(wide.take(from(4999)), 0, 'one given back');
    } finally {
      Date.now = real;
    }
  });

  await check('rate limits: the count of accounts tried per address has the same ceiling, and an address at its limit stays blocked', async () => {
    const { createSpreadLimit } = require('../../server/lib/rate-limit');
    const spread = createSpreadLimit({ max: 2, windowMinutes: 60, maxKeys: 20 });
    spread.add('quiet', 'a');
    spread.add('busy', 'a');
    spread.add('busy', 'b');
    for (let i = 0; i < 100; i += 1) spread.add(`flood-${i}`, 'a');
    assert.equal(spread.isBlocked('busy', 'c'), true, 'still blocked');
    spread.add('quiet', 'b');
    assert.equal(spread.isBlocked('quiet', 'c'), true, 'the account tried before the flood still counts');
    assert.ok(spread.kept() <= 20 + 1024);
    for (let i = 0; i < 90000; i += 1) spread.add(`more-${i}`, 'a');
    assert.equal(spread.isBlocked('one-more', 'b'), true, 'new addresses do not give more accounts to try');
  });

  await check('rate limits: the number of sign-ins waiting for a code has a ceiling, and the oldest wait ends first', async () => {
    const { createSecondStep } = require('../../server/lib/second-step');
    const step = createSecondStep({ secure: false, maxPending: 3 });
    const waits = [];
    for (let i = 0; i < 5; i += 1) {
      const res = fakeRes();
      step.begin(res, { id: `u${i}` });
      waits.push(cookieOf(res));
    }
    assert.deepEqual(waits.map((cookie) => step.peek({ headers: { cookie } })), [null, null, 'u2', 'u3', 'u4']);
  });

  await check('temporary passwords: every character is drawn on its own, also when the random bytes fit badly', async () => {
    const { temporaryPassword } = require('../../server/lib/password');
    const real = crypto.randomBytes;
    crypto.randomBytes = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i < 7 ? i : 255)));
    let made;
    try {
      made = temporaryPassword();
    } finally {
      crypto.randomBytes = real;
    }
    assert.match(made, /^[A-HJ-NP-Za-km-z2-9]{14}$/);
    assert.notEqual(made.slice(0, 7), made.slice(7), `${made} repeats itself`);
    assert.equal(new Set(Array.from({ length: 200 }, () => temporaryPassword())).size, 200);
  });
}

async function passkeyChecks({ check }) {
  const wa = require('../../server/lib/webauthn');
  const tryFrom = (origin, headers, site) => {
    const { rpId, origins } = wa.siteFor({ headers }, site);
    assert.equal(rpId, 'uni.example');
    const data = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: 'c', origin, crossOrigin: false }));
    try {
      wa.readClientData(data, { type: 'webauthn.get', origins });
      return 'ok';
    } catch (err) {
      return err.code;
    }
  };
  const proxied = { trustProxy: true, secureCookies: true, allowedOrigins: ['https://www.uni.example'] };
  const passkey = { rpId: 'uni.example', origins: [] };
  const forged = { host: 'lab.uni.example', 'x-forwarded-host': 'lab.uni.example', 'x-forwarded-proto': 'https' };
  const real = { host: 'portal.uni.example', 'x-forwarded-host': 'portal.uni.example', 'x-forwarded-proto': 'https' };

  await check('passkeys: with a parent domain as the site name and a public address set, a page on another subdomain is refused whatever host the request names', async () => {
    const withAddress = { passkey, server: proxied, publicUrl: 'https://portal.uni.example/edu/' };
    assert.equal(tryFrom('https://lab.uni.example', forged, withAddress), 'passkey_wrong_site');
    assert.equal(tryFrom('https://portal.uni.example', real, withAddress), 'ok');
    assert.equal(tryFrom('https://www.uni.example', real, withAddress), 'ok', 'an address the admin listed');
  });

  await check('passkeys: with a parent domain as the site name and no address set, the request\'s own host is believed only when it is that name', async () => {
    const noAddress = { passkey, server: proxied, publicUrl: '' };
    assert.equal(tryFrom('https://lab.uni.example', forged, noAddress), 'passkey_wrong_site');
    assert.equal(tryFrom('https://uni.example', { host: 'uni.example', 'x-forwarded-proto': 'https' }, noAddress), 'ok', 'the site itself is on the parent domain');
    assert.equal(tryFrom('https://portal.uni.example', real, { ...noAddress, passkey: { rpId: 'uni.example', origins: ['https://portal.uni.example'] } }), 'ok', 'origins set by the admin');
  });

  for (const [label, url, body] of [
    ['a two-step reset', '/api/admin/users/:id/2fa/reset', { identityCheck: 'in_person' }],
    ['a password reset', '/api/admin/users/:id/password', {}],
    ['a new role with the passkeys removed', '/api/admin/users/:id', { role: 'student', removePasskeys: true }],
  ]) {
    await check(`admin resets: ${label} removes the passkeys before the sessions end, so a passkey sign-in in between leaves no session`, () => onCampus(async (w) => {
      openVault();
      const live = new Set();
      const auth = waitingPasskeySignIn(w, live);
      const routes = {};
      const ctx = { db: w.db, auth, settings: w.settings, access: w.access, mail: null, secondStep: {}, config: { app: { server: {} }, branding: {} } };
      const route = (method, pattern, handler) => { routes[`${method} ${pattern}`] = handler; };
      require('../../server/api/twofactor').register(route, ctx);
      require('../../server/api/users').register(route, ctx);
      const target = await w.person('pub1-target', 'teacher', w.faculty);
      await w.db.addPasskey(passkeyFor(target.id));
      live.add(target.id);
      const user = await w.db.findUserById(w.admin.id);
      await routes[`POST ${url}`]({ req: requestFrom('198.51.100.1'), res: fakeRes(), user, params: { id: target.id }, body: { password: ADMIN_PASSWORD, ...body } });
      assert.equal((await w.db.listPasskeys(target.id)).length, 0);
      assert.equal(live.has(target.id), false, 'a session is left');
    }));
  }

  await check('admin resets: when the passkeys cannot be removed, the sessions still end', () => onCampus(async (w) => {
    openVault();
    const live = new Set();
    const routes = {};
    const db = new Proxy(w.db, {
      get(target, key) {
        if (key === 'deleteUserPasskeys') return async () => { throw new Error('the database is away'); };
        return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
      },
    });
    const auth = { async listSessions() { return []; }, async endAllSessions(id) { live.delete(id); } };
    const ctx = { db, auth, settings: w.settings, access: w.access, mail: null, secondStep: {}, config: { app: { server: {} }, branding: {} } };
    const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
    require('../../server/api/twofactor').register(route, ctx);
    require('../../server/api/users').register(route, ctx);
    const admin = await w.db.findUserById(w.admin.id);
    for (const url of ['/api/admin/users/:id/2fa/reset', '/api/admin/users/:id/password']) {
      const target = await w.person(`pub1-away-${url.length}`, 'teacher', w.faculty);
      live.add(target.id);
      assert.equal(await codeOf(routes[`POST ${url}`]({ req: requestFrom('198.51.100.1'), res: fakeRes(), user: admin, params: { id: target.id }, body: { password: ADMIN_PASSWORD, identityCheck: 'in_person' } })), 'the database is away');
      assert.equal(live.has(target.id), false, url);
    }
  }));
}

async function accountChecks({ check }) {
  await check('accounts: an admin whose rights end while a new account is being made does not get to make it', () => onCampus(async (w) => {
    const { createAccountRules } = require('../../server/lib/account-rules');
    const account = (studentId) => ({ studentId, email: `${studentId}@example.edu`, name: studentId, faculty: 'Faculty of Checks', role: 'student', staffFaculties: null, teaching: null });
    const make = async (studentId, maker, meanwhile) => {
      let once = meanwhile;
      const access = Object.assign(Object.create(w.access), {
        async reload(db) {
          const run = once;
          once = null;
          if (run) await run();
          return w.access.reload(db);
        },
      });
      const rules = createAccountRules({ db: w.db, auth: {}, settings: w.settings, access, mail: null });
      return codeOf(rules.create(account(studentId), await w.db.findUserById(maker.id), { invite: true }));
    };
    assert.equal(await make('pub1-fine', w.admin, null), 'ok');
    assert.equal(await make('pub1-demoted', w.admin, () => w.db.updateUser(w.admin.id, { role: 'student', roles: [{ roleId: 'student', scopeUnitId: w.faculty.id }] })), 'admin_only');
    assert.equal(await make('pub1-turned-off', w.spare, () => w.db.updateUser(w.spare.id, { active: false })), 'admin_only');
    assert.equal(await w.db.findUserByLogin('pub1-demoted'), null);
    assert.equal(await w.db.findUserByLogin('pub1-turned-off'), null);
  }));
}

async function sessionChecks({ check }) {
  await check('sessions: moving saved sessions to the database leaves out the ones from before everyone had to sign in again', async () => {
    const { openDbSessionStore, markSessionsReset } = require('../../server/lib/session-db');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-pub1-sessions-'));
    const rows = new Map();
    const db = {
      async createWebSession(row) { rows.set(row.key, row); },
      async getWebSession(key) { return rows.get(key) || null; },
      async touchWebSession() {},
      async listWebSessions() { return [...rows.values()]; },
      async deleteWebSessions({ createdBefore }) { for (const [k, r] of rows) if (createdBefore && r.createdAt < createdBefore) rows.delete(k); },
    };
    try {
      const at = Date.now() - MIN;
      const file = path.join(dir, 'sessions.json');
      const later = Date.now() + 60 * MIN;
      const row = (letter, createdAt) => [letter.repeat(43), `user-${letter}`, later, Date.now(), '', createdAt];
      fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: [row('a', at - 1000), row('b', at), row('c', at + 1000), row('d', undefined)] }));
      markSessionsReset(dir, at);
      const store = await openDbSessionStore({ db, ttlHours: 8, privateDir: dir, importFile: file, log: { log() {}, warn() {} } });
      store.close();
      assert.deepEqual([...rows.values()].map((r) => r.userId), ['user-c']);
      assert.deepEqual(fs.readdirSync(dir), [], 'the mark and the old file are both gone');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('sessions: only a page refresh can call itself background; a change sent with that header counts as use', async () => {
    const { createAuth } = require('../../server/lib/auth');
    const used = [];
    const sessions = { get: async () => ({ userId: 'u1', lastSeen: Date.now() }), touch: async (token) => { used.push(token); }, destroy: async () => {}, destroyUser: async () => {} };
    const auth = createAuth({ db: { findUserById: async () => ({ id: 'u1', role: 'student', active: true }) }, sessions, secureCookies: false });
    const send = async (method, background) => {
      used.length = 0;
      const user = await auth.currentUser({ method, headers: { cookie: 'scx_sid=token-1', ...(background ? { 'x-scholaryx-background': '1' } : {}) } });
      assert.equal(user.id, 'u1');
      return used.length;
    };
    assert.deepEqual([await send('GET', true), await send('HEAD', true), await send('GET', false)], [0, 0, 1]);
    assert.deepEqual([await send('POST', true), await send('DELETE', true)], [1, 1]);
  });
}

async function universitySignInChecks({ check }) {
  const oidc = require('../../server/lib/oidc');

  await check('university sign-in: a token made for another application, or for several without naming this one, is refused', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const now = Math.floor(Date.now() / 1000);
      const read = (extra) => {
        const data = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64({ iss: 'https://idp.example.edu', aud: 'app', nonce: 'n1', sub: 's1', iat: now, exp: now + 600, ...extra })}`;
        const token = `${data}.${crypto.sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
        return codeOf(oidc.verifyIdToken(token, { jwksUri: `http://127.0.0.1:${server.address().port}/pub1`, issuer: 'https://idp.example.edu', clientId: 'app', nonce: 'n1', local: true }));
      };
      assert.equal(await read({}), 'ok');
      assert.equal(await read({ azp: 'app' }), 'ok');
      assert.equal(await read({ aud: ['app', 'api'], azp: 'app' }), 'ok');
      assert.equal(await read({ aud: ['app', 'api'] }), 'bad_claims', 'several applications, none named');
      assert.equal(await read({ azp: 'other-app' }), 'bad_claims', 'one audience, another application');
      assert.equal(await read({ aud: ['app', 'api'], azp: 'other-app' }), 'bad_claims');
    } finally {
      server.close();
    }
  });

  await check('university sign-in: a private IPv6 address in brackets is read from the list also after a space', async () => {
    const before = process.env.SCX_SSO_PRIVATE_HOSTS;
    const server = http.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    const reach = (list) => {
      process.env.SCX_SSO_PRIVATE_HOSTS = list;
      return codeOf(oidc.fetchJson(`https://[::1]:${port}/`, { local: false }));
    };
    try {
      assert.equal(await reach(''), 'bad_url', 'not on the list');
      assert.equal(await reach('[::1]'), 'unreachable', 'allowed, nothing answers there');
      assert.equal(await reach('idp.example.edu, [::1] '), 'unreachable');
    } finally {
      if (before === undefined) delete process.env.SCX_SSO_PRIVATE_HOSTS;
      else process.env.SCX_SSO_PRIVATE_HOSTS = before;
    }
  });
}

async function pub1SigninChecks({ check }) {
  await signInChecks({ check });
  await passkeyChecks({ check });
  await accountChecks({ check });
  await sessionChecks({ check });
  await universitySignInChecks({ check });
}

module.exports = { pub1SigninChecks };
