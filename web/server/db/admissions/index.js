'use strict';

const siteMode = require('../../lib/site-mode');

const ADAPTERS = {
  json: () => require('./admissions-json'),
  postgres: () => require('./admissions-postgres'),
};

const REQUIRED_METHODS = [
  'getRound', 'getRoundByCode', 'listRounds', 'countRounds', 'saveRound', 'deleteRound',
  'listProgrammes', 'saveProgramme', 'listRoundDocuments', 'saveRoundDocuments',
  'getApplicant', 'getApplicantByEmailHash', 'saveApplicant',
  'getApplication', 'getApplicationByNumber', 'listApplications', 'countApplications', 'saveApplication', 'nextApplicationNumber',
  'addApplicationFile', 'listApplicationFiles', 'deleteApplicationFile',
  'addAdmissionsAudit', 'listAdmissionsAudit', 'close',
  'replaceProgrammes',
  ...require('./apply-rows').METHODS,
];

function admissionsOptions(config, mode = 'real') {
  const database = config.database || {};
  if (database.adapter === 'json') return { adapter: 'json', options: { file: siteMode.admissionsJsonFile(mode, config) } };
  if (database.adapter === 'postgres') {
    const url = siteMode.admissionsDbUrl(mode);
    if (!url) return null;
    const pg = database.postgres || {};
    return { adapter: 'postgres', options: { url, ssl: pg.ssl, sslRejectUnauthorized: pg.sslRejectUnauthorized, autoUpgrade: pg.autoUpgrade, poolSize: 5 } };
  }
  return null;
}

async function createAdmissionsDb(config, { mode = 'real' } = {}) {
  const chosen = admissionsOptions(config, mode);
  if (!chosen) return null;
  siteMode.assertAdmissionsSeparate(config, mode);
  const { ConflictError } = require('..');
  const adapter = await ADAPTERS[chosen.adapter]()(chosen.options, { ConflictError });
  const missing = REQUIRED_METHODS.filter((m) => typeof adapter[m] !== 'function');
  if (missing.length) {
    await adapter.close().catch(() => {});
    throw new Error(`admissions database is missing: ${missing.join(', ')}`);
  }
  return adapter;
}

module.exports = { createAdmissionsDb, admissionsOptions, REQUIRED_METHODS };
