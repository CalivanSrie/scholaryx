// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { sweepEvery } = require('./timers');

const DB_METHODS = ['startSignInStep', 'useSignInStep', 'trySignInStep', 'endSignInTry', 'endSignInSteps', 'sweepSignInSteps'];
const SWEEP_MS = 60 * 1000;

const isObject = (db) => Boolean(db) && typeof db === 'object';
const supportsSteps = (db) => isObject(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const shared = new WeakSet();
const stepsShared = (db) => isObject(db) && shared.has(db);
const hashOf = (value) => crypto.createHash('sha256').update(String(value)).digest('base64url');

function shareSteps(db, { log = console } = {}) {
  if (!supportsSteps(db)) throw new Error('this database cannot keep sign-in steps');
  shared.add(db);
  const timer = sweepEvery(() => db.sweepSignInSteps().catch((err) => log.warn(`[sign-in] could not remove ended steps: ${err.message}`)), SWEEP_MS);
  return () => {
    clearInterval(timer);
    shared.delete(db);
  };
}

module.exports = { supportsSteps, shareSteps, stepsShared, hashOf };
