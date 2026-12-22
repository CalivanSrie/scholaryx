'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n, d) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const COLS = ['id', 'studentId', 'reportedBy', 'reportedAt', 'status', 'caseId', 'statementDue', 'version', 'createdAt', 'updatedAt'];
const without = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => !COLS.includes(k)));

module.exports = function integrityPostgres({ rows, one, ConflictError }) {
  const toCase = (r) => r && {
    ...(r.data || {}), id: r.id, studentId: r.student_id, reportedBy: r.reported_by, reportedAt: iso(r.reported_at), status: r.status, caseId: r.case_id || null,
    statementDue: r.statement_due || null, version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toView = (r) => r && { id: r.id, integrityId: r.integrity_id, studentId: r.student_id, viewerId: r.viewer_id, at: iso(r.at), what: r.what };

  function where({ studentId, reportedBy, status, unitIds, caseId, dueBefore, outcomeCodes } = {}) {
    const params = [];
    const parts = ['true'];
    if (studentId) parts.push(`student_id = $${params.push(studentId)}`);
    if (reportedBy) parts.push(`reported_by = $${params.push(reportedBy)}`);
    const statuses = asList(status);
    if (statuses) parts.push(`status = ANY($${params.push(statuses)}::text[])`);
    if (Array.isArray(unitIds)) parts.push(`student_id IN (SELECT id FROM scx_users WHERE org_unit_id = ANY($${params.push(unitIds)}::text[]))`);
    if (caseId) parts.push(`case_id = $${params.push(caseId)}`);
    if (dueBefore) parts.push(`statement_due <= $${params.push(dueBefore)}`);
    if (Array.isArray(outcomeCodes)) parts.push(`(data->'outcome'->>'code') = ANY($${params.push(outcomeCodes)}::text[])`);
    return { sql: parts.join(' AND '), params };
  }

  return {
    async getIntegrityCase(id) {
      return toCase(await one('SELECT * FROM scx_integrity_cases WHERE id = $1', [id]));
    },

    async listIntegrityCases(filter = {}) {
      const { sql, params } = where(filter);
      return (await rows(`SELECT * FROM scx_integrity_cases WHERE ${sql} ORDER BY reported_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, lim(filter.limit, 50), off(filter.offset)])).map(toCase);
    },

    async countIntegrityCases(filter = {}) {
      const { sql, params } = where(filter);
      return (await one(`SELECT count(*)::int AS n FROM scx_integrity_cases WHERE ${sql}`, params)).n;
    },

    async saveIntegrityCase(c, { expectedVersion = 0 } = {}) {
      const values = [c.id, c.studentId, c.reportedBy, c.status, c.caseId || null, c.statementDue || null, JSON.stringify(without(c))];
      if (!(Number(expectedVersion) || 0)) {
        const made = await one(`INSERT INTO scx_integrity_cases (id, student_id, reported_by, status, case_id, statement_due, data, reported_at, version, created_at, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, coalesce($8::timestamptz, now()), 1, now(), now()) ON CONFLICT (id) DO NOTHING RETURNING *`, [...values, c.reportedAt || null]);
        if (!made) throw new ConflictError('version');
        return toCase(made);
      }
      const saved = await one(`UPDATE scx_integrity_cases SET student_id = $2, reported_by = $3, status = $4, case_id = $5, statement_due = $6, data = $7, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $8 RETURNING *`, [...values, Number(expectedVersion)]);
      if (!saved) throw new ConflictError('version');
      return toCase(saved);
    },

    async addIntegrityView(v) {
      return toView(await one('INSERT INTO scx_integrity_views (id, integrity_id, student_id, viewer_id, at, what) VALUES ($1, $2, $3, $4, coalesce($5::timestamptz, now()), $6) RETURNING *',
        [v.id || crypto.randomUUID(), v.integrityId, v.studentId, v.viewerId, v.at || null, v.what]));
    },

    async listIntegrityViews({ integrityId, studentId, limit = 200 } = {}) {
      const params = [];
      const parts = ['true'];
      if (integrityId) parts.push(`integrity_id = $${params.push(integrityId)}`);
      if (studentId) parts.push(`student_id = $${params.push(studentId)}`);
      return (await rows(`SELECT * FROM scx_integrity_views WHERE ${parts.join(' AND ')} ORDER BY at DESC, id DESC LIMIT $${params.length + 1}`, [...params, lim(limit, 200)])).map(toView);
    },
  };
};
