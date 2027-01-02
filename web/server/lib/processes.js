// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { sweepEvery } = require('./timers');

const GROUP = crypto.createHash('sha256').update('server-processes').digest('base64url');
const BEAT_MS = 60 * 1000;
const KEEP_MS = 3 * BEAT_MS;
const MAX_LISTED = 1000;

const noticed = new WeakSet();
const supportsProcesses = (db) => Boolean(db) && typeof db === 'object' && ['saveMark', 'countMarks', 'resetAttempt'].every((m) => typeof db[m] === 'function');

async function noticeProcess(db, { log = console } = {}) {
  if (!supportsProcesses(db)) throw new Error('this database cannot count server processes');
  const me = crypto.randomBytes(32).toString('base64url');
  const beat = () => db.saveMark(GROUP, me, { keepMs: KEEP_MS, maxPerGroup: MAX_LISTED })
    .catch((err) => log.warn(`[processes] this server process could not be noted: ${err.message}`));
  await beat();
  noticed.add(db);
  const timer = sweepEvery(beat, BEAT_MS);
  return async () => {
    clearInterval(timer);
    noticed.delete(db);
    await db.resetAttempt(me).catch(() => {});
  };
}

const processesSeen = async (db) => (Boolean(db) && typeof db === 'object' && noticed.has(db) ? db.countMarks(GROUP) : null);

module.exports = { supportsProcesses, noticeProcess, processesSeen };
