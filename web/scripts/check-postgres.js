'use strict';

/**
 * Runs every automated check against PostgreSQL, on a database kept for tests only.
 *   npm run check:postgres
 * Needs SCX_DB_TEST_URL (in .env or the private secrets.env), a database whose name ends in "_test".
 * It empties that database, loads the demo data (scripts/setup-postgres.js --demo), then runs the checks.
 * It refuses any other database name, so the real data can never be wiped by mistake.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT } = require('../server/lib/config');
const { loadSecretsEnv } = require('../server/lib/settings');

// The checks must not see this installation's own secrets (SSO secret, file keys): keep the environment as
// it was, and take only the test database address from the secrets file.
const cleanEnv = { ...process.env };

function sameDb(a, b) {
  const { parseDbUrl } = require('../server/lib/site-mode');
  const x = parseDbUrl(String(a || ''));
  const y = parseDbUrl(String(b || ''));
  return Boolean(x && y && x.name === y.name && x.host === y.host);
}

function admissionsTestUrl(env = process.env) {
  const url = String(env.SCX_ADMISSIONS_DB_TEST_URL || '').trim();
  if (!url) return '';
  let name;
  try {
    name = decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    throw new Error('SCX_ADMISSIONS_DB_TEST_URL is not a database address.');
  }
  if (!/_admissions_test$/.test(name)) throw new Error(`Refusing: "${name}" does not end in _admissions_test. This script empties the database it is given.`);
  for (const other of ['SCX_DB_TEST_URL', 'SCX_DB_URL', 'SCX_ADMISSIONS_DB_URL', 'SCX_RESTORE_TEST_DB_URL', 'SCX_DEMO_DB_URL']) {
    if (env[other] && sameDb(url, env[other])) throw new Error(`SCX_ADMISSIONS_DB_TEST_URL is the same database as ${other}. Refusing.`);
  }
  return url;
}

async function emptyDb(url, opts) {
  const pg = require('pg');
  const client = new pg.Client({ connectionString: url, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await client.end();
}

async function main() {
  loadSecretsEnv(ROOT);
  const url = process.env.SCX_DB_TEST_URL;
  if (!url) throw new Error('Set SCX_DB_TEST_URL to a test database (its name must end in _test).');
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!/_test$/.test(name)) throw new Error(`Refusing: "${name}" does not end in _test. This script empties the database it is given.`);
  if (process.env.SCX_DB_URL && process.env.SCX_DB_URL === url) throw new Error('SCX_DB_TEST_URL is the same as SCX_DB_URL (the real data). Refusing.');
  const admissionsUrl = admissionsTestUrl(process.env);

  // Same encryption as the test server will use (SCX_DB_SSL / config/database.json).
  const opts = require('../server/lib/config').loadConfig().database.postgres || {};
  await emptyDb(url, opts);
  console.log(`Emptied ${name}.`);
  if (admissionsUrl) {
    await emptyDb(admissionsUrl, opts);
    console.log(`Emptied ${decodeURIComponent(new URL(admissionsUrl).pathname.slice(1))}.`);
  }

  // The test server does not read .env, so the encryption setting for this database is passed on here.
  const env = { ...cleanEnv, SCX_DB_URL: url, SCX_DB_ADAPTER: 'postgres', ...(process.env.SCX_DB_SSL ? { SCX_DB_SSL: process.env.SCX_DB_SSL } : {}) };
  delete env.SCX_ADMISSIONS_DB_URL;
  delete env.SCX_ADMISSIONS_DB_TEST_URL;
  if (admissionsUrl) env.SCX_ADMISSIONS_DB_URL = admissionsUrl;
  env.SCX_FIXTURE_STUDENTS = process.env.SCX_FIXTURE_STUDENTS || '10000';
  const run = (args) => spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' }).status;
  if (run([path.join('scripts', 'setup-postgres.js'), '--demo']) !== 0) throw new Error('Demo data did not load.');
  const smoke = run([path.join('scripts', 'smoke-test.js')]);
  const siteSync = run([path.join('scripts', 'check-site-sync.js')]);
  process.exitCode = smoke || siteSync;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { admissionsTestUrl };
