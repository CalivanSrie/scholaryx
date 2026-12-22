'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { hostWorld, until, siteModeRoutes, ownerTry, OWNER_PW } = require('./site-host-fixes');
const { bangkokAt, withClock } = require('./demo-reset-hour');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ownerPair() {
  const { hashPassword } = require('../../server/lib/password');
  const totp = require('../../server/lib/totp');
  const passwordHash = await hashPassword(OWNER_PW);
  const codes = { a: ['AAAA-AAAA-A1', 'AAAA-AAAA-A2'], b: ['BBBB-BBBB-B1', 'BBBB-BBBB-B2'] };
  const row = (id, studentId, list) => ({
    id, studentId, email: `${studentId}@example.edu`, name: studentId, role: 'admin', active: true, passwordHash,
    twoFactor: { enabled: true, secret: Buffer.from(totp.newSecret()).toString('base64'), lastStep: 0, backup: list.map(totp.hashBackupCode) },
  });
  return { users: [row('u-owner-a', 'owner-a', codes.a), row('u-owner-b', 'owner-b', codes.b)], codes };
}

async function ownerQueueChecks({ check, root }) {
  await check('site mode (KF2-1): on the json demo two owners confirming at the same moment both keep their used codes used, so neither code works a second time', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const { users, codes } = await ownerPair();
      fs.writeFileSync(w.real.json, JSON.stringify({ users }));
      await w.start();
      const { call } = siteModeRoutes(w);
      for (const i of [0, 1]) {
        const both = await Promise.all([
          call('POST', '/api/site-mode', { body: ownerTry('owner-a', OWNER_PW, codes.a[i]), ip: `198.51.100.${10 + i}` }),
          call('POST', '/api/site-mode', { body: ownerTry('owner-b', OWNER_PW, codes.b[i]), ip: `198.51.100.${20 + i}` }),
        ]);
        assert.deepEqual(both.map((r) => r.status), [200, 200]);
      }
      const saved = JSON.parse(fs.readFileSync(w.real.json, 'utf8')).users;
      assert.deepEqual(saved.map((u) => u.twoFactor.backup.length), [0, 0], 'every used code is gone from the real data');
      const again = await call('POST', '/api/site-mode', { body: ownerTry('owner-a', OWNER_PW, codes.a[0]), ip: '198.51.100.30' });
      assert.equal(again.status, 401, 'a used code does not work again');
    });
  });
}

function breakSnapshot(w) {
  const files = path.join(w.demo.snapshot, 'files');
  fs.rmSync(files, { recursive: true, force: true });
  fs.writeFileSync(files, 'not a folder');
  return () => {
    fs.rmSync(files, { force: true });
    fs.mkdirSync(files, { recursive: true });
  };
}

async function halfResetSwitchChecks({ check, root }) {
  await check('site mode (KF2-2): when the demo is half reset and the switch to the real data fails, the half-reset demo is not opened again', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      await w.start();
      assert.ok(w.up('demo'));
      breakSnapshot(w);
      const before = w.lines.length;
      w.host.api.requestReset('owner');
      await until('the failed reset', () => w.lines.slice(before).some((l) => /demo reset/.test(l)), 5000);
      w.fail.real = true;
      const mark = w.lines.length;
      w.sm.writeState({ mode: 'real', changedAt: new Date().toISOString(), changedBy: 'owner', via: 'web' });
      await until('the failed switch', () => w.lines.slice(mark).some((l) => /could not open the real data set/.test(l)), 5000);
      const seen = [];
      for (let i = 0; i < 6; i++) {
        seen.push((await w.serve()).status);
        await sleep(50);
      }
      assert.ok(seen.every((x) => x === 503), `the half-reset demo is not served: ${seen}`);
      assert.equal(w.host.current(), null);
      w.fail.real = false;
      await until('the real data', () => w.up('real'), 8000);
    });
  });
}

async function jobsStopChecks({ check }) {
  await check('site mode (KF2-K1-1): a job still running when the jobs stop writes nothing afterwards, so a demo reset that emptied the folder does not get jobs.json back', async () => {
    const os = require('node:os');
    const { createJobs } = require('../../server/lib/jobs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-kf2-jobs-'));
    try {
      const jobs = createJobs({ privateDir: dir, start: false, log: { log() {}, warn() {}, error() {} } });
      let release;
      const gate = new Promise((r) => { release = r; });
      jobs.every('demo.slow', { minutes: 5 }, async () => {
        await gate;
        throw new Error('database closed');
      });
      const running = jobs.run('demo.slow');
      jobs.stop();
      fs.rmSync(path.join(dir, 'jobs.json'), { force: true });
      release();
      await running;
      await sleep(700);
      assert.equal(fs.existsSync(path.join(dir, 'jobs.json')), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

function failOnce(name, file, code) {
  const real = fs[name];
  let armed = true;
  fs[name] = function patched(target, ...rest) {
    if (armed && (target === file || typeof target === 'number')) {
      armed = false;
      fs[name] = real;
      throw Object.assign(new Error(`${code}: ${name}`), { code });
    }
    return real.call(fs, target, ...rest);
  };
  return () => { fs[name] = real; };
}

async function privateStoreChecks({ check }) {
  const os = require('node:os');
  const { createPrivateStore } = require('../../server/lib/private-store');
  const world = async (fn) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-kf2-store-'));
    const file = path.join(dir, 'store.json');
    const swap = (value) => {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(value));
      fs.renameSync(`${file}.tmp`, file);
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      swap({ a: 1 });
      await fn({ file, swap, store: createPrivateStore(file, { saveDelayMs: 20 }) });
    } finally {
      console.warn = warn;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  await check('site mode (KF2-K1-6): a store that finds its file missing for a moment while a new copy is put in place reads the new copy on the next use', async () => {
    await world(async ({ file, swap, store }) => {
      assert.equal(store.get('a'), 1);
      swap({ a: 2, b: 3 });
      const undo = failOnce('openSync', file, 'ENOENT');
      try {
        store.get('a');
      } finally {
        undo();
      }
      assert.equal(store.get('a'), 2);
      store.set('c', 4);
      store.flush();
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2, b: 3, c: 4 });
    });
  });
  await check('site mode (KF2-K1-6): a store whose file cannot be opened or read for a moment reads it again next time and never saves over it as empty', async () => {
    for (const [name, code] of [['openSync', 'EBUSY'], ['readFileSync', 'EIO']]) {
      await world(async ({ file, swap, store }) => {
        assert.equal(store.get('a'), 1);
        swap({ a: 2, b: 3 });
        const undo = failOnce(name, file, code);
        try {
          store.get('a');
        } finally {
          undo();
        }
        assert.equal(store.get('a'), 2, name);
        store.set('c', 4);
        store.flush();
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 2, b: 3, c: 4 }, name);
      });
    }
  });
  await check('site mode (KF2-K1-6): a store whose file holds no JSON still starts empty and saves over it', async () => {
    await world(async ({ file, store }) => {
      fs.writeFileSync(file, 'not json');
      store.set('k', 1);
      store.flush();
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { k: 1 });
    });
  });
}

async function demoLimitChecks({ check, root }) {
  await check('site mode (KF2-K1-8): a demo limit of the wrong kind never makes the demo looser than the real site', async () => {
    const { createNetwork } = require('../../server/lib/network');
    await hostWorld(root, { mode: 'real' }, async (w) => {
      const envState = { dir: w.real.privateDir, file: path.join(w.real.privateDir, 'secrets.env'), external: new Set(), fileValues: {} };
      const realSecurity = {
        loginMaxAttempts: 3,
        loginAccountLock: { maxFailures: 4, firstWaitMinutes: 30, maxWaitMinutes: 600 },
        rateLimits: { api: { perAddress: 60, perAccount: 50 }, uploads: { maxPerWindow: 5 } },
        uploads: { maxPerWindow: 4 },
      };
      fs.writeFileSync(path.join(w.real.privateDir, 'settings.json'), JSON.stringify({ security: realSecurity }));
      const real = createNetwork({ settings: w.sm.settingsFor('real', { appConfig: w.config.app, envState }) }).limits;
      const shapes = [
        { rateLimits: null, loginAccountLock: false, loginMaxAttempts: {} },
        { rateLimits: { api: null, uploads: 7 }, loginAccountLock: { maxFailures: {} } },
        { rateLimits: 'x', loginAccountLock: [] },
        {},
      ];
      for (const security of shapes) {
        fs.writeFileSync(path.join(w.demo.privateDir, 'settings.json'), JSON.stringify({ security }));
        const demo = createNetwork({ settings: w.sm.settingsFor('demo', { appConfig: w.config.app, envState }) }).limits;
        const shape = JSON.stringify(security);
        assert.ok(demo.apiPerAddress('203.0.113.9') <= real.apiPerAddress('203.0.113.9'), `api per address ${shape}`);
        assert.ok(demo.apiPerAccount() <= real.apiPerAccount(), `api per account ${shape}`);
        assert.ok(demo.uploads() <= real.uploads(), `uploads ${shape}`);
        assert.ok(demo.loginPerAccount() <= real.loginPerAccount(), `login per account ${shape}`);
        const [a, b] = [demo.loginAccountLock(), real.loginAccountLock()];
        assert.ok(a.maxFailures <= b.maxFailures && a.firstWaitMinutes >= b.firstWaitMinutes && a.maxWaitMinutes >= b.maxWaitMinutes, `account lock ${shape}`);
      }
    });
  });
}

async function restoreMarkerChecks({ check, root }) {
  await check('site mode (KF2-K1-10): a demo reset that stops before it changes any demo data leaves no half-reset mark on json and on Postgres, and an earlier mark stays', async () => {
    const dr = require('../../server/lib/demo-reset');
    await hostWorld(root, { mode: 'real' }, async (w) => {
      const pgConfig = { ...w.config, database: { adapter: 'postgres', postgres: { connectionString: 'postgres://scx:pw@127.0.0.1:5999/scx_kf2' }, json: w.config.database.json } };
      const pgManifest = JSON.stringify({ accounts: [], adapter: 'postgres', db: w.sm.dbIdentity('demo', pgConfig) });
      const jsonManifest = fs.readFileSync(path.join(w.demo.snapshot, 'manifest.json'), 'utf8');
      const marker = `${w.sm.demoDir()}.restoring`;
      const kept = path.join(w.sm.demoDir(), 'kept.txt');
      fs.writeFileSync(kept, 'x');
      const failingPool = () => ({
        async connect() {
          return { async query() { throw new Error('connection reset'); }, release() {} };
        },
        async end() {},
      });
      const codeOf = (config, opts = {}) => dr.restoreDemo(config, { log: { log() {} }, ...opts }).then(() => 'ok', (err) => err.code || err.message);
      fs.writeFileSync(path.join(w.demo.snapshot, 'manifest.json'), pgManifest);
      assert.equal(await codeOf(pgConfig), 'demo_not_prepared');
      assert.equal(fs.existsSync(marker), false, 'postgres: no dump');
      fs.writeFileSync(path.join(w.demo.snapshot, 'pg.json'), '{not json');
      assert.notEqual(await codeOf(pgConfig), 'ok');
      assert.equal(fs.existsSync(marker), false, 'postgres: broken dump');
      fs.writeFileSync(path.join(w.demo.snapshot, 'pg.json'), '{}');
      assert.equal(await codeOf(pgConfig, { makePool: failingPool }), 'connection reset');
      assert.equal(fs.existsSync(marker), false, 'postgres: rolled back');
      fs.writeFileSync(marker, 'earlier');
      assert.equal(await codeOf(pgConfig, { makePool: failingPool }), 'connection reset');
      assert.equal(fs.existsSync(marker), true, 'postgres: an earlier half reset stays marked');
      fs.rmSync(marker);
      fs.writeFileSync(path.join(w.demo.snapshot, 'manifest.json'), jsonManifest);
      const dump = path.join(w.demo.snapshot, 'db.json');
      fs.rmSync(dump);
      fs.mkdirSync(dump);
      assert.notEqual(await codeOf(w.config), 'ok');
      assert.equal(fs.existsSync(marker), false, 'json: copy failed');
      assert.equal(fs.existsSync(kept), true, 'the demo files are untouched');
      assert.deepEqual(fs.readdirSync(path.dirname(w.demo.json)).filter((n) => n.endsWith('.tmp')), []);
    });
  });
}

async function demoSessionChecks({ check }) {
  await check('site mode (KF2-K2-8): on the demo, sign-ins to accounts visitors made push out other made accounts first, never the sample accounts, and wait for one write', async () => {
    const os = require('node:os');
    const { createSessionStore } = require('../../server/lib/session');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-kf2-sessions-'));
    const file = path.join(base, 'sessions.json');
    try {
      const store = createSessionStore({ ttlHours: 8, file, sharedAccount: (id) => id.startsWith('demo-'), maxTotal: 10 });
      const shared = Array.from({ length: 5 }, () => store.create('demo-student'));
      for (let i = 0; i < 30; i++) store.create(`u-made-${i}`);
      assert.ok(shared.every((t) => store.get(t)), 'the sample-account visitors stay signed in');
      assert.equal(fs.existsSync(file), false, 'no write for each sign-in');
      store.close();
      const rows = JSON.parse(fs.readFileSync(file, 'utf8')).sessions;
      assert.equal(rows.length, 10);
      assert.equal(rows.filter((r) => r[1] === 'demo-student').length, 5);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

async function halfResetRecoveryChecks({ check, root }) {
  await check('site mode (KF2-7): a half-reset demo made whole when it opens again counts as the asked-for reset, so no second reset signs out the visitors who came back', async () => {
    await withClock(bangkokAt(3, 30), () => hostWorld(root, { mode: 'demo' }, async (w) => {
      await w.start();
      const mend = breakSnapshot(w);
      const before = w.lines.length;
      w.host.api.requestReset('owner');
      await until('the failed reset', () => w.lines.slice(before).some((l) => /demo reset/.test(l)), 5000);
      mend();
      await until('the demo again', () => w.up('demo'), 8000);
      await sleep(800);
      const restores = w.lines.slice(before).filter((l) => /put back to its starting copy/.test(l)).length;
      assert.equal(restores, 1, w.lines.slice(before).join(' | '));
      const state = w.sm.readState();
      assert.equal(state.resetPending, false);
      assert.equal(state.demoResetOn, w.sm.bangkokDay().day);
      assert.match(fs.readFileSync(path.join(w.real.privateDir, 'admin-audit.log'), 'utf8'), /"action":"demo_reset"/);
    }));
  });
}

async function kf2Checks({ check, root }) {
  await halfResetRecoveryChecks({ check, root });
  await demoSessionChecks({ check, root });
  await restoreMarkerChecks({ check, root });
  await demoLimitChecks({ check, root });
  await privateStoreChecks({ check, root });
  await jobsStopChecks({ check, root });
  await ownerQueueChecks({ check, root });
  await halfResetSwitchChecks({ check, root });
}

if (require.main === module) {
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['FAIL', `${name} — ${err.stack || err.message}`]);
    }
  };
  kf2Checks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { siteHostKf2Checks: kf2Checks };
