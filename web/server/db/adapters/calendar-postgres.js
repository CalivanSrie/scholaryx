'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const REASONS = new Set(['owner', 'rotated', 'account', 'admin', 'idle']);
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const isoOrNull = (v) => (v ? new Date(v).toISOString() : null);

module.exports = function calendarPostgres({ rows, one, ConflictError }) {
  const toFeed = (r) => r && {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    sources: Array.isArray(r.sources) ? r.sources : [],
    lang: r.lang,
    tokenHash: r.token_hash,
    tokenHint: r.token_hint,
    status: r.status,
    revokedReason: r.revoked_reason || null,
    createdAt: isoOrNull(r.created_at),
    lastFetchedAt: isoOrNull(r.last_fetched_at),
    fetches: Number(r.fetches) || 0,
    revokedAt: isoOrNull(r.revoked_at),
    version: Number(r.version) || 0,
  };

  function where({ userId, status, revokedSince } = {}, params) {
    const out = [];
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (revokedSince) out.push(`revoked_at >= $${params.push(new Date(revokedSince).toISOString())}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const unique = (err) => err && err.code === '23505';

  return {
    async getCalendarFeed(id) {
      return toFeed(await one('SELECT * FROM scx_calendar_feeds WHERE id = $1', [String(id)]));
    },

    async findCalendarFeedByHash(hash) {
      if (typeof hash !== 'string' || !hash) return null;
      return toFeed(await one('SELECT * FROM scx_calendar_feeds WHERE token_hash = $1', [hash]));
    },

    async listCalendarFeeds({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = where(filter, params);
      return (await rows(`SELECT * FROM scx_calendar_feeds ${w} ORDER BY created_at DESC, id COLLATE "C" DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toFeed);
    },

    async countCalendarFeeds(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_calendar_feeds ${where(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveCalendarFeed(f, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const status = f.status === 'revoked' ? 'revoked' : 'active';
      const reason = status === 'revoked' && REASONS.has(f.revokedReason) ? f.revokedReason : null;
      const revokedAt = status === 'revoked' ? isoOrNull(f.revokedAt) || new Date().toISOString() : null;
      if (!f.userId || !f.tokenHash) throw new ConflictError('feed');
      const values = [String(f.name || ''), JSON.stringify(Array.isArray(f.sources) ? f.sources.map(String) : []), String(f.lang || ''), String(f.tokenHash), String(f.tokenHint || ''), status, reason,
        isoOrNull(f.lastFetchedAt), Math.max(0, Math.floor(Number(f.fetches) || 0)), revokedAt];
      try {
        if (expected === 0) {
          const id = f.id || `cf_${crypto.randomUUID()}`;
          const r = await one(`INSERT INTO scx_calendar_feeds (id, user_id, name, sources, lang, token_hash, token_hint, status, revoked_reason, last_fetched_at, fetches, revoked_at, created_at, version)
            VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, coalesce($13::timestamptz, now()), 1)
            ON CONFLICT (id) DO NOTHING RETURNING *`, [id, String(f.userId), ...values, isoOrNull(f.createdAt)]);
          if (!r) throw new ConflictError('version');
          return toFeed(r);
        }
        const r = await one(`UPDATE scx_calendar_feeds SET name = $3, sources = $4::jsonb, lang = $5, token_hash = $6, token_hint = $7, status = $8, revoked_reason = $9,
            last_fetched_at = $10, fetches = $11, revoked_at = $12, version = version + 1
          WHERE id = $1 AND version = $2 RETURNING *`, [String(f.id || ''), expected, ...values]);
        if (!r) throw new ConflictError('version');
        return toFeed(r);
      } catch (err) {
        if (unique(err)) throw new ConflictError('token');
        throw err;
      }
    },

    async touchCalendarFeed({ id, at }) {
      const when = isoOrNull(at);
      if (!id || !when) return false;
      const r = await one(`UPDATE scx_calendar_feeds SET last_fetched_at = $2::timestamptz, fetches = fetches + 1
        WHERE id = $1 AND status = 'active' AND (last_fetched_at IS NULL OR last_fetched_at <= $2::timestamptz - interval '15 minutes') RETURNING id`, [String(id), when]);
      return Boolean(r);
    },

    async revokeCalendarFeeds({ userId, all = false, reason, at } = {}) {
      if (!REASONS.has(reason)) throw new RangeError('revokeCalendarFeeds needs a reason');
      if (!all && !userId) throw new RangeError('revokeCalendarFeeds needs userId or all');
      const params = [reason, isoOrNull(at) || new Date().toISOString()];
      const who = all ? '' : `AND user_id = $${params.push(String(userId))}`;
      const r = await one(`WITH x AS (UPDATE scx_calendar_feeds SET status = 'revoked', revoked_reason = $1, revoked_at = $2::timestamptz, version = version + 1
        WHERE status = 'active' ${who} RETURNING 1) SELECT count(*)::int AS n FROM x`, params);
      return r ? Number(r.n) : 0;
    },

    async calendarInvigilatedSlots({ userId, from, to, limit = 500 } = {}) {
      if (!userId) return [];
      const params = [String(userId)];
      const range = [];
      if (from) range.push(`data->'published'->>'date' >= $${params.push(String(from))}`);
      if (to) range.push(`data->'published'->>'date' <= $${params.push(String(to))}`);
      const list = await rows(`SELECT id, section_id, kind, data FROM scx_exam_slots
        WHERE status <> 'cancelled' AND jsonb_typeof(data->'published') = 'object' AND coalesce(data->'published'->'invigilatorIds', '[]'::jsonb) ? $1
        ${range.length ? `AND ${range.join(' AND ')}` : ''}
        ORDER BY data->'published'->>'date' COLLATE "C", data->'published'->>'start' COLLATE "C", id COLLATE "C" LIMIT $${params.push(lim(limit))}`, params);
      return list.map((r) => ({ id: r.id, sectionId: r.section_id, kind: r.kind, cancel: (r.data || {}).cancel === true, published: (r.data || {}).published || null }));
    },

    async countRevokedCalendarFeedsBefore({ before }) {
      return (await one("SELECT count(*)::int AS n FROM scx_calendar_feeds WHERE status = 'revoked' AND revoked_at < $1::timestamptz", [before])).n;
    },

    async deleteRevokedCalendarFeedsBefore({ before, limit }) {
      return (await one(`WITH d AS (DELETE FROM scx_calendar_feeds WHERE id IN (SELECT id FROM scx_calendar_feeds WHERE status = 'revoked' AND revoked_at < $1::timestamptz
        ORDER BY revoked_at LIMIT $2) RETURNING 1) SELECT count(*)::int AS n FROM d`, [before, Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },
  };
};
