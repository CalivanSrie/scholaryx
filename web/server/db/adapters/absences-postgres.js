'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const DATA = ['from', 'to', 'examSlotId', 'reasonCode', 'sealed', 'shareNote', 'evidenceIds', 'makeupSlotId'];
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);

module.exports = function absencesPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const d = (r, k) => ((r.data || {})[k] === undefined ? null : r.data[k]);
  const toRequest = (r) => r && {
    id: r.id, userId: r.user_id, kind: r.kind, termId: r.term_id, status: r.status, sectionIds: Array.isArray(r.section_ids) ? r.section_ids : [],
    caseIds: Array.isArray(r.case_ids) ? r.case_ids : [], from: d(r, 'from'), to: d(r, 'to'), examSlotId: d(r, 'examSlotId'), reasonCode: d(r, 'reasonCode'), sealed: d(r, 'sealed'),
    shareNote: d(r, 'shareNote') === true, evidenceIds: Array.isArray(d(r, 'evidenceIds')) ? r.data.evidenceIds : [], makeupSlotId: d(r, 'makeupSlotId'),
    version: Number(r.version) || 0, createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
  };

  function where({ userId, termId, kind, status, unitIds, caseId, sectionIds } = {}, params) {
    const out = [];
    if (userId) out.push(`user_id = $${params.push(userId)}`);
    if (termId) out.push(`term_id = $${params.push(termId)}`);
    const kinds = asList(kind);
    if (kinds) out.push(`kind = ANY($${params.push(kinds)}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses)}::text[])`);
    if (caseId) out.push(`case_ids @> $${params.push(JSON.stringify([{ caseId: String(caseId) }]))}::jsonb`);
    if (Array.isArray(sectionIds)) out.push(`section_ids ?| $${params.push(sectionIds.map(String))}::text[]`);
    if (Array.isArray(unitIds)) out.push(`user_id IN (SELECT id FROM scx_users WHERE org_unit_id = ANY($${params.push(unitIds.map(String))}::text[]))`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  return {
    async getAbsenceRequest(id) {
      return toRequest(await one('SELECT * FROM scx_absence_requests WHERE id = $1', [String(id)]));
    },

    async listAbsenceRequests({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = where(filter, params);
      return (await rows(`SELECT * FROM scx_absence_requests ${w} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRequest);
    },

    async countAbsenceRequests(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_absence_requests ${where(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveAbsenceRequest(req, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const data = JSON.stringify(Object.fromEntries(DATA.map((k) => [k, req[k] === undefined ? null : req[k]])));
      const vals = [req.id || `abs_${crypto.randomUUID()}`, req.userId, req.kind, req.termId, req.status || 'pending', JSON.stringify(req.sectionIds || []), JSON.stringify(req.caseIds || []), data, req.decidedAt || null];
      try {
        if (expected === 0) {
          return toRequest(await one(`INSERT INTO scx_absence_requests (id, user_id, kind, term_id, status, section_ids, case_ids, data, decided_at, version)
            VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::timestamptz, 1) RETURNING *`, vals));
        }
        const r = await one(`UPDATE scx_absence_requests SET user_id = $2, kind = $3, term_id = $4, status = $5, section_ids = $6::jsonb, case_ids = $7::jsonb, data = $8::jsonb,
          decided_at = $9::timestamptz, version = version + 1 WHERE id = $1 AND version = $10 RETURNING *`, [...vals, expected]);
        if (!r) throw new ConflictError('version');
        return toRequest(r);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('version');
        throw err;
      }
    },
  };
};
