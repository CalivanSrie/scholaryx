'use strict';

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

module.exports = function feedbackPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toItem = (r) => r && {
    id: r.id, unitId: r.unit_id, topic: r.topic, subject: r.subject, text: r.body, anonymous: Boolean(r.anonymous), senderId: r.sender_id || null, followHash: r.follow_hash || null,
    createdOn: r.created_on, status: r.status, closedReason: r.closed_reason || null, replies: r.replies || [], version: Number(r.version) || 0, updatedAt: iso(r.updated_at), closedOn: r.closed_on || null,
  };

  function where({ unitIds, status, topic, anonymous, senderId, q, from, to, updatedSince } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    const topics = asList(topic);
    if (topics) out.push(`topic = ANY($${params.push(topics.map(String))}::text[])`);
    if (anonymous !== undefined && anonymous !== null) out.push(`anonymous = $${params.push(Boolean(anonymous))}`);
    if (senderId) out.push(`sender_id = $${params.push(String(senderId))}`);
    if (typeof q === 'string' && q) out.push(`subject ILIKE $${params.push(like(q))}`);
    if (from) out.push(`created_on >= $${params.push(String(from))}`);
    if (to) out.push(`created_on <= $${params.push(String(to))}`);
    if (updatedSince) out.push(`updated_at >= $${params.push(new Date(updatedSince).toISOString())}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  return {
    async addFeedback(item) {
      if (!item || typeof item.id !== 'string' || !item.id) throw new Error('feedback needs an id');
      if (item.anonymous && item.senderId) throw new Error('an anonymous item holds no sender');
      try {
        const r = await one(`INSERT INTO scx_feedback (id, unit_id, topic, subject, body, anonymous, sender_id, follow_hash, created_on, status, closed_reason, replies, version, updated_at, closed_on)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, 1, $13, $14) RETURNING *`, [
          String(item.id), String(item.unitId), String(item.topic), String(item.subject), String(item.text), Boolean(item.anonymous), item.senderId || null, item.followHash || null,
          String(item.createdOn), String(item.status || 'new'), item.closedReason || null, JSON.stringify(item.replies || []), item.updatedAt || null, item.closedOn || null,
        ]);
        return toItem(r);
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError(String(err.constraint || '').includes('follow') ? 'follow' : 'id');
        throw err;
      }
    },

    async getFeedback(id) {
      return toItem(await one('SELECT * FROM scx_feedback WHERE id = $1', [String(id)]));
    },

    async findFeedbackByFollow(hash) {
      if (typeof hash !== 'string' || !hash) return null;
      return toItem(await one('SELECT * FROM scx_feedback WHERE follow_hash = $1', [hash]));
    },

    async listFeedback({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = where(filter, params);
      return (await rows(`SELECT * FROM scx_feedback ${w} ORDER BY created_on DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toItem);
    },

    async countFeedback(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_feedback ${where(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveFeedback(item, { expectedVersion = 0 } = {}) {
      const r = await one(`UPDATE scx_feedback SET unit_id = $2, status = $3, closed_reason = $4, replies = $5::jsonb, updated_at = $6, closed_on = $7, version = version + 1
        WHERE id = $1 AND version = $8 RETURNING *`, [
        String(item.id), String(item.unitId), String(item.status), item.closedReason || null, JSON.stringify(item.replies || []), item.updatedAt || null, item.closedOn || null, Number(expectedVersion) || 0,
      ]);
      if (!r) throw new ConflictError('version');
      return toItem(r);
    },

    async feedbackCounts({ unitIds, from, to } = {}) {
      const params = [];
      const w = where({ unitIds, from, to }, params);
      return (await rows(`SELECT unit_id, topic, status, count(*)::int AS n FROM scx_feedback ${w} GROUP BY unit_id, topic, status ORDER BY unit_id, topic, status`, params))
        .map((r) => ({ unitId: r.unit_id, topic: r.topic, status: r.status, count: Number(r.n) }));
    },

    async countFeedbackNamedBefore({ day }) {
      return (await one(`SELECT count(*)::int AS n FROM scx_feedback WHERE NOT anonymous AND sender_id IS NOT NULL AND status = 'closed'
        AND coalesce(closed_on, '') <> '' AND closed_on < $1`, [String(day)])).n;
    },

    async anonymiseFeedbackBefore({ day, limit }) {
      return (await one(`WITH d AS (UPDATE scx_feedback SET sender_id = NULL, version = version + 1 WHERE id IN (SELECT id FROM scx_feedback
        WHERE NOT anonymous AND sender_id IS NOT NULL AND status = 'closed' AND coalesce(closed_on, '') <> '' AND closed_on < $1 ORDER BY closed_on LIMIT $2)
        AND NOT anonymous AND sender_id IS NOT NULL AND status = 'closed' RETURNING 1) SELECT count(*)::int AS n FROM d`, [String(day), Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },
  };
};
