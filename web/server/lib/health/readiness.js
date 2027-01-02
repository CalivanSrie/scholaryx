// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { HttpError } = require('../http');
const { checkReadiness, peopleFromDb } = require('../readiness');
const { createRecords } = require('../backups/records');
const { lockedMode } = require('../site-mode');

const KEEP_MS = 10 * 60 * 1000;
const WITHOUT_BACKUPS_PAGE = { backup_none: 'backup_none_command', backup_old: 'backup_old_command' };

module.exports = function readiness(svc, { config, env, look }) {
  let kept = null;
  let running = null;

  async function people() {
    try {
      return await peopleFromDb(svc.db);
    } catch (err) {
      svc.warn(`the accounts could not be looked at for the readiness list: ${err.code || err.message}`);
      return null;
    }
  }

  function shown(items) {
    const backupsPage = svc.featureOn('backups');
    const admissions = svc.featureOn('admissions');
    return items.filter((i) => backupsPage || i.id !== 'backup-test').map((i) => {
      let { code } = i;
      if (!backupsPage) code = WITHOUT_BACKUPS_PAGE[code] || code;
      if (!admissions && code === 'key_copy') code = 'key_copy_main';
      return { state: i.state, code, data: i.data };
    });
  }

  async function lookNow() {
    const privateDir = svc.settings.privateDir;
    const uploads = (svc.dirs().find((d) => d.label === 'uploads') || {}).dir || '';
    const items = checkReadiness({
      config, settings: svc.settings, env, paths: { privateDir, uploads }, envFiles: svc.settings.envFiles || [], people: await people(),
      backups: createRecords(privateDir).list(), lockedMode: lockedMode(), now: svc.clock(), ...(look ? { look } : {}),
    });
    return { at: new Date(svc.clock()).toISOString(), items: shown(items) };
  }

  svc.readiness = async () => {
    if (svc.siteMode() === 'demo') throw new HttpError(404, 'not_found');
    if (kept && svc.clock() - kept.made < KEEP_MS) return kept.result;
    if (running) return running;
    const job = lookNow().then((result) => {
      if (running === job) kept = { made: svc.clock(), result };
      return result;
    }).finally(() => {
      if (running === job) running = null;
    });
    running = job;
    return job;
  };

  svc.forgetReadiness = () => {
    kept = null;
    running = null;
  };
};
