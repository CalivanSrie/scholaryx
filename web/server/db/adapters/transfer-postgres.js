'use strict';

const LIMIT = 5000;
const lim = (n, d) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const DATA = ['curriculumId', 'institution', 'items', 'evidenceIds', 'digest', 'submittedDigest', 'decidedAt', 'createdBy', 'source', 'note'];
const pick = (obj) => Object.fromEntries(DATA.map((k) => [k, obj[k] === undefined ? null : obj[k]]));

module.exports = function transferPostgres({ rows, one, ConflictError }) {
  const toRequest = (r) => r && {
    id: r.id, userId: r.user_id, status: r.status, caseId: r.case_id || null, version: Number(r.version) || 0, ...pick(r.data || {}),
    items: Array.isArray((r.data || {}).items) ? r.data.items : [], evidenceIds: Array.isArray((r.data || {}).evidenceIds) ? r.data.evidenceIds : [],
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toCredit = (r) => r && {
    id: r.id, userId: r.user_id, curriculumId: r.curriculum_id || null, courseCode: r.course_code, credits: Number(r.credits) || 0, requestId: r.request_id || null,
    status: r.status, createdAt: iso(r.created_at), voidedAt: iso(r.voided_at), voidedBy: r.voided_by || null,
  };

  function where({ userId, status, caseId, unitIds } = {}) {
    const params = [];
    const parts = ['true'];
    if (userId) parts.push(`t.user_id = $${params.push(userId)}`);
    const statuses = asList(status);
    if (statuses) parts.push(`t.status = ANY($${params.push(statuses)}::text[])`);
    if (caseId) parts.push(`t.case_id = $${params.push(caseId)}`);
    if (Array.isArray(unitIds)) parts.push(`t.user_id IN (SELECT id FROM scx_users WHERE org_unit_id = ANY($${params.push(unitIds)}::text[]))`);
    return { sql: parts.join(' AND '), params };
  }

  return {
    async getTransferRequest(id) {
      return toRequest(await one('SELECT * FROM scx_transfer_requests WHERE id = $1', [id]));
    },

    async listTransferRequests(filter = {}) {
      const { sql, params } = where(filter);
      return (await rows(`SELECT * FROM scx_transfer_requests t WHERE ${sql} ORDER BY t.created_at DESC, t.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, lim(filter.limit, 50), off(filter.offset)])).map(toRequest);
    },

    async countTransferRequests(filter = {}) {
      const { sql, params } = where(filter);
      return (await one(`SELECT count(*)::int AS n FROM scx_transfer_requests t WHERE ${sql}`, params)).n;
    },

    async saveTransferRequest(r, { expectedVersion = 0 } = {}) {
      const body = JSON.stringify(pick(r));
      try {
        if (!(Number(expectedVersion) || 0)) {
          const made = await one(`INSERT INTO scx_transfer_requests (id, user_id, status, case_id, version, data, created_at, updated_at)
            VALUES ($1, $2, $3, $4, 1, $5, coalesce($6::timestamptz, now()), now()) ON CONFLICT (id) DO NOTHING RETURNING *`, [r.id, r.userId, r.status, r.caseId || null, body, r.createdAt || null]);
          if (!made) throw new ConflictError('version');
          return toRequest(made);
        }
        const saved = await one(`UPDATE scx_transfer_requests SET status = $3, case_id = $4, data = $5, version = version + 1, updated_at = now()
          WHERE id = $1 AND version = $2 RETURNING *`, [r.id, Number(expectedVersion), r.status, r.caseId || null, body]);
        if (!saved) throw new ConflictError('version');
        return toRequest(saved);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('draft');
        throw err;
      }
    },

    async createTransferCredits(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return [];
      const col = (f) => items.map(f);
      return (await rows(`INSERT INTO scx_transfer_credits (id, user_id, curriculum_id, course_code, credits, request_id, status, created_at)
        SELECT t.id, t.user_id, t.curriculum_id, t.course_code, t.credits, t.request_id, 'current', coalesce(t.created_at, now())
        FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::numeric[], $6::text[], $7::timestamptz[]) AS t(id, user_id, curriculum_id, course_code, credits, request_id, created_at)
        ON CONFLICT (id) DO NOTHING RETURNING *`,
      [col((c) => c.id), col((c) => c.userId), col((c) => c.curriculumId || null), col((c) => c.courseCode), col((c) => Number(c.credits) || 0), col((c) => c.requestId || null), col((c) => c.createdAt || null)])).map(toCredit);
    },

    async getTransferCredit(id) {
      return toCredit(await one('SELECT * FROM scx_transfer_credits WHERE id = $1', [id]));
    },

    async listTransferCredits({ userId, status, requestId, limit = 1000, offset = 0 } = {}) {
      const params = [];
      const parts = ['true'];
      if (userId) parts.push(`user_id = $${params.push(userId)}`);
      const statuses = asList(status);
      if (statuses) parts.push(`status = ANY($${params.push(statuses)}::text[])`);
      if (requestId) parts.push(`request_id = $${params.push(requestId)}`);
      return (await rows(`SELECT * FROM scx_transfer_credits WHERE ${parts.join(' AND ')} ORDER BY course_code, id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, lim(limit, 1000), off(offset)])).map(toCredit);
    },

    async voidTransferCredit(id, { by, at } = {}) {
      return toCredit(await one(`UPDATE scx_transfer_credits SET status = 'void', voided_at = coalesce($2::timestamptz, now()), voided_by = $3 WHERE id = $1 AND status = 'current' RETURNING *`,
        [id, at || null, by || null]));
    },
  };
};
