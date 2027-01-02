'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const { limitKeyOf } = require('./network');
const { sweepEvery } = require('./timers');

/**
 * A key that is a bare IPv6 address counts per /64 (server/lib/network.js limitKeyOf), so one home line cannot
 * get a fresh count for every address it owns. Other keys (account ids, IPv4 addresses) stay as they are.
 */
const slotOf = (key) => (net.isIP(key) === 6 ? limitKeyOf(key) : key);

const MAX_KEYS = 50000;

/**
 * Counts attempts (or uses) per key inside a fixed time window.
 * `max` is a number, or a function (key) => number read on each use, so the back office can change it.
 */
const MAX_WINDOW_MINUTES = 7 * 24 * 60;

function windowMinutesOf(value, fallback) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 && n <= MAX_WINDOW_MINUTES ? n : fallback;
}

const SHARED_COUNTS = 1024;
const SHARED_ROOM = 10;
const LOOK_AGAIN_MS = 1000;

const neighbours = (slot) => (slot.endsWith('::/64') ? slot.split(':').slice(0, 3).join(':') : slot);

function createCounts({ windowMs, maxKeys, blank }) {
  const own = new Map();
  const shared = new Map();
  const salt = crypto.randomBytes(16);
  let lookedAt = 0;

  const dropEnded = (now) => {
    for (const counts of [own, shared]) for (const [key, e] of counts) if (e.resetAt < now) counts.delete(key);
  };
  sweepEvery(() => dropEnded(Date.now()), windowMs);

  const placeOf = (slot) => crypto.createHash('sha256').update(salt).update(neighbours(String(slot))).digest().readUInt16BE(0) % SHARED_COUNTS;
  const live = (e, now) => (e && e.resetAt > now ? e : null);
  const hasRoom = (now) => {
    if (own.size >= maxKeys && (now < lookedAt || now - lookedAt >= LOOK_AGAIN_MS)) {
      lookedAt = now;
      dropEnded(now);
    }
    return own.size < maxKeys;
  };

  function find(key, now) {
    const slot = slotOf(key);
    return live(own.get(slot), now) || (shared.size ? live(shared.get(placeOf(slot)), now) : null);
  }

  function start(key, now) {
    const slot = slotOf(key);
    const e = { ...blank(), resetAt: now + windowMs, room: 1 };
    own.delete(slot);
    if (hasRoom(now)) own.set(slot, e);
    else {
      e.room = SHARED_ROOM;
      shared.set(placeOf(slot), e);
    }
    return e;
  }

  return { find, start, forget: (key) => own.delete(slotOf(key)), kept: () => own.size + shared.size };
}

function createRateLimiter({ max, windowMinutes, maxKeys = MAX_KEYS }) {
  assertWindow(windowMinutes);
  const maxFor = typeof max === 'function' ? max : () => max;
  const counts = createCounts({ windowMs: windowMinutes * 60 * 1000, maxKeys, blank: () => ({ count: 0 }) });
  const full = (e, key) => Boolean(e) && e.count >= maxFor(key) * e.room;
  const secondsLeft = (e, now) => Math.max(1, Math.ceil((e.resetAt - now) / 1000));

  return {
    isBlocked(key) {
      return full(counts.find(key, Date.now()), key);
    },
    hit(key) {
      const now = Date.now();
      (counts.find(key, now) || counts.start(key, now)).count += 1;
    },
    waitFor(key) {
      const now = Date.now();
      const e = counts.find(key, now);
      return full(e, key) ? secondsLeft(e, now) : 0;
    },
    reset(key) {
      counts.forget(key);
    },
    undo(key) {
      const e = counts.find(key, Date.now());
      if (e && e.count > 0) e.count -= 1;
    },
    /** Counts one use. Returns 0 when allowed, or the seconds to wait when over the limit. */
    take(key) {
      const now = Date.now();
      const found = counts.find(key, now);
      if (full(found, key)) return secondsLeft(found, now);
      (found || counts.start(key, now)).count += 1;
      return 0;
    },
    kept: counts.kept,
  };
}

function takeAll(pairs) {
  for (const [i, [limiter, key]] of pairs.entries()) {
    const wait = limiter.take(key);
    if (!wait) continue;
    for (const [taken, takenKey] of pairs.slice(0, i)) taken.undo(takenKey);
    return wait;
  }
  return 0;
}

function assertWindow(windowMinutes) {
  if (windowMinutesOf(windowMinutes, null) === null) throw new TypeError(`a rate limit window must be more than 0 and at most ${MAX_WINDOW_MINUTES} minutes`);
}

function createSpreadLimit({ max, windowMinutes, maxKeys = MAX_KEYS }) {
  assertWindow(windowMinutes);
  const maxFor = typeof max === 'function' ? max : () => max;
  const counts = createCounts({ windowMs: windowMinutes * 60 * 1000, maxKeys, blank: () => ({ items: new Set() }) });
  const full = (e, key) => e.items.size >= maxFor(key) * e.room;
  const named = (e, key, item) => (e.room === 1 ? item : `${slotOf(key)}|${item}`);

  return {
    isBlocked(key, item) {
      const e = counts.find(key, Date.now());
      return Boolean(e && !e.items.has(named(e, key, item)) && full(e, key));
    },
    add(key, item) {
      const now = Date.now();
      const e = counts.find(key, now) || counts.start(key, now);
      const name = named(e, key, item);
      const fresh = !e.items.has(name);
      if (e.room === 1 || !full(e, key)) e.items.add(name);
      return fresh;
    },
    remove(key, item) {
      const e = counts.find(key, Date.now());
      if (e) e.items.delete(named(e, key, item));
    },
    kept: counts.kept,
  };
}

const MAX_LOCK_KEYS = 50000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Failures per key in a window; reaching the limit locks the key for a wait that doubles each time it trips
 * again (first, 2×first, 4×first… up to the longest), so steady guessing slows to a few tries an hour.
 * A success clears the count but not a running wait; the doubling starts over after a day without tripping.
 * `settings()` returns { maxFailures, firstWaitMinutes, maxWaitMinutes }, read on each use.
 * To keep the state over a restart: `saved` is what toJSON() gave before (rows), and `onChange()` is called after
 * each change, so the caller can save it soon (server/api/auth.js, through server/lib/private-store.js).
 */
function createFailureLock({ settings, windowMinutes, saved = null, onChange = () => {}, maxKeys = MAX_LOCK_KEYS, evictable = () => false }) {
  assertWindow(windowMinutes);
  const windowMs = windowMinutes * 60 * 1000;
  const state = new Map();
  const spent = (s, now) => !s.pending && s.windowEnd < now && s.lockedUntil < now && s.trippedAt + DAY_MS < now;
  const idle = (s, now) => !s.pending && s.lockedUntil <= now;
  const quiet = (s, now) => idle(s, now) && (s.windowEnd < now || !s.count);
  const room = (key, now) => {
    const mine = evictable(key);
    const passes = [
      (k, s) => spent(s, now),
      (k, s) => evictable(k) && idle(s, now),
      (k, s) => !mine && evictable(k) && !s.pending,
      (k, s) => !mine && quiet(s, now),
    ];
    for (const drop of passes) {
      for (const [k, s] of state) {
        if (state.size < maxKeys) return true;
        if (drop(k, s)) state.delete(k);
      }
    }
    return state.size < maxKeys;
  };
  const fullWait = (key) => Math.max(1, Math.ceil(settings(key).firstWaitMinutes * 60));
  const settle = (s) => {
    if (s && s.pending) s.pending -= 1;
  };

  // Rows [key, count, windowEnd, level, lockedUntil, trippedAt]: anything else in the file is left out.
  if (Array.isArray(saved)) {
    const now = Date.now();
    const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
    for (const row of saved.slice(-maxKeys)) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0] || row[0].length > 300) continue;
      const s = { count: num(row[1]), windowEnd: num(row[2]), level: Math.min(num(row[3]), 20), lockedUntil: num(row[4]), trippedAt: num(row[5]), pending: 0 };
      if (!spent(s, now)) state.set(row[0], s);
    }
  }

  sweepEvery(() => {
    const now = Date.now();
    for (const [key, s] of state) if (spent(s, now)) state.delete(key);
  }, Math.min(windowMs, 10 * 60 * 1000));

  return {
    /** Seconds until the key may try again (0 = not locked). */
    waitFor(key) {
      const s = state.get(key);
      const left = s ? s.lockedUntil - Date.now() : 0;
      return left > 0 ? Math.ceil(left / 1000) : 0;
    },
    begin(key) {
      const now = Date.now();
      let s = state.get(key);
      if (s && s.lockedUntil > now) return Math.ceil((s.lockedUntil - now) / 1000);
      if (!s) {
        if (!room(key, now)) return fullWait(key);
        s = { count: 0, windowEnd: 0, level: 0, lockedUntil: 0, trippedAt: 0, pending: 0 };
        state.set(key, s);
      }
      if ((s.windowEnd < now ? 0 : s.count) + s.pending >= settings(key).maxFailures) return 1;
      s.pending += 1;
      return 0;
    },
    release(key) {
      settle(state.get(key));
    },
    /** Counts one failure. Returns the seconds of the wait when this one locked the key, else 0. */
    fail(key) {
      const now = Date.now();
      const { maxFailures, firstWaitMinutes, maxWaitMinutes } = settings(key);
      let s = state.get(key);
      if (!s) {
        if (!room(key, now)) return fullWait(key);
        s = { count: 0, windowEnd: 0, level: 0, lockedUntil: 0, trippedAt: 0, pending: 0 };
        state.set(key, s);
      }
      settle(s);
      if (s.windowEnd < now) {
        s.count = 0;
        s.windowEnd = now + windowMs;
      }
      if (s.trippedAt + DAY_MS < now) s.level = 0;
      s.count += 1;
      onChange();
      if (s.count < maxFailures) return 0;
      const waitMs = Math.min(firstWaitMinutes * 2 ** s.level, maxWaitMinutes) * 60 * 1000;
      s.level = Math.min(s.level + 1, 20);
      s.count = 0;
      s.trippedAt = now;
      s.lockedUntil = Math.max(s.lockedUntil, now + waitMs);
      return Math.ceil(waitMs / 1000);
    },
    succeed(key) {
      const s = state.get(key);
      settle(s);
      if (s && s.count) {
        s.count = 0;
        onChange();
      }
    },
    /** How many waits in a row the key has had (1 = the first since a day without one). */
    trips(key) {
      const s = state.get(key);
      return s ? s.level : 0;
    },
    /** What is saved: the rows still in use, oldest first (passwords are never part of it). */
    toJSON() {
      const now = Date.now();
      return [...state].filter(([, s]) => !spent(s, now)).map(([key, s]) => [key, s.count, s.windowEnd, s.level, s.lockedUntil, s.trippedAt]);
    },
  };
}

module.exports = { slotOf, createRateLimiter, takeAll, createSpreadLimit, createFailureLock, windowMinutesOf };
