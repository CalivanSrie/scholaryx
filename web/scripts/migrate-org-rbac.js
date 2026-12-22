'use strict';

const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);

const { loadConfig } = require('../server/lib/config');
const { createDb } = require('../server/db');
const { createFacultySites } = require('../server/lib/faculty-sites');
const { siteDirFor } = require('../server/lib/landing');
const { refuseWhileRunning, jsonFileOf } = require('../server/lib/running-server');
const M = require('../server/lib/org-migrate');
const { refuseNpmFlags } = require('./lib/npm-flags');

async function run({ dryRun = false, noBackup = false, log = console.log } = {}) {
  const config = loadConfig();
  if (!dryRun) refuseWhileRunning(config.database, config.root, 'the organisation structure');
  const db = await createDb(config.database, { root: config.root });
  const sites = createFacultySites(siteDirFor(config.root)).list();
  const plan = await M.planOrgMigration({ db, appConfig: config.app, branding: config.branding, sites });
  if (M.isEmpty(plan)) {
    log('Nothing to do: the organisation structure and every account\'s roles are already in place.');
    return { plan, written: false, backup: '' };
  }
  M.describe(plan).forEach((line) => log(`  ${line}`));
  log(M.summary(plan));
  if (dryRun) {
    log('Dry run: nothing was written. Run again without --dry-run to apply.');
    return { plan, written: false, backup: '' };
  }
  const jsonFile = jsonFileOf(config.database, config.root);
  const backup = noBackup ? '' : M.backupBeforeMigration({ db, database: config.database, root: config.root, jsonFile });
  if (backup) log(`Backup: ${backup}`);
  await M.applyOrgMigration(db, plan);
  const settings = createSettings({ appConfig: config.app, envState });
  settings.audit({ action: 'org_rbac_migrated', name: `${M.summary(plan)}${backup ? `; backup ${path.basename(backup)}` : ''}`, by: 'system', byName: 'npm run migrate:org-rbac' });
  log('Done.');
  return { plan, written: true, backup };
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  Promise.resolve()
    .then(() => {
      refuseNpmFlags('migrate:org-rbac', { '--dry-run': 'dry-run' }, '--dry-run');
      return run({ dryRun: args.has('--dry-run'), noBackup: args.has('--no-backup') });
    })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`Migration stopped: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { run };
