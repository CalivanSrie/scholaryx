'use strict';

/**
 * A sign-in waiting for its second step (the authenticator code). After the password (or the
 * university account) is accepted, no session is made yet: only a short-lived cookie that lets
 * the browser send the code. 5 minutes, 5 tries, then the person starts again from the password.
 * Also the check of the codes themselves (createCodeCheck), with the count of wrong codes kept on the account.
 */

const crypto = require('node:crypto');
const { readAuthCookie, authCookie, appendCookie } = require('./http');
const totp = require('./totp');
const vault = require('./vault');
const { sweepEvery } = require('./timers');

const COOKIE = 'scx_2fa';
const PENDING_MS = 5 * 60 * 1000;
const MAX_TRIES = 5;
const MAX_PENDING = 50000;

function createSecondStep({ secure, maxPending = MAX_PENDING }) {
  const pending = new Map(); // token hash → { userId, expires, tries }
  const checking = new WeakSet();
  const hashOf = (t) => crypto.hash('sha256', String(t), 'base64url');
  const keyOf = (req) => {
    const token = readAuthCookie(req, COOKIE, secure);
    return token ? hashOf(token) : '';
  };
  const setCookie = (res, value, maxAgeMs) => appendCookie(res, authCookie(COOKIE, value, { maxAge: maxAgeMs / 1000, secure, path: '/api/auth' }));

  sweepEvery(() => {
    const now = Date.now();
    for (const [k, p] of pending) if (p.expires < now) pending.delete(k);
  }, 60 * 1000);

  return {
    /** Password (or university account) accepted: wait for the code. */
    begin(res, user, { demo = false, done = null } = {}) {
      const token = crypto.randomBytes(32).toString('base64url');
      while (pending.size >= maxPending) pending.delete(pending.keys().next().value);
      pending.set(hashOf(token), { userId: user.id, expires: Date.now() + PENDING_MS, tries: 0, open: 0, demo: demo === true, done });
      setCookie(res, token, PENDING_MS);
    },
    /** Forgets every sign-in waiting for a code for this person (password changed, signed out everywhere). */
    dropUser(userId) {
      for (const [k, p] of pending) if (p.userId === userId) pending.delete(k);
    },
    /** The user id waiting on this browser, or null. */
    peek(req) {
      const p = pending.get(keyOf(req));
      if (!p || p.demo === true || !(p.expires > Date.now())) return null;
      if (!checking.has(req)) {
        if (p.tries + p.open >= MAX_TRIES) return null;
        p.open += 1;
        checking.add(req);
      }
      return p.userId;
    },
    takeDemo(req, res) {
      const key = keyOf(req);
      const p = pending.get(key);
      if (!p || p.demo !== true || !(p.expires > Date.now())) return null;
      pending.delete(key);
      setCookie(res, '', 0);
      if (p.done) p.done(req);
      return p.userId;
    },
    /** A wrong code. Returns true when the tries are used up (start again from the password). */
    fail(req, { counts = true } = {}) {
      const key = keyOf(req);
      const p = pending.get(key);
      if (!p) return true;
      if (checking.delete(req)) p.open -= 1;
      if (!counts) return false;
      p.tries += 1;
      if (p.tries >= MAX_TRIES) {
        pending.delete(key);
        return true;
      }
      return false;
    },
    /** The code was right: forget the wait. */
    finish(req, res) {
      const key = keyOf(req);
      const p = pending.get(key);
      pending.delete(key);
      setCookie(res, '', 0);
      if (p && p.done) p.done(req);
      return Boolean(p);
    },
  };
}

// Slow guessing over days. The short limits (10 wrong codes in 15 minutes, 5 per sign-in) start over, so on
// their own they allow about 960 guesses a day. Here every wrong code is counted on the account itself (kept
// over a restart); from the 20th, codes from the app are refused for a wait that doubles with each further
// wrong code, up to a day. The count starts over after a right code, an admin reset, or a full quiet day after
// the last wait. Backup codes are still checked during the wait (too long to guess), so the owner can get in.
const LOCK_AFTER = 20;
const QUIET_MS = 24 * 60 * 60 * 1000;
const FIRST_WAIT_MS = 15 * 60 * 1000;
const MAX_WAIT_MS = 24 * 60 * 60 * 1000;

/** Seconds left before a code from the app is checked again for this account (0 = now). */
function codeWait(guard, now = Date.now()) {
  if (!guard || !(guard.lockedUntil > now)) return 0;
  return Math.ceil((guard.lockedUntil - now) / 1000);
}

/** The account's count after one more wrong code: { count, lastAt, lockedUntil }. */
function afterWrongCode(guard, now = Date.now()) {
  const quietSince = guard ? Math.max(guard.lastAt || 0, guard.lockedUntil || 0) : 0;
  const count = guard && now - quietSince < QUIET_MS ? (guard.count || 0) + 1 : 1;
  const lockedUntil = count >= LOCK_AFTER ? now + Math.min(FIRST_WAIT_MS * 2 ** Math.min(count - LOCK_AFTER, 20), MAX_WAIT_MS) : 0;
  return { count, lastAt: now, lockedUntil };
}

/**
 * Checks two-step codes for one database: the same queue and count for every route that asks for a code
 * (signing in, new backup codes, turning it off, adding a passkey).
 */
const queuesByDb = new WeakMap();
function queuesOf(db) {
  if (!db || (typeof db !== 'object' && typeof db !== 'function')) return new Map();
  if (!queuesByDb.has(db)) queuesByDb.set(db, new Map());
  return queuesByDb.get(db);
}

function createCodeCheck(db, { now = Date.now, openSecret = (sealed) => vault.openText('twoFactor', sealed) } = {}) {
  // One code check at a time per account. Checking a code and recording its use are a read and a later write;
  // two requests with the same code at the same moment (a database that waits on I/O in between) would both
  // see it unused. One server process only, like the sessions (SECURITY.md).
  const queues = queuesOf(db);
  function oneAtATime(userId, fn) {
    const run = (queues.get(userId) || Promise.resolve()).then(fn);
    const done = run.catch(() => {});
    queues.set(userId, done);
    done.then(() => {
      if (queues.get(userId) === done) queues.delete(userId);
    });
    return run;
  }

  return {
    /**
     * Checks a code or a backup code for this user, and records its use (or the wrong try).
     * The account is read again inside the lock, so a code just used by another request is seen as used.
     * `then(fresh)` runs inside the same lock when the code was right (the change the code was asked for).
     * Returns { used: 'code' | 'backup' | null, wait: seconds (app codes paused, not checked),
     *           lockedFor: seconds (this wrong code started a wait),
     *           firstWait: true when that is the first wait since the count started over (the owner is told once) }.
     */
    use(user, code, then = null) {
      return oneAtATime(user.id, async () => {
        const fresh = await db.findUserById(user.id);
        const tf = (fresh && fresh.twoFactor) || {};
        if (!tf.enabled || !tf.secret) return { used: null, wait: 0, lockedFor: 0 };
        const { guard, ...rest } = tf;
        const at = now();
        const given = String(code || '').trim();
        const isAppCode = /^\d{6}$/.test(given.replace(/\s/g, ''));
        if (isAppCode && codeWait(guard, at)) return { used: null, wait: codeWait(guard, at), lockedFor: 0 };
        let used = null;
        let patch;
        if (isAppCode) {
          const step = totp.verify(openSecret(tf.secret), given, { lastStep: tf.lastStep || 0, now: at });
          if (step !== null) {
            used = 'code';
            patch = { ...rest, lastStep: step };
          }
        } else {
          const left = tf.backup || [];
          const hash = await totp.matchBackupCode(given, left);
          if (hash) {
            used = 'backup';
            patch = { ...rest, backup: left.filter((h) => h !== hash) };
          }
        }
        if (!used) {
          const waiting = codeWait(guard, at) > 0;
          if (waiting && guard.raised) return { used: null, wait: 0, lockedFor: 0 };
          const next = { ...afterWrongCode(guard, at), ...(waiting ? { raised: true } : {}) };
          await db.updateUser(user.id, { twoFactor: { ...rest, guard: next } });
          const started = next.lockedUntil && next.lockedUntil !== (guard && guard.lockedUntil);
          return { used: null, wait: 0, lockedFor: started ? codeWait(next, at) : 0, firstWait: Boolean(started) && next.count === LOCK_AFTER };
        }
        await db.updateUser(user.id, { twoFactor: patch });
        if (then) await then(await db.findUserById(user.id));
        return { used, wait: 0, lockedFor: 0 };
      });
    },
  };
}

const checks = new WeakMap();
/** The code check shared by every route of this database. */
function codeCheckFor(db) {
  if (!checks.has(db)) checks.set(db, createCodeCheck(db));
  return checks.get(db);
}

module.exports = { createSecondStep, createCodeCheck, codeCheckFor, codeWait, afterWrongCode, LOCK_AFTER };
