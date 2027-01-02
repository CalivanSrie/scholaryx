'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

const NAME = /^scholaryx-\d{8}-\d{6}\.(dump|json)(\.enc)?$/;
const CONFIRM = '--yes-replace-all-data';
const BY = 'npm run db:restore';
const USAGE = [
  'Usage: npm run db:restore -- --file <name> --yes-replace-all-data',
  '  <name>  a backup listed on the Backups page, for example scholaryx-20261211-020000.dump',
  'Stop the server first. The current data is backed up before it is replaced, and the change history records the restore.',
].join('\n');

class RestoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const out = { file: '', confirmed: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === CONFIRM) out.confirmed = true;
    else if (a === '--file') {
      out.file = String(argv[i + 1] || '');
      i += 1;
    } else if (a.startsWith('--file=')) out.file = a.slice(7);
    else throw new RestoreError('bad_argument', `Unknown argument: ${a.slice(0, 60)}\n${USAGE}`);
  }
  return out;
}

async function restore({
  argv = [], config, root = ROOT, env = process.env, envState = null, refuse = null, spawnSyncImpl = spawnSync, spawnImpl = undefined, clientImpl = undefined,
  createDb = null, log = console, settings = null, paths: givenPaths = null, modeNow = null,
} = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    log.log(USAGE);
    return { done: false };
  }
  if (!NAME.test(args.file)) throw new RestoreError('file_missing', `Give the name of a backup with --file.\n${USAGE}`);
  if (!args.confirmed) throw new RestoreError('confirm_missing', `This replaces ALL data with the backup. Add ${CONFIRM} to go on.\n${USAGE}`);
  const sm = require('../server/lib/site-mode');
  if ((modeNow || sm.current)() !== 'real') throw new RestoreError('demo_mode', 'The site uses the demo data set. Switch to the real data first (npm run site-mode -- real).');
  const database = config.database || {};
  (refuse || require('../server/lib/running-server').refuseWhileRunning)(database, root, 'the restored database');
  const adapter = database.adapter;
  if (adapter !== 'postgres' && adapter !== 'json') throw new RestoreError('no_driver', `No restore for the "${adapter}" database.`);
  const paths = givenPaths || sm.paths('real', config);
  const B = require('../server/lib/backups');
  const R = require('../server/lib/backups/records');
  const C = require('../server/lib/backups/crypt');
  const PG = require('../server/lib/backups/pg');
  const { forgetSealedOnly, hasMarks } = require('../server/lib/sealed-only');
  const { RESTORED_COMMAND } = require('../server/lib/vault');
  const records = R.createRecords(paths.privateDir, { exists: (f) => fs.existsSync(path.join(paths.backups, f)) });
  const row = records.byFile(args.file);
  if (!row || !row.ok || row.removedAt) throw new RestoreError('not_listed', `${args.file} is not a finished backup in backups.json. Only backups the Backups page lists can be restored.`);
  if (row.driver !== adapter) throw new RestoreError('wrong_driver', `${args.file} is a ${row.driver} backup; this installation uses ${adapter}.`);
  const file = path.join(paths.backups, row.file);
  if (!fs.existsSync(file)) throw new RestoreError('file_gone', `${file} is not there.`);
  const sha = await B.sha256Of(file);
  if (sha !== row.sha256) throw new RestoreError('sha_mismatch', `${args.file} does not match the checksum recorded when it was made. It was changed or damaged: not restored.`);
  const release = B.takeLockFile(paths.backups);
  if (!release) throw new RestoreError('backup_running', 'A backup or a test restore is running. Try again when it has finished.');
  const site = settings || sm.settingsFor('real', { appConfig: config.app, envState });
  const tmp = path.join(paths.privateDir, 'restore-test', `restore-${crypto.randomBytes(8).toString('hex')}`);
  let db = null;
  try {
    const jsonFile = adapter === 'json' ? require('../server/lib/running-server').jsonFileOf(database, root) : '';
    let before = null;
    if (adapter === 'postgres' || fs.existsSync(jsonFile)) {
      db = adapter === 'postgres' ? { name: 'postgres' } : await (createDb || require('../server/db').createDb)(database, { root });
      const svc = B.createBackups({
        db, settings: site, access: { tree: () => ({ rootId: '' }), can: () => false }, siteMode: 'real', dir: paths.backups, privateDir: paths.privateDir, database, env, spawnImpl, clientImpl,
      });
      before = await svc.makeOne('restore');
      if (!before.ok) throw new RestoreError('backup_failed', `The backup of the current data failed (${before.error}). Nothing was restored.`);
      site.audit({ action: 'backup_made', name: `${before.id} size=${before.size}`, by: 'system', byName: BY });
      log.log(`Backed up the current data first: ${before.file}`);
      const admissions = await svc.makeAdmissions(before, { keep: Number.MAX_SAFE_INTEGER });
      if (admissions) site.audit({ ...svc.admissionsAudit(admissions), by: 'system', byName: BY });
      if (admissions && admissions.ok) log.log(`Backed up the current admissions data too: ${admissions.file}. This command does not change it.`);
      if (admissions && !admissions.ok) log.log(`WARNING: the admissions database could not be backed up (${admissions.error}). This command does not change it, but back it up yourself before you restore admissions.`);
    }
    require('../server/lib/owner-only').makePrivateDir(path.dirname(tmp));
    require('../server/lib/owner-only').makePrivateDir(tmp);
    let plain = file;
    if (row.file.endsWith('.enc')) {
      const key = C.keyFrom(env.SCX_BACKUP_KEY);
      if (key.state !== 'ok') throw new RestoreError('key_missing', 'This backup is encrypted. Set SCX_BACKUP_KEY to the key it was made with.');
      plain = path.join(tmp, row.file.replace(/\.enc$/, ''));
      await C.decryptFile(file, plain, key.key);
    }
    forgetSealedOnly(site, ['text']);
    if (adapter === 'postgres') {
      const opts = database.postgres || {};
      const url = opts.url || env.SCX_DB_URL || opts.connectionString;
      if (!url) throw new RestoreError('no_database', 'Set SCX_DB_URL first.');
      const run = spawnSyncImpl(PG.pgRestore(), PG.liveRestoreArgs(url, plain), { env: PG.childEnv(url, opts, env), stdio: ['ignore', 'inherit', 'inherit'] });
      if (run.error) throw new RestoreError('restore_not_started', `pg_restore did not start (${run.error.message}). Set PG_BIN to the PostgreSQL bin folder.`);
      if (run.status !== 0) throw new RestoreError('restore_failed', `pg_restore failed (exit ${run.status}). The single transaction was rolled back: the data is as it was.`);
    } else {
      const text = await fsp.readFile(plain, 'utf8');
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new RestoreError('unreadable', `${args.file} is not a readable json backup.`);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.users)) throw new RestoreError('unreadable', `${args.file} is not a readable json backup.`);
      if (db && typeof db.close === 'function') await db.close();
      db = null;
      const next = `${jsonFile}.${crypto.randomBytes(6).toString('hex')}.restore.tmp`;
      const fh = await fsp.open(next, 'wx', 0o600);
      try {
        await fh.writeFile(text, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fsp.rename(next, jsonFile);
    }
    site.audit({ action: 'backup_restored', name: `${row.id}${before ? ` before=${before.id}` : ''}`, by: 'system', byName: BY });
    log.log(`Restored ${row.file}. Start the server again (npm start).`);
    if (hasMarks(site)) log.log(`If you also put older uploaded files back by hand, run this before you start the server: ${RESTORED_COMMAND}`);
    return { done: true, restored: row.id, before: before ? before.id : null };
  } finally {
    if (db && typeof db.close === 'function') await db.close();
    await fsp.rm(tmp, { recursive: true, force: true });
    release();
  }
}

async function main() {
  const envState = loadSecretsEnv(ROOT);
  const config = require('../server/lib/config').loadConfig();
  await restore({ argv: process.argv.slice(2), config, envState });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Restore stopped: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { restore, parseArgs, RestoreError, USAGE, CONFIRM };
