'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createDb } = require('../db');
const { openPool } = require('../db/pool');
const { makePrivateDir } = require('./owner-only');
const sm = require('./site-mode');

const demoClock = () => require('../../scripts/lib/demo-clock');

const TABLE = /^scx_[a-z0-9_]{1,60}$/;
const SCRIPT_TIMEOUT_MS = 120000;
const SKIPPED_SCRIPTS = new Set(['demo-university.js']);
const FIRST_SCRIPTS = ['demo-website.js', 'demo-people.js', 'demo-academics.js', 'demo-grades.js'];
const LAST_SCRIPTS = ['demo-inside.js', 'demo-quality.js', 'demo-dashboard.js'];
const SCRIPT_ARGS = {
  'demo-academics.js': ['--teacher', sm.QUICK_TRY.teacher, '--student', sm.QUICK_TRY.student],
  'demo-docgen.js': ['--student', sm.QUICK_TRY.student, '--by', sm.QUICK_TRY.staff],
  'demo-grades.js': ['--teacher', sm.QUICK_TRY.teacher, '--student', sm.QUICK_TRY.student],
  'demo-graduation.js': ['--student', sm.QUICK_TRY.student],
};

function pgPool(url, database) {
  const opts = (database && database.postgres) || {};
  return openPool({ url, max: 2, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized, label: 'db:demo' });
}

async function notTheRealDatabase(demo, config, makePool) {
  let pool = null;
  let real = null;
  try {
    pool = makePool(sm.realDbUrl(config.database), config.database);
    real = await pool.connect();
    await real.query('BEGIN');
    const key = crypto.randomBytes(8).readBigInt64BE().toString();
    const { rows: [mine] } = await real.query('SELECT pg_try_advisory_xact_lock($1::bigint) AS ok', [key]);
    if (!mine || mine.ok !== true) throw new sm.SiteModeError('demo_db_unsure');
    const { rows: [other] } = await demo.query('SELECT pg_try_advisory_xact_lock($1::bigint) AS ok', [key]);
    if (!other || other.ok !== true) throw new sm.SiteModeError('demo_db_same');
  } catch (err) {
    throw err instanceof sm.SiteModeError ? err : new sm.SiteModeError('demo_db_unsure');
  } finally {
    if (real) {
      await real.query('ROLLBACK').catch(() => {});
      real.release();
    }
    if (pool) await pool.end().catch(() => {});
  }
}

async function verifyDemoDatabase(pool, config, { makePool = pgPool } = {}) {
  const { rows: [{ name }] } = await pool.query('SELECT current_database() AS name');
  const real = sm.parseDbUrl(sm.realDbUrl(config.database));
  const demo = sm.parseDbUrl(sm.demoDbUrl(config.database));
  if (!String(name).endsWith(sm.DEMO_SUFFIX) || name !== demo.name) throw new sm.SiteModeError('demo_db_name');
  if (!real || (real.name === name && real.host === demo.host)) throw new sm.SiteModeError('demo_db_same');
  await notTheRealDatabase(pool, config, makePool);
  return name;
}

async function realAnswers(config, makePool) {
  let pool = null;
  try {
    pool = makePool(sm.realDbUrl(config.database), config.database);
    const { rows: [row] } = await pool.query('SELECT current_database() AS name');
    if (!row || !row.name) throw new sm.SiteModeError('demo_db_unsure');
  } catch {
    throw new sm.SiteModeError('demo_db_unsure');
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

async function assertDemoDatabase(config, { makePool = pgPool, missingOk = false } = {}) {
  const pool = makePool(sm.demoDbUrl(config.database), config.database);
  let missing = false;
  try {
    return await verifyDemoDatabase(pool, config, { makePool });
  } catch (err) {
    if (!missingOk || !err || err.code !== '3D000') throw err;
    missing = true;
  } finally {
    await pool.end().catch(() => {});
  }
  if (missing) await realAnswers(config, makePool);
  return '';
}

function setupEnv(config) {
  return {
    ...process.env,
    SCX_NO_DOTENV: '1',
    SCX_JOBS: '0',
    SCX_DB_URL: sm.realDbUrl(config.database),
    SCX_DEMO_DB_URL: sm.demoDbUrl(config.database),
    SCX_SEED_FILE: sm.SAMPLE_SEED,
  };
}

async function tablesOf(pool) {
  const { rows } = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'scx\\_%' ORDER BY tablename");
  return rows.map((r) => r.tablename).filter((t) => TABLE.test(t));
}

async function orderedTables(pool) {
  const tables = await tablesOf(pool);
  const { rows } = await pool.query(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
    FROM pg_constraint c WHERE c.contype = 'f'`);
  const deps = new Map(tables.map((t) => [t, new Set()]));
  for (const r of rows) {
    const child = String(r.child).replace(/^.*\./, '').replace(/"/g, '');
    const parent = String(r.parent).replace(/^.*\./, '').replace(/"/g, '');
    if (deps.has(child) && deps.has(parent) && child !== parent) deps.get(child).add(parent);
  }
  const out = [];
  const seen = new Set();
  const visit = (t, trail = new Set()) => {
    if (seen.has(t) || trail.has(t)) return;
    trail.add(t);
    for (const p of deps.get(t)) visit(p, trail);
    seen.add(t);
    out.push(t);
  };
  tables.forEach((t) => visit(t));
  return out;
}

const quoteName = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function columnsOf(client, table) {
  const { rows } = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position", [table]);
  return rows.map((r) => r.column_name);
}

async function exportPg(config, { makePool = pgPool } = {}) {
  const pool = makePool(sm.demoDbUrl(config.database), config.database);
  try {
    await verifyDemoDatabase(pool, config, { makePool });
    const tables = {};
    for (const t of await orderedTables(pool)) {
      const { rows: [{ rows }] } = await pool.query(`SELECT coalesce(json_agg(x), '[]'::json) AS rows FROM "${t}" x`);
      tables[t] = rows;
    }
    return tables;
  } finally {
    await pool.end();
  }
}

async function restorePg(config, tables, { makePool = pgPool } = {}) {
  let pool = null;
  let client = null;
  let committing = false;
  try {
    pool = makePool(sm.demoDbUrl(config.database), config.database);
    client = await pool.connect();
    await verifyDemoDatabase(client, config, { makePool });
    const order = await orderedTables(client);
    await client.query('BEGIN');
    if (order.length) await client.query(`TRUNCATE ${order.map((t) => `"${t}"`).join(', ')}`);
    for (const t of order) {
      const rows = tables[t];
      if (!Array.isArray(rows) || !rows.length) continue;
      const saved = new Set(rows.flatMap((r) => (r && typeof r === 'object' && !Array.isArray(r) ? Object.keys(r) : [])));
      const cols = (await columnsOf(client, t)).filter((c) => saved.has(c)).map(quoteName).join(', ');
      if (!cols) continue;
      await client.query(`INSERT INTO "${t}" (${cols}) SELECT ${cols} FROM json_populate_recordset(NULL::"${t}", $1::json)`, [JSON.stringify(rows)]);
    }
    committing = true;
    await client.query('COMMIT');
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (!committing && err && typeof err === 'object') err.untouched = true;
    throw err;
  } finally {
    if (client) client.release();
    try {
      if (pool) await pool.end();
    } catch {}
  }
}

function stopIfAsked(signal) {
  if (signal && signal.aborted) throw new sm.SiteModeError('stopping');
}

async function copyInto(from, to, { skip = null, signal = null } = {}) {
  if (!fs.existsSync(from)) return;
  makePrivateDir(to);
  for (const name of await fs.promises.readdir(from)) {
    if (skip && skip(name)) continue;
    stopIfAsked(signal);
    await fs.promises.cp(path.join(from, name), path.join(to, name), { recursive: true, force: true, errorOnExist: false });
  }
}

async function emptyFolder(dir, keep = () => false) {
  for (const name of await fs.promises.readdir(dir)) {
    if (!keep(name)) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true });
  }
}

function assertDemoTarget(config) {
  sm.assertSeparate(config);
  const dir = path.resolve(sm.demoDir());
  if (path.basename(dir) !== 'demo' || path.resolve(path.dirname(dir)) !== path.resolve(sm.privateRoot())) throw new sm.SiteModeError('demo_overlaps_real');
  const json = sm.paths('demo', config).json;
  if (path.basename(path.dirname(json)) !== 'demo') throw new sm.SiteModeError('demo_overlaps_real');
  return dir;
}

function childEnv(config) {
  const p = sm.paths('demo', config);
  const env = { ...process.env };
  for (const name of ['SCX_DB_URL', 'SCX_DB_TEST_URL', 'SCX_DB_VIEWER_URL', 'SCX_SMTP_URL', 'SCX_MAIL_FROM', 'SCX_TURNSTILE_SITE_KEY', 'SCX_TURNSTILE_SECRET_KEY', 'SCX_SSO_CLIENT_SECRET', 'SCX_ADMISSIONS_DB_URL', 'SCX_ADMISSIONS_DB_TEST_URL', 'SCX_ADMISSIONS_JSON_FILE', 'SCX_ADMISSIONS_KEY', 'SCX_ADMISSIONS_KEY_PREVIOUS']) delete env[name];
  for (const name of sm.DERIVED_SECRETS) env[name] = sm.deriveSecret(name);
  Object.assign(env, {
    SCX_NO_DOTENV: '1',
    SCX_SITE_MODE_LOCK: 'demo',
    SCX_PRIVATE_DIR: p.privateDir,
    SCX_UPLOAD_DIR: p.uploads,
    SCX_SITE_DIR: p.site,
    SCX_FORMS_DIR: p.forms,
    SCX_BACKUP_DIR: p.backups,
    SCX_SEED_FILE: sm.SAMPLE_SEED,
    SCX_DB_ADAPTER: config.database.adapter,
    SCX_JSON_FILE: p.json,
    SCX_JSON_DEFER: '1',
    SCX_JOBS: '0',
  });
  if (config.database.adapter === 'postgres') env.SCX_DB_URL = sm.demoDbUrl(config.database);
  return env;
}

function runScript(file, args, env, log, signal = null) {
  stopIfAsked(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: path.join(__dirname, '..', '..'), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const keep = (chunk) => {
      out = (out + chunk).slice(-4000);
    };
    child.stdout.setEncoding('utf8').on('data', keep);
    child.stderr.setEncoding('utf8').on('data', keep);
    let why = '';
    const end = (reason) => {
      why = why || reason;
      child.kill();
    };
    const timer = setTimeout(() => end('timeout'), SCRIPT_TIMEOUT_MS);
    const onAbort = () => end('stopping');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    let settled = false;
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (why === 'stopping') {
        reject(new sm.SiteModeError('stopping'));
        return;
      }
      if (code === 0 && !error && !why) {
        resolve(true);
        return;
      }
      const tail = String(out || (error && error.message) || why).trim().split('\n').pop();
      log.warn(`[site-mode] ${path.basename(file)} did not finish: ${tail}`);
      resolve(false);
    };
    child.once('error', (err) => finish(null, err));
    child.once('close', (code) => finish(code, null));
  });
}

function demoScripts(root) {
  const dir = path.join(root, 'scripts');
  const found = fs.readdirSync(dir).filter((f) => /^demo-[a-z0-9-]+\.js$/.test(f) && !SKIPPED_SCRIPTS.has(f)).sort();
  const first = FIRST_SCRIPTS.filter((f) => found.includes(f));
  const last = LAST_SCRIPTS.filter((f) => found.includes(f));
  const rest = found.filter((f) => !first.includes(f) && !last.includes(f));
  return [...first, ...rest, ...last].map((f) => path.join(dir, f));
}

async function accountIds(config) {
  const db = await createDb(sm.dbConfig('demo', config.database), { root: config.root });
  try {
    const list = typeof db.listUsers === 'function' ? await db.listUsers({ limit: 100000 }) : [];
    return list.map((u) => u.id);
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

async function takeSnapshot(config, { log = console, makePool = pgPool, signal = null } = {}) {
  const dir = assertDemoTarget(config);
  const p = sm.paths('demo', config);
  const snap = p.snapshot;
  const tmp = `${snap}.new`;
  await fs.promises.rm(tmp, { recursive: true, force: true });
  makePrivateDir(tmp);
  await copyInto(dir, path.join(tmp, 'files'), { skip: (name) => name === 'snapshot' || name === 'snapshot.new' || name === 'sessions.json', signal });
  stopIfAsked(signal);
  if (config.database.adapter === 'json') await fs.promises.copyFile(p.json, path.join(tmp, 'db.json'));
  else await fs.promises.writeFile(path.join(tmp, 'pg.json'), JSON.stringify(await exportPg(config, { makePool })), { mode: 0o600 });
  const accounts = await accountIds(config);
  fs.writeFileSync(path.join(tmp, 'manifest.json'), `${JSON.stringify({ createdAt: new Date().toISOString(), adapter: config.database.adapter, db: sm.dbIdentity('demo', config), data: sampleVersion(config.root), accounts }, null, 2)}\n`, { mode: 0o600 });
  stopIfAsked(signal);
  await fs.promises.rm(snap, { recursive: true, force: true });
  fs.renameSync(tmp, snap);
  log.log(`[site-mode] demo starting copy saved (${accounts.length} accounts)`);
  return accounts;
}

function sampleVersion(root) {
  const dir = path.join(root, 'scripts');
  const hash = crypto.createHash('sha256');
  const files = [...demoScripts(root)];
  for (const sub of ['fixtures', 'lib']) {
    if (!fs.existsSync(path.join(dir, sub))) continue;
    for (const e of fs.readdirSync(path.join(dir, sub), { withFileTypes: true, recursive: true })) {
      if (e.isFile() && (sub === 'fixtures' || e.name.startsWith('demo-'))) files.push(path.join(e.parentPath, e.name));
    }
  }
  const legal = path.join(root, 'server', 'lib', 'legal');
  if (fs.existsSync(legal)) for (const name of fs.readdirSync(legal)) files.push(path.join(legal, name));
  for (const file of files.sort()) hash.update(`${path.relative(dir, file).split(path.sep).join('/')}\n`).update(fs.readFileSync(file));
  return hash.digest('hex').slice(0, 32);
}

const newerSample = (manifest, config) => process.env.SCX_DEMO_RESET_ON_START === '1' && Boolean(manifest.createdAt) && manifest.data !== sampleVersion(config.root);

function manifestFits(manifest, config) {
  if (!manifest || manifest.adapter !== config.database.adapter) return false;
  return !manifest.db || manifest.db === sm.dbIdentity('demo', config);
}

async function emptyDemoPg(config, makePool) {
  const pool = makePool(sm.demoDbUrl(config.database), config.database);
  let client = null;
  try {
    client = await pool.connect();
    await verifyDemoDatabase(client, config, { makePool });
    const order = await orderedTables(client);
    if (order.length) await client.query(`TRUNCATE ${order.map((t) => `"${t}"`).join(', ')}`);
  } catch (err) {
    if (!err || err.code !== '3D000') throw err;
  } finally {
    if (client) client.release();
    await pool.end().catch(() => {});
  }
}

function writePrivateJson(file, value) {
  makePrivateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function shareRealSettings(config) {
  const shared = sm.realShared(config.app || {});
  const file = path.join(sm.paths('demo', config).privateDir, 'settings.json');
  let now = {};
  try {
    const read = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (read && typeof read === 'object' && !Array.isArray(read)) now = read;
  } catch {
    now = {};
  }
  const site = now.site && typeof now.site === 'object' && !Array.isArray(now.site) ? now.site : {};
  const next = { ...now, site: { ...site, publicUrl: shared.publicUrl } };
  if (shared.languages) next.languages = shared.languages;
  writePrivateJson(file, next);
}

async function prepareDemo(config, { log = console, warmUp = null, makePool = pgPool, signal = null } = {}) {
  const dir = assertDemoTarget(config);
  const pg = config.database.adapter === 'postgres';
  if (pg) await assertDemoDatabase(config, { makePool, missingOk: true });
  const manifest = sm.manifestOf();
  const marker = `${dir}.preparing`;
  if (manifestFits(manifest, config) && !newerSample(manifest, config)) {
    await fs.promises.rm(marker, { force: true });
    return { created: false };
  }
  stopIfAsked(signal);
  const p = sm.paths('demo', config);
  const mark = () => fs.promises.writeFile(marker, new Date().toISOString(), { mode: 0o600 });
  makePrivateDir(dir);
  const again = Boolean(manifest) || fs.existsSync(marker);
  if (again) {
    await mark();
    await emptyFolder(dir);
  }
  for (const d of [p.uploads, p.site, p.forms]) makePrivateDir(d);
  await copyInto(sm.SAMPLE_FILES, p.forms, { signal });
  const seed = demoClock().datedSeed(await fs.promises.readFile(sm.SAMPLE_SEED, 'utf8'), Date.now());
  if (seed) await fs.promises.writeFile(sm.datedSeedFile(), seed, { mode: 0o600 });
  else await fs.promises.rm(sm.datedSeedFile(), { force: true });
  if (pg) {
    await emptyDemoPg(config, makePool);
    if (!(await runScript(path.join(config.root, 'scripts', 'setup-postgres.js'), ['--demo-db'], setupEnv(config), log, signal))) {
      throw new sm.SiteModeError('demo_seed_failed');
    }
    await assertDemoDatabase(config, { makePool });
  } else {
    await fs.promises.rm(p.json, { force: true });
    const db = await createDb(sm.dbConfig('demo', config.database), { root: config.root });
    if (typeof db.close === 'function') await db.close();
  }
  stopIfAsked(signal);
  if (typeof warmUp === 'function') await warmUp();
  if (!again) await mark();
  shareRealSettings(config);
  for (const file of demoScripts(config.root)) {
    if (!(await runScript(file, SCRIPT_ARGS[path.basename(file)] || [], childEnv(config), log, signal))) throw new sm.SiteModeError('demo_seed_failed');
  }
  if (typeof warmUp === 'function') await warmUp();
  log.log('[site-mode] demo data made from the sample university');
  await takeSnapshot(config, { log, makePool, signal });
  await fs.promises.rm(marker, { force: true });
  await fs.promises.rm(restoreMarker(config), { force: true });
  const { day, hour } = sm.bangkokDay();
  if (hour >= 3) sm.writeState({ demoResetOn: day });
  return { created: true };
}

const restoreMarker = (config) => `${assertDemoTarget(config)}.restoring`;
const halfRestored = (config) => fs.existsSync(restoreMarker(config));

async function restoreDemo(config, { log = console, makePool = pgPool, signal = null } = {}) {
  stopIfAsked(signal);
  const dir = assertDemoTarget(config);
  const manifest = sm.manifestOf();
  if (!manifestFits(manifest, config)) throw new sm.SiteModeError('demo_not_prepared');
  const p = sm.paths('demo', config);
  const snap = p.snapshot;
  const marker = restoreMarker(config);
  const json = config.database.adapter === 'json';
  const saved = path.join(snap, json ? 'db.json' : 'pg.json');
  if (!fs.existsSync(saved)) throw new sm.SiteModeError('demo_not_prepared');
  const tables = json ? null : JSON.parse(await fs.promises.readFile(saved, 'utf8'));
  const earlier = fs.existsSync(marker);
  await fs.promises.writeFile(marker, new Date().toISOString(), { mode: 0o600 });
  try {
    if (json) {
      const tmp = `${p.json}.${process.pid}.tmp`;
      try {
        makePrivateDir(path.dirname(p.json));
        await fs.promises.copyFile(saved, tmp);
        fs.renameSync(tmp, p.json);
      } catch (err) {
        await fs.promises.rm(tmp, { force: true }).catch(() => {});
        throw Object.assign(err, { untouched: true });
      }
    } else {
      await restorePg(config, tables, { makePool });
    }
  } catch (err) {
    if (!earlier && err && err.untouched) await fs.promises.rm(marker, { force: true });
    throw err;
  }
  await emptyFolder(dir, (name) => name === 'snapshot');
  await copyInto(path.join(snap, 'files'), dir);
  await fs.promises.rm(marker, { force: true });
  log.log('[site-mode] demo data put back to its starting copy');
  return manifest;
}

const lastWeekOf = (config) => `${assertDemoTarget(config)}.last-week`;

function weekPassed(manifest = sm.manifestOf(), now = Date.now()) {
  const made = Date.parse((manifest && manifest.createdAt) || '');
  if (!Number.isFinite(made)) return false;
  const { weekOf } = demoClock();
  return weekOf(made) < weekOf(now);
}

async function putLastWeekBack(config) {
  const kept = lastWeekOf(config);
  if (!fs.existsSync(kept)) return false;
  const dir = assertDemoTarget(config);
  if (manifestFits(sm.manifestOf(), config)) {
    await fs.promises.rm(kept, { recursive: true, force: true });
    return false;
  }
  makePrivateDir(dir);
  await emptyFolder(dir);
  await fs.promises.writeFile(restoreMarker(config), new Date().toISOString(), { mode: 0o600 });
  fs.renameSync(kept, sm.paths('demo', config).snapshot);
  await fs.promises.rm(`${dir}.preparing`, { force: true });
  return true;
}

async function renewDemo(config, { log = console, warmUp = null, makePool = pgPool, signal = null } = {}) {
  const dir = assertDemoTarget(config);
  const kept = lastWeekOf(config);
  if (!manifestFits(sm.manifestOf(), config) || !weekPassed()) return { renewed: false };
  stopIfAsked(signal);
  await fs.promises.rm(kept, { recursive: true, force: true });
  await fs.promises.writeFile(`${dir}.preparing`, new Date().toISOString(), { mode: 0o600 });
  fs.renameSync(sm.paths('demo', config).snapshot, kept);
  try {
    await prepareDemo(config, { log, warmUp, makePool, signal });
  } catch (err) {
    if (signal && signal.aborted) throw err;
    log.error(`[site-mode] this week's demo data could not be made: ${err.message}; last week's stays in use and it is tried again the next night`);
    await putLastWeekBack(config);
    await restoreDemo(config, { log, makePool, signal });
    return { renewed: false };
  }
  await fs.promises.rm(kept, { recursive: true, force: true });
  log.log('[site-mode] demo data moved on to this week');
  return { renewed: true };
}

module.exports = { prepareDemo, renewDemo, weekPassed, putLastWeekBack, restoreDemo, halfRestored, takeSnapshot, assertDemoTarget, assertDemoDatabase, manifestFits, childEnv, demoScripts, sampleVersion, SCRIPT_ARGS, exportPg, restorePg, orderedTables };
