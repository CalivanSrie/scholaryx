'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const TYPE_DATA = ['name', 'parts', 'pass', 'certificate', 'active'];
const BATCH_DATA = ['type', 'count', 'digest', 'editors'];
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k] === undefined ? null : obj[k]]));

module.exports = function competencyPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const day = (v) => (v instanceof Date ? [v.getFullYear(), String(v.getMonth() + 1).padStart(2, '0'), String(v.getDate()).padStart(2, '0')].join('-') : v ? String(v).slice(0, 10) : null);
  const toType = (r) => r && { key: r.key, ...pick(r.data || {}, TYPE_DATA), version: Number(r.version) || 0, updatedAt: iso(r.updated_at), updatedBy: r.updated_by || '' };
  const toBatch = (r) => r && {
    id: r.id, typeKey: r.type_key, unitId: r.unit_id || null, ...pick(r.data || {}, BATCH_DATA), status: r.status, caseId: r.case_id || null, createdBy: r.created_by,
    createdAt: iso(r.created_at), version: Number(r.version) || 0,
  };
  const toResult = (r) => r && {
    id: r.id, userId: r.user_id, typeKey: r.type_key, takenOn: day(r.taken_on), parts: (r.data || {}).parts || {}, total: (r.data || {}).total === undefined ? null : r.data.total,
    passed: r.passed === null || r.passed === undefined ? null : r.passed === true, typeVersion: (r.data || {}).typeVersion || null, status: r.status, batchId: r.batch_id || null,
    source: (r.data || {}).source || 'entry', version: Number(r.version) || 0, createdAt: iso(r.created_at), approvedAt: iso(r.approved_at),
  };

  function batchWhere({ typeKey, unitIds, status, caseId } = {}, params) {
    const where = [];
    const statuses = asList(status);
    if (typeKey) where.push(`type_key = $${params.push(typeKey)}`);
    if (caseId) where.push(`case_id = $${params.push(caseId)}`);
    if (statuses) where.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  function resultWhere({ userId, typeKey, batchId, status, userIds } = {}, params) {
    const where = [];
    const statuses = asList(status);
    if (userId) where.push(`user_id = $${params.push(userId)}`);
    if (Array.isArray(userIds)) where.push(`user_id = ANY($${params.push(userIds.map(String))}::text[])`);
    if (typeKey) where.push(`type_key = $${params.push(typeKey)}`);
    if (batchId) where.push(`batch_id = $${params.push(batchId)}`);
    if (statuses) where.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  return {
    async listCompetencyTypes() {
      return (await rows('SELECT * FROM scx_competency_types ORDER BY key')).map(toType);
    },

    async getCompetencyType(key) {
      return toType(await one('SELECT * FROM scx_competency_types WHERE key = $1', [key]));
    },

    async saveCompetencyType(type, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const args = [type.key, JSON.stringify(pick(type, TYPE_DATA)), type.updatedBy || ''];
      let saved;
      try {
        saved = expected === 0
          ? await one(`INSERT INTO scx_competency_types (key, data, updated_by, version, updated_at) VALUES ($1, $2::jsonb, $3, 1, clock_timestamp()) ON CONFLICT (key) DO NOTHING RETURNING *`, args)
          : await one('UPDATE scx_competency_types SET data = $2::jsonb, updated_by = $3, version = version + 1, updated_at = clock_timestamp() WHERE key = $1 AND version = $4 RETURNING *', [...args, expected]);
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError('version');
        throw err;
      }
      if (!saved) throw new ConflictError('version');
      return toType(saved);
    },

    async getCompetencyBatch(id) {
      return toBatch(await one('SELECT * FROM scx_competency_batches WHERE id = $1', [id]));
    },

    async listCompetencyBatches({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = batchWhere(filter, params);
      return (await rows(`SELECT * FROM scx_competency_batches ${where} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toBatch);
    },

    async countCompetencyBatches(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_competency_batches ${batchWhere(filter, params)}`, params);
      return r ? r.n : 0;
    },

    async saveCompetencyBatch(batch, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const args = [batch.id, batch.typeKey, batch.unitId || null, JSON.stringify(pick(batch, BATCH_DATA)), batch.status, batch.caseId || null, batch.createdBy, batch.createdAt || null];
      let saved;
      try {
        saved = expected === 0
          ? await one(`INSERT INTO scx_competency_batches (id, type_key, unit_id, data, status, case_id, created_by, created_at, version)
                       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, coalesce($8::timestamptz, now()), 1) RETURNING *`, args)
          : await one(`UPDATE scx_competency_batches SET type_key = $2, unit_id = $3, data = $4::jsonb, status = $5, case_id = $6, version = version + 1
                       WHERE id = $1 AND version = $7 RETURNING *`, [...args.slice(0, 6), expected]);
      } catch (err) {
        if (err && err.code === '23505') throw new ConflictError('version');
        throw err;
      }
      if (!saved) throw new ConflictError('version');
      return toBatch(saved);
    },

    async replaceCompetencyResults(batchId, { batchVersion, results }) {
      const list = Array.isArray(results) ? results : [];
      let out = null;
      await inTransaction(async (q) => {
        const b = (await q('SELECT * FROM scx_competency_batches WHERE id = $1 FOR UPDATE', [batchId]))[0];
        if (!b || Number(b.version) !== Number(batchVersion) || !['open', 'returned'].includes(b.status)) throw new ConflictError('batch');
        await q('DELETE FROM scx_competency_results WHERE batch_id = $1', [batchId]);
        const items = list.map((r) => ({
          id: r.id || `cr_${crypto.randomBytes(12).toString('base64url')}`,
          r,
          data: JSON.stringify({ parts: r.parts || {}, total: r.total === undefined ? null : r.total, typeVersion: r.typeVersion || null, source: r.source || 'entry' }),
        }));
        const made = items.length
          ? await q(`INSERT INTO scx_competency_results (id, user_id, type_key, taken_on, batch_id, status, passed, data, version, created_at)
            SELECT t.id, t.user_id, t.type_key, t.taken_on::date, $5::text, 'pending', NULL, t.data::jsonb, 1, now()
            FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $6::text[]) AS t(id, user_id, type_key, taken_on, data) RETURNING *`,
          [items.map((x) => x.id), items.map((x) => x.r.userId), items.map((x) => x.r.typeKey), items.map((x) => x.r.takenOn), batchId, items.map((x) => x.data)])
          : [];
        const data = { ...(b.data || {}), count: list.length };
        const saved = (await q('UPDATE scx_competency_batches SET data = $2::jsonb, version = version + 1 WHERE id = $1 RETURNING *', [batchId, JSON.stringify(data)]))[0];
        out = { batch: toBatch(saved), results: made.map(toResult) };
      });
      return out;
    },

    async listCompetencyResults({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const where = resultWhere(filter, params);
      return (await rows(`SELECT * FROM scx_competency_results ${where} ORDER BY user_id, type_key, taken_on, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toResult);
    },

    async settleCompetencyResults(batchId, { status, passed = {}, at = null }) {
      if (status !== 'current') {
        return (await rows("UPDATE scx_competency_results SET status = $2, version = version + 1 WHERE batch_id = $1 AND status = 'pending' RETURNING id", [batchId, status])).length;
      }
      return (await rows(`UPDATE scx_competency_results SET status = 'current', passed = coalesce(($2::jsonb ->> id)::boolean, false), approved_at = coalesce($3::timestamptz, now()), version = version + 1
        WHERE batch_id = $1 AND status = 'pending' RETURNING id`, [batchId, JSON.stringify(passed), at || null])).length;
    },
  };
};
