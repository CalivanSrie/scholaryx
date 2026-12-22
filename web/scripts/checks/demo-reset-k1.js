'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { withEnv, tempSet, fakeCluster, dbOf, usersTable, silent } = require('./demo-reset-fixes');

async function demoResetK1Checks({ check }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k1f-'));
  try {
    await check('private store (K1-1): a change waiting to be saved in a file that does not exist yet is saved when the site closes, so a demo reset that leaves no file is never written over later', async () => {
      const { createPrivateStore, flushStoresIn } = require('../../server/lib/private-store');
      const dir = path.join(tmp, 'k1-1', 'demo');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'notifications-seen.json');
      const store = createPrivateStore(file, { saveDelayMs: 80 });
      store.set('u1', 'before-reset');
      const other = createPrivateStore(path.join(tmp, 'k1-1', 'elsewhere.json'), { saveDelayMs: 80 });
      other.set('k', 1);
      assert.equal(typeof flushStoresIn, 'function', 'the site can save what its stores still hold');
      flushStoresIn(dir);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { u1: 'before-reset' }, 'saved when the site closes');
      assert.equal(fs.existsSync(path.join(tmp, 'k1-1', 'elsewhere.json')), false, 'a store of another folder waits as before');
      fs.rmSync(file);
      await sleep(250);
      assert.equal(fs.existsSync(file), false, 'nothing from before the reset comes back');
      assert.equal(store.get('u1'), undefined, 'the store forgets what the reset removed');
      assert.equal(fs.existsSync(path.join(tmp, 'k1-1', 'elsewhere.json')), true);
    });

    await check('private store (K1-6): a file replaced while the store reads it is read again next time, and a newer file is never written over with the older copy', async () => {
      const { createPrivateStore } = require('../../server/lib/private-store');
      const dir = path.join(tmp, 'k1-6');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'password-resets.json');
      const write = (value) => {
        const t = `${file}.w.tmp`;
        fs.writeFileSync(t, JSON.stringify(value));
        fs.renameSync(t, file);
      };
      write({ v: 0 });
      const store = createPrivateStore(file, { saveDelayMs: 50 });
      assert.equal(store.get('v'), 0);
      write({ v: 1 });
      const { readFileSync, statSync } = fs;
      let read = false;
      let replaced = false;
      fs.readFileSync = function patched(...args) {
        read = true;
        return readFileSync.apply(this, args);
      };
      fs.statSync = function patched(file2, ...rest) {
        if (read && !replaced && path.resolve(String(file2)) === path.resolve(file)) {
          replaced = true;
          write({ v: 2, kept: true });
        }
        return statSync.call(this, file2, ...rest);
      };
      let first;
      let second;
      try {
        first = store.get('v');
        second = store.get('v');
      } finally {
        fs.readFileSync = readFileSync;
        fs.statSync = statSync;
      }
      assert.ok(replaced);
      assert.equal(first, 1);
      assert.equal(second, 2, 'the newer file is read');
      store.set('more', 3);
      store.flush();
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { v: 2, kept: true, more: 3 });
    });

    await check('site mode (K1-7): every spelling of this computer and of one address names the same database server, so the demo never takes it for another one', async () => {
      const sm = require('../../server/lib/site-mode');
      const config = { root: tmp, database: { adapter: 'postgres', postgres: {}, json: { file: path.join(tmp, 'k1-7', 'db.json') } } };
      const env = { SCX_PRIVATE_DIR: path.join(tmp, 'k1-7', 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'k1-7', 'u'), SCX_SITE_DIR: path.join(tmp, 'k1-7', 's'), SCX_FORMS_DIR: path.join(tmp, 'k1-7', 'f'), SCX_BACKUP_DIR: path.join(tmp, 'k1-7', 'b') };
      const reasonFor = (real, demo) => withEnv({ ...env, SCX_DB_URL: real, SCX_DEMO_DB_URL: demo }, () => sm.demoAvailable(config).reason);
      for (const host of ['[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[0:0:0:0:0:ffff:7f00:1]', '127.1', '0x7f000001', '2130706433', '[0:0:0:0:0:0:0:1]', '0.0.0.0', '[::]']) {
        assert.equal(await reasonFor('postgres://u@localhost/uni_demo', `postgres://u@${host}/uni_demo`), 'demo_db_same', host);
      }
      assert.equal(await reasonFor('postgres://u@localhost/uni_demo', 'postgres://u@db/uni_demo?host=%3A%3Affff%3A127.0.0.1'), 'demo_db_same', 'host given as a parameter');
      assert.equal(await reasonFor('postgres://u@10.0.0.5/uni_demo', 'postgres://u@[::ffff:10.0.0.5]/uni_demo'), 'demo_db_same', 'an IPv4 address written as IPv6');
      assert.equal(await reasonFor('postgres://u@DB.Example./uni_demo', 'postgres://u@db.example:5432/uni_demo'), 'demo_db_same');
      assert.equal(await reasonFor('postgres://u@localhost/uni', 'postgres://u@[::ffff:127.0.0.1]/uni_demo'), '', 'another name on the same server is fine');
      assert.equal(await reasonFor('postgres://u@db.example/uni_demo', 'postgres://u@other.example/uni_demo'), '', 'another server is fine');
    });

    await check('demo prepare (K1-2, K1-4): a missing demo database is made only when the real one answers apart from it, and the table script gets the checked addresses and the sample university, never .env or SCX_SEED_FILE', async () => {
      const sm = require('../../server/lib/site-mode');
      const dr = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'k1-2'));
      const fakeRoot = path.join(tmp, 'k1-2', 'root');
      fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
      const ran = path.join(tmp, 'k1-2', 'ran.json');
      fs.writeFileSync(path.join(fakeRoot, 'scripts', 'setup-postgres.js'), `const e = process.env; require('fs').writeFileSync(${JSON.stringify(ran)}, JSON.stringify({ args: process.argv.slice(2), NO_DOTENV: e.SCX_NO_DOTENV, DB: e.SCX_DB_URL, DEMO: e.SCX_DEMO_DB_URL, SEED: e.SCX_SEED_FILE, JOBS: e.SCX_JOBS })); process.exit(1);\n`);
      const config = { root: fakeRoot, app: {}, database: { adapter: 'postgres', postgres: {}, json: { file: d.json } } };
      const codeOf = async (fn) => fn().then(() => 'ok', (err) => err.code || err.message);
      const empty = fakeCluster({ hosts: { 'db.example:5432': 'a', 'db-alias.example:5432': 'a' }, servers: { a: { dbs: {} } } });
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@db.example/uni_demo', SCX_DEMO_DB_URL: 'postgres://u@db-alias.example/uni_demo' }, async () => {
        assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent, makePool: empty.makePool })), 'demo_db_unsure', 'neither database answers: the names may be one database');
        assert.equal(await codeOf(() => dr.assertDemoDatabase(config, { makePool: empty.makePool, missingOk: true })), 'demo_db_unsure');
      });
      assert.equal(fs.existsSync(ran), false, 'nothing was made');
      const cluster = fakeCluster({ hosts: { 'db.example:5432': 'a' }, servers: { a: { dbs: { uni: dbOf({ scx_users: usersTable([]) }) } } } });
      const savedSeed = process.env.SCX_SEED_FILE;
      process.env.SCX_SEED_FILE = path.join(tmp, 'k1-2', 'real-university.json');
      try {
        await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@db.example/uni' }, async () => {
          assert.equal(await dr.assertDemoDatabase(config, { makePool: cluster.makePool, missingOk: true }), '');
          assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent, makePool: cluster.makePool })), 'demo_seed_failed');
          const seen = JSON.parse(fs.readFileSync(ran, 'utf8'));
          assert.deepEqual(seen, { args: ['--demo-db'], NO_DOTENV: '1', DB: 'postgres://u@db.example/uni', DEMO: sm.demoDbUrl(config.database), SEED: sm.SAMPLE_SEED, JOBS: '0' });
        });
      } finally {
        if (savedSeed === undefined) delete process.env.SCX_SEED_FILE;
        else process.env.SCX_SEED_FILE = savedSeed;
      }
    });

    await check('setup-postgres --demo-db (K1-2, K1-4): a demo address that reaches the real database is refused before anything is made or written, and a separate demo database gets the sample university whatever SCX_SEED_FILE says', async () => {
      const { spawnSync } = require('node:child_process');
      const web = path.join(__dirname, '..', '..');
      const base = path.join(tmp, 'k1-2b');
      fs.mkdirSync(path.join(base, 'private'), { recursive: true });
      const run = (name, hosts, dbs, urls) => {
        const log = path.join(base, `${name}.log`);
        fs.writeFileSync(log, '');
        const env = { ...process.env, SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: path.join(base, 'private'), SCX_SEED_FILE: path.join(base, 'real-university.json'), SCX_JOBS: '0', K1_FAKE_PG: JSON.stringify({ hosts, dbs, log }), ...urls };
        for (const k of ['SCX_DB_TEST_URL', 'SCX_DB_VIEWER_URL']) delete env[k];
        const out = spawnSync(process.execPath, ['--require', path.join(__dirname, 'fake-pg.js'), path.join('scripts', 'setup-postgres.js'), '--demo-db'], { cwd: web, env, encoding: 'utf8', windowsHide: true });
        const queries = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
        return { status: out.status, text: `${out.stdout}${out.stderr}`, queries };
      };
      const guard = /^(BEGIN|ROLLBACK|COMMIT|SELECT current_database\(\) AS name|SELECT pg_try_advisory_xact_lock)/;
      const alias = run('alias', { 'db.example:5432': 'a', 'db-alias.example:5432': 'a' }, { a: ['uni_demo'] }, { SCX_DB_URL: 'postgres://u@db.example/uni_demo', SCX_DEMO_DB_URL: 'postgres://u@db-alias.example/uni_demo' });
      assert.notEqual(alias.status, 0, alias.text);
      assert.deepEqual(alias.queries.filter((q) => !guard.test(q.sql)), [], 'only the checks reached the real database');
      const fresh = run('fresh', { 'db.example:5432': 'a', 'db-alias.example:5432': 'a' }, { a: [] }, { SCX_DB_URL: 'postgres://u@db.example/uni_demo', SCX_DEMO_DB_URL: 'postgres://u@db-alias.example/uni_demo' });
      assert.notEqual(fresh.status, 0, fresh.text);
      assert.ok(!fresh.queries.some((q) => /CREATE DATABASE/.test(q.sql)), 'no database is made when the real one does not answer');
      const ok = run('ok', { 'db.example:5432': 'a' }, { a: ['uni'] }, { SCX_DB_URL: 'postgres://u@db.example/uni' });
      assert.equal(ok.status, 0, ok.text);
      assert.ok(ok.queries.some((q) => q.db === 'postgres' && q.sql === 'CREATE DATABASE "uni_demo"'));
      const writes = ok.queries.filter((q) => !guard.test(q.sql) && q.db !== 'postgres');
      assert.ok(writes.length > 5 && writes.every((q) => q.db === 'uni_demo'), 'tables and the sample university only in the demo database');
      assert.ok(ok.queries.some((q) => /INSERT INTO scx_users/.test(q.sql)), 'the sample accounts were loaded');
    });

    await check('demo reset (K1-3): a starting copy of another data set, or a demo address that reaches the real database, stops the reset before the demo in use is closed or any table is touched', async () => {
      const { hostWorld } = require('./site-host-fixes');
      await hostWorld(path.join(__dirname, '..', '..'), { mode: 'demo' }, async (w) => {
        await w.start();
        assert.ok(w.up('demo'));
        const file = path.join(w.demo.snapshot, 'manifest.json');
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), adapter: 'postgres' }));
        const closed = w.closed.length;
        assert.equal(await w.host.resetNow('check'), false);
        assert.equal(w.closed.length, closed, 'the demo in use was not closed');
        assert.ok(w.lines.some((l) => /demo reset: demo_not_prepared/.test(l)), w.lines.join('\n'));
      });
      const sm = require('../../server/lib/site-mode');
      const { createSiteHost } = require('../../server/lib/site-host');
      const d = tempSet(path.join(tmp, 'k1-3'));
      const realDb = dbOf({ scx_users: usersTable([{ id: 'real-1', name: 'Real', active: true }]) });
      const cluster = fakeCluster({ hosts: { 'db.example:5432': 'a', 'db-alias.example:5432': 'a' }, servers: { a: { dbs: { uni_demo: realDb } } } });
      const config = { root: path.join(__dirname, '..', '..'), app: { server: {} }, database: { adapter: 'postgres', postgres: {}, json: { file: d.json } } };
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@db.example/uni_demo', SCX_DEMO_DB_URL: 'postgres://u@db-alias.example/uni_demo' }, async () => {
        const snap = sm.paths('demo', config).snapshot;
        fs.mkdirSync(path.join(snap, 'files'), { recursive: true });
        fs.writeFileSync(path.join(snap, 'pg.json'), JSON.stringify({ scx_users: [] }));
        fs.writeFileSync(path.join(snap, 'manifest.json'), JSON.stringify({ accounts: [], adapter: 'postgres', db: sm.dbIdentity('demo', config) }));
        const lines = [];
        const line = (t) => lines.push(String(t));
        const opened = [];
        const host = createSiteHost({ config, envState: d.envState, log: { log: line, warn: line, error: line }, makePool: cluster.makePool, open: async (m) => { opened.push(m); throw new Error('not in this check'); } });
        try {
          assert.equal(await host.resetNow('check'), false);
        } finally {
          await host.close().catch(() => {});
        }
        assert.ok(lines.some((l) => /demo reset: demo_db_same/.test(l)), lines.join('\n'));
        assert.deepEqual(opened, []);
      });
      assert.ok(!cluster.seen.some((q) => !/^(BEGIN|ROLLBACK|COMMIT|SELECT current_database\(\) AS name|SELECT pg_try_advisory_xact_lock)/.test(q.text)), cluster.seen.map((q) => q.text).join('\n'));
      assert.deepEqual(realDb.tables.scx_users.rows.map((r) => r.id), ['real-1']);
    });

    await check('demo prepare (K1-5): a first preparation stopped before the demo opens keeps the demo files on the next try, a clean-up cut short is finished on the next try, and a finished copy leaves no preparing mark', async () => {
      const sm = require('../../server/lib/site-mode');
      const dr = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'k1-5'));
      const fakeRoot = path.join(tmp, 'k1-5', 'root');
      fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
      const config = { root: fakeRoot, app: {}, database: { adapter: 'json', json: { file: d.json } } };
      const codeOf = async (fn) => fn().then(() => 'ok', (err) => err.code || err.message);
      await withEnv(d.env, async () => {
        const demoDir = sm.demoDir();
        const marker = `${demoDir}.preparing`;
        const kept = path.join(demoDir, 'site', 'pages', '7.json');
        fs.mkdirSync(path.dirname(kept), { recursive: true });
        fs.writeFileSync(kept, '{"title":"kept"}');
        const busy = async () => {
          throw new sm.SiteModeError('requests_running');
        };
        assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent, warmUp: busy })), 'requests_running');
        assert.equal(fs.existsSync(marker), false, 'nothing that needs cleaning was done yet');
        assert.deepEqual(await dr.prepareDemo(config, { log: silent, warmUp: async () => {} }), { created: true });
        assert.equal(fs.existsSync(kept), true, 'the demo files are kept on the next try');
        assert.equal(fs.existsSync(marker), false);
        const file = path.join(demoDir, 'snapshot', 'manifest.json');
        fs.writeFileSync(file, JSON.stringify({ ...sm.manifestOf(), adapter: 'postgres' }));
        fs.writeFileSync(path.join(demoDir, 'zz-other-set.json'), 'from another data set');
        const rm = fs.promises.rm;
        fs.promises.rm = async (target, ...rest) => {
          if (path.basename(String(target)) === 'zz-other-set.json') throw new Error('cut short');
          return rm.call(fs.promises, target, ...rest);
        };
        try {
          assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent })), 'cut short');
        } finally {
          fs.promises.rm = rm;
        }
        assert.equal(sm.manifestOf(), null);
        assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: true });
        assert.equal(fs.existsSync(path.join(demoDir, 'zz-other-set.json')), false, 'nothing of the other data set is kept');
        assert.equal(fs.existsSync(path.join(demoDir, 'snapshot', 'files', 'zz-other-set.json')), false);
        fs.writeFileSync(marker, 'left by a stop');
        assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: false });
        assert.equal(fs.existsSync(marker), false, 'a finished copy clears the mark');
      });
    });

    await check('demo prepare and reset (K1-9, K1-10): on Postgres the json file next to the demo folder is never removed, and a starting copy without its saved tables is reported as not prepared', async () => {
      const sm = require('../../server/lib/site-mode');
      const dr = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'k1-9'));
      const fakeRoot = path.join(tmp, 'k1-9', 'root');
      fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(fakeRoot, 'scripts', 'setup-postgres.js'), 'process.exit(1);\n');
      const config = { root: fakeRoot, app: {}, database: { adapter: 'postgres', postgres: {}, json: { file: d.json } } };
      const codeOf = async (fn) => fn().then(() => 'ok', (err) => err.code || err.message);
      const cluster = fakeCluster({ hosts: { 'db.example:5432': 'a' }, servers: { a: { dbs: { uni: dbOf({ scx_users: usersTable([]) }), uni_demo: dbOf({ scx_users: usersTable([]) }) } } } });
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@db.example/uni' }, async () => {
        const jsonFile = sm.paths('demo', config).json;
        fs.mkdirSync(path.dirname(jsonFile), { recursive: true });
        fs.writeFileSync(jsonFile, '{"kept":true}');
        assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent, makePool: cluster.makePool })), 'demo_seed_failed');
        assert.equal(fs.readFileSync(jsonFile, 'utf8'), '{"kept":true}');
        const snap = sm.paths('demo', config).snapshot;
        fs.mkdirSync(path.join(snap, 'files'), { recursive: true });
        fs.writeFileSync(path.join(snap, 'manifest.json'), JSON.stringify({ accounts: [], adapter: 'postgres', db: sm.dbIdentity('demo', config) }));
        assert.equal(await codeOf(() => dr.restoreDemo(config, { log: silent, makePool: cluster.makePool })), 'demo_not_prepared');
      });
    });

    await check('site mode (K1-8): the demo is never looser than the real site on rate limits and sign-in locks, keeps its own stricter limits, and keeps its other security settings', async () => {
      const sm = require('../../server/lib/site-mode');
      const { createNetwork } = require('../../server/lib/network');
      const d = tempSet(path.join(tmp, 'k1-8'));
      fs.mkdirSync(path.join(d.private, 'demo'), { recursive: true });
      fs.writeFileSync(path.join(d.private, 'settings.json'), JSON.stringify({
        security: { loginMaxAttempts: 3, loginMaxAttemptsPerAddress: 10, loginAccountLock: { firstWaitMinutes: 30, maxWaitMinutes: 600 }, rateLimits: { api: { perAddress: 60 }, uploads: { maxPerWindow: 5 } } },
      }));
      fs.writeFileSync(path.join(d.private, 'demo', 'settings.json'), JSON.stringify({
        security: { loginMaxAttempts: 50, loginMaxAttemptsPerAddress: '1000', loginAccountLock: { maxFailures: 4 }, rateLimits: { downloads: { maxPerWindow: 20 }, api: { perAddress: 'x' } }, twoFactor: { requiredRoles: [] } },
      }));
      const appConfig = { server: {}, site: {}, security: JSON.parse(JSON.stringify(require('../../config/app.json').security)) };
      await withEnv(d.env, () => {
        const demo = sm.settingsFor('demo', { appConfig, envState: d.envState });
        const limits = createNetwork({ settings: demo }).limits;
        assert.equal(limits.loginPerAccount(), 3);
        assert.equal(limits.loginPerAddress('198.51.100.7'), 10);
        assert.equal(limits.apiPerAddress('198.51.100.7'), 60);
        assert.equal(limits.uploads(), 5);
        assert.equal(limits.downloads(), 20, 'a stricter demo limit stays');
        assert.deepEqual(limits.loginAccountLock(), { maxFailures: 4, firstWaitMinutes: 30, maxWaitMinutes: 600 });
        assert.deepEqual(demo.get().security.twoFactor.requiredRoles, [], 'other demo security settings stay');
      });
    });

    if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
      await check('demo database on Postgres (K1-2): a missing demo database counts as safe to make only when the real database answers, and nothing is made by the check', async () => {
        const dr = require('../../server/lib/demo-reset');
        const { loadConfig } = require('../../server/lib/config');
        const d = tempSet(path.join(tmp, 'k1-pg'));
        const config = { root: path.join(__dirname, '..', '..'), database: { adapter: 'postgres', postgres: loadConfig().database.postgres || {}, json: { file: d.json } } };
        const real = new URL(process.env.SCX_DB_URL);
        const named = (name) => {
          const u = new URL(real.href);
          u.pathname = `/${name}`;
          return u.href;
        };
        const codeOf = async (fn) => fn().then((v) => `ok:${v}`, (err) => err.code || err.message);
        await withEnv({ ...d.env, SCX_DB_URL: real.href, SCX_DEMO_DB_URL: named('scx_k1_absent_demo') }, async () => {
          assert.equal(await codeOf(() => dr.assertDemoDatabase(config, { missingOk: true })), 'ok:');
          assert.equal(await codeOf(() => dr.assertDemoDatabase(config)), '3D000');
        });
        await withEnv({ ...d.env, SCX_DB_URL: named('scx_k1_absent_real') }, async () => {
          assert.equal(await codeOf(() => dr.assertDemoDatabase(config, { missingOk: true })), 'demo_db_unsure');
        });
      });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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
  demoResetK1Checks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { demoResetK1Checks };
