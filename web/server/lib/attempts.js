// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { createRateLimiter, createSpreadLimit, slotOf } = require('./rate-limit');
const { moveFileInto } = require('./move-file');
const { sweepEvery } = require('./timers');

const DB_METHODS = [
  'takeAttempt', 'attemptBlocked', 'undoAttempt', 'resetAttempt', 'takeSpread', 'removeSpread', 'beginGuess', 'releaseGuess', 'succeedGuess', 'failGuess',
  'restoreGuess', 'saveMark', 'hasMark', 'sweepAttempts',
];
const KNOWN_PER_ACCOUNT = 10;
const KNOWN_MS = 90 * 24 * 60 * 60 * 1000;
const SWEEP_MS = 10 * 60 * 1000;
const MINUTE = 60 * 1000;

const supportsAttempts = (db) => Boolean(db) && typeof db === 'object' && DB_METHODS.every((m) => typeof db[m] === 'function');
const shared = new WeakSet();
const isShared = (db) => Boolean(db) && typeof db === 'object' && shared.has(db);
const keyFor = (name, key) => crypto.createHash('sha256').update(`${name}|${key}`).digest('base64url');

function createGuessLimiter(db, name, { max, windowMinutes, memory = createRateLimiter({ max, windowMinutes }) }) {
  const windowMs = windowMinutes * MINUTE;
  const maxFor = typeof max === 'function' ? max : () => max;
  const id = (key) => keyFor(name, slotOf(key));
  return {
    isBlocked: async (key) => (isShared(db) ? db.attemptBlocked(id(key), { max: maxFor(key) }) : memory.isBlocked(key)),
    take: async (key) => (isShared(db) ? db.takeAttempt(id(key), { max: maxFor(key), windowMs }) : memory.take(key)),
    undo: async (key) => (isShared(db) ? db.undoAttempt(id(key)) : memory.undo(key)),
    reset: async (key) => (isShared(db) ? db.resetAttempt(id(key)) : memory.reset(key)),
  };
}

async function takeAllGuesses(pairs) {
  for (const [i, [limiter, key]] of pairs.entries()) {
    const wait = await limiter.take(key);
    if (!wait) continue;
    for (const [taken, takenKey] of pairs.slice(0, i)) await taken.undo(takenKey);
    return wait;
  }
  return 0;
}

function createGuessSpread(db, name, { max, windowMinutes }) {
  const memory = createSpreadLimit({ max, windowMinutes });
  const item = (key, value) => keyFor(name, `${slotOf(key)}|${value}`);
  return {
    async take(key, value) {
      if (isShared(db)) return db.takeSpread(keyFor(name, slotOf(key)), item(key, value), { max: max(key), windowMs: windowMinutes * MINUTE });
      if (memory.isBlocked(key, value)) return '';
      return memory.add(key, value) ? 'new' : 'before';
    },
    remove: async (key, value) => (isShared(db) ? db.removeSpread(keyFor(name, slotOf(key)), item(key, value)) : memory.remove(key, value)),
  };
}

const LOCK = 'login-lock';

function createGuessLock(db, memory, { settings, windowMinutes }) {
  const id = (key) => keyFor(LOCK, key);
  return {
    begin: async (key) => (isShared(db) ? db.beginGuess(id(key), { max: settings(key).maxFailures }) : memory.begin(key)),
    release: async (key) => (isShared(db) ? db.releaseGuess(id(key)) : memory.release(key)),
    succeed: async (key) => (isShared(db) ? db.succeedGuess(id(key)) : memory.succeed(key)),
    async fail(key) {
      if (!isShared(db)) {
        const wait = memory.fail(key);
        return { wait, trips: memory.trips(key) };
      }
      const s = settings(key);
      return db.failGuess(id(key), { max: s.maxFailures, windowMs: windowMinutes * MINUTE, firstWaitMs: s.firstWaitMinutes * MINUTE, maxWaitMs: s.maxWaitMinutes * MINUTE });
    },
  };
}

const KNOWN = 'login-known';
const knownKey = (userId, address) => keyFor(KNOWN, `${userId}|${address}`);
const rememberAddress = (db, userId, address, at = Date.now()) => db.saveMark(keyFor(KNOWN, userId), knownKey(userId, address), { at, keepMs: KNOWN_MS, maxPerGroup: KNOWN_PER_ACCOUNT });
const knowsAddress = (db, userId, address) => db.hasMark(knownKey(userId, address));

const isRow = (row) => Array.isArray(row) && typeof row[0] === 'string' && row[0];
const lockRowKept = (row) => isRow(row) && (!row[0].startsWith('name:') || /^name:[\w-]{43}$/.test(row[0]));

async function moveLocks(db, saved) {
  const now = Date.now();
  const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
  for (const row of (Array.isArray(saved.locks) ? saved.locks : []).filter(lockRowKept)) {
    const [key, count, resetAt, level, lockedUntil, trippedAt] = [row[0], ...[1, 2, 3, 4, 5].map((i) => num(row[i]))];
    await db.restoreGuess(keyFor(LOCK, key), { count, resetAt, level, lockedUntil, trippedAt });
  }
  for (const row of (Array.isArray(saved.known) ? saved.known : []).filter(isRow)) {
    for (const entry of Array.isArray(row[1]) ? row[1] : []) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && now - num(entry[1]) < KNOWN_MS) await rememberAddress(db, row[0], entry[0], num(entry[1]));
    }
  }
}

async function shareAttempts(db, { privateDir = '', log = console } = {}) {
  if (!supportsAttempts(db)) throw new Error('this database cannot keep sign-in attempts');
  if (privateDir) await moveFileInto(path.join(privateDir, 'login-locks.json'), (saved) => moveLocks(db, saved), { log, lost: 'sign-in waits and known addresses start over' });
  shared.add(db);
  const sweep = () => db.sweepAttempts().catch((err) => log.warn(`[attempts] could not remove old counts: ${err.message}`));
  const timer = sweepEvery(sweep, SWEEP_MS);
  return () => {
    clearInterval(timer);
    shared.delete(db);
  };
}

module.exports = {
  supportsAttempts, shareAttempts, isShared, createGuessLimiter, takeAllGuesses, createGuessSpread, createGuessLock, rememberAddress, knowsAddress,
  lockRowKept, KNOWN_PER_ACCOUNT, KNOWN_MS,
};
