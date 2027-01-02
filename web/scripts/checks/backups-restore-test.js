'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { fakeSpawn, fakeClient, KEY } = require('./backups');

async function refusedWith(p, code) {
  let err = null;
  try {
    await p;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `refused with ${code}`);
  assert.equal(err.code, code, `${err.code} ${err.message}`);
  return err;
}

async function restoreWorld(root, { env = {} } = {}) {
  const { SAMPLE_SEED } = require('../lib/fixtures');
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkrestore-'));
  const dbFile = path.join(tmp, 'data', 'db.json');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const database = { adapter: 'json', json: { file: dbFile, seed: SAMPLE_SEED } };
  const audits = [];
  let overrides = {};
  const settings = { audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; }, privateDir: path.join(tmp, 'private') };
  const paths = { mode: 'real', privateDir: settings.privateDir, backups: path.join(tmp, 'backups'), json: dbFile };
  const open = () => createDb(database, { root: tmp });
  const B = require('../../server/lib/backups');
  const service = (db) => B.createBackups({
    db, settings, access: { tree: () => ({ rootId: 'root' }), can: () => true }, features: { on: () => true }, siteMode: 'real', modeNow: () => 'real',
    dir: paths.backups, privateDir: paths.privateDir, database, env, log: { warn() {}, log() {} },
  });
  const lines = [];
  const restore = (argv, more = {}) => require('../restore-backup').restore({
    argv, config: { database }, root: tmp, env, settings, paths, modeNow: () => 'real', refuse: () => {}, log: { log: (t) => lines.push(t) }, ...more,
  });
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { tmp, dbFile, database, audits, settings, paths, open, service, restore, lines, cleanup, env };
}

async function backupsRestoreTestChecks({ check, root }) {
  const R = require('../restore-backup');

  await check('backups (restore): db:restore takes only --file <name> and --yes-replace-all-data, refuses without the confirmation, on demo data and while the server runs', async () => {
    assert.deepEqual(R.parseArgs(['--file', 'scholaryx-20261211-020000.dump', '--yes-replace-all-data']), { file: 'scholaryx-20261211-020000.dump', confirmed: true, help: false });
    assert.equal(R.parseArgs(['--file=scholaryx-20261211-020000.json.enc']).file, 'scholaryx-20261211-020000.json.enc');
    await refusedWith(Promise.resolve().then(() => R.parseArgs(['--force'])), 'bad_argument');
    const w = await restoreWorld(root);
    try {
      await refusedWith(w.restore(['--yes-replace-all-data']), 'file_missing');
      await refusedWith(w.restore(['--file', '../secrets.env', '--yes-replace-all-data']), 'file_missing');
      await refusedWith(w.restore(['--file', 'scholaryx-20261211-020000.json']), 'confirm_missing');
      await refusedWith(w.restore(['--file', 'scholaryx-20261211-020000.json', '--yes-replace-all-data'], { modeNow: () => 'demo' }), 'demo_mode');
      const running = Object.assign(new Error('Scholaryx is running'), { code: 'SCX_SERVER_RUNNING' });
      await refusedWith(w.restore(['--file', 'scholaryx-20261211-020000.json', '--yes-replace-all-data'], { refuse: () => { throw running; } }), 'SCX_SERVER_RUNNING');
      await refusedWith(w.restore(['--file', 'scholaryx-20261211-020000.json', '--yes-replace-all-data']), 'not_listed');
      const { refuseWhileRunning } = require('../../server/lib/running-server');
      const src = fs.readFileSync(path.join(root, 'scripts', 'restore-backup.js'), 'utf8');
      assert.ok(src.includes("require('../server/lib/running-server').refuseWhileRunning"), 'the real check is the default');
      assert.equal(typeof refuseWhileRunning, 'function');
    } finally {
      w.cleanup();
    }
  });

  await check('backups (restore): a json restore checks the sha256, backs up the current data first, replaces the database and is audited', async () => {
    const w = await restoreWorld(root);
    try {
      const db = await w.open();
      const made = await w.service(db).makeOne('person1');
      assert.equal(made.ok, true, made.error);
      const usersThen = (await db.listUsers()).length;
      await db.createUser({ studentId: 'restore-later', email: 'later@example.org', name: 'Later', faculty: '', passwordHash: 'x', role: 'student' });
      await db.close();
      assert.ok(JSON.parse(fs.readFileSync(w.dbFile, 'utf8')).users.some((u) => u.studentId === 'restore-later'));

      const file = path.join(w.paths.backups, made.file);
      const good = fs.readFileSync(file);
      fs.writeFileSync(file, Buffer.concat([good, Buffer.from(' ')]));
      await refusedWith(w.restore(['--file', made.file, '--yes-replace-all-data']), 'sha_mismatch');
      fs.writeFileSync(file, good);
      assert.ok(JSON.parse(fs.readFileSync(w.dbFile, 'utf8')).users.some((u) => u.studentId === 'restore-later'), 'nothing changed after a refusal');

      const out = await w.restore(['--file', made.file, '--yes-replace-all-data']);
      assert.equal(out.done, true);
      assert.equal(out.restored, made.id);
      const data = JSON.parse(fs.readFileSync(w.dbFile, 'utf8'));
      assert.equal(data.users.length, usersThen);
      assert.ok(!data.users.some((u) => u.studentId === 'restore-later'));
      const records = require('../../server/lib/backups/records').createRecords(w.paths.privateDir);
      const before = records.get(out.before);
      assert.equal(before.by, 'restore');
      assert.ok(JSON.parse(fs.readFileSync(path.join(w.paths.backups, before.file), 'utf8')).users.some((u) => u.studentId === 'restore-later'), 'the replaced data was backed up first');
      assert.deepEqual(w.audits.map((a) => a.action), ['backup_made', 'backup_restored']);
      assert.equal(w.audits[1].name, `${made.id} before=${before.id}`);
      assert.equal(w.audits[1].byName, 'npm run db:restore');
      assert.ok(!fs.existsSync(path.join(w.paths.backups, '.scholaryx-backup.lock')));
      assert.deepEqual(fs.readdirSync(path.join(w.paths.privateDir, 'restore-test')), []);
      assert.ok(!fs.readdirSync(path.dirname(w.dbFile)).some((f) => f.endsWith('.tmp')));
      const reopened = await w.open();
      assert.equal((await reopened.listUsers()).length, usersThen);
      await reopened.close();
      await refusedWith(w.restore(['--file', 'scholaryx-20991231-000000.json', '--yes-replace-all-data']), 'not_listed');
    } finally {
      w.cleanup();
    }
  });

  await check('backups (restore): an encrypted backup is restored only with its key, and a lock held by a running backup stops the restore', async () => {
    const w = await restoreWorld(root, { env: { SCX_BACKUP_KEY: KEY } });
    try {
      const db = await w.open();
      const made = await w.service(db).makeOne('person1');
      await db.close();
      assert.match(made.file, /\.json\.enc$/);
      w.env.SCX_BACKUP_KEY = '';
      await refusedWith(w.restore(['--file', made.file, '--yes-replace-all-data']), 'key_missing');
      w.env.SCX_BACKUP_KEY = KEY;
      const { identityOfThisProcess } = require('../../server/lib/running-server');
      const lock = path.join(w.paths.backups, '.scholaryx-backup.lock');
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...identityOfThisProcess() }));
      await refusedWith(w.restore(['--file', made.file, '--yes-replace-all-data']), 'backup_running');
      fs.rmSync(lock);
      const out = await w.restore(['--file', made.file, '--yes-replace-all-data']);
      assert.equal(out.done, true);
      assert.ok(Array.isArray(JSON.parse(fs.readFileSync(w.dbFile, 'utf8')).users));
    } finally {
      w.cleanup();
    }
  });

  await check('backups (restore): a postgres restore backs up first, then runs pg_restore in one transaction with fixed arguments and the password only in its environment', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkrestore-pg-'));
    const secret = 'restore-Secret-9';
    const url = `postgres://scx:${secret}@db.example:5432/scholaryx`;
    try {
      const database = { adapter: 'postgres', postgres: { url } };
      const audits = [];
      const settings = { audit: (e) => audits.push(e), get: () => ({}), getOverrides: () => ({}), saveOverrides() {}, privateDir: path.join(tmp, 'private') };
      const paths = { mode: 'real', privateDir: settings.privateDir, backups: path.join(tmp, 'backups') };
      const spawn = fakeSpawn();
      const client = fakeClient();
      const B = require('../../server/lib/backups');
      const svc = B.createBackups({
        db: { name: 'postgres' }, settings, access: { tree: () => ({ rootId: 'root' }), can: () => true }, features: { on: () => true }, siteMode: 'real', modeNow: () => 'real',
        dir: paths.backups, privateDir: paths.privateDir, database, env: {}, spawnImpl: spawn.spawnImpl, clientImpl: client.clientImpl, log: { warn() {}, log() {} },
      });
      const made = await svc.makeOne('person1');
      assert.equal(made.ok, true, made.error);
      const synced = [];
      const spawnSyncImpl = (file, args, opts) => {
        synced.push({ file, args: [...args], env: { ...opts.env } });
        return { status: 0 };
      };
      const run = (argv, more = {}) => R.restore({
        argv, config: { database }, root: tmp, env: {}, settings, paths, modeNow: () => 'real', refuse: () => {}, spawnSyncImpl, spawnImpl: spawn.spawnImpl, clientImpl: client.clientImpl, log: { log() {} }, ...more,
      });
      const out = await run(['--file', made.file, '--yes-replace-all-data']);
      assert.equal(out.done, true);
      assert.equal(spawn.calls.length, 2, 'pg_dump ran for the backup and again for the data before the restore');
      assert.equal(synced.length, 1);
      const call = synced[0];
      assert.match(path.basename(call.file), /^pg_restore(\.exe)?$/);
      assert.deepEqual(call.args, ['--clean', '--if-exists', '--single-transaction', '--dbname=postgres://scx@db.example:5432/scholaryx', path.join(paths.backups, made.file)]);
      assert.ok(!call.args.join(' ').includes(secret));
      assert.equal(call.env.PGPASSWORD, secret);
      assert.deepEqual(audits.map((a) => a.action), ['backup_made', 'backup_restored']);
      const lines = [];
      const folder = path.join(paths.backups, 'admissions');
      fs.mkdirSync(folder, { recursive: true });
      const older = Array.from({ length: 20 }, (_, i) => `scholaryx-admissions-202001${String(i + 1).padStart(2, '0')}-020000.dump`);
      for (const f of older) fs.writeFileSync(path.join(folder, f), 'x');
      const adm = 'postgres://adm:Adm-pw-3@db.example:5432/scholaryx_admissions';
      const withAdmissions = { env: { SCX_ADMISSIONS_DB_URL: adm }, log: { log: (t) => lines.push(t) } };
      audits.length = 0;
      const later = await run(['--file', made.file, '--yes-replace-all-data'], withAdmissions);
      const copy = `scholaryx-admissions-${later.before.replace(/^bk_/, '')}.dump`;
      assert.deepEqual(fs.readdirSync(folder).sort(), [...older, copy].sort(), 'the current admissions data is backed up and no older backup is removed, since it may be the one to restore');
      assert.deepEqual(audits.map((a) => a.action), ['backup_made', 'backup_admissions_made', 'backup_restored']);
      assert.ok(lines.some((l) => l.includes(copy)) && !lines.join('\n').includes('Adm-pw-3'));
      const good = spawn.spawnImpl;
      const bad = fakeSpawn({ status: 1 }).spawnImpl;
      audits.length = 0;
      const anyway = await run(['--file', made.file, '--yes-replace-all-data'], { ...withAdmissions, spawnImpl: (f, a, o) => (a.some((x) => x.includes('scholaryx_admissions')) ? bad : good)(f, a, o) });
      assert.equal(anyway.done, true, 'a new machine without the admissions database yet can still restore the main one');
      assert.deepEqual(audits.map((a) => a.action), ['backup_made', 'backup_admissions_failed', 'backup_restored']);
      assert.ok(lines.some((l) => /^WARNING: the admissions database could not be backed up/.test(l)));
      const failing = (argv) => run(argv, { spawnSyncImpl: () => ({ status: 1 }) });
      await refusedWith(failing(['--file', made.file, '--yes-replace-all-data']), 'restore_failed');
      await refusedWith(run(['--file', made.file, '--yes-replace-all-data'], { config: { database: { adapter: 'json', json: { file: path.join(tmp, 'db.json') } } } }), 'wrong_driver');
      await refusedWith(run(['--file', made.file, '--yes-replace-all-data'], { config: { database: { adapter: 'mysql' } } }), 'no_driver');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('backups (restore): the db:backup command still works from the shared helpers and its rotation never removes the newest tested backup', async () => {
    const cli = require('../backup-postgres');
    const PG = require('../../server/lib/backups/pg');
    assert.equal(cli.dumpSslEnv, PG.dumpSslEnv);
    assert.equal(cli.makeBackupDir, PG.makeBackupDir);
    assert.equal(cli.startDumpFile, PG.startDumpFile);
    assert.deepEqual(PG.dumpSslEnv({ ssl: true }, {}), { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' });
    assert.deepEqual(PG.dumpSslEnv({ ssl: true, sslRejectUnauthorized: false }), { PGSSLMODE: 'require' });
    const src = fs.readFileSync(path.join(root, 'scripts', 'backup-postgres.js'), 'utf8');
    assert.match(src, /svc\.makeOne\('cli'\)/, 'the command makes backups with the same code as the web');
    assert.match(src, /svc\.rotateNow\(\)/, 'and rotates with it, which keeps the newest tested backup');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkcli-'));
    try {
      const part = PG.startDumpFile(tmp, `scholaryx-${crypto.randomBytes(2).toString('hex')}.dump`);
      assert.ok(fs.existsSync(part));
      if (process.platform !== 'win32') assert.equal(fs.statSync(part).mode & 0o077, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('backups (restore): db:backup encrypts with SCX_BACKUP_KEY, lists its backup in backups.json and marks the backups its rotation removes', async () => {
    const cli = require('../backup-postgres');
    const R = require('../../server/lib/backups/records');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkcli2-'));
    const secret = 'cli-Secret-7';
    try {
      const audits = [];
      const settings = { audit: (e) => audits.push(e), get: () => ({}), getOverrides: () => ({}), saveOverrides() {}, privateDir: path.join(tmp, 'private') };
      const paths = { mode: 'real', privateDir: settings.privateDir, backups: path.join(tmp, 'backups'), uploads: path.join(tmp, 'uploads'), forms: path.join(tmp, 'forms'), site: path.join(tmp, 'site') };
      fs.mkdirSync(paths.backups, { recursive: true });
      fs.mkdirSync(paths.privateDir, { recursive: true });
      const records = R.createRecords(paths.privateDir);
      const old = [];
      for (let i = 0; i < 4; i += 1) {
        const stamp = `2020010${i + 1}-020000`;
        const file = `scholaryx-${stamp}.dump`;
        fs.writeFileSync(path.join(paths.backups, file), crypto.randomBytes(200));
        old.push(records.add({ id: `bk_${stamp}`, file, driver: 'postgres', size: 200, sha256: 'b'.repeat(64), startedAt: '2020-01-01T02:00:00Z', finishedAt: '2020-01-01T02:00:00Z', by: 'schedule', ok: true, error: null, manifest: { appVersion: null, tables: {} }, test: i === 0 ? { at: '2020-01-01T03:00:00Z', by: 'schedule', ok: true, tables: {}, missing: [], error: null } : null }));
      }
      const spawn = fakeSpawn();
      const lines = [];
      const env = { SCX_DB_URL: `postgres://scx:${secret}@db.example:5432/scholaryx`, SCX_BACKUP_KEY: KEY, SCX_BACKUP_KEEP: '2' };
      const row = await cli.backup({ config: { database: { adapter: 'postgres', postgres: {} } }, env, settings, paths, spawnImpl: spawn.spawnImpl, clientImpl: fakeClient().clientImpl, log: { log: (t) => lines.push(t) } });
      assert.equal(row.ok, true, row.error);
      assert.match(row.file, /^scholaryx-\d{8}-\d{6}\.dump\.enc$/, 'encrypted when the key is set');
      assert.ok(!fs.readdirSync(paths.backups).some((f) => /\.dump$/.test(f) && !old.some((o) => o.file === f)), 'no plain copy of the new dump');
      assert.ok(!fs.readdirSync(paths.backups).some((f) => f.endsWith('.part')), 'no part file');
      assert.ok(!spawn.calls[0].args.join(' ').includes(secret) && spawn.calls[0].env.PGPASSWORD === secret);
      const listed = R.createRecords(paths.privateDir);
      assert.equal(listed.list()[0].id, row.id);
      assert.equal(listed.get(row.id).by, 'cli');
      const left = fs.readdirSync(paths.backups).filter((f) => R.NAME.test(f)).sort();
      assert.deepEqual(left, [old[0].file, old[3].file, row.file].sort(), 'the newest two and the newest tested stay');
      for (const o of [old[1], old[2]]) assert.ok(listed.get(o.id).removedAt, `${o.file} marked removed`);
      assert.equal(listed.get(old[0].id).removedAt, null);
      assert.deepEqual(audits.map((a) => a.action), ['backup_made', 'backups_rotated']);
      for (const place of [paths.uploads, paths.forms, paths.site, paths.privateDir, '.env']) assert.ok(lines.some((l) => l.includes(place)), `the command names what the backup does not hold: ${place}`);
      assert.ok(!lines.join('\n').includes(secret));
      await refusedWith(cli.backup({ config: { database: {} }, env: {}, settings, paths, log: { log() {} } }), 'no_database');
      await refusedWith(cli.backup({ config: { database: {} }, env: { ...env, SCX_BACKUP_KEY: 'short' }, settings, paths, log: { log() {} } }), 'backup_key_invalid');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports = { backupsRestoreTestChecks, restoreWorld };
