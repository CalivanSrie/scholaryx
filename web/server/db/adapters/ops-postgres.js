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
const stepOf = (r) => r && { key: r.key, kind: r.kind, userId: r.user_id, data: r.data || {}, expiresAt: msAt(r.expires_at) };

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

    async saveSignInStep({ key, kind, userId, data = {}, expiresAt }, { now = Date.now() } = {}) {
      await rows('DELETE FROM scx_signin_steps WHERE expires_at <= $1::timestamptz', [iso(msOf(now))]);
      return Boolean(await one(
        `INSERT INTO scx_signin_steps (key, kind, user_id, data, expires_at) VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
         ON CONFLICT (kind, key) DO NOTHING RETURNING key`,
        [keyOf(key), nameOf(kind), String(userId), JSON.stringify(data), iso(msOf(expiresAt))],
      ));
    },

    async takeSignInStep(kind, key, { now = Date.now() } = {}) {
      return stepOf(await one(
        'UPDATE scx_signin_steps SET taken = true WHERE kind = $1 AND key = $2 AND NOT taken AND expires_at > $3::timestamptz RETURNING *',
        [nameOf(kind), keyOf(key), iso(msOf(now))],
      ));
    },

    async returnSignInStep(kind, key) {
      return Boolean(await one('UPDATE scx_signin_steps SET taken = false WHERE kind = $1 AND key = $2 AND taken RETURNING key', [nameOf(kind), keyOf(key)]));
    },

    async finishSignInStep(kind, key) {
      return Boolean(await one('DELETE FROM scx_signin_steps WHERE kind = $1 AND key = $2 AND taken RETURNING key', [nameOf(kind), keyOf(key)]));
    },

    async listSignInSteps(kind, userId, { now = Date.now() } = {}) {
      return (await rows('SELECT * FROM scx_signin_steps WHERE kind = $1 AND user_id = $2 AND expires_at > $3::timestamptz ORDER BY expires_at, key', [nameOf(kind), String(userId), iso(msOf(now))])).map(stepOf);
    },

    async endSignInSteps(kind, userId, { exceptKey = '', exceptData = null } = {}) {
      return (await rows(
        `DELETE FROM scx_signin_steps WHERE kind = $1 AND user_id = $2 AND key <> $3 AND ($4::jsonb IS NULL OR NOT data @> $4::jsonb) RETURNING key`,
        [nameOf(kind), String(userId), String(exceptKey), exceptData ? JSON.stringify(exceptData) : null],
      )).length;
    },

    async startSignInStep({ key, kind, userId, data = {}, expiresAt }, { max = 0, total = 0, replaceOldest = false, now = Date.now() } = {}) {
      const name = nameOf(kind);
      const who = String(userId);
      const t = msOf(now);
      const [most, all] = [msOf(max), msOf(total)];
      if (replaceOldest && most) {
        await rows(
          'DELETE FROM scx_signin_steps WHERE kind = $1 AND key IN (SELECT key FROM scx_signin_steps WHERE kind = $1 AND user_id = $2 ORDER BY expires_at DESC, key OFFSET $3)',
          [name, who, most - 1],
        );
      }
      const got = await one(
        `INSERT INTO scx_signin_steps (key, kind, user_id, data, expires_at)
         SELECT $1::text, $2::text, $3::text, $4::jsonb, $5::timestamptz
         WHERE ($7::int = 0 OR (SELECT count(*) FROM scx_signin_steps WHERE kind = $2::text AND user_id = $3::text AND expires_at > $6::timestamptz) < $7::int)
           AND ($8::int = 0 OR (SELECT count(*) FROM (SELECT 1 FROM scx_signin_steps WHERE kind = $2::text AND expires_at > $6::timestamptz LIMIT $8::int) s) < $8::int)
         ON CONFLICT (kind, key) DO NOTHING RETURNING key`,
        [keyOf(key), name, who, JSON.stringify(data), iso(msOf(expiresAt)), iso(t), most, all],
      );
      if (got) return 0;
      const full = await one(
        `SELECT count(*) FILTER (WHERE user_id = $2)::int AS mine, min(expires_at) FILTER (WHERE user_id = $2) AS own, min(expires_at) AS first
         FROM scx_signin_steps WHERE kind = $1 AND expires_at > $3::timestamptz`,
        [name, who, iso(t)],
      );
      const until = most && full.mine >= most ? full.own : full.first;
      return until ? Math.max(1, Math.ceil((msAt(until) - t) / 1000)) : 1;
    },

    async useSignInStep(kind, key, { userId = null, now = Date.now() } = {}) {
      return stepOf(await one(
        `DELETE FROM scx_signin_steps WHERE kind = $1 AND key = $2 AND NOT taken AND expires_at > $3::timestamptz AND ($4::text IS NULL OR user_id = $4::text)
         RETURNING *`,
        [nameOf(kind), keyOf(key), iso(msOf(now)), userId === null ? null : String(userId)],
      ));
    },

    async trySignInStep(kind, key, { max, now = Date.now() }) {
      return stepOf(await one(
        `UPDATE scx_signin_steps SET data = data || jsonb_build_object('open', COALESCE((data->>'open')::int, 0) + 1)
         WHERE kind = $1 AND key = $2 AND NOT taken AND expires_at > $3::timestamptz
           AND COALESCE((data->>'tries')::int, 0) + COALESCE((data->>'open')::int, 0) < $4::int
         RETURNING *`,
        [nameOf(kind), keyOf(key), iso(msOf(now)), msOf(max)],
      ));
    },

    async endSignInTry(kind, key, { counts = true, max }) {
      const row = await one(
        `UPDATE scx_signin_steps SET data = data || jsonb_build_object(
           'open', GREATEST(COALESCE((data->>'open')::int, 0) - 1, 0), 'tries', COALESCE((data->>'tries')::int, 0) + $3::int)
         WHERE kind = $1 AND key = $2 RETURNING (data->>'tries')::int AS tries`,
        [nameOf(kind), keyOf(key), counts ? 1 : 0],
      );
      if (!row) return false;
      if (row.tries < msOf(max)) return true;
      await rows('DELETE FROM scx_signin_steps WHERE kind = $1 AND key = $2', [nameOf(kind), keyOf(key)]);
      return false;
    },

    async sweepSignInSteps({ now = Date.now() } = {}) {
      return (await rows('DELETE FROM scx_signin_steps WHERE expires_at <= $1::timestamptz RETURNING key', [iso(msOf(now))])).length;
    },

    async sharedStamps() {
      const stamp = (table, where = '') => `(SELECT count(*) || ':' || coalesce(sum(hashtextextended(id, xmin::text::bigint)), 0) FROM ${table} ${where})`;
      return one(`SELECT ${stamp('scx_roles')} || '/' || ${stamp('scx_org_units')} AS org,
        ${stamp('scx_protected_holds', "WHERE until_at >= now() - interval '1 day'")} AS holds`);
    },

    async existingCaseIds(ids) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
      if (!list.length) return [];
      return (await rows('SELECT id FROM scx_cases WHERE id = ANY($1::text[])', [list])).map((r) => r.id);
    },
  };
};
