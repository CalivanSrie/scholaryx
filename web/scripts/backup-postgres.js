'use strict';

const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');
const { dumpSslEnv, makeBackupDir, startDumpFile } = require('../server/lib/backups/pg');

const BY = 'npm run db:backup';

class BackupError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function backup({
  config, env = process.env, envState = null, settings = null, paths: givenPaths = null, spawnImpl = undefined, clientImpl = undefined, log = console,
} = {}) {
  const sm = require('../server/lib/site-mode');
  const B = require('../server/lib/backups');
  const database = (config && config.database) || {};
  const opts = database.postgres || {};
  const raw = env.SCX_DB_URL || opts.url || opts.connectionString;
  if (!raw) throw new BackupError('no_database', 'Set SCX_DB_URL first.');
  const paths = givenPaths || sm.paths('real', config);
  const site = settings || sm.settingsFor('real', { appConfig: config.app, envState });
  const svc = B.createBackups({
    db: { name: 'postgres' }, settings: site, access: { tree: () => ({ rootId: '' }), can: () => false }, siteMode: 'real',
    dir: paths.backups, privateDir: paths.privateDir, database: { ...database, adapter: 'postgres', postgres: { ...opts, url: raw } }, env, spawnImpl, clientImpl,
    log: { warn: (t) => log.log(t), log: (t) => log.log(t) },
  });
  const keepEnv = Number(env.SCX_BACKUP_KEEP);
  if (Number.isInteger(keepEnv) && keepEnv >= 1) {
    const saved = svc.config;
    svc.config = () => ({ ...saved(), keep: keepEnv });
  }
  if (svc.key().state === 'invalid') throw new BackupError('backup_key_invalid', 'SCX_BACKUP_KEY is set but is not a 32-byte base64 key. Nothing was backed up.');
  let row;
  let admissions = null;
  let rotated = { removed: 0 };
  try {
    await svc.withLock(async () => {
      row = await svc.makeOne('cli');
      if (!row.ok) return;
      site.audit({ action: 'backup_made', name: `${row.id} size=${row.size}`, by: 'system', byName: BY });
      admissions = await svc.makeAdmissions(row);
      if (admissions) site.audit({ ...svc.admissionsAudit(admissions), by: 'system', byName: BY });
      rotated = await svc.rotateNow();
    });
  } catch (err) {
    if (err && err.code === 'backup_running') throw new BackupError('backup_running', 'A backup or a test restore is running. Try again when it has finished.');
    throw err;
  }
  if (!row.ok) {
    site.audit({ action: 'backup_failed', name: `${row.id} ${row.error}`, by: 'system', byName: BY });
    const hint = row.error === 'dump_not_started' ? ' Set PG_BIN to the PostgreSQL bin folder.' : '';
    throw new BackupError(row.error || 'backup_failed', `pg_dump failed (${row.error}).${hint}`);
  }
  const file = path.join(paths.backups, row.file);
  log.log(`Backed up to ${file} (${Math.round(row.size / 1024)} KB)${row.file.endsWith('.enc') ? ', encrypted with SCX_BACKUP_KEY' : ''}. Removed ${rotated.removed} older.`);
  if (!row.file.endsWith('.enc')) log.log('This backup is not encrypted. Set SCX_BACKUP_KEY to encrypt backups.');
  log.log('The newest backup that passed a test restore is never removed.');
  log.log('The backup does not hold these folders and files. Copy them with it (the keys in the private folder open the files):');
  log.log(`  uploads  ${paths.uploads || path.resolve(env.SCX_UPLOAD_DIR || path.join(ROOT, 'data', 'uploads'))}`);
  log.log(`  forms    ${paths.forms || ''}`);
  log.log(`  pages    ${paths.site || path.resolve(env.SCX_SITE_DIR || path.join(ROOT, 'data', 'site'))}`);
  log.log(`  private  ${paths.privateDir}`);
  log.log('  settings .env (and web/.env if you use it), and your logo in web/public/assets/');
  log.log('Restore a backup the web page listed with: npm run db:restore -- --file <name> --yes-replace-all-data');
  if (admissions && admissions.ok) log.log(`Admissions database backed up to ${path.join(paths.backups, admissions.file)}.`);
  if (admissions && !admissions.ok) throw new BackupError(admissions.error, `The main database was backed up, but the admissions database was not (${admissions.error}).`);
  return row;
}

async function main() {
  const envState = loadSecretsEnv(ROOT);
  const config = require('../server/lib/config').loadConfig();
  await backup({ config, envState });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Backup failed: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { backup, BackupError, dumpSslEnv, makeBackupDir, startDumpFile };
