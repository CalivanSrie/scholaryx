// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startServer, send } = require('./fuzz-server');
const { testPort } = require('../lib/ports');
const { concurrencyChecks } = require('./concurrency-safety');

const hex = () => crypto.randomBytes(4).toString('hex');
const HOUR = 3600e3;
const LOGIN = { identifier: '64000001', password: 'scholaryx-demo' };
const quiet = { warn() {}, log() {} };

function settingsIn(dir) {
  const { createSettings } = require('../../server/lib/settings');
  const settings = createSettings({ appConfig: { features: { feedback: true } }, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
  settings.follow();
  return settings;
}

function finished(args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(text) : reject(new Error(`exit ${code}: ${text.slice(-600)}`))));
  });
}

async function settingsChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-state-'));
  const folder = () => fs.mkdtempSync(path.join(tmp, 's-'));
  try {
    await check('several processes: settings saved in one process are read by the others, and a save keeps what another process changed', () => {
      const dir = folder();
      const [a, b] = [settingsIn(dir), settingsIn(dir)];
      a.saveOverrides({ ...a.getOverrides(), features: { feedback: false } });
      assert.equal(b.refresh(), true);
      assert.equal(b.get().features.feedback, false);
      assert.equal(b.refresh(), false, 'nothing new');
      const old = b.getOverrides();
      a.saveOverrides({ ...a.getOverrides(), network: { apiPerAddress: 7 } });
      b.saveOverrides({ ...old, timetable: { currentTerm: '1/2570' } });
      a.refresh();
      assert.deepEqual(a.getOverrides(), { features: { feedback: false }, network: { apiPerAddress: 7 }, timetable: { currentTerm: '1/2570' } });
      const { network, ...rest } = a.getOverrides();
      a.saveOverrides(rest);
      assert.equal(network.apiPerAddress, 7);
      assert.equal(b.getOverrides().network, undefined, 'a setting taken away is gone in the others');
      assert.equal(fs.existsSync(path.join(dir, 'settings.json.lock')), false);
    });

    await check('several processes: a settings file that cannot be read changes nothing', () => {
      const dir = folder();
      const a = settingsIn(dir);
      a.saveOverrides({ features: { feedback: false } });
      const warn = console.warn;
      console.warn = () => {};
      try {
        for (const text of ['{"features":', '[]', 'null']) {
          fs.writeFileSync(path.join(dir, 'settings.json'), text);
          assert.equal(a.refresh(), false);
          assert.equal(a.get().features.feedback, false);
        }
      } finally {
        console.warn = warn;
      }
    });

    await check('several processes: settings saved at the same moment by four processes are all kept', async () => {
      const dir = folder();
      const code = `const { createSettings } = require(${JSON.stringify(path.join(root, 'server/lib/settings'))});
        const [dir, me] = process.argv.slice(1);
        const s = createSettings({ appConfig: {}, envState: { dir, file: dir + '/secrets.env', external: new Set(), fileValues: {} } });
        s.follow();
        for (let i = 0; i < 25; i += 1) s.saveOverrides({ ...s.getOverrides(), [me + i]: i });`;
      const ended = await Promise.allSettled(['a', 'b', 'c', 'd'].map((me) => finished(['-e', code, dir, me], { cwd: root })));
      assert.deepEqual(ended.filter((r) => r.reason).map((r) => r.reason.message), []);
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
      assert.equal(Object.keys(saved).length, 100);
    });

    const bare = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_')));
    const inProcess = (dir, me, body) => finished(['-e', `const { createSettings } = require(${JSON.stringify(path.join(root, 'server/lib/settings'))});
        const [dir, me] = process.argv.slice(1);
        const s = createSettings({ appConfig: {}, envState: { dir, file: dir + '/secrets.env', external: new Set(), fileValues: {} }, audit: { maxBytes: 6000, keepFiles: 100 } });
        s.follow();
        const log = console.log;
        console.log = () => {};
        ${body}`, dir, me], { cwd: root, env: bare }).then((text) => text.trim());
    const inFour = async (dir, body) => {
      const ended = await Promise.allSettled(['a', 'b', 'c', 'd'].map((me) => inProcess(dir, me, body)));
      assert.deepEqual(ended.filter((r) => r.reason).map((r) => r.reason.message), []);
      return ended.map((r) => r.value);
    };

    await check('several processes: the change history written by four processes at once stays whole, also when it goes on in a new file', async () => {
      const dir = folder();
      const wrong = await inFour(dir, `const wrong = [];
        for (let i = 0; i < 25; i += 1) {
          s.audit({ action: 'try', name: me + i });
          const v = s.verifyAudit();
          if (!v.ok) wrong.push(v.reason);
        }
        log(JSON.stringify(wrong));`);
      assert.deepEqual(wrong, ['[]', '[]', '[]', '[]'], 'no process sees a change nobody made');
      const files = fs.readdirSync(dir).filter((f) => /^admin-audit\..*log$/.test(f));
      const names = files.flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l))).filter((e) => e.action === 'try').map((e) => e.name);
      assert.equal(new Set(names).size, 100);
      assert.equal(names.length, 100);
      const end = JSON.parse(await inProcess(dir, 'x', 'log(JSON.stringify({ now: s.verifyAudit(), old: s.auditArchives() }));'));
      assert.equal(end.now.ok, true, end.now.reason);
      assert.equal(end.old.length, files.length - 1);
      assert.ok(end.old.length > 0);
      assert.ok(end.old.every((f) => f.state === 'intact'));
      const log = path.join(dir, 'admin-audit.log');
      fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(/"name":"[^"]+"/, '"name":"zz"'));
      assert.equal(JSON.parse(await inProcess(dir, 'x', 'log(JSON.stringify(s.verifyAudit()));')).ok, false, 'a real change is still found');
    });

    await check('several processes: secrets saved at the same moment are all kept, and a key made at the first start is the same for all', async () => {
      const dir = folder();
      const keys = await inFour(dir, `const names = { a: ['SCX_SMTP_URL', 'SCX_MAIL_FROM'], b: ['SCX_SSO_CLIENT_SECRET', 'SCX_TURNSTILE_SITE_KEY'], c: ['SCX_TURNSTILE_SECRET_KEY', 'SCX_ANTHROPIC_API_KEY'], d: ['SCX_DIRSYNC_MS_SECRET', 'SCX_DIRSYNC_GOOGLE_KEY'] };
        for (const name of ['SCX_FILES_KEY', 'SCX_FORM_KEY']) s.setSecret(name, require('node:crypto').randomBytes(32).toString('base64url'));
        for (const name of names[me]) s.setSecret(name, 'from-' + me);
        log(process.env.SCX_FILES_KEY + ' ' + process.env.SCX_FORM_KEY);`);
      assert.equal(new Set(keys).size, 1);
      const { parseEnv } = require('../../server/lib/settings');
      const saved = parseEnv(fs.readFileSync(path.join(dir, 'secrets.env'), 'utf8'));
      assert.equal(Object.values(saved).filter((v) => /^from-[a-d]$/.test(v)).length, 8);
      assert.equal(`${saved.SCX_FILES_KEY} ${saved.SCX_FORM_KEY}`, keys[0]);
    });

    await check('several processes: a secret saved or removed in one process is used by the others, and a key that locks data is never replaced or dropped', () => {
      const dir = folder();
      const NAMES = ['SCX_ANTHROPIC_API_KEY', 'SCX_SIGNING_KEY'];
      const [API, KEY] = NAMES;
      const before = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
      const file = path.join(dir, 'secrets.env');
      try {
        for (const n of NAMES) delete process.env[n];
        const [a, b] = [settingsIn(dir), settingsIn(dir)];
        a.setSecret(KEY, 'first-key');
        a.setSecret(API, 'one');
        delete process.env[API];
        b.refresh();
        assert.equal(b.secret(API), 'one');
        assert.throws(() => b.setSecret(KEY, 'second-key'), (e) => e.code === 'secret_locked');
        a.deleteSecret(API);
        process.env[API] = 'one';
        b.refresh();
        assert.equal(b.secret(API), '');
        fs.writeFileSync(file, 'SCX_MAIL_FROM_NOTE=kept\n');
        b.setSecret(API, 'two');
        const text = fs.readFileSync(file, 'utf8');
        for (const part of ['first-key', 'two', 'SCX_MAIL_FROM_NOTE']) assert.ok(text.includes(part), part);
        assert.equal(b.secret(KEY), 'first-key');
      } finally {
        for (const n of NAMES) {
          if (before[n] === undefined) delete process.env[n];
          else process.env[n] = before[n];
        }
      }
    });

    await check('several processes: a lock left by a process that was killed does not stop a save', () => {
      const { withFileLock } = require('../../server/lib/file-lock');
      const file = path.join(folder(), 'settings.json.lock');
      fs.writeFileSync(file, '');
      const old = new Date(Date.now() - 60000);
      fs.utimesSync(file, old, old);
      assert.equal(withFileLock(file, () => 'saved', { log: quiet }), 'saved');
      assert.equal(fs.existsSync(file), false);
      fs.writeFileSync(file, '');
      assert.throws(() => withFileLock(file, () => 'saved', { waitMs: 50, log: quiet }), (err) => err.code === 'lock_busy', 'no lock, no work');
      assert.equal(fs.existsSync(file), true, 'the lock of another process is left alone');
    });

    const lockModule = JSON.stringify(path.join(root, 'server/lib/file-lock'));
    const holder = (file, body) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', `const { withFileLock } = require(${lockModule});
        withFileLock(process.argv[1], () => { ${body} });`, file], { stdio: ['ignore', 'pipe', 'inherit'] });
      const ended = new Promise((done) => { child.on('exit', done); });
      child.on('error', reject);
      child.on('exit', () => reject(new Error('the holder ended early')));
      child.stdout.once('data', () => resolve({ child, ended }));
    });
    const HOLD = "require('node:fs').writeSync(1, 'held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0,";

    await check('several processes: a lock held for longer than four seconds by a process that still runs is waited for', async () => {
      const { withFileLock } = require('../../server/lib/file-lock');
      const file = path.join(folder(), 'admin-audit.log.lock');
      const done = `${file}.done`;
      const { ended } = await holder(file, `${HOLD} 5500); require('node:fs').writeFileSync(${JSON.stringify(done)}, '1');`);
      assert.equal(withFileLock(file, () => fs.existsSync(done), { log: quiet }), true, 'the work began only after the holder was done');
      assert.equal(await ended, 0);
      assert.equal(fs.existsSync(file), false);
    });

    await check('several processes: the lock of a process that was killed is free at once', async () => {
      const { withFileLock } = require('../../server/lib/file-lock');
      const file = path.join(folder(), 'admin-audit.log.lock');
      const { child, ended } = await holder(file, `${HOLD} 60000);`);
      child.kill('SIGKILL');
      await ended;
      assert.equal(fs.existsSync(file), true);
      const now = new Date();
      fs.utimesSync(file, now, now);
      const warned = [];
      assert.equal(withFileLock(file, () => 'saved', { waitMs: 1500, log: { warn: (m) => warned.push(m) } }), 'saved');
      assert.deepEqual(warned, []);
      assert.equal(fs.existsSync(file), false);
    });

    await check('several processes: a lock from before a restart with the same process number, and one held far too long, are cleared', async () => {
      const { withFileLock } = require('../../server/lib/file-lock');
      const file = path.join(folder(), 'admin-audit.log.lock');
      let own = '';
      withFileLock(file, () => { own = fs.readFileSync(file, 'utf8'); }, { log: quiet });
      assert.equal(own.split('\n')[0], String(process.pid));
      const warned = [];
      const save = () => withFileLock(file, () => 'saved', { waitMs: 1500, log: { warn: (m) => warned.push(m) } });
      fs.writeFileSync(file, own);
      assert.equal(save(), 'saved');
      fs.writeFileSync(file, own.replace(/^\d+/, String(process.ppid)));
      const old = new Date(Date.now() - 120000);
      fs.utimesSync(file, old, old);
      assert.equal(save(), 'saved');
      assert.deepEqual(warned, []);
      assert.deepEqual(fs.readdirSync(path.dirname(file)), []);
    });

    await check('several processes: a lock taken anew while another process judges the one left behind is not removed', async () => {
      const { withFileLock } = require('../../server/lib/file-lock');
      const file = path.join(folder(), 'admin-audit.log.lock');
      const done = `${file}.done`;
      const { child, ended } = await holder(file, `${HOLD} 60000);`);
      child.kill('SIGKILL');
      await ended;
      const read = fs.readFileSync;
      let next = null;
      fs.readFileSync = (name, ...rest) => {
        const text = read(name, ...rest);
        if (name !== file || next) return text;
        next = spawn(process.execPath, ['-e', `const { withFileLock } = require(${lockModule});
          withFileLock(process.argv[1], () => { ${HOLD} 1500); require('node:fs').writeFileSync(${JSON.stringify(done)}, '1'); });`, file], { stdio: ['ignore', 'ignore', 'inherit'] });
        const until = Date.now() + 20000;
        while (Date.now() < until) {
          try {
            if (read(file, 'utf8').startsWith(`${next.pid}\n`)) break;
          } catch {
            continue;
          }
        }
        return text;
      };
      try {
        assert.equal(withFileLock(file, () => fs.existsSync(done), { log: quiet }), true, 'the work began only after the new holder was done');
      } finally {
        fs.readFileSync = read;
      }
      assert.ok(next);
      assert.equal(next.exitCode ?? await new Promise((r) => { next.on('exit', r); }), 0);
      assert.equal(fs.existsSync(file), false);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function memoryChecks({ check }) {
  const { createSharedState } = require('../../server/lib/shared-state');
  const { createAccess } = require('../../server/lib/access');

  await check('several processes: a request that arrives while the rights are being read waits for a newer reading', async () => {
    const waiting = [];
    let stamps = 0;
    const seen = [];
    const db = { sharedStamps: () => new Promise((resolve, reject) => { stamps += 1; waiting.push({ resolve, reject }); }) };
    const fresh = createSharedState({ db, settings: { refresh() {} }, access: { reload: async () => seen.push('org') }, holds: { load: async () => seen.push('holds') } });
    const turn = () => new Promise((r) => { setImmediate(r); });
    const first = fresh();
    const late = [fresh(), fresh(), fresh()];
    await turn();
    assert.equal(stamps, 1);
    waiting[0].resolve({ org: '1', holds: '1' });
    await first;
    await turn();
    assert.equal(stamps, 2, 'the three that came later share one new reading');
    waiting[1].resolve({ org: '2', holds: '1' });
    await Promise.all(late);
    assert.deepEqual(seen, ['org', 'holds', 'org']);
    const failing = fresh();
    waiting[2].reject(new Error('no database'));
    await assert.rejects(failing, /no database/);
    const again = fresh();
    waiting[3].resolve({ org: '2', holds: '2' });
    await again;
    assert.deepEqual(seen, ['org', 'holds', 'org', 'holds']);
  });

  await check('several processes: a slow reading of the roles does not replace a newer one', async () => {
    const access = createAccess({});
    const units = [{ id: 'uni', kind: 'university', parentId: null, code: 'U', name: { en: 'U', th: 'U' }, active: true }];
    let release;
    const slow = { listOrgUnits: async () => units, listRoles: () => new Promise((r) => { release = () => r([{ id: 'old', name: {}, permissions: [] }]); }) };
    const quick = { listOrgUnits: async () => units, listRoles: async () => [{ id: 'new', name: {}, permissions: [] }] };
    const late = access.reload(slow);
    await access.reload(quick);
    release();
    await late;
    assert.ok(access.role('new'));
    assert.ok(!access.role('old'));
  });
}

async function liveChecks({ check, root }) {
  const { Client } = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const schema = `scx_state_${hex()}`;
  const url = new URL(process.env.SCX_DB_URL);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const admin = new Client({ connectionString: process.env.SCX_DB_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-state-live-'));
  let db = null;
  let server = null;
  try {
    const env = { SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'postgres', SCX_DB_URL: url.href, SCX_ADMISSIONS_DB_URL: '', SCX_JOBS: '0', SCX_PRIVATE_DIR: dir };
    await finished(['scripts/setup-postgres.js', '--demo'], { cwd: root, env: { ...process.env, ...env, SCX_SEED_FILE: require('../lib/fixtures').SAMPLE_SEED } });
    server = await startServer({ root, port: await testPort(), env });
    const conf = loadConfig().database;
    db = await createDb({ ...conf, adapter: 'postgres', postgres: { ...conf.postgres, url: url.href } }, { root });
    const headers = { Host: 'localhost', 'Content-Type': 'application/json' };
    const signedIn = await send(server.port, { method: 'POST', path: '/api/auth/login', body: LOGIN, headers, timeout: 30000 });
    assert.equal(signedIn.status, 200, signedIn.text);
    const cookie = [].concat(signedIn.headers['set-cookie']).map((c) => c.split(';')[0]).join('; ');
    const get = (p) => send(server.port, { path: p, headers: { Host: 'localhost', Cookie: cookie }, timeout: 30000 });
    const me = async () => (await get('/api/me')).data;

    await check('several processes: a right taken from a role elsewhere stops working at the next request, and comes back with the role', async () => {
      const role = (await db.listRoles()).find((r) => r.id === 'student');
      assert.ok((await me()).permissions.includes('requests.own'));
      await db.updateRole('student', { permissions: role.permissions.filter((p) => p !== 'requests.own') });
      assert.ok(!(await me()).permissions.includes('requests.own'));
      await db.updateRole('student', { permissions: role.permissions });
      assert.ok((await me()).permissions.includes('requests.own'));
    });

    await check('several processes: a system turned off elsewhere is off at the next request', async () => {
      const other = settingsIn(dir);
      assert.equal((await get('/feedback-send')).status, 200);
      other.saveOverrides({ ...other.getOverrides(), features: { ...other.getOverrides().features, feedback: false } });
      assert.equal((await get('/feedback-send')).status, 404);
      other.saveOverrides({ ...other.getOverrides(), features: { ...other.getOverrides().features, feedback: true } });
      assert.equal((await get('/feedback-send')).status, 200);
    });

    await check('several processes: a pause of protected rights made or lifted elsewhere applies at the next request', async () => {
      const user = await db.findUserByLogin(LOGIN.identifier);
      const row = (kind, until) => ({ id: `hold_${hex()}`, kind, userId: user.id, source: null, reason: kind === 'hold' ? 'password_reset' : 'lifted', at: new Date().toISOString(), until: new Date(until).toISOString(), by: 'system', byName: 'system', fields: [] });
      assert.equal((await me()).hold, undefined);
      await db.addProtectedHold(row('hold', Date.now() + 24 * HOUR));
      assert.ok((await me()).hold);
      await db.addProtectedHold(row('lift', Date.now()));
      assert.equal((await me()).hold, undefined);
    });

    await check('several processes: the mark of roles, units and pauses changes with every change and not without one', async () => {
      const seen = [];
      const mark = async () => {
        const s = await db.sharedStamps();
        seen.push(`${s.org}|${s.holds}`);
      };
      await mark();
      await mark();
      assert.equal(seen[0], seen[1]);
      const id = `r-${hex()}`;
      await db.createRole({ id, name: { en: id, th: id }, permissions: [] });
      await mark();
      await db.updateRole(id, { idleMinutes: 30 });
      await mark();
      await db.deleteRole(id);
      await mark();
      const unit = (await db.listOrgUnits())[0];
      await db.updateOrgUnit(unit.id, { sort: 5 });
      await mark();
      for (let i = 2; i < seen.length; i += 1) assert.notEqual(seen[i], seen[i - 1], `change ${i - 1}`);
    });
  } finally {
    if (server) await server.stop();
    if (db) await db.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function multiProcessStateChecks({ check, root }) {
  await settingsChecks({ check, root });
  await memoryChecks({ check });
  await concurrencyChecks({ check, root });
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) await liveChecks({ check, root });
}

module.exports = { multiProcessStateChecks };
