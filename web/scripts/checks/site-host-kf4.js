'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { hostWorld } = require('./site-host-fixes');
const { passkeyWorld } = require('./site-host-kf3');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { log() {}, warn() {}, error() {} };

async function until(what, test, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `scx-kf4-${tag}-`));
}

function gate() {
  let open;
  const shut = new Promise((r) => { open = r; });
  return { shut, open: () => open() };
}

async function lateJobChecks({ check }) {
  await check('site mode (KF4-1): stopping the jobs says whether a job is still running past the wait, and tells when it ends', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const jobs = createJobs({ privateDir: '', start: false, log: quiet, stopWaitMs: 100 });
    const g = gate();
    jobs.every('demo.long', { minutes: 5 }, () => g.shut);
    const running = jobs.run('demo.long');
    assert.equal(await jobs.stop(), false, 'a job outlasted the wait');
    let ended = false;
    const settled = jobs.settled().then(() => { ended = true; });
    await sleep(30);
    assert.equal(ended, false, 'still running');
    g.open();
    await settled;
    await running;
    assert.equal(ended, true);
    const idle = createJobs({ privateDir: '', start: false, log: quiet, stopWaitMs: 100 });
    idle.every('demo.quick', { minutes: 5 }, async () => sleep(10));
    idle.run('demo.quick');
    assert.equal(await idle.stop(), true, 'the job ended within the wait');
  });

  await check('site mode (KF4-1): a json database that was closed writes nothing more, so a late job cannot put old data back over a reset demo', async () => {
    const { createDb } = require('../../server/db');
    const dir = tempDir('db');
    try {
      const file = path.join(dir, 'db.json');
      fs.writeFileSync(file, JSON.stringify({ users: [{ id: 'u-1', studentId: 's1', name: 'Before', role: 'student', active: true }] }));
      const db = await createDb({ adapter: 'json', json: { file } }, { root: dir });
      await db.close();
      const restored = JSON.stringify({ users: [{ id: 'u-1', studentId: 's1', name: 'Restored', role: 'student', active: true }] });
      fs.writeFileSync(file, restored);
      await assert.rejects(() => db.updateUser('u-1', { name: 'Late job' }));
      await sleep(50);
      assert.equal(fs.readFileSync(file, 'utf8'), restored);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('site mode (KF4-1): closing a data set with a job still running hands back a promise that ends with the job and saves what the job left waiting', async () => {
    const { closeSiteParts } = require('../../server/lib/site-close');
    const { createJobs } = require('../../server/lib/jobs');
    const { createPrivateStore } = require('../../server/lib/private-store');
    const dir = tempDir('close');
    try {
      const store = createPrivateStore(path.join(dir, 'grade-reminders.json'), { saveDelayMs: 60000 });
      const jobs = createJobs({ privateDir: dir, start: false, log: quiet, stopWaitMs: 100 });
      const g = gate();
      jobs.every('grades.remind', { minutes: 5 }, async () => {
        await g.shut;
        store.set('late', 1);
      });
      jobs.run('grades.remind');
      const out = await closeSiteParts({ jobs, privateDir: dir });
      assert.ok(out.lingering && typeof out.lingering.then === 'function', 'the late job is reported');
      g.open();
      await out.lingering;
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'grade-reminders.json'), 'utf8')), { late: 1 });
      const none = await closeSiteParts({ jobs: createJobs({ privateDir: '', start: false, log: quiet }), privateDir: dir });
      assert.equal(none.lingering, undefined);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function resetWaitChecks({ check, root }) {
  await check('site mode (KF4-1): a demo reset is not done while a job of the closed demo still runs, and is done once the job ends', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      await w.start();
      await until('the demo', () => w.up('demo'));
      const kept = '{"users":[],"before":true}';
      fs.writeFileSync(w.demo.json, kept);
      const g = gate();
      w.closeResult = (which) => (which === 'demo' ? { lingering: g.shut } : undefined);
      const before = w.lines.length;
      w.host.api.requestReset('owner');
      await until('the refused reset', () => w.lines.slice(before).some((l) => /demo reset: jobs_running/.test(l)));
      w.closeResult = null;
      assert.equal(fs.readFileSync(w.demo.json, 'utf8'), kept, 'the demo was not restored under the job');
      await until('the demo again', () => w.up('demo'));
      g.open();
      await until('the reset', () => !w.sm.readState().resetPending, 10000);
      assert.notEqual(fs.readFileSync(w.demo.json, 'utf8'), kept);
    });
  });
}

async function closeOrderChecks({ check }) {
  await check('site mode (KF4-2): closing a data set stops the jobs before the sessions, so a sign-out a running job makes is saved', async () => {
    const { closeSiteParts } = require('../../server/lib/site-close');
    const { createJobs } = require('../../server/lib/jobs');
    const { createSessionStore } = require('../../server/lib/session');
    const dir = tempDir('order');
    try {
      const file = path.join(dir, 'sessions.json');
      const sessions = createSessionStore({ ttlHours: 8, file });
      const token = sessions.create('u-synced');
      sessions.create('u-other');
      const jobs = createJobs({ privateDir: '', start: false, log: quiet });
      jobs.every('dirsync.run', { minutes: 5 }, async () => {
        await sleep(100);
        sessions.destroyUser('u-synced');
      });
      jobs.run('dirsync.run');
      await closeSiteParts({ jobs, sessions, privateDir: dir });
      const again = createSessionStore({ ttlHours: 8, file });
      assert.equal(again.get(token), null, 'the revoked session stays signed out');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sessions.map((r) => r[1]), ['u-other']);
      again.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

async function passkeyRefusalChecks({ check }) {
  await check('site mode (KF4-3): on the demo, a passkey sign-in refused by the sign-in limit is not counted as a failed sign-in', async () => {
    const { signIn, call, started } = passkeyWorld({ demo: true, loginPerAddress: 3 });
    for (let i = 0; i < 30; i++) assert.equal((await signIn()).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await signIn()).status, 429);
    assert.equal(started.length, 30);
    assert.equal((await call('POST /api/auth/passkey/options')).status, 200, 'no failures lockout');
  });
}

async function kf4Checks({ check, root }) {
  await lateJobChecks({ check, root });
  await resetWaitChecks({ check, root });
  await closeOrderChecks({ check, root });
  await passkeyRefusalChecks({ check, root });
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
  kf4Checks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { siteHostKf4Checks: kf4Checks };
