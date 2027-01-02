// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOLD_MS = 2 * 60 * 1000;
const MAX_LEVEL = 20;

const whole = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new TypeError('attempt numbers must be 0 or more');
  return Math.floor(n);
};
const keyOf = (key) => {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(key)) throw new TypeError('bad attempt key');
  return key;
};
const secondsTo = (until, now) => Math.max(1, Math.ceil((Number(until) - now) / 1000));

const KEY = "(SELECT $1::text FROM set_config('synchronous_commit', 'off', true))";
const COUNTED ='CASE WHEN a.reset_at < $2::bigint THEN 0 ELSE a.count END';
const RUNNING = 'CASE WHEN a.pending_until < $2::bigint THEN 0 ELSE a.pending END';
const LEVEL = `CASE WHEN a.tripped_at + ${DAY_MS} < $2::bigint THEN 0 ELSE a.level END`;
const TRIPS = `(${COUNTED}) + 1 >= $4::int`;
const WAIT = `LEAST($5::float8 * power(2::float8, (${LEVEL})::float8), $6::float8)::bigint`;

module.exports = function attemptsPostgres({ rows, one }) {
  const countOne = (key, { max, windowMs, t }) => one(
    `INSERT INTO scx_attempts AS a (key, count, reset_at, keep_until) VALUES (${KEY}, 1, $3::bigint, $3::bigint)
     ON CONFLICT (key) DO UPDATE SET count = (${COUNTED}) + 1,
       reset_at = CASE WHEN a.reset_at < $2::bigint THEN $3::bigint ELSE a.reset_at END,
       keep_until = CASE WHEN a.reset_at < $2::bigint THEN $3::bigint ELSE a.reset_at END
     WHERE a.reset_at < $2::bigint OR a.count < $4::int
     RETURNING reset_at`,
    [keyOf(key), t, t + whole(windowMs), whole(max)],
  );

  return {
    async takeAttempt(key, { max, windowMs, now = Date.now() }) {
      const t = whole(now);
      if (await countOne(key, { max, windowMs, t })) return 0;
      const row = await one('SELECT reset_at FROM scx_attempts WHERE key = $1', [key]);
      return row ? secondsTo(row.reset_at, t) : 1;
    },

    async attemptBlocked(key, { max, now = Date.now() }) {
      return Boolean(await one('SELECT 1 AS yes FROM scx_attempts WHERE key = $1 AND reset_at > $2::bigint AND count >= $3::int', [keyOf(key), whole(now), whole(max)]));
    },

    async undoAttempt(key) {
      await rows(`UPDATE scx_attempts SET count = count - 1 WHERE key = ${KEY} AND count > 0`, [keyOf(key)]);
    },

    async resetAttempt(key) {
      await rows(`DELETE FROM scx_attempts WHERE key = ${KEY}`, [keyOf(key)]);
    },

    async takeSpread(group, key, { max, windowMs, now = Date.now() }) {
      const t = whole(now);
      const there = () => one('SELECT 1 AS yes FROM scx_attempts WHERE key = $1 AND reset_at > $2::bigint', [keyOf(key), t]);
      if (await there()) return 'before';
      const placed = await countOne(group, { max, windowMs, t });
      if (!placed) return (await there()) ? 'before' : '';
      const fresh = await one(
        `INSERT INTO scx_attempts AS a (key, reset_at, keep_until) VALUES (${KEY}, $3::bigint, $3::bigint)
         ON CONFLICT (key) DO UPDATE SET reset_at = EXCLUDED.reset_at, keep_until = EXCLUDED.keep_until WHERE a.reset_at <= $2::bigint
         RETURNING key`,
        [key, t, Number(placed.reset_at)],
      );
      if (fresh) return 'new';
      await this.undoAttempt(group);
      return 'before';
    },

    async removeSpread(group, key) {
      if (await one(`DELETE FROM scx_attempts WHERE key = ${KEY} RETURNING key`, [keyOf(key)])) await this.undoAttempt(group);
    },

    async beginGuess(key, { max, now = Date.now() }) {
      const t = whole(now);
      const got = await one(
        `INSERT INTO scx_attempts AS a (key, pending, pending_until, keep_until) VALUES (${KEY}, 1, $3::bigint, $3::bigint)
         ON CONFLICT (key) DO UPDATE SET pending = (${RUNNING}) + 1, pending_until = $3::bigint, keep_until = GREATEST(a.keep_until, $3::bigint)
         WHERE a.locked_until <= $2::bigint AND (${COUNTED}) + (${RUNNING}) < $4::int
         RETURNING key`,
        [keyOf(key), t, t + HOLD_MS, whole(max)],
      );
      if (got) return 0;
      const row = await one('SELECT locked_until FROM scx_attempts WHERE key = $1 AND locked_until > $2::bigint', [key, t]);
      return row ? secondsTo(row.locked_until, t) : 1;
    },

    async releaseGuess(key) {
      await rows(`UPDATE scx_attempts SET pending = pending - 1 WHERE key = ${KEY} AND pending > 0`, [keyOf(key)]);
    },

    async succeedGuess(key) {
      await rows(`UPDATE scx_attempts SET pending = GREATEST(pending - 1, 0), count = 0 WHERE key = ${KEY}`, [keyOf(key)]);
    },

    async failGuess(key, { max, windowMs, firstWaitMs, maxWaitMs, now = Date.now() }) {
      const t = whole(now);
      const row = await one(
        `INSERT INTO scx_attempts AS a (key, count, reset_at, level, locked_until, tripped_at, keep_until)
         VALUES (${KEY}, CASE WHEN $4::int <= 1 THEN 0 ELSE 1 END, $3::bigint, CASE WHEN $4::int <= 1 THEN 1 ELSE 0 END,
           CASE WHEN $4::int <= 1 THEN $2::bigint + LEAST($5::float8, $6::float8)::bigint ELSE 0 END,
           CASE WHEN $4::int <= 1 THEN $2::bigint ELSE 0 END, GREATEST($3::bigint, $2::bigint + ${DAY_MS} + $6::float8::bigint))
         ON CONFLICT (key) DO UPDATE SET
           pending = GREATEST(a.pending - 1, 0),
           count = CASE WHEN ${TRIPS} THEN 0 ELSE (${COUNTED}) + 1 END,
           reset_at = CASE WHEN a.reset_at < $2::bigint THEN $3::bigint ELSE a.reset_at END,
           level = CASE WHEN ${TRIPS} THEN LEAST((${LEVEL}) + 1, ${MAX_LEVEL}) ELSE ${LEVEL} END,
           locked_until = CASE WHEN ${TRIPS} THEN GREATEST(a.locked_until, $2::bigint + ${WAIT}) ELSE a.locked_until END,
           tripped_at = CASE WHEN ${TRIPS} THEN $2::bigint ELSE a.tripped_at END,
           keep_until = GREATEST(a.keep_until, $3::bigint, CASE WHEN ${TRIPS} THEN $2::bigint + ${DAY_MS} + ${WAIT} ELSE 0 END)
         RETURNING count, level`,
        [keyOf(key), t, t + whole(windowMs), whole(max), whole(firstWaitMs), whole(maxWaitMs)],
      );
      if (row.count !== 0) return { wait: 0, trips: row.level };
      return { wait: Math.ceil(Math.min(firstWaitMs * 2 ** (row.level - 1), maxWaitMs) / 1000), trips: row.level };
    },

    async restoreGuess(key, { count = 0, resetAt = 0, level = 0, lockedUntil = 0, trippedAt = 0 }) {
      const keep = Math.max(whole(resetAt), whole(lockedUntil), whole(trippedAt) + DAY_MS);
      await rows(
        `INSERT INTO scx_attempts (key, count, reset_at, level, locked_until, tripped_at, keep_until)
         VALUES ($1, $2, $3::bigint, $4, $5::bigint, $6::bigint, $7::bigint) ON CONFLICT (key) DO NOTHING`,
        [keyOf(key), whole(count), whole(resetAt), Math.min(whole(level), MAX_LEVEL), whole(lockedUntil), whole(trippedAt), keep],
      );
    },

    async saveMark(group, key, { at = Date.now(), keepMs, maxPerGroup }) {
      const t = whole(at);
      await rows(
        `INSERT INTO scx_attempts AS a (key, grp, reset_at, keep_until) VALUES (${KEY}, $2, $3::bigint, $4::bigint)
         ON CONFLICT (key) DO UPDATE SET reset_at = GREATEST(a.reset_at, EXCLUDED.reset_at), keep_until = GREATEST(a.keep_until, EXCLUDED.keep_until)`,
        [keyOf(key), keyOf(group), t, t + whole(keepMs)],
      );
      await rows(`DELETE FROM scx_attempts WHERE key IN (SELECT key FROM scx_attempts WHERE grp = ${KEY} ORDER BY reset_at DESC, key OFFSET $2)`, [group, whole(maxPerGroup)]);
    },

    async hasMark(key, { now = Date.now() } = {}) {
      return Boolean(await one('SELECT 1 AS yes FROM scx_attempts WHERE key = $1 AND keep_until > $2::bigint', [keyOf(key), whole(now)]));
    },

    async countMarks(group, { now = Date.now() } = {}) {
      return (await one('SELECT count(*)::int AS n FROM scx_attempts WHERE grp = $1 AND keep_until > $2::bigint', [keyOf(group), whole(now)])).n;
    },

    async sweepAttempts({ now = Date.now() } = {}) {
      return (await rows('DELETE FROM scx_attempts WHERE keep_until < $1::bigint RETURNING key', [whole(now)])).length;
    },
  };
};
