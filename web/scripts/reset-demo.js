'use strict';

/**
 * Deletes the json database file (data/db.json, or the file set in config/database.json or SCX_JSON_FILE)
 * so the next start rebuilds it from the starting data (data/seed.json, or SCX_SEED_FILE). Only for the json try-out database: with any other
 * database (SCX_DB_ADAPTER=postgres in .env, for example) it removes nothing.
 */

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

loadSecretsEnv(ROOT); // .env may choose the database
const { loadConfig } = require('../server/lib/config');
const { refuseWhileRunning } = require('../server/lib/running-server');

const { database } = loadConfig();
if (database.adapter !== 'json') {
  console.error(`This installation uses the "${database.adapter}" database, not the json try-out file. Nothing was removed.`);
  process.exit(1);
}
try {
  // The server would write its copy in memory back to the file, so nothing would be reset.
  refuseWhileRunning(database, ROOT, 'the file again');
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const file = path.resolve(ROOT, (database.json && database.json.file) || 'data/db.json');
const shown = path.relative(ROOT, file) || file;
if (fs.existsSync(file)) {
  fs.unlinkSync(file);
  console.log(`Removed ${shown}. It will be rebuilt from the starting data on next start.`);
} else {
  console.log(`Nothing to reset: ${shown} does not exist.`);
}
