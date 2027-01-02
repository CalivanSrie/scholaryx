// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const within = (work, ms, what) => {
  let timer = null;
  const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what}: nothing after ${ms} ms`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};
const until = async (what, seen, ms = 15000) => {
  const end = Date.now() + ms;
  while (!(await seen())) {
    if (Date.now() > end) throw new Error(`${what}: not seen after ${ms} ms`);
    await sleep(25);
  }
};

async function quietly(fn) {
  const { warn } = console;
  const said = [];
  console.warn = (...args) => said.push(args.join(' '));
  try {
    return await fn(said);
  } finally {
    console.warn = warn;
  }
}

async function inFolder(name, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `scx-${name}-`));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function holdLock(root, file) {
  const code = `const { withFileLock } = require(${JSON.stringify(path.join(root, 'server/lib/file-lock'))});
    withFileLock(process.argv[1], () => {
      require('node:fs').writeSync(1, 'held');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50000);
    });`;
  const child = spawn(process.execPath, ['-e', code, file], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  const ended = new Promise((resolve) => { child.on('exit', resolve); });
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', () => reject(new Error('the holder ended early')));
    child.stdout.once('data', resolve);
  });
  return async () => {
    child.kill('SIGKILL');
    await ended;
  };
}

function settingsOf(dir, waitMs = 200) {
  const { createSettings } = require('../../server/lib/settings');
  const settings = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} }, lock: { waitMs } });
  settings.follow();
  return settings;
}

async function withoutKeys(names, fn) {
  const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const n of names) delete process.env[n];
  try {
    return await fn();
  } finally {
    for (const n of names) {
      if (before[n] === undefined) delete process.env[n];
      else process.env[n] = before[n];
    }
  }
}

async function lockChecks({ check, root }) {
  await check('several processes: settings and secrets are never written while another process holds their lock; the change is refused with 503 and a time to try again', () => inFolder('lock-save', (dir) => withoutKeys(['SCX_MAIL_FROM'], () => quietly(async () => {
    const s = settingsOf(dir);
    s.saveOverrides({ first: 1 });
    s.setSecret('SCX_MAIL_FROM', 'one@example.org');
    const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
    const kept = [read('settings.json'), read('secrets.env')];
    const refused = (work) => assert.throws(work, (err) => err.status === 503 && err.code === 'settings_busy' && err.retryAfter > 0);
    const free = [await holdLock(root, path.join(dir, 'settings.json.lock')), await holdLock(root, path.join(dir, 'secrets.env.lock'))];
    try {
      refused(() => s.saveOverrides({ first: 2 }));
      refused(() => s.setSecret('SCX_MAIL_FROM', 'two@example.org'));
      refused(() => s.deleteSecret('SCX_MAIL_FROM'));
      assert.deepEqual([read('settings.json'), read('secrets.env')], kept, 'nothing was written');
      assert.deepEqual([s.getOverrides().first, s.secret('SCX_MAIL_FROM')], [1, 'one@example.org'], 'and nothing changed in memory');
    } finally {
      for (const stop of free) await stop();
    }
    s.saveOverrides({ first: 2 });
    s.setSecret('SCX_MAIL_FROM', 'two@example.org');
    assert.equal(JSON.parse(read('settings.json')).first, 2, 'the lock of the ended process is taken over');
    assert.ok(read('secrets.env').includes('two@example.org'));
  }))));

  await check('several processes: an entry of the change history made while another process holds the history is not written into the chain without the lock, waits in a sealed file and joins the chain later, once', () => inFolder('lock-audit', (dir) => withoutKeys(['SCX_AUDIT_KEY'], () => quietly(async () => {
    const s = settingsOf(dir);
    const log = path.join(dir, 'admin-audit.log');
    const names = () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.action === 'try').map((e) => e.name);
    const waiting = () => fs.readdirSync(dir).filter((f) => f.endsWith('.wait'));
    s.audit({ action: 'try', name: 'before' });
    const kept = fs.readFileSync(log, 'utf8');
    const free = await holdLock(root, `${log}.lock`);
    try {
      s.audit({ action: 'try', name: 'first' });
      s.audit({ action: 'try', name: 'second' });
      assert.equal(fs.readFileSync(log, 'utf8'), kept, 'the chain is not touched without the lock');
      assert.equal(waiting().length, 2);
      assert.equal(s.verifyAudit().ok, true, 'the history can still be checked');
    } finally {
      await free();
    }
    const [one] = waiting().sort();
    const copy = fs.readFileSync(path.join(dir, one), 'utf8');
    settingsOf(dir).audit({ action: 'try', name: 'after' });
    assert.deepEqual(names(), ['before', 'first', 'second', 'after'], 'another process took them in');
    assert.deepEqual(waiting(), []);
    fs.writeFileSync(path.join(dir, one), copy);
    s.audit({ action: 'try', name: 'later' });
    assert.deepEqual(names(), ['before', 'first', 'second', 'after', 'later'], 'one that was already taken in is not added again');
    fs.writeFileSync(path.join(dir, one), copy.replace(/"waited\\":\\"[0-9a-f]{8}/, '"waited\\":\\"00000000').replace('first', 'forged'));
    s.audit({ action: 'try', name: 'end' });
    const forged = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.name === 'forged');
    assert.equal(forged.unsealed, true, 'one changed on the disk is marked');
    const end = s.verifyAudit();
    assert.equal(end.ok, true, end.reason);
  }))));

  await check('several processes: an entry of the change history is kept when its file cannot be written for a moment', () => inFolder('lock-audit-disk', (dir) => withoutKeys(['SCX_AUDIT_KEY'], () => quietly(async () => {
    const { createSettings } = require('../../server/lib/settings');
    const s = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
    s.audit({ action: 'try', name: 'one' });
    const append = fs.appendFileSync;
    fs.appendFileSync = () => { throw Object.assign(new Error('EBUSY: file in use'), { code: 'EBUSY' }); };
    try {
      s.audit({ action: 'try', name: 'two' });
    } finally {
      fs.appendFileSync = append;
    }
    s.audit({ action: 'try', name: 'three' });
    assert.deepEqual(s.readAudit(10).filter((e) => e.action === 'try').map((e) => e.name).reverse(), ['one', 'two', 'three']);
    assert.equal(s.verifyAudit().ok, true);
  }))));

  await check('several processes: a process whose lock was taken over while it stood still is told so before it writes', () => inFolder('lock-lost', async (dir) => {
    const { withFileLock } = require('../../server/lib/file-lock');
    const file = path.join(dir, 'a.lock');
    let wrote = false;
    assert.throws(() => withFileLock(file, (still) => {
      still();
      fs.renameSync(file, `${file}.old`);
      fs.writeFileSync(file, '1\nelsewhere\n');
      still();
      wrote = true;
    }), (err) => err.code === 'lock_busy');
    assert.equal(wrote, false);
    assert.equal(fs.existsSync(file), true, 'the lock of the new holder stays');
  }));
}

const never = () => new Promise(() => {});

function runsDb() {
  return require('../../server/db/adapters/ops-json')({ data: {}, persist: async () => {} });
}

async function jobTimeChecks({ check }) {
  await check('jobs: a job that never ends is given up after its longest time: it is recorded as failed, told to stop, and another process may run it', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const db = runsDb();
    const said = [];
    const log = { warn: (m) => said.push(m) };
    const a = createJobs({ start: false, db, holder: 'a', log, longestMs: 60, stopWaitMs: 50 });
    const b = createJobs({ start: false, db, holder: 'b', log, stopWaitMs: 50 });
    let told = null;
    a.every('try.long', { minutes: 5 }, ({ signal } = {}) => {
      told = signal;
      return never();
    });
    b.every('try.long', { minutes: 5 }, () => ({ done: true }));
    const out = await within(a.run('try.long'), 5000, 'the job that never ends');
    assert.equal(out.lastOk, false);
    assert.match(out.lastError, /not finished after/);
    assert.equal(told.aborted, true, 'the job itself is told');
    assert.equal((await b.run('try.long')).lastOk, true, 'the right to run is free again');
    assert.equal((await within(a.run('try.long'), 5000, 'the second run')).lastOk, false);
    assert.deepEqual(await a.run('try.long'), { skipped: 'never_ended' }, 'runs that never end do not pile up');
    assert.equal(await a.stop(), false, 'work left behind still counts as under way when the site closes');
    await b.stop();
  });

  await check('jobs: work left behind by a run that was given up is refused by the database from then on; other work and what it began before are not', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const { stopLeftBehind } = require('../../server/db/pool');
    const { sweepEvery } = require('../../server/lib/timers');
    const asked = [];
    const pool = stopLeftBehind({
      query: async (text) => { asked.push(text); return { rows: [] }; },
      connect: async () => { asked.push('connect'); return {}; },
    });
    const jobs = createJobs({ start: false, db: runsDb(), holder: 'a', log: { warn() {} }, longestMs: 60, stopWaitMs: 50 });
    const later = [];
    let sweep = null;
    jobs.every('try.behind', { minutes: 5 }, async () => {
      await pool.query('before');
      sweep = sweepEvery(() => pool.query('sweep').catch((err) => later.push(err.message)), 40);
      await sleep(250);
      for (const work of [() => pool.query('after'), () => pool.connect()]) later.push(await work().then(() => 'answered', (err) => err.message));
      later.push(await new Promise((resolve) => { pool.query('after', (err) => resolve(err ? err.message : 'answered')); }));
    });
    const out = await within(jobs.run('try.behind'), 5000, 'the job left behind');
    assert.equal(out.lastOk, false);
    await pool.query('other work');
    await until('the work left behind went on', () => later.length >= 3);
    clearInterval(sweep);
    assert.deepEqual([...new Set(later)], ['this run was given up, so it may not use the database any more']);
    assert.equal(later.length, 3, 'a sweep started during the run keeps going');
    assert.deepEqual([...new Set(asked)].sort(), ['before', 'other work', 'sweep']);
    await jobs.stop();
  });

  await check('jobs: a counter put around the query of every pool after a pool was opened sees what that pool asks', async () => {
    const { stopLeftBehind } = require('../../server/db/pool');
    class Pool {
      async query(text) { return `answer to ${text}`; }

      async connect() { return this; }
    }
    const pool = stopLeftBehind(new Pool());
    const plain = Pool.prototype.query;
    const counted = [];
    Pool.prototype.query = function counting(text) { counted.push(text); return plain.call(this, text); };
    assert.equal(await pool.query('one'), 'answer to one');
    Pool.prototype.query = plain;
    assert.equal(await pool.query('two'), 'answer to two');
    assert.deepEqual(counted, ['one']);
    assert.equal(await pool.connect(), pool);
  });

  await check('jobs: a job whose right to run went to another process, or could not be kept, is told to stop and counts as failed', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    for (const [way, reason] of [['taken', /another process took over/], ['down', /could not be kept/]]) {
      const db = runsDb();
      const { renewJobRun } = db;
      let renewed = 0;
      db.renewJobRun = async (...args) => {
        renewed += 1;
        if (renewed < 3) return renewJobRun(...args);
        if (way === 'down') throw new Error('no database');
        return false;
      };
      const jobs = createJobs({ start: false, db, holder: 'a', log: { warn() {} }, renewMs: 20, leaseMs: 100, stopWaitMs: 50 });
      let told = null;
      jobs.every('try.lost', { minutes: 5 }, ({ signal } = {}) => {
        told = signal;
        return never();
      });
      const out = await within(jobs.run('try.lost'), 5000, way);
      assert.equal(out.lastOk, false, way);
      assert.match(out.lastError, reason);
      assert.equal(told.aborted, true, way);
      await jobs.stop();
    }
  });

  await check('jobs: a job that ends in time keeps its result, and a longest time that is no whole number of minutes is refused', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const jobs = createJobs({ start: false, log: { warn() {} }, longestMs: 5000 });
    jobs.every('try.short', { minutes: 5 }, async () => ({ n: 3 }));
    assert.deepEqual((await jobs.run('try.short')).lastResult, { n: 3 });
    assert.throws(() => jobs.every('try.bad', { minutes: 5, maxMinutes: 0 }, () => {}), /longest time/);
    assert.equal(await jobs.stop(), true);
  });
}

const FOLLOW = (root, dir) => `require(${JSON.stringify(path.join(root, 'server/lib/settings'))}).createSettings({ appConfig: {}, envState: { dir: ${JSON.stringify(dir)}, file: ${JSON.stringify(path.join(dir, 'secrets.env'))}, external: new Set(), fileValues: {} } }).follow();`;

function runNode(code, args = [], env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    child.stderr.on('data', (d) => { text += d; });
    child.on('error', reject);
    child.on('exit', (status) => (status === 0 ? resolve(text) : reject(new Error(`exit ${status}: ${text.slice(-800)}`))));
  });
}

async function sharedStoreChecks({ check, root }) {
  await check('several processes: what four processes keep in one private file at the same moment is all there, also entries they add to one list', () => inFolder('store-four', async (dir) => {
    const file = path.join(dir, 'shared.json');
    const code = `${FOLLOW(root, dir)}
      const { createPrivateStore, flushStoresIn } = require(${JSON.stringify(path.join(root, 'server/lib/private-store'))});
      const me = process.argv[1];
      const store = createPrivateStore(${JSON.stringify(file)}, { saveDelayMs: 5 });
      (async () => {
        for (let i = 0; i < 25; i += 1) {
          store.set(me + i, i);
          store.set('list', [{ id: me + i, n: i }, ...(store.get('list') || [])]);
          await new Promise((r) => setTimeout(r, i % 4));
        }
        flushStoresIn(${JSON.stringify(dir)});
      })();`;
    await Promise.all(['a', 'b', 'c', 'd'].map((me) => runNode(code, [me])));
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.keys(saved).length, 101, 'every key');
    assert.equal(new Set(saved.list.map((x) => x.id)).size, 100, 'every entry of the list');
    assert.equal(saved.list.length, 100, 'and none twice');
    assert.deepEqual(fs.readdirSync(dir), ['shared.json']);
  }));

  await check('several processes: a change waiting to be saved is put on top of what another process saved meanwhile: removed entries stay removed, changed ones keep the change', () => inFolder('store-merge', async (dir) => {
    const { createPrivateStore } = require('../../server/lib/private-store');
    settingsOf(dir);
    const file = path.join(dir, 'rows.json');
    const [a, b] = [createPrivateStore(file, { saveDelayMs: 60000 }), createPrivateStore(file, { saveDelayMs: 60000 })];
    a.set('rows', [{ id: 'new', v: 1 }, { id: 'mid', v: 1 }, { id: 'old', v: 1 }]);
    a.set('gone', 1);
    a.set('kept', 1);
    a.flush();
    b.set('rows', b.get('rows').filter((r) => r.id !== 'old').map((r) => (r.id === 'mid' ? { ...r, v: 2 } : r)));
    b.delete('gone');
    a.set('rows', [{ id: 'newest', v: 1 }, ...a.get('rows')]);
    a.set('late', 1);
    a.flush();
    b.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(saved.rows, [{ id: 'newest', v: 1 }, { id: 'new', v: 1 }, { id: 'mid', v: 2 }]);
    assert.deepEqual([saved.gone, saved.kept, saved.late], [undefined, 1, 1]);
    assert.deepEqual(a.get('rows'), saved.rows, 'the first process reads the result');
  }));

  await check('several processes: an entry that another process saves between the moment a list is read and the moment it is written back is not lost', () => inFolder('store-between', async (dir) => {
    const { createPrivateStore } = require('../../server/lib/private-store');
    settingsOf(dir);
    const file = path.join(dir, 'rows.json');
    const [a, b] = [createPrivateStore(file, { saveDelayMs: 60000 }), createPrivateStore(file, { saveDelayMs: 60000 })];
    a.set('rows', [{ id: 'first' }, { id: 'done' }]);
    a.flush();
    const read = a.get('rows');
    b.set('rows', [{ id: 'theirs' }, ...b.get('rows')]);
    b.flush();
    a.set('rows', [{ id: 'mine' }, ...read.filter((r) => r.id !== 'done')]);
    a.flush();
    const ids = () => JSON.parse(fs.readFileSync(file, 'utf8')).rows.map((r) => r.id).sort();
    assert.deepEqual(ids(), ['first', 'mine', 'theirs']);
    const same = fs.statSync(file);
    b.get('rows');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"mine"', '"ours"'));
    fs.utimesSync(file, same.atime, same.mtime);
    b.set('other', 1);
    b.flush();
    assert.deepEqual(ids(), ['first', 'ours', 'theirs'], 'also when the file looks unchanged: same size and time');
  }));

  await check('several processes: a private file whose lock is held is not written, and its change is saved once the lock is free', () => inFolder('store-held', (dir) => quietly(async () => {
    const { createPrivateStore } = require('../../server/lib/private-store');
    settingsOf(dir);
    const file = path.join(dir, 'kept.json');
    const store = createPrivateStore(file, { saveDelayMs: 10 });
    store.set('a', 1);
    store.flush();
    const kept = fs.readFileSync(file, 'utf8');
    const free = await holdLock(root, `${file}.lock`);
    try {
      store.set('b', 2);
      store.flush();
      assert.equal(fs.readFileSync(file, 'utf8'), kept);
      assert.equal(store.get('b'), 2, 'the change is still there');
    } finally {
      await free();
    }
    await until('the change is saved', () => JSON.parse(fs.readFileSync(file, 'utf8')).b === 2);
  })));
}

async function sharedQueueChecks({ check, root }) {
  const { fakeSmtp } = require('./mail');
  const { createMailer } = require('../../server/lib/mailer');
  const envOf = (own) => ({
    SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${own.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'no-reply@example.ac.th',
    SCX_MAIL_MAX_PER_HOUR: '1000', SCX_MAIL_MAX_SECURITY_PER_HOUR: '1000', SCX_MAIL_MAX_PER_ADDRESS: '100',
  });
  const item = (id, to, more = {}) => ({ id, at: new Date().toISOString(), tries: 0, msg: { to, subject: id, text: id, html: '' }, ...more });

  await check('several processes: security notices queued by three processes at the same moment all go out, each exactly once, also those that were waiting when all three started', () => inFolder('queue-three', async (dir) => {
    const own = await fakeSmtp({ acceptDelayMs: 15 });
    try {
      const file = path.join(dir, 'mail-queue.json');
      fs.writeFileSync(file, JSON.stringify({ items: Array.from({ length: 12 }, (_, i) => item(`w${i}`, `w${i}@example.org`)) }));
      const code = `${FOLLOW(root, dir)}
        const { createMailer } = require(${JSON.stringify(path.join(root, 'server/lib/mailer'))});
        console.warn = () => {};
        const me = process.argv[1];
        const mailer = createMailer(process.env, { queueFile: ${JSON.stringify(file)} });
        (async () => {
          for (let i = 0; i < 12; i += 1) {
            mailer.send({ to: me + i + '@example.org', subject: me + i, text: 't' }, { pool: 'security' });
            await new Promise((r) => setTimeout(r, 5));
          }
          const end = Date.now() + 40000;
          while (mailer.waiting() && Date.now() < end) {
            await mailer.retry();
            await new Promise((r) => setTimeout(r, 50));
          }
          process.exit(0);
        })();`;
      await Promise.all(['a', 'b', 'c'].map((me) => runNode(code, [me], { ...process.env, ...envOf(own) })));
      const got = own.mails.map((m) => m.to).sort();
      const wanted = ['a', 'b', 'c', 'w'].flatMap((me) => Array.from({ length: 12 }, (_, i) => `${me}${i}@example.org`)).sort();
      assert.deepEqual(got, wanted, 'every notice once');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).items, []);
    } finally {
      own.server.close();
    }
  }));

  await check('several processes: a notice another process is sending is left alone; when that process never finishes, it goes out later', () => inFolder('queue-claim', (dir) => quietly(async () => {
    const own = await fakeSmtp();
    try {
      settingsOf(dir);
      const file = path.join(dir, 'mail-queue.json');
      const at = (ms) => new Date(Date.now() + ms).toISOString();
      fs.writeFileSync(file, JSON.stringify({ items: [
        item('busy', 'busy@example.org', { claim: { by: 'other:1:aa', until: at(60000) } }),
        item('left', 'left@example.org', { claim: { by: 'other:2:bb', until: at(-1000) } }),
      ] }));
      const mailer = createMailer(envOf(own), { queueFile: file });
      await mailer.retry();
      assert.deepEqual(own.mails.map((m) => m.to), ['left@example.org']);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).items.map((i) => i.id), ['busy']);
    } finally {
      own.server.close();
    }
  })));

  await check('several processes: a notice made while the queue file is held is not lost, and none is sent while it cannot be marked as being sent', () => inFolder('queue-held', (dir) => quietly(async () => {
    const own = await fakeSmtp();
    try {
      settingsOf(dir);
      const file = path.join(dir, 'mail-queue.json');
      const mailer = createMailer(envOf(own), { queueFile: file });
      const free = await holdLock(root, `${file}.lock`);
      try {
        mailer.send({ to: 'a@example.org', subject: 's', text: 't' }, { pool: 'security' });
        await mailer.retry();
        assert.equal(own.mails.length, 0);
        assert.equal(mailer.waiting(), 1);
        assert.equal(fs.existsSync(file), false, 'the file is not written without its lock');
      } finally {
        await free();
      }
      await mailer.retry();
      assert.deepEqual(own.mails.map((m) => m.to), ['a@example.org']);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).items, []);
    } finally {
      own.server.close();
    }
  })));

  await check('mail: at most four letters are on their way at once, a reset link goes before the others that wait, a full line is said, and a security notice does not wait in it', async () => {
    const { fakeSmtp } = require('./mail');
    const own = await fakeSmtp({ acceptDelayMs: 150 });
    let started = 0;
    let most = 0;
    own.server.on('connection', () => {
      started += 1;
      most = Math.max(most, started - own.mails.length);
    });
    try {
      const mailer = createMailer({ ...envOf(own), SCX_MAIL_MAX_PER_SENDER: '100' }, { waitingMost: 9 });
      const letter = (who) => ({ to: `${who}@example.org`, subject: who, text: 't' });
      const all = Array.from({ length: 12 }, (_, i) => mailer.sendNow(letter(`g${i}`)));
      all.push(mailer.sendNow(letter('reset'), { pool: 'account' }));
      await assert.rejects(mailer.sendNow(letter('late')), /mail_busy/);
      const notice = mailer.sendNow(letter('notice'), { pool: 'security' });
      await within(Promise.all([...all, notice]), 10000, 'the letters');
      const order = own.mails.map((m) => m.to.replace(/^<|>$/g, '').split('@')[0]);
      assert.equal(order.length, 14);
      assert.ok(most <= 5, `${most} letters on their way at once`);
      assert.ok(order.indexOf('reset') < 9 && order.indexOf('notice') < 5, order.join(' '));
      const next = mailer.sendNow(letter('after'));
      await within(next, 5000, 'a letter after the rush');
    } finally {
      own.server.close();
    }
  });

  await check('mail: a mail server that keeps answering without ever finishing is left after the longest time of one delivery', async () => {
    const sockets = new Set();
    const slow = require('node:net').createServer((socket) => {
      sockets.add(socket);
      const timer = setInterval(() => socket.write('220-wait\r\n'), 20);
      socket.on('error', () => {});
      socket.on('close', () => { clearInterval(timer); sockets.delete(socket); });
    });
    await new Promise((resolve) => { slow.listen(0, '127.0.0.1', resolve); });
    try {
      const mailer = createMailer(envOf({ port: slow.address().port }), { longestMs: 300 });
      await assert.rejects(within(mailer.sendNow({ to: 'a@example.org', subject: 's', text: 't' }), 5000, 'the delivery'), /SMTP took too long/);
    } finally {
      for (const socket of sockets) socket.destroy();
      slow.close();
    }
  });
}

async function fileChecks({ check, root }) {
  const http = require('node:http');
  const zlib = require('node:zlib');
  const fsp = require('node:fs/promises');
  const st = require(path.join(root, 'server', 'lib', 'static.js'));

  async function served(dir, fn) {
    const server = http.createServer((req, res) => {
      const send = req.url.startsWith('/m/') ? st.sendMedia : st.sendFile;
      send(req, res, path.join(dir, req.url.slice(3))).then((sent) => { if (sent === false) { res.writeHead(404); res.end(); } }, () => res.destroy());
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      return await fn((url, headers = {}) => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: server.address().port, path: url, headers, agent: false }, (res) => {
          const parts = [];
          res.on('data', (d) => parts.push(d));
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
          res.on('error', reject);
        }).on('error', reject);
      }));
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
    }
  }

  await check('files: the file that was looked at is the file that is sent, also when another one takes its name at that moment, and every one is closed again', () => inFolder('one-open', async (dir) => {
    const kinds = { 'a.css': 'b{}'.repeat(1000), 'b.png': 'first'.repeat(1000), 'c.webm': 'clip!'.repeat(1000), 'd.txt': '' };
    for (const [name, text] of Object.entries(kinds)) fs.writeFileSync(path.join(dir, name), text);
    fs.mkdirSync(path.join(dir, 'folder'));
    const { open } = fsp;
    const handles = [];
    const looked = new Set();
    const swap = (file) => {
      if (looked.has(file) || !Object.hasOwn(kinds, path.basename(file))) return;
      looked.add(file);
      fs.renameSync(file, `${file}.before`);
      fs.writeFileSync(file, 'other file of another length');
    };
    const { stat } = fsp;
    fsp.open = async (file, ...rest) => {
      const handle = await open(file, ...rest);
      handles.push(handle);
      swap(String(file));
      return handle;
    };
    fsp.stat = async (file, ...rest) => {
      const out = await stat(file, ...rest);
      swap(String(file));
      return out;
    };
    try {
      await served(dir, async (get) => {
        for (const [url, name] of [['/f/a.css', 'a.css'], ['/f/b.png', 'b.png'], ['/m/c.webm', 'c.webm'], ['/f/d.txt', 'd.txt']]) {
          const got = await get(url, { 'accept-encoding': 'gzip' });
          assert.equal(got.status, 200, url);
          const body = got.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(got.body) : got.body;
          assert.equal(body.toString(), kinds[name], url);
        }
        const again = await get('/m/c.webm');
        assert.equal(again.body.toString(), 'other file of another length');
        assert.equal((await get('/m/c.webm', { range: 'bytes=6-9' })).body.toString(), 'file');
        assert.equal((await get('/m/c.webm', { range: 'bytes=900-' })).status, 416);
        assert.equal((await get('/m/c.webm', { 'if-none-match': again.headers.etag })).status, 304);
        for (const url of ['/f/none.css', '/f/folder', '/m/folder']) assert.equal((await get(url)).status, 404, url);
      });
      assert.ok(handles.length >= 8, `${handles.length} opened`);
      await until('every file closed', () => handles.every((h) => h.fd === -1), 3000);
    } finally {
      fsp.open = open;
      fsp.stat = stat;
    }
  }));

  await check('files: one page at a time is packed, so many pages at once leave room for reading files, and with too many waiting a page goes out unpacked', async () => {
    const { createTurns } = require(path.join(root, 'server', 'lib', 'turns.js'));
    const turns = createTurns({ atOnce: 2, waitingMost: 3 });
    let inside = 0;
    let most = 0;
    const done = [];
    const work = (name) => async () => {
      inside += 1;
      most = Math.max(most, inside);
      await sleep(10);
      inside -= 1;
      done.push(name);
      if (name === 'c') throw new Error('c failed');
    };
    const all = ['a', 'b', 'c', 'd'].map((name) => turns.run(work(name)));
    all.push(turns.run(work('first'), { first: true }));
    await assert.rejects(turns.run(work('late')), /busy/);
    const out = await Promise.allSettled(all);
    assert.deepEqual(out.map((o) => o.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
    assert.deepEqual([most, turns.inside(), turns.waiting(), done.indexOf('first') < done.indexOf('d')], [2, 0, 0, true]);

    const page = 'ข้อความของหน้า '.repeat(20000);
    const sent = [];
    const answer = () => ({ getHeader() {}, writeHead(status, headers) { this.headers = headers; }, end(body) { sent.push([this.headers['Content-Encoding'] || '', body]); } });
    await Promise.all(Array.from({ length: 60 }, () => st.sendText({ method: 'GET', headers: { 'accept-encoding': 'br' } }, answer(), 200, {}, page)));
    const packed = sent.filter(([encoding]) => encoding === 'br');
    const plain = sent.filter(([encoding]) => !encoding);
    assert.deepEqual([packed.length, plain.length], [21, 39]);
    assert.equal(zlib.brotliDecompressSync(packed[20][1]).toString(), page);
    assert.equal(plain[0][1].toString(), page);
  });
}

async function concurrencyChecks({ check, root }) {
  await fileChecks({ check, root });
  await lockChecks({ check, root });
  await jobTimeChecks({ check });
  await sharedStoreChecks({ check, root });
  await sharedQueueChecks({ check, root });
}

module.exports = { concurrencyChecks, holdLock, inFolder, quietly, until, within, sleep, never, runsDb, settingsOf };
