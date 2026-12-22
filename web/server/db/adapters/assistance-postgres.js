'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const DATA = ['needs', 'extraMinutes', 'sealed', 'evidenceIds', 'consentShare', 'endedSealed'];
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);

module.exports = function assistancePostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toRequest = (r) => r && {
    id: r.id, userId: r.user_id, termId: r.term_id || null, status: r.status, caseId: r.case_id || null, validFrom: r.valid_from, validTo: r.valid_to,
    needs: Array.isArray((r.data || {}).needs) ? r.data.needs : [], extraMinutes: Number((r.data || {}).extraMinutes) || 0, sealed: (r.data || {}).sealed || null,
    evidenceIds: Array.isArray((r.data || {}).evidenceIds) ? r.data.evidenceIds : [], consentShare: (r.data || {}).consentShare === true, endedSealed: (r.data || {}).endedSealed || null,
    version: Number(r.version) || 0, createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
  };
  const toView = (r) => r && { id: r.id, requestId: r.request_id, studentId: r.student_id, viewerId: r.viewer_id, at: iso(r.at), what: r.what };

  function where({ userId, userIds, status, unitIds, caseId, activeOn, validToBefore } = {}, params) {
    const out = [];
    if (userId) out.push(`r.user_id = $${params.push(userId)}`);
    if (Array.isArray(userIds)) out.push(`r.user_id = ANY($${params.push(userIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`r.status = ANY($${params.push(statuses)}::text[])`);
    if (caseId) out.push(`r.case_id = $${params.push(caseId)}`);
    if (activeOn) {
      const p = params.push(activeOn);
      out.push(`r.valid_from <= $${p} AND r.valid_to >= $${p}`);
    }
    if (validToBefore) out.push(`r.valid_to < $${params.push(validToBefore)}`);
    if (Array.isArray(unitIds)) out.push(`r.user_id IN (SELECT id FROM scx_users WHERE org_unit_id = ANY($${params.push(unitIds.map(String))}::text[]))`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  return {
    async getAssistRequest(id) {
      return toRequest(await one('SELECT * FROM scx_assist_requests r WHERE id = $1', [String(id)]));
    },

    async listAssistRequests({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = where(filter, params);
      return (await rows(`SELECT r.* FROM scx_assist_requests r ${w} ORDER BY r.created_at DESC, r.id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRequest);
    },

    async countAssistRequests(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_assist_requests r ${where(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveAssistRequest(req, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const data = JSON.stringify(Object.fromEntries(DATA.map((k) => [k, req[k] === undefined ? null : req[k]])));
      const vals = [req.id || `asr_${crypto.randomUUID()}`, req.userId, req.termId || null, req.status || 'pending', req.caseId || null, req.validFrom, req.validTo, data, req.decidedAt || null];
      try {
        if (expected === 0) {
          return toRequest(await one(`INSERT INTO scx_assist_requests (id, user_id, term_id, status, case_id, valid_from, valid_to, data, decided_at, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz, 1) RETURNING *`, vals));
        }
        const r = await one(`UPDATE scx_assist_requests SET user_id = $2, term_id = $3, status = $4, case_id = $5, valid_from = $6, valid_to = $7, data = $8::jsonb,
          decided_at = $9::timestamptz, version = version + 1 WHERE id = $1 AND version = $10 RETURNING *`, [...vals, expected]);
        if (!r) throw new ConflictError('version');
        return toRequest(r);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('version');
        throw err;
      }
    },

    async addAssistView(v) {
      return toView(await one(`INSERT INTO scx_assist_views (id, request_id, student_id, viewer_id, at, what) VALUES ($1, $2, $3, $4, coalesce($5::timestamptz, now()), $6) RETURNING *`, [
        v.id || `asv_${crypto.randomUUID()}`, v.requestId, v.studentId, v.viewerId, v.at || null, v.what === 'evidence' ? 'evidence' : 'request',
      ]));
    },

    async listAssistViews({ studentId, requestId, limit = 200, offset = 0 } = {}) {
      const params = [];
      const w = [];
      if (studentId) w.push(`student_id = $${params.push(studentId)}`);
      if (requestId) w.push(`request_id = $${params.push(requestId)}`);
      return (await rows(`SELECT * FROM scx_assist_views ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toView);
    },
  };
};
