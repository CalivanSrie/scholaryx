// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);
const { loadConfig } = require('../server/lib/config');
const sm = require('../server/lib/site-mode');
const { createDb } = require('../server/db');
const { createAccess } = require('../server/lib/access');
const { refuseWhileRunning } = require('../server/lib/running-server');
const { createSecondAdmin, settle, YES_HOURS } = require('../server/lib/second-admin');
const { shown, quoted } = require('../server/lib/plain-text');

const BY = 'npm run admin:confirm';
const USAGE = [
  'Usage: npm run admin:confirm -- <command>',
  '  list            changes that wait for a second administrator',
  '  confirm <code>  confirm one on the server, when no other administrator can do it in the app',
].join('\n');
const codeOf = (entry) => entry.id.slice(0, 10);

async function main() {
  const [command = 'list', code = '', ...rest] = process.argv.slice(2).map((s) => String(s).trim());
  if (!['list', 'confirm'].includes(command) || rest.length || (command === 'confirm') !== Boolean(code)) {
    console.log(USAGE);
    process.exitCode = command === 'help' ? 0 : 1;
    return;
  }
  const config = loadConfig();
  const mode = sm.current();
  const database = sm.dbConfig(mode, config.database);
  refuseWhileRunning(database, config.root, 'the confirmation');
  const settings = sm.settingsFor(mode, { appConfig: config.app, envState });
  const db = await createDb(database, { root: config.root });
  try {
    const access = createAccess(config.app);
    await access.reload(db);
    const second = createSecondAdmin({ db, settings, access });
    if (!second.ready()) {
      console.error('This database does not keep such requests.');
      process.exitCode = 1;
      return;
    }
    const waiting = await second.waiting();
    if (command === 'list') {
      if (!waiting.length) console.log('Nothing waits for a second administrator.');
      for (const e of waiting) console.log(`${shown(codeOf(e))}  ${quoted(e.byName, 120)} asked until ${new Date(e.expires).toISOString()}: ${quoted(second.label(e), 1000)}`);
      return;
    }
    const found = waiting.filter((e) => codeOf(e) === code);
    if (found.length !== 1 || !(await settle(db, found[0], { id: 'system', name: BY }, true))) {
      console.error(`No waiting change ${quoted(code, 60)}. Run: npm run admin:confirm -- list`);
      process.exitCode = 1;
      return;
    }
    settings.audit({ action: 'second_admin_confirmed', name: `${found[0].byName}: ${second.label(found[0])}`, by: 'system', byName: BY });
    console.log(`Confirmed: ${quoted(second.label(found[0]), 1000)}\n${quoted(found[0].byName, 120)} can now make the same change again within ${YES_HOURS} hours.`);
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
