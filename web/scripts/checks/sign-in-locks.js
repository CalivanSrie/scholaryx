'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { shareAttempts } = require('../../server/lib/attempts');
const { hashPassword } = require('../../server/lib/password');
const { createNetwork } = require('../../server/lib/network');
const { createFailureLock, createSpreadLimit, createRateLimiter } = require('../../server/lib/rate-limit');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const outcome = (p) => p.then(() => 200, (e) => (e.status === 429 ? 429 : e.code || e.message));
const tally = (list) => list.reduce((m, v) => ({ ...m, [v]: (m[v] || 0) + 1 }), {});

async function signInBench({ security = {}, privateDir = '', secret = '' } = {}) {
  const users = [
    { id: 'u1', studentId: '64009001', email: 'a@example.edu', name: 'A', role: 'student', passwordHash: await hashPassword('right password 2569') },
    { id: 'u2', studentId: '64009002', email: 'b@example.edu', name: 'B', role: 'student', passwordHash: await hashPassword('other password 2569') },
  ];
  const audit = [];
  const settings = {
    privateDir,
    get: () => ({ security }),
    audit: (e) => audit.push(e),
    secret: () => secret,
  };
  const db = { async findUserByLogin(id) { return users.find((u) => u.studentId === id || u.email === id.toLowerCase()) || null; } };
  const routes = {};
  const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
  const registered = require('../../server/api/auth').register(route, {
    db,
    auth: { startSession() {} },
    config: { app: { server: {}, security: {} } },
    settings,
    access: { homePath: () => '/edu/' },
    secondStep: { begin() {} },
    network: createNetwork({ settings }),
  });
  const login = (address, identifier, password) => outcome(routes['POST /api/auth/login']({
    req: { headers: {}, socket: { remoteAddress: address } },
    res: {},
    body: { identifier, password },
  }));
  const checked = () => audit.filter((e) => e.action === 'login_failed').length;
  return { login, audit, checked, flush: registered.flush };
}

async function signInLockChecks({ check }) {
  await check('sign-in lock: 300 wrong passwords at once from one address get no more checks than the limit', async () => {
    const bench = await signInBench();
    const out = await Promise.all(Array.from({ length: 300 }, (_, i) => bench.login('198.51.100.5', '64009001', `guess ${i}`)));
    const counts = tally(out);
    assert.ok(bench.checked() <= 10, `${bench.checked()} passwords were checked`);
    assert.equal(counts.invalid_credentials, bench.checked());
    assert.equal(counts[429], 300 - bench.checked(), JSON.stringify(counts));
  });

  await check('sign-in lock: 300 wrong passwords at once from 300 addresses get no more checks than the account lock allows', async () => {
    const bench = await signInBench();
    const out = await Promise.all(Array.from({ length: 300 }, (_, i) => bench.login(`10.${Math.floor(i / 250)}.${i % 250}.9`, '64009001', `guess ${i}`)));
    assert.ok(bench.checked() <= 20, `${bench.checked()} passwords were checked`);
    assert.ok(bench.checked() >= 1);
    assert.equal(tally(out)[429], 300 - tally(out).invalid_credentials);
    assert.equal(await bench.login('10.9.9.9', '64009001', 'right password 2569'), 429, 'the account now waits for new addresses');
  });

  await check('sign-in lock: the right password among many at once still signs in', async () => {
    const bench = await signInBench();
    const out = await Promise.all([
      ...Array.from({ length: 5 }, (_, i) => bench.login('198.51.100.6', '64009002', `guess ${i}`)),
      bench.login('198.51.100.6', '64009002', 'other password 2569'),
    ]);
    assert.equal(out[5], 200);
  });

  await check('sign-in lock: an address the person signed in from has its own, larger allowance, and is not unlimited', async () => {
    const bench = await signInBench({ security: { loginMaxAttempts: 100, loginAccountLock: { maxFailures: 3, firstWaitMinutes: 10, maxWaitMinutes: 60 } } });
    assert.equal(await bench.login('198.51.100.10', '64009001', 'right password 2569'), 200, 'from home');
    assert.equal(await bench.login('2001:db8:aa:1::5', '64009001', 'right password 2569'), 200, 'from the phone');
    const strangers = [];
    for (let i = 1; i <= 3; i++) strangers.push(await bench.login(`192.0.2.${i}`, '64009001', `guess ${i}`));
    assert.deepEqual(strangers, ['invalid_credentials', 'invalid_credentials', 429]);
    assert.equal(await bench.login('192.0.2.9', '64009001', 'right password 2569'), 429, 'a new address waits');
    assert.equal(await bench.login('198.51.100.10', '64009001', 'right password 2569'), 200, 'home still gets in');

    const neighbour = [];
    const before = bench.checked();
    for (let i = 1; i <= 6; i++) neighbour.push(await bench.login(`2001:db8:aa:1::${100 + i}`, '64009001', `guess ${i}`));
    assert.equal(bench.checked() - before, 6, 'someone on the phone\'s /64 gets twice the tries, then waits');
    assert.deepEqual(neighbour, Array(6).fill(429), 'and is told only what a stranger is told');
    assert.equal(await bench.login('2001:db8:aa:1::5', '64009001', 'right password 2569'), 429, 'that address now waits too');
    assert.equal(bench.checked() - before, 6);
    assert.equal(await bench.login('198.51.100.10', '64009001', 'right password 2569'), 200, 'the other known address is not affected');

    const again = bench.checked();
    const parallel = await Promise.all(Array.from({ length: 50 }, (_, i) => bench.login('198.51.100.10', '64009001', `again ${i}`)));
    assert.equal(bench.checked() - again, 6, 'many at once from home also stop at its allowance');
    assert.deepEqual(tally(parallel), { 429: 50 });
  });

  await check('sign-in lock: the answers to wrong passwords do not tell an account from a made-up name: its student number then its email, an address full of names, an account that waits', async () => {
    const security = { loginMaxAttempts: 3, loginMaxAttemptsPerAddress: 40, loginAccountLock: { maxFailures: 7, firstWaitMinutes: 10, maxWaitMinutes: 60 } };
    const same = async (what, run) => {
      const real = await signInBench({ security });
      assert.equal(await real.login('198.51.100.10', '64009001', 'right password 2569'), 200, 'the person signs in there');
      const other = await signInBench({ security });
      const [seen, made] = await Promise.all([run(real, '64009001', 'a@example.edu'), run(other, '64009009', 'z@example.edu')]);
      assert.deepEqual(seen, made, what);
      return { real, seen };
    };
    const times = async (n, fn) => {
      const out = [];
      for (let i = 1; i <= n; i += 1) out.push(await fn(i));
      return out;
    };
    for (const [address, kind] of [['198.51.100.10', 'an address the person has used'], ['198.51.100.99', 'another address']]) {
      const { seen } = await same(`student number, then email, from ${kind}`, async (bench, number, email) => [
        ...await times(4, (i) => bench.login(address, number, `guess ${i}`)),
        ...await times(4, (i) => bench.login(address, email, `guess ${i}`)),
        await bench.login(address, email.toUpperCase(), 'last'),
      ]);
      assert.deepEqual(tally(seen), { invalid_credentials: 6, 429: 3 });

      const { real, seen: refused } = await same(`an address full of names, ${kind}`, async (bench, number, email) => {
        await times(19, (i) => bench.login(address, `made-up-${i}`, 'guess'));
        return [await bench.login(address, number, 'guess'), await bench.login(address, email, 'guess'), await bench.login(address, email, 'guess'), await bench.login(address, number, 'guess')];
      });
      assert.deepEqual(refused, ['invalid_credentials', 429, 429, 'invalid_credentials']);
      const own = address === '198.51.100.10';
      assert.equal(await real.login('198.51.100.10', 'A@Example.edu', 'right password 2569'), own ? 429 : 200, own ? 'the wrong tries came from there and used up what that address may try' : 'the right password still works where the person signed in before');
    }

    const { real, seen } = await same('an account that waits after wrong passwords from many places', async (bench, number, email) => {
      const out = await times(7, (i) => bench.login(`192.0.2.${i}`, number, 'guess'));
      const slow = [];
      for (const [address, name] of [['198.51.100.10', number], ['198.51.100.77', number], ['198.51.100.10', email], ['198.51.100.77', email]]) {
        const from = Date.now();
        out.push(await bench.login(address, name, 'guess'));
        if (out.at(-1) === 429) slow.push(Date.now() - from > 900);
      }
      return [out, slow];
    });
    assert.deepEqual(seen[0].slice(-5), [429, 429, 429, 'invalid_credentials', 'invalid_credentials']);
    assert.deepEqual(seen[1], [true, true], 'a refusal takes a set time, whether the password was looked at or not');
    assert.equal(await real.login('198.51.100.10', '64009001', 'right password 2569'), 200);
    assert.equal(await real.login('198.51.100.55', 'a@example.edu', 'right password 2569'), 'invalid_credentials', 'while the account waits, a new address does not learn that the password is right');
  });

  await check('sign-in lock: one sign-in clears the wrong tries of both names from that address, and tries that could not be checked count for nothing', async () => {
    const bench = await signInBench();
    for (let i = 0; i < 9; i += 1) await bench.login('198.51.100.10', '64009001', `guess ${i}`);
    assert.equal(await bench.login('198.51.100.10', 'a@example.edu', 'right password 2569'), 200);
    for (let i = 0; i < 9; i += 1) assert.equal(await bench.login('198.51.100.10', '64009001', `guess ${i}`), 'invalid_credentials');
    assert.equal(await bench.login('198.51.100.10', '64009001', 'right password 2569'), 200);
    const real = crypto.scrypt;
    try {
      crypto.scrypt = (...args) => args.at(-1)(Object.assign(new Error('no room'), { code: 'no_room' }));
      for (let i = 0; i < 30; i += 1) assert.equal(await bench.login('198.51.100.44', '64009002', 'other password 2569'), 'no_room');
    } finally {
      crypto.scrypt = real;
    }
    assert.equal(await bench.login('198.51.100.44', '64009002', 'other password 2569'), 200);
  });

  await check('sign-in lock: one address may fail on only so many different accounts; names already tried and known accounts still work', async () => {
    const bench = await signInBench();
    const out = [];
    for (let i = 1; i <= 51; i++) out.push(await bench.login('2001:db8:bb:2::1', `made-up-${i}`, 'guess'));
    assert.deepEqual(out, [...Array(50).fill('invalid_credentials'), 429], 'the 51st different name in an hour is refused');
    const before = bench.checked();
    assert.equal(await bench.login('2001:db8:bb:2::77', 'made-up-52', 'guess'), 429, 'every address of the /64 counts together, and it is not checked');
    assert.equal(bench.checked(), before);
    assert.equal(await bench.login('2001:db8:bb:2::1', 'made-up-3', 'guess'), 'invalid_credentials', 'a name already tried is still checked');
    assert.equal(await bench.login('2001:db8:bb:3::1', 'made-up-53', 'guess'), 'invalid_credentials', 'the next /64 is not affected');

    const home = await signInBench();
    assert.equal(await home.login('203.0.113.4', '64009002', 'other password 2569'), 200);
    for (let i = 1; i <= 50; i++) await home.login('203.0.113.4', `made-up-${i}`, 'guess');
    assert.equal(await home.login('203.0.113.4', '64009001', 'right password 2569'), 429, 'a new account from that address waits');
    assert.equal(await home.login('203.0.113.4', '64009002', 'other password 2569'), 200, 'an account that signed in there before does not');
  });

  await check('sign-in lock: a wrong password costs the same hash work and the same database questions for a current hash, an old one, one that cannot be read, an account without a password and a name that is no account', async () => {
    const legacy = (p) => {
      const salt = crypto.randomBytes(16).toString('base64url');
      const key = crypto.scryptSync('right password 2569', salt, 64, { N: 16384, r: 8, p });
      return `scrypt$${p === 1 ? '16384' : `16384:8:${p}`}$${salt}$${key.toString('base64url')}`;
    };
    const person = (id, passwordHash) => ({ id, studentId: id, email: `${id}@example.edu`, name: id, role: 'student', passwordHash });
    const users = [
      person('now', await hashPassword('right password 2569')), person('old-one', legacy(1)), person('old-five', legacy(5)),
      person('unreadable', 'none'), person('no-password', ''),
    ];
    const asked = [];
    const answers = { attemptBlocked: false, takeAttempt: 0, takeSpread: 'new', beginGuess: 0, failGuess: { wait: 0, trips: 0 }, hasMark: false, sweepAttempts: 0 };
    const db = { async findUserByLogin(id) { return users.find((u) => u.studentId === id) || null; } };
    for (const m of ['takeAttempt', 'attemptBlocked', 'undoAttempt', 'resetAttempt', 'takeSpread', 'removeSpread', 'beginGuess', 'releaseGuess', 'succeedGuess', 'failGuess', 'restoreGuess', 'saveMark', 'hasMark', 'sweepAttempts']) {
      db[m] = async () => {
        asked.push(m);
        return answers[m];
      };
    }
    const stop = await shareAttempts(db);
    const real = crypto.scrypt;
    let work = 0;
    try {
      const routes = {};
      const settings = { privateDir: '', get: () => ({}), audit() {}, secret: () => 'a-test-key-for-names' };
      require('../../server/api/auth').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db, settings, auth: { startSession() {} }, config: { app: { server: {}, security: {} } }, access: { homePath: () => '/' }, secondStep: { begin() {} }, network: createNetwork({ settings }),
      });
      const ask = (identifier) => outcome(routes['POST /api/auth/login']({ req: { headers: {}, socket: { remoteAddress: '198.51.100.5' } }, res: {}, body: { identifier, password: 'a guess' } }));
      await ask('warm-up');
      crypto.scrypt = (...args) => {
        const { N, r, p } = args[3];
        work += N * r * p;
        return real(...args);
      };
      const costs = {};
      for (const name of ['now', 'old-one', 'old-five', 'unreadable', 'no-password', 'no-such-account']) {
        work = 0;
        asked.length = 0;
        assert.equal(await ask(name), 'invalid_credentials', name);
        costs[name] = { work, asked: asked.toSorted().join(' ') };
      }
      for (const [name, cost] of Object.entries(costs)) assert.deepEqual(cost, costs['no-such-account'], name);
      assert.ok(work > 0 && costs['no-such-account'].asked.includes('hasMark'));
    } finally {
      crypto.scrypt = real;
      stop();
    }
  });

  await check('sign-in lock: the change history keeps a typed name only when it is an account', async () => {
    const bench = await signInBench();
    await bench.login('198.51.100.20', 'my secret passw0rd typed in the wrong box', 'guess');
    await bench.login('198.51.100.20', 'A@Example.edu', 'guess');
    const failed = bench.audit.filter((e) => e.action === 'login_failed');
    assert.deepEqual(failed.map((e) => e.name), ['-', '64009001']);
    assert.ok(!JSON.stringify(bench.audit).includes('passw0rd'));
  });

  await check('sign-in lock: login-locks.json holds no name that is not an account, also from an older file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-locks-'));
    try {
      const file = path.join(dir, 'login-locks.json');
      const later = Date.now() + 60 * 60 * 1000;
      fs.writeFileSync(file, JSON.stringify({ locks: [['name:old typed secret', 0, later, 1, later, Date.now()]] }));
      const security = { loginAccountLock: { maxFailures: 5, firstWaitMinutes: 10, maxWaitMinutes: 60 } };
      const bench = await signInBench({ security, privateDir: dir, secret: 'a-test-key-for-names' });
      assert.equal(await bench.login('198.51.100.30', 'old typed secret', 'guess'), 'invalid_credentials', 'an old row with the name as typed is dropped');
      for (let i = 0; i < 3; i++) await bench.login(`198.51.100.${31 + i}`, 'Typed-Secret-Name', 'guess');
      await sleep(2500);
      const saved = fs.readFileSync(file, 'utf8');
      assert.ok(!/typed secret|typed-secret-name/i.test(saved), saved);
      assert.ok(/"name:[\w-]{43}"/.test(saved), 'the name is kept as a keyed hash, so its count goes on');
      const again = await signInBench({ security, privateDir: dir, secret: 'a-test-key-for-names' });
      assert.equal(await again.login('198.51.100.40', 'typed-secret-name', 'guess'), 'invalid_credentials');
      assert.equal(await again.login('198.51.100.41', 'TYPED-secret-name', 'guess'), 429, 'after a restart the count goes on (any letter case)');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('sign-in lock: a lock made just before the server stops is written by the flush and survives a restart', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-flush-'));
    try {
      const security = { loginAccountLock: { maxFailures: 3, firstWaitMinutes: 10, maxWaitMinutes: 60 } };
      const bench = await signInBench({ security, privateDir: dir, secret: 'a-test-key-for-names' });
      for (let i = 0; i < 4; i++) await bench.login(`198.51.100.${60 + i}`, '64009001', 'guess');
      assert.ok(!fs.existsSync(path.join(dir, 'login-locks.json')), 'not written yet');
      bench.flush();
      assert.ok(fs.existsSync(path.join(dir, 'login-locks.json')), 'written at once');
      const again = await signInBench({ security, privateDir: dir, secret: 'a-test-key-for-names' });
      assert.equal(await again.login('198.51.100.70', '64009001', 'guess'), 429);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('sign-in lock: many password or code re-checks at once (password change, adding a passkey, two-step off) stop at their limit', async () => {
    const user = { id: 'locks-many-1', studentId: '64009001', email: 'a@example.edu', name: 'A', role: 'student', passwordHash: await hashPassword('right password 2569') };
    const coded = { id: 'locks-many-3', studentId: '64009003', email: 'c@example.edu', name: 'C', role: 'student', twoFactor: { enabled: true } };
    const db = {
      async findUserById(id) { return id === coded.id ? coded : user; },
      async updateUser(id, patch) { return { ...user, ...patch }; },
      async listPasskeys() { return []; },
      async findPasskey() { return null; },
      async addPasskey() {},
      async updatePasskeyUse() {},
      async deletePasskey() { return false; },
    };
    const settings = { privateDir: '', get: () => ({ auth: { passkey: { enabled: true } } }), audit() {}, secret: () => '' };
    const routes = {};
    const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
    const auth = { endAllSessions() {}, startSession() {}, listSessions: () => [] };
    const config = { app: { server: {}, security: {} }, branding: {} };
    require('../../server/api/account').register(route, { db, auth, settings });
    require('../../server/api/passkey').register(route, { db, auth, config, settings, network: createNetwork({ settings }) });
    require('../../server/api/twofactor').register(route, { db, auth, config, settings, access: { twoFactorRequired: () => false }, secondStep: {} });
    const req = { headers: { host: 'localhost:3000' }, socket: { remoteAddress: '127.0.0.1' } };
    const many = (name, user, body) => Promise.all(Array.from({ length: 60 }, (_, i) => outcome(routes[name]({ req, res: {}, user, body: body(i) }))));

    const change = tally(await many('POST /api/me/password', user, (i) => ({ current: `wrong ${i}`, next: 'a brand new password 2569' })));
    assert.deepEqual(change, { wrong_password: 5, 429: 55 });
    const passkey = tally(await many('POST /api/passkeys/register/options', user, (i) => ({ password: `wrong ${i}` })));
    assert.deepEqual(passkey, { wrong_password: 5, 429: 55 });
    const off = tally(await many('POST /api/me/2fa/disable', coded, () => ({ code: '000000' })));
    assert.deepEqual(off, { wrong_code: 10, 429: 50 });
  });

  await check('rate limit: a reserved try counts before the answer, and the lock never lets more than its limit run at once', async () => {
    const lock = createFailureLock({ settings: () => ({ maxFailures: 3, firstWaitMinutes: 1, maxWaitMinutes: 3 }), windowMinutes: 15 });
    assert.deepEqual([lock.begin('k'), lock.begin('k'), lock.begin('k')], [0, 0, 0]);
    assert.equal(lock.begin('k'), 1, 'a fourth at the same time waits');
    lock.release('k');
    assert.equal(lock.begin('k'), 0, 'a try that ended without an answer gives its place back');
    assert.equal(lock.fail('k'), 0);
    assert.equal(lock.begin('k'), 1, 'a counted failure keeps its place');
    lock.succeed('k');
    assert.deepEqual([lock.begin('k'), lock.begin('k')], [0, 0]);
    assert.equal(lock.begin('k'), 1);
    assert.equal(lock.fail('k'), 0);
    assert.equal(lock.fail('k'), 0);
    assert.equal(lock.fail('k'), 60, 'three failures start the wait');
    assert.ok(lock.begin('k') > 55, 'and nothing more runs until it ends');

    const limiter = createRateLimiter({ max: 2, windowMinutes: 15 });
    assert.deepEqual([limiter.take('a'), limiter.take('a')], [0, 0]);
    assert.ok(limiter.take('a') > 0);
    limiter.undo('a');
    assert.equal(limiter.take('a'), 0, 'undo gives one back');

    const spread = createSpreadLimit({ max: 2, windowMinutes: 60 });
    spread.add('2001:db8:1:1::1', 'x');
    spread.add('2001:db8:1:1::2', 'y');
    assert.equal(spread.isBlocked('2001:db8:1:1::3', 'z'), true, 'per /64');
    assert.equal(spread.isBlocked('2001:db8:1:1::3', 'x'), false);
    spread.remove('2001:db8:1:1::3', 'y');
    assert.equal(spread.isBlocked('2001:db8:1:1::3', 'z'), false);
  });

  await check('rate limit: a full lock list drops ended entries first and never a running wait (it refuses instead)', async () => {
    const lock = createFailureLock({ settings: () => ({ maxFailures: 1, firstWaitMinutes: 1, maxWaitMinutes: 1 }), windowMinutes: 15, maxKeys: 3 });
    assert.equal(lock.fail('a'), 60);
    assert.equal(lock.fail('b'), 60);
    assert.equal(lock.begin('c'), 0);
    lock.succeed('c');
    assert.equal(lock.fail('d'), 60, 'room is made from the entry that is not waiting');
    assert.ok(lock.waitFor('a') > 0 && lock.waitFor('b') > 0 && lock.waitFor('d') > 0, 'every running wait is kept');
    assert.equal(lock.begin('e'), 60, 'with only running waits left, a new name waits instead of pushing one out');
    assert.equal(lock.fail('e'), 60);
    assert.ok(lock.waitFor('a') > 0 && lock.waitFor('b') > 0 && lock.waitFor('d') > 0);
    assert.equal(lock.toJSON().length, 3);

    const names = createFailureLock({
      settings: () => ({ maxFailures: 2, firstWaitMinutes: 1, maxWaitMinutes: 1 }), windowMinutes: 15, maxKeys: 3, evictable: (k) => k.startsWith('name:'),
    });
    assert.equal(names.fail('id:victim'), 0, 'one wrong password on a real account');
    for (const k of ['name:x', 'name:y']) {
      names.fail(k);
      names.fail(k);
    }
    assert.ok(names.waitFor('name:x') > 0 && names.waitFor('name:y') > 0);
    assert.equal(names.begin('name:z'), 60, 'made-up names cannot push out a real account\'s count');
    assert.equal(names.fail('id:victim'), 60, 'so its second wrong password still starts the wait');
    assert.equal(names.fail('id:other'), 0, 'a real account makes room by dropping a made-up name, even one that waits');
    assert.equal(names.toJSON().length, 3);
    assert.ok(names.waitFor('id:victim') > 0);
  });
}

module.exports = { signInLockChecks };
