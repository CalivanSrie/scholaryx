// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { ROOT, loadConfig } = require('../server/lib/config');
const { loadSecretsEnv, savedView } = require('../server/lib/settings');
const { checkReadiness, peopleFromJson, peopleFromPostgres } = require('../server/lib/readiness');

const TITLES = [['fix', 'FIX before real students use it'], ['warn', 'LOOK AT'], ['confirm', 'CONFIRM yourself (a program cannot see these)'], ['ok', 'OK']];

async function readPeople(config, sm) {
  const { database } = config;
  if (database.adapter === 'json') return peopleFromJson(sm.paths('real', config).json);
  if (database.adapter !== 'postgres') return null;
  const pg = require('pg');
  const opts = database.postgres || {};
  const client = new pg.Client({
    connectionString: process.env.SCX_DB_URL || opts.connectionString, connectionTimeoutMillis: 10000,
    ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false,
  });
  try {
    await client.connect();
    return await peopleFromPostgres(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  const envState = loadSecretsEnv(ROOT);
  const sm = require('../server/lib/site-mode');
  const config = loadConfig();
  const paths = sm.paths('real', config);
  const saved = savedView(config.app, paths.privateDir);
  const settings = { get: () => saved };
  let people = null;
  let peopleError = '';
  try {
    people = await readPeople(config, sm);
  } catch (err) {
    peopleError = err.code || 'the database did not answer';
  }
  const items = checkReadiness({
    config, settings, paths, people, peopleError, envFiles: envState.dotEnvFiles, lockedMode: sm.lockedMode(),
    backups: require('../server/lib/backups/records').createRecords(paths.privateDir).list(),
  });
  console.log('Is this installation ready for real students? Nothing is changed by this check.\nRun it as the account that runs the server: folder rights are judged for that account.');
  for (const [state, title] of TITLES) {
    const found = items.filter((i) => i.state === state);
    if (!found.length) continue;
    console.log(`\n${title} (${found.length})`);
    for (const i of found) console.log(`  - ${i.text}${i.how ? `\n      ${i.how}` : ''}`);
  }
  const left = items.filter((i) => i.state === 'fix').length;
  console.log(`\n${left ? `${left} thing(s) to fix.` : 'Nothing left to fix that this check can see.'} The full list, with reasons: SECURITY.md`);
  process.exitCode = left ? 1 : 0;
}

main().catch((err) => {
  console.error(`The check could not run: ${err.message}`);
  process.exitCode = 2;
});
