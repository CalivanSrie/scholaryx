'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { hostWorld } = require('./site-host-fixes');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { log() {}, warn() {}, error() {} };

async function restoreMarkerChecks({ check, root }) {
  await check('site mode (KF3-1): a demo reset that fails while it gets ready, before any demo data changed, leaves no half-reset mark on json and on Postgres', async () => {
    const dr = require('../../server/lib/demo-reset');
    await hostWorld(root, { mode: 'real' }, async (w) => {
      const pgConfig = { ...w.config, database: { adapter: 'postgres', postgres: { connectionString: 'postgres://scx:pw@127.0.0.1:5999/scx_kf3' }, json: w.config.database.json } };
      const pgManifest = JSON.stringify({ accounts: [], adapter: 'postgres', db: w.sm.dbIdentity('demo', pgConfig) });
      const manifestFile = path.join(w.demo.snapshot, 'manifest.json');
      const jsonManifest = fs.readFileSync(manifestFile, 'utf8');
      const marker = `${w.sm.demoDir()}.restoring`;
      const codeOf = (config, opts = {}) => dr.restoreDemo(config, { log: quiet, ...opts }).then(() => 'ok', (err) => err.code || err.message);
      fs.writeFileSync(manifestFile, pgManifest);
      fs.writeFileSync(path.join(w.demo.snapshot, 'pg.json'), '{}');
      const noPool = () => { throw new Error('pg is not installed'); };
      assert.equal(await codeOf(pgConfig, { makePool: noPool }), 'pg is not installed');
      assert.equal(fs.existsSync(marker), false, 'postgres: the pool could not be made');
      const endFails = () => ({
        async connect() {
          return { async query() { throw new Error('connection reset'); }, release() {} };
        },
        async end() { throw new Error('pool already ended'); },
      });
      assert.equal(await codeOf(pgConfig, { makePool: endFails }), 'connection reset');
      assert.equal(fs.existsSync(marker), false, 'postgres: closing the pool failed after a rollback');
      fs.writeFileSync(manifestFile, jsonManifest);
      const dataDir = path.dirname(w.demo.json);
      const keptDb = fs.readFileSync(w.demo.json);
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.writeFileSync(dataDir, 'not a folder');
      try {
        assert.notEqual(await codeOf(w.config), 'ok');
        assert.equal(fs.existsSync(marker), false, 'json: the data folder could not be made');
      } finally {
        fs.rmSync(dataDir, { force: true });
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(w.demo.json, keptDb);
      }
      assert.equal(await codeOf(w.config), 'ok');
      assert.equal(fs.existsSync(marker), false, 'json: a good reset');
    });
  });
}

async function jobsStopChecks({ check }) {
  await check('site mode (KF3-2): stopping the jobs waits for a job still running, so it cannot write into a demo that was reset after the stop', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-kf3-jobs-'));
    try {
      const jobs = createJobs({ privateDir: dir, start: false, log: quiet });
      const late = path.join(dir, 'grade-reminders.json');
      jobs.every('demo.slow', { minutes: 5 }, async () => {
        await sleep(300);
        fs.writeFileSync(late, '{}');
      });
      const running = jobs.run('demo.slow');
      await jobs.stop();
      assert.equal(fs.existsSync(late), true, 'the job finished before the stop returned');
      await running;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await check('site mode (KF3-2): a job that never ends does not hold up the stop for longer than the set wait', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const jobs = createJobs({ privateDir: '', start: false, log: quiet, stopWaitMs: 200 });
    jobs.every('demo.stuck', { minutes: 5 }, () => new Promise(() => {}));
    jobs.run('demo.stuck');
    const t = Date.now();
    await jobs.stop();
    const took = Date.now() - t;
    assert.ok(took >= 150 && took < 2000, `waited ${took} ms`);
  });
}

function softKey(rpId, origin) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = crypto.randomBytes(32).toString('base64url');
  const sha = (d) => crypto.createHash('sha256').update(d).digest();
  let counter = 0;
  return {
    id,
    jwk: publicKey.export({ format: 'jwk' }),
    signIn(challenge) {
      counter += 1;
      const count = Buffer.alloc(4);
      count.writeUInt32BE(counter);
      const authData = Buffer.concat([sha(rpId), Buffer.from([0x05]), count]);
      const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
      const signature = crypto.sign('sha256', Buffer.concat([authData, sha(cd)]), privateKey);
      const b64 = (b) => Buffer.from(b).toString('base64url');
      return { id, clientDataJSON: b64(cd), authenticatorData: b64(authData), signature: b64(signature), userHandle: null };
    },
  };
}

function passkeyWorld({ demo, loginPerAddress = 10000 }) {
  const { createRateLimiter } = require('../../server/lib/rate-limit');
  const passkey = require('../../server/api/passkey');
  const host = 'kf3.example.org';
  const key = softKey(host, `http://${host}`);
  const user = { id: 'u-made-1', studentId: 'v1', name: 'Visitor', role: 'student', active: true };
  const cred = { id: key.id, userId: user.id, alg: -7, publicKey: key.jwk, signCount: 0 };
  const db = {
    async listPasskeys() { return [cred]; },
    async findPasskey(id) { return id === cred.id ? cred : null; },
    async addPasskey() {},
    async deletePasskey() { return false; },
    async updatePasskeyUse(id, count) { cred.signCount = count; },
    async findUserById(id) { return id === user.id ? user : null; },
  };
  const started = [];
  const routes = new Map();
  const ctx = {
    db,
    auth: { startSession: (res, u) => started.push(u.id) },
    config: { app: { server: { trustProxy: false }, security: {} }, branding: {} },
    settings: { get: () => ({ auth: { passkey: { enabled: true } } }), audit() {} },
    network: { limits: { loginPerAddress: () => loginPerAddress } },
    demoGuard: demo ? { isProtected: () => false } : null,
    siteHost: { demoSignInLimit: createRateLimiter({ max: 30, windowMinutes: 10 }) },
  };
  passkey.register((method, p, fn) => routes.set(`${method} ${p}`, fn), ctx);
  const req = { headers: { host }, socket: { remoteAddress: '198.18.30.30' } };
  const call = async (name, body = {}) => {
    try {
      return { status: 200, data: await routes.get(name)({ req, res: {}, body }) };
    } catch (err) {
      return { status: err.status || 500, data: { error: err.message } };
    }
  };
  const signIn = async () => {
    const opt = await call('POST /api/auth/passkey/options');
    return call('POST /api/auth/passkey/verify', key.signIn(opt.data.publicKey.challenge));
  };
  return { signIn, started, call };
}

async function passkeyLimitChecks({ check }) {
  await check('site mode (KF3-3): on the demo, passkey sign-ins from one address are slowed down the same as password sign-ins', async () => {
    const { signIn, started } = passkeyWorld({ demo: true });
    const statuses = [];
    for (let i = 0; i < 40 && !statuses.includes(429); i++) statuses.push((await signIn()).status);
    assert.ok(statuses.includes(429), `no limit after ${statuses.length} sign-ins`);
    assert.ok(started.length <= 30, `${started.length} sessions started`);
  });
  await check('site mode (KF3-3): on the real site the demo sign-in limit does not apply to passkeys', async () => {
    const { signIn, started } = passkeyWorld({ demo: false });
    for (let i = 0; i < 35; i++) assert.equal((await signIn()).status, 200);
    assert.equal(started.length, 35);
  });
  await check('site mode (KF3-3): signing out a session that is not there writes nothing, and on the demo a sign-out waits for one write', async () => {
    const { createSessionStore } = require('../../server/lib/session');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-kf3-sessions-'));
    try {
      const realFile = path.join(base, 'real.json');
      const real = createSessionStore({ ttlHours: 8, file: realFile });
      real.destroy('not-a-session');
      assert.equal(fs.existsSync(realFile), false, 'real: nothing to sign out');
      const t = real.create('u-1');
      fs.rmSync(realFile, { force: true });
      real.destroy(t);
      assert.equal(fs.existsSync(realFile), true, 'real: a sign-out is saved at once');
      real.close();
      const demoFile = path.join(base, 'demo.json');
      const demo = createSessionStore({ ttlHours: 8, file: demoFile, sharedAccount: (id) => id.startsWith('demo-'), maxTotal: 10 });
      for (let i = 0; i < 20; i++) demo.destroy(`stale-${i}`);
      const kept = demo.create('u-made-1');
      const gone = demo.create('u-made-2');
      demo.destroy(gone);
      assert.equal(demo.get(gone), null);
      assert.equal(fs.existsSync(demoFile), false, 'demo: no write for each sign-out');
      demo.close();
      const rows = JSON.parse(fs.readFileSync(demoFile, 'utf8')).sessions;
      assert.deepEqual(rows.map((r) => r[1]), ['u-made-1']);
      assert.ok(kept);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

async function kf3Checks({ check, root }) {
  await restoreMarkerChecks({ check, root });
  await jobsStopChecks({ check, root });
  await passkeyLimitChecks({ check, root });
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
  kf3Checks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { siteHostKf3Checks: kf3Checks, passkeyWorld };
