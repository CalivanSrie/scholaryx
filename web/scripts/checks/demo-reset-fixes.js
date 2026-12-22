'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const ENV_NAMES = ['SCX_PRIVATE_DIR', 'SCX_UPLOAD_DIR', 'SCX_SITE_DIR', 'SCX_FORMS_DIR', 'SCX_BACKUP_DIR', 'SCX_DB_URL', 'SCX_DEMO_DB_URL', 'SCX_SITE_MODE_LOCK'];

async function withEnv(values, fn) {
  const saved = Object.fromEntries(ENV_NAMES.map((k) => [k, process.env[k]]));
  for (const k of ENV_NAMES) delete process.env[k];
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const k of ENV_NAMES) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function tempSet(base) {
  const d = {
    base,
    private: path.join(base, 'private'),
    json: path.join(base, 'data', 'db.json'),
  };
  d.env = {
    SCX_PRIVATE_DIR: d.private,
    SCX_UPLOAD_DIR: path.join(base, 'data', 'uploads'),
    SCX_SITE_DIR: path.join(base, 'data', 'site'),
    SCX_FORMS_DIR: path.join(base, 'data', 'files'),
    SCX_BACKUP_DIR: path.join(base, 'backups'),
  };
  d.envState = { dir: d.private, file: path.join(d.private, 'secrets.env'), external: new Set(), fileValues: {} };
  return d;
}

const silent = { log() {}, warn() {}, error() {} };
const copy = (v) => JSON.parse(JSON.stringify(v));
const pgError = (code, message) => Object.assign(new Error(message), { code });

function fakeCluster({ hosts, servers, aliases = {} }) {
  const sm = require('../../server/lib/site-mode');
  const seen = [];
  let nextId = 1;
  function makePool(url) {
    const target = sm.parseDbUrl(url);
    const server = servers[hosts[target.host]];
    const name = aliases[target.name] || target.name;
    const db = server ? server.dbs[name] : null;
    const newClient = () => {
      const id = nextId++;
      let tx = null;
      const held = new Set();
      const release = () => {
        for (const key of held) if (db.locks.get(key) === id) db.locks.delete(key);
        held.clear();
      };
      const run = (text, params) => {
        const sql = text.replace(/\s+/g, ' ').trim();
        if (sql === 'BEGIN') {
          tx = { saved: copy(db.tables) };
          return { rows: [] };
        }
        if (sql === 'COMMIT') {
          tx = null;
          return { rows: [] };
        }
        if (sql === 'ROLLBACK') {
          if (tx) db.tables = tx.saved;
          tx = null;
          return { rows: [] };
        }
        if (/current_database\(\)/.test(sql)) return { rows: [{ name }] };
        if (/pg_try_advisory_xact_lock/.test(sql)) {
          const key = String(params[0]);
          const owner = db.locks.get(key);
          if (owner && owner !== id) return { rows: [{ ok: false }] };
          db.locks.set(key, id);
          held.add(key);
          return { rows: [{ ok: true }] };
        }
        if (/FROM pg_tables/.test(sql)) return { rows: Object.keys(db.tables).sort().map((tablename) => ({ tablename })) };
        if (/FROM pg_constraint/.test(sql)) return { rows: [] };
        if (/FROM information_schema\.columns/.test(sql)) return { rows: db.tables[params[0]].columns.map((c) => ({ column_name: c.name })) };
        if (sql.startsWith('TRUNCATE ')) {
          for (const t of sql.slice(9).split(',').map((x) => x.trim().replace(/"/g, ''))) db.tables[t].rows = [];
          return { rows: [] };
        }
        let m = /^INSERT INTO "([^"]+)" (?:\(([^)]*)\) )?SELECT .* FROM json_populate_recordset/.exec(sql);
        if (m) {
          const table = db.tables[m[1]];
          const listed = m[2] ? m[2].split(',').map((x) => x.trim().replace(/"/g, '')) : table.columns.map((c) => c.name);
          for (const row of JSON.parse(params[0])) {
            const out = {};
            for (const c of table.columns) {
              let v = listed.includes(c.name) ? (row[c.name] === undefined ? null : row[c.name]) : (c.def === undefined ? null : c.def);
              if (v === null && c.notNull) throw pgError('23502', `null value in column "${c.name}" violates not-null constraint`);
              out[c.name] = v;
            }
            table.rows.push(out);
          }
          return { rows: [] };
        }
        m = /json_agg\(x\).* FROM "([^"]+)" x/.exec(sql);
        if (m) return { rows: [{ rows: copy(db.tables[m[1]].rows) }] };
        throw new Error(`fake pg: unknown query ${sql.slice(0, 80)}`);
      };
      const client = {
        async query(text, params = []) {
          if (!db) throw pgError('3D000', `database "${target.name}" does not exist`);
          seen.push({ db: name, server: hosts[target.host], text: text.replace(/\s+/g, ' ').trim() });
          try {
            return run(text, params);
          } finally {
            if (!tx) release();
          }
        },
        release() {
          if (tx) db.tables = tx.saved;
          tx = null;
          release();
        },
      };
      return client;
    };
    return {
      async connect() {
        if (!server) throw pgError('ECONNREFUSED', 'connect ECONNREFUSED');
        return newClient();
      },
      async query(text, params) {
        if (!server) throw pgError('ECONNREFUSED', 'connect ECONNREFUSED');
        const c = newClient();
        try {
          return await c.query(text, params);
        } finally {
          c.release();
        }
      },
      async end() {},
    };
  }
  return { makePool, seen };
}

function usersTable(rows) {
  return {
    columns: [{ name: 'id', notNull: true }, { name: 'name' }, { name: 'active', notNull: true, def: true }],
    rows,
  };
}

const dbOf = (tables) => ({ tables, locks: new Map() });

async function demoResetFixChecks({ check, root }) {
  const sm = require('../../server/lib/site-mode');
  const security = require('../../server/lib/security');
  const { createNetwork } = require('../../server/lib/network');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k1-'));
  try {
    await check('site mode (M2): the demo keeps the real public address, allowed origins, network rules and languages, so Secure cookies and HSTS stay on', async () => {
      const d = tempSet(path.join(tmp, 'm2'));
      fs.mkdirSync(path.join(d.private, 'demo'), { recursive: true });
      fs.writeFileSync(path.join(d.private, 'settings.json'), JSON.stringify({
        site: { publicUrl: 'https://uni.example.ac.th' },
        server: { allowedOrigins: ['https://app.uni.example.ac.th'] },
        network: { allowlist: [{ address: '203.0.113.0/24', note: 'campus' }], adminOnlyFromAllowlist: true },
        languages: { enabled: ['th', 'en'], default: 'th' },
      }));
      fs.writeFileSync(path.join(d.private, 'demo', 'settings.json'), JSON.stringify({
        site: { publicUrl: 'http://demo.example' },
        network: { allowlist: [], adminOnlyFromAllowlist: false },
      }));
      await withEnv(d.env, () => {
        const demo = sm.settingsFor('demo', { appConfig: { server: {}, site: {} }, envState: d.envState });
        const s = demo.get();
        assert.equal(s.site.publicUrl, 'https://uni.example.ac.th');
        assert.equal(security.secureCookiesFrom(demo, {}), true, 'Secure cookies (and HSTS) in the demo');
        assert.deepEqual(security.writeRulesFrom(demo, {}).allowedOrigins, ['https://app.uni.example.ac.th', 'https://uni.example.ac.th']);
        assert.equal(s.network.adminOnlyFromAllowlist, true);
        assert.equal(createNetwork({ settings: demo }).isListed('203.0.113.9'), true);
        assert.equal(s.languages.default, 'th');
        assert.equal(demo.get(), demo.get(), 'the same object while nothing changes');
      });
    });

    await check('demo reset (M3): a starting copy made before a NOT NULL column with a default was added still puts the demo back', async () => {
      const { restorePg } = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'm3'));
      const demoDb = dbOf({ scx_users: usersTable([{ id: 'made-in-demo', name: 'x', active: false }]) });
      const cluster = fakeCluster({
        hosts: { 'db.example:5432': 'a' },
        servers: { a: { dbs: { scholaryx: dbOf({ scx_users: usersTable([{ id: 'real-1', name: 'Real', active: true }]) }), scholaryx_demo: demoDb } } },
      });
      const config = { root, database: { adapter: 'postgres', postgres: {}, json: { file: d.json } } };
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u:p@db.example/scholaryx' }, async () => {
        await restorePg(config, { scx_users: [{ id: 'teacher-001', name: 'Teacher' }, { id: 'gone-column', name: 'Old', retired: 'x' }] }, { makePool: cluster.makePool });
      });
      assert.deepEqual(demoDb.tables.scx_users.rows.map((r) => [r.id, r.active]), [['teacher-001', true], ['gone-column', true]]);
    });

    await check('demo reset (M7): another spelling or host alias of the real database is never emptied, and the reset stops when the real database cannot be compared', async () => {
      const dr = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'm7'));
      const config = { root, database: { adapter: 'postgres', postgres: {}, json: { file: d.json } } };
      const codeOf = async (fn) => fn().then(() => 'ok', (err) => err.code || err.message);
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@localhost/uni_demo', SCX_DEMO_DB_URL: 'postgres://u@127.0.0.1:5432/uni_demo' }, () => {
        assert.equal(sm.demoAvailable(config).reason, 'demo_db_same', 'localhost and 127.0.0.1');
      });
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@[::1]/uni_demo', SCX_DEMO_DB_URL: 'postgres:///uni_demo?host=/var/run/postgresql' }, () => {
        assert.equal(sm.demoAvailable(config).reason, 'demo_db_same', '::1 and a local socket');
      });
      const realDb = dbOf({ scx_users: usersTable([{ id: 'real-1', name: 'Real', active: true }]) });
      const cluster = fakeCluster({
        hosts: { 'db.example:5432': 'a', 'db-alias.example:5432': 'a' },
        servers: { a: { dbs: { uni_demo: realDb } } },
      });
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@db.example/uni_demo', SCX_DEMO_DB_URL: 'postgres://u@db-alias.example/uni_demo' }, async () => {
        assert.equal(sm.demoAvailable(config).ok, true, 'the names alone cannot tell');
        assert.equal(await codeOf(() => dr.restorePg(config, { scx_users: [] }, { makePool: cluster.makePool })), 'demo_db_same');
        assert.equal(await codeOf(() => dr.exportPg(config, { makePool: cluster.makePool })), 'demo_db_same');
        assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent, makePool: cluster.makePool })), 'demo_db_same');
      });
      assert.deepEqual(realDb.tables.scx_users.rows.map((r) => r.id), ['real-1']);
      assert.ok(!cluster.seen.some((q) => /TRUNCATE|INSERT/.test(q.text)), 'nothing was emptied or written');
      const demoDb = dbOf({ scx_users: usersTable([{ id: 'demo-1', name: 'Demo', active: true }]) });
      const split = fakeCluster({ hosts: { 'db.example:5432': 'a' }, servers: { a: { dbs: { scholaryx_demo: demoDb } } } });
      await withEnv({ ...d.env, SCX_DB_URL: 'postgres://u@db.example/scholaryx' }, async () => {
        assert.equal(await codeOf(() => dr.restorePg(config, { scx_users: [] }, { makePool: split.makePool })), 'demo_db_unsure', 'the real database cannot be reached');
      });
      assert.deepEqual(demoDb.tables.scx_users.rows.map((r) => r.id), ['demo-1']);
    });

    await check('demo prepare (P6, P7, languages): a failed demo script keeps no starting copy, the next try starts clean, a copy of another data set is made again, and the scripts see the real languages and address', async () => {
      const dr = require('../../server/lib/demo-reset');
      const d = tempSet(path.join(tmp, 'p6'));
      const fakeRoot = path.join(tmp, 'p6', 'root');
      fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(fakeRoot, 'scripts', 'demo-a.js'), "const fs = require('fs'); const path = require('path'); const dir = process.env.SCX_PRIVATE_DIR; let s = {}; try { s = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')); } catch {} fs.writeFileSync(path.join(dir, 'seen-by-script.json'), JSON.stringify(s));\n");
      fs.writeFileSync(path.join(fakeRoot, 'scripts', 'demo-b.js'), "if (require('fs').existsSync(process.env.K1_FAIL_FILE || '')) { console.error('sample data could not be made'); process.exit(1); }\n");
      fs.mkdirSync(d.private, { recursive: true });
      fs.writeFileSync(path.join(d.private, 'settings.json'), JSON.stringify({ site: { publicUrl: 'https://uni.example.ac.th' }, languages: { enabled: ['th', 'en'], default: 'th' } }));
      const failFile = path.join(tmp, 'p6', 'fail');
      fs.writeFileSync(failFile, '1');
      const config = { root: fakeRoot, app: {}, database: { adapter: 'json', json: { file: d.json } } };
      const savedFail = process.env.K1_FAIL_FILE;
      process.env.K1_FAIL_FILE = failFile;
      try {
        await withEnv(d.env, async () => {
          const demoDir = sm.demoDir();
          const codeOf = async (fn) => fn().then(() => 'ok', (err) => err.code || err.message);
          assert.equal(await codeOf(() => dr.prepareDemo(config, { log: silent })), 'demo_seed_failed');
          assert.equal(sm.manifestOf(), null, 'no starting copy after a failed script');
          fs.writeFileSync(path.join(demoDir, 'leftover.txt'), 'half-made');
          fs.rmSync(failFile);
          assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: true });
          assert.equal(fs.existsSync(path.join(demoDir, 'leftover.txt')), false, 'the half-made demo was cleared');
          const manifest = sm.manifestOf();
          assert.equal(manifest.adapter, 'json');
          assert.equal(manifest.db, sm.dbIdentity('demo', config));
          const seen = JSON.parse(fs.readFileSync(path.join(demoDir, 'seen-by-script.json'), 'utf8'));
          assert.equal(seen.languages.default, 'th');
          assert.equal(seen.site.publicUrl, 'https://uni.example.ac.th');
          assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: false });
          const file = path.join(demoDir, 'snapshot', 'manifest.json');
          fs.writeFileSync(file, JSON.stringify({ ...manifest, adapter: 'postgres' }));
          assert.equal(await codeOf(() => dr.restoreDemo(config, { log: silent })), 'demo_not_prepared', 'a copy of another data set is never put back');
          assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: true });
          assert.equal(sm.manifestOf().adapter, 'json');
        });
      } finally {
        if (savedFail === undefined) delete process.env.K1_FAIL_FILE;
        else process.env.K1_FAIL_FILE = savedFail;
      }
    });

    await check('private store: a change waiting to be saved never writes over a file that a demo reset put back, and the store then reads the file again', async () => {
      const { createPrivateStore } = require('../../server/lib/private-store');
      const dir = path.join(tmp, 'store');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'password-resets.json');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const store = createPrivateStore(file, { saveDelayMs: 60 });
      store.set('old-token', { userId: 'u1' });
      store.flush();
      store.set('late-token', { userId: 'u2' });
      fs.rmSync(file);
      fs.writeFileSync(file, JSON.stringify({ restored: { userId: 'u3' } }));
      await sleep(200);
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { restored: { userId: 'u3' } }, 'the restored file is kept');
      assert.equal(store.get('old-token'), undefined, 'a token from before the reset is gone');
      assert.deepEqual(store.get('restored'), { userId: 'u3' });
      store.set('new-token', { userId: 'u4' });
      store.flush();
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).sort(), ['new-token', 'restored']);
      const flushed = createPrivateStore(path.join(dir, 'seen.json'), { saveDelayMs: 60 });
      flushed.set('a', 1);
      flushed.flush();
      fs.rmSync(path.join(dir, 'seen.json'));
      await sleep(200);
      assert.equal(fs.existsSync(path.join(dir, 'seen.json')), false, 'a flushed store does not save again later');
    });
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
  demoResetFixChecks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { demoResetFixChecks, withEnv, tempSet, fakeCluster, dbOf, usersTable, silent };
