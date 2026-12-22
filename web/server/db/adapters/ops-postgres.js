'use strict';

const crypto = require('node:crypto');

const JOB = /^[a-z][a-z0-9_.-]{0,99}$/;

const msOf = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new TypeError('time must be milliseconds');
  return Math.floor(n);
};
const nameOf = (name) => {
  if (typeof name !== 'string' || !JOB.test(name)) throw new TypeError('bad job name');
  return name;
};
const keyOf = (key) => {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{20,100}$/.test(key)) throw new TypeError('bad session key');
  return key;
};
const holderOf = (holder) => {
  if (typeof holder !== 'string' || !holder || holder.length > 100) throw new TypeError('bad holder');
  return holder;
};
const iso = (ms) => new Date(ms).toISOString();

const msAt = (v) => new Date(v).getTime();
const rowOf = (r) => r && {
  key: r.key, userId: r.user_id, expiresAt: msAt(r.expires_at), lastSeen: msAt(r.last_seen), device: r.device || '', createdAt: msAt(r.created_at),
};

module.exports = function opsPostgres({ rows, one, inTransaction }) {
  return {
    async claimJobRun(name, { holder, leaseMs, gapMs = 0, now = Date.now() } = {}) {
      const key = nameOf(name);
      const who = holderOf(holder);
      const t = msOf(now);
      const lease = msOf(leaseMs);
      const gap = msOf(gapMs);
      const got = await one(
        `INSERT INTO scx_job_runs AS j (name, holder, lease_until, started_at)
         VALUES ($1, $2, $3::timestamptz, $4::timestamptz)
         ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, lease_until = EXCLUDED.lease_until, started_at = EXCLUDED.started_at
         WHERE j.lease_until <= $4::timestamptz AND ($5::bigint = 0 OR j.last_ok_at IS NULL OR j.last_ok_at <= $4::timestamptz - make_interval(secs => $5::bigint / 1000.0))
         RETURNING name`,
        [key, who, iso(t + lease), iso(t), gap],
      );
      return Boolean(got);
    },

    async renewJobRun(name, { holder, leaseMs, now = Date.now() } = {}) {
      const got = await one('UPDATE scx_job_runs SET lease_until = $3::timestamptz WHERE name = $1 AND holder = $2 RETURNING name', [nameOf(name), holderOf(holder), iso(msOf(now) + msOf(leaseMs))]);
      return Boolean(got);
    },

    async endJobRun(name, { holder, ok = false, now = Date.now() } = {}) {
      const got = await one(
        `UPDATE scx_job_runs SET lease_until = $3::timestamptz, last_ok_at = CASE WHEN $4::boolean THEN started_at ELSE last_ok_at END
         WHERE name = $1 AND holder = $2 RETURNING name`,
        [nameOf(name), holderOf(holder), iso(msOf(now)), ok === true],
      );
      return Boolean(got);
    },

    async claimOnce(key, { days = 60, now = Date.now() } = {}) {
      if (typeof key !== 'string' || !key || key.length > 500) throw new TypeError('bad key');
      key = crypto.createHash('sha256').update(key).digest('hex');
      const t = msOf(now);
      const keep = Math.max(1, Math.min(3650, Math.floor(Number(days) || 60)));
      await rows('DELETE FROM scx_sent_once WHERE key = $1 AND keep_until <= $2::timestamptz', [key, iso(t)]);
      const got = await one(
        'INSERT INTO scx_sent_once (key, at, keep_until) VALUES ($1, $2::timestamptz, $3::timestamptz) ON CONFLICT (key) DO NOTHING RETURNING key',
        [key, iso(t), iso(t + keep * 864e5)],
      );
      if (got && Math.random() < 0.02) await rows('DELETE FROM scx_sent_once WHERE keep_until <= $1::timestamptz', [iso(t)]);
      return Boolean(got);
    },

    async createWebSession({ key, userId, expiresAt, lastSeen, device = '', createdAt }, { maxPerUser = 10 } = {}) {
      const keep = Math.max(1, Math.floor(Number(maxPerUser) || 10));
      await inTransaction(async (q) => {
        await q(
          `INSERT INTO scx_web_sessions (key, user_id, expires_at, last_seen, device, created_at) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6::timestamptz)
           ON CONFLICT (key) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at, last_seen = EXCLUDED.last_seen, device = EXCLUDED.device, created_at = EXCLUDED.created_at`,
          [keyOf(key), String(userId), iso(msOf(expiresAt)), iso(msOf(lastSeen)), String(device || '').slice(0, 80), iso(msOf(createdAt))],
        );
        await q(
          `DELETE FROM scx_web_sessions WHERE key IN (SELECT key FROM scx_web_sessions WHERE user_id = $1 ORDER BY created_at DESC, key DESC OFFSET $2)`,
          [String(userId), keep],
        );
      });
      return true;
    },

    async getWebSession(key, { now = Date.now() } = {}) {
      return rowOf(await one('SELECT * FROM scx_web_sessions WHERE key = $1 AND expires_at > $2::timestamptz', [keyOf(key), iso(msOf(now))]));
    },

    async touchWebSession(key, lastSeen) {
      return Boolean(await one('UPDATE scx_web_sessions SET last_seen = GREATEST(last_seen, $2::timestamptz) WHERE key = $1 RETURNING key', [keyOf(key), iso(msOf(lastSeen))]));
    },

    async listWebSessions(userId, { now = Date.now() } = {}) {
      return (await rows('SELECT * FROM scx_web_sessions WHERE user_id = $1 AND expires_at > $2::timestamptz ORDER BY created_at', [String(userId), iso(msOf(now))])).map(rowOf);
    },

    async deleteWebSessions({ key, userId, createdBefore, expiredBy } = {}) {
      const where = [];
      const params = [];
      if (key !== undefined) where.push(`key = $${params.push(keyOf(key))}`);
      if (userId !== undefined) where.push(`user_id = $${params.push(String(userId))}`);
      if (createdBefore !== undefined) where.push(`created_at < $${params.push(iso(msOf(createdBefore)))}::timestamptz`);
      if (expiredBy !== undefined) where.push(`expires_at <= $${params.push(iso(msOf(expiredBy)))}::timestamptz`);
      if (!where.length) return 0;
      return (await rows(`DELETE FROM scx_web_sessions WHERE ${where.join(' OR ')} RETURNING key`, params)).length;
    },

    async existingCaseIds(ids) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
      if (!list.length) return [];
      return (await rows('SELECT id FROM scx_cases WHERE id = ANY($1::text[])', [list])).map((r) => r.id);
    },
  };
};
