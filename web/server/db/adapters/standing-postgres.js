'use strict';

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const OPEN_BATCH = ['draft', 'returned', 'stale'];
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);

module.exports = function standingPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const toRow = (r) => r && {
    userId: r.user_id, termId: r.term_id, unitId: r.unit_id || null, status: r.status, gpax: num(r.gpax), ca: num(r.ca), reasonCodes: Array.isArray(r.reason_codes) ? r.reason_codes : [],
    batchId: r.batch_id || null, published: r.published === true, version: Number(r.version) || 0, computedAt: iso(r.computed_at),
  };
  const toBatch = (r) => r && {
    id: r.id, termId: r.term_id, unitId: r.unit_id || null, counts: r.counts || {}, digest: r.digest || '', status: r.status, caseId: r.case_id || null, createdBy: r.created_by, createdAt: iso(r.created_at),
  };

  function rowWhere({ termId, userId, userIds, unitIds, status, published, batchId, termIds } = {}, params) {
    const where = [];
    const statuses = asList(status);
    if (termId) where.push(`term_id = $${params.push(termId)}`);
    if (Array.isArray(termIds)) where.push(`term_id = ANY($${params.push(termIds.map(String))}::text[])`);
    if (userId) where.push(`user_id = $${params.push(userId)}`);
    if (Array.isArray(userIds)) where.push(`user_id = ANY($${params.push(userIds.map(String))}::text[])`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (statuses) where.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (published !== undefined && published !== null) where.push(`published = $${params.push(Boolean(published))}`);
    if (batchId === null) where.push('batch_id IS NULL');
    else if (batchId !== undefined) where.push(`batch_id = $${params.push(batchId)}`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  function batchWhere({ termId, unitIds, status, caseId } = {}, params) {
    const where = [];
    const statuses = asList(status);
    if (termId) where.push(`term_id = $${params.push(termId)}`);
    if (caseId) where.push(`case_id = $${params.push(caseId)}`);
    if (statuses) where.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  return {
    async getStanding(userId, termId) {
      return toRow(await one('SELECT * FROM scx_academic_standing WHERE user_id = $1 AND term_id = $2', [userId, termId]));
    },

    async listStanding({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = rowWhere(filter, params);
      return (await rows(`SELECT * FROM scx_academic_standing ${where} ORDER BY term_id, user_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRow);
    },

    async countStanding(filter = {}) {
      const params = [];
      const out = {};
      for (const r of await rows(`SELECT status, count(*)::int AS n FROM scx_academic_standing ${rowWhere(filter, params)} GROUP BY status`, params)) out[r.status] = r.n;
      return out;
    },

    async saveStandingRows(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return 0;
      const col = (f) => items.map(f);
      const out = await rows(`INSERT INTO scx_academic_standing (user_id, term_id, unit_id, status, gpax, ca, reason_codes, batch_id, published, version, computed_at)
        SELECT t.user_id, t.term_id, t.unit_id, t.status, t.gpax, t.ca, coalesce(t.reasons::jsonb, '[]'::jsonb), t.batch_id, false, 1, coalesce(t.computed_at, now())
        FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::numeric[], $6::numeric[], $7::text[], $8::text[], $9::timestamptz[])
          AS t(user_id, term_id, unit_id, status, gpax, ca, reasons, batch_id, computed_at)
        ON CONFLICT (user_id, term_id) DO UPDATE SET unit_id = EXCLUDED.unit_id, status = EXCLUDED.status, gpax = EXCLUDED.gpax, ca = EXCLUDED.ca, reason_codes = EXCLUDED.reason_codes,
          batch_id = EXCLUDED.batch_id,
          version = scx_academic_standing.version + 1, computed_at = EXCLUDED.computed_at
        WHERE scx_academic_standing.published = false RETURNING user_id`,
      [col((r) => r.userId), col((r) => r.termId), col((r) => r.unitId || null), col((r) => r.status), col((r) => (r.gpax === null || r.gpax === undefined ? null : Number(r.gpax))),
        col((r) => (r.ca === null || r.ca === undefined ? null : Number(r.ca))), col((r) => JSON.stringify(Array.isArray(r.reasonCodes) ? r.reasonCodes : [])), col((r) => r.batchId || null),
        col((r) => r.computedAt || null)]);
      return out.length;
    },

    async setStandingBatch({ termId, userIds, batchId }) {
      const out = await rows(`UPDATE scx_academic_standing SET batch_id = $3, version = version + 1 WHERE term_id = $1 AND user_id = ANY($2::text[]) AND published = false
        AND NOT EXISTS (SELECT 1 FROM scx_standing_batches b WHERE b.id = scx_academic_standing.batch_id AND b.id <> $3 AND b.status <> ALL($4::text[])) RETURNING user_id`,
      [termId, (Array.isArray(userIds) ? userIds : []).map(String), batchId || null, OPEN_BATCH]);
      return out.length;
    },

    async publishStanding(batchId) {
      const out = await rows('UPDATE scx_academic_standing SET published = true, version = version + 1 WHERE batch_id = $1 AND published = false RETURNING user_id', [batchId]);
      return out.length;
    },

    async createStandingBatch(b) {
      try {
        return toBatch(await one(`INSERT INTO scx_standing_batches (id, term_id, unit_id, counts, digest, status, case_id, created_by, created_at)
          VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, coalesce($9::timestamptz, now())) RETURNING *`,
        [b.id, b.termId, b.unitId || null, JSON.stringify(b.counts || {}), b.digest || '', b.status, b.caseId || null, b.createdBy, b.createdAt || null]));
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError('id');
        throw err;
      }
    },

    async getStandingBatch(id) {
      return toBatch(await one('SELECT * FROM scx_standing_batches WHERE id = $1', [id]));
    },

    async updateStandingBatch(id, patch, { from = null } = {}) {
      const sets = [];
      const params = [id];
      if (patch.counts !== undefined) sets.push(`counts = $${params.push(JSON.stringify(patch.counts || {}))}::jsonb`);
      if (patch.digest !== undefined) sets.push(`digest = $${params.push(patch.digest || '')}`);
      if (patch.status !== undefined) sets.push(`status = $${params.push(patch.status)}`);
      if (patch.caseId !== undefined) sets.push(`case_id = $${params.push(patch.caseId || null)}`);
      const froms = asList(from);
      if (!sets.length) return toBatch(await one('SELECT * FROM scx_standing_batches WHERE id = $1', [id]));
      const where = froms ? ` AND status = ANY($${params.push(froms.map(String))}::text[])` : '';
      const saved = await one(`UPDATE scx_standing_batches SET ${sets.join(', ')} WHERE id = $1${where} RETURNING *`, params);
      if (!saved && froms && (await one('SELECT id FROM scx_standing_batches WHERE id = $1', [id]))) throw new ConflictError('status');
      return toBatch(saved);
    },

    async listStandingBatches({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = batchWhere(filter, params);
      return (await rows(`SELECT * FROM scx_standing_batches ${where} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toBatch);
    },

    async countStandingBatches(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_standing_batches ${batchWhere(filter, params)}`, params);
      return r ? r.n : 0;
    },
  };
};
