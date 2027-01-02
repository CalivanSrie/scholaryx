// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const supportsSharedState = (db) => Boolean(db) && typeof db === 'object' && typeof db.sharedStamps === 'function';

function createSharedState({ db, settings, access, holds }) {
  if (!supportsSharedState(db)) throw new Error('this database cannot tell when roles or pauses change');
  const seen = { org: null, holds: null };
  let running = null;
  let next = null;

  async function look() {
    const now = await db.sharedStamps();
    if (now.org !== seen.org) {
      await access.reload(db);
      seen.org = now.org;
    }
    if (now.holds !== seen.holds) {
      await holds.load();
      seen.holds = now.holds;
    }
  }

  function start() {
    next = null;
    running = look().finally(() => {
      running = null;
    });
    return running;
  }

  function rights() {
    if (next) return next;
    if (!running) return start();
    next = running.catch(() => {}).then(start);
    return next;
  }

  return async function fresh() {
    settings.refresh();
    await rights();
  };
}

module.exports = { createSharedState, supportsSharedState };
