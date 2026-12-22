'use strict';

const LIMIT = 5000;
const lim = (n, d) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const without = (obj, keys) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));
const THESIS_COLS = ['id', 'userId', 'unitId', 'status', 'version', 'createdAt', 'updatedAt'];
const EVENT_COLS = ['id', 'thesisId', 'date', 'status', 'caseId', 'version', 'createdAt', 'updatedAt'];
const SUB_COLS = ['id', 'thesisId', 'status', 'caseId', 'round', 'createdAt'];
const peopleOf = (t) => [...new Set([...(t.advisors || []).map((a) => a.userId), ...(t.committee || []).map((m) => m.userId)].filter((x) => typeof x === 'string'))];

module.exports = function thesisPostgres({ rows, one, ConflictError }) {
  const toThesis = (r) => r && { ...(r.data || {}), id: r.id, userId: r.user_id, unitId: r.unit_id || null, status: r.status, version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
  const toEvent = (r) => r && { ...(r.data || {}), id: r.id, thesisId: r.thesis_id, date: r.date, status: r.status, caseId: r.case_id || null, version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) };
  const toSub = (r) => r && { ...(r.data || {}), id: r.id, thesisId: r.thesis_id, status: r.status, caseId: r.case_id || null, round: Number(r.round) || 0, createdAt: iso(r.created_at) };

  async function save(insertSql, updateSql, values, createdAt, expectedVersion) {
    if (!(Number(expectedVersion) || 0)) {
      const made = await one(insertSql, [...values, createdAt || null]);
      if (!made) throw new ConflictError('version');
      return made;
    }
    const saved = await one(updateSql, [...values, Number(expectedVersion)]);
    if (!saved) throw new ConflictError('version');
    return saved;
  }

  function thesisWhere({ userId, unitIds, status, personId, caseId } = {}) {
    const params = [];
    const parts = ['true'];
    if (userId) parts.push(`user_id = $${params.push(userId)}`);
    if (Array.isArray(unitIds)) parts.push(`unit_id = ANY($${params.push(unitIds)}::text[])`);
    const statuses = asList(status);
    if (statuses) parts.push(`status = ANY($${params.push(statuses)}::text[])`);
    if (personId) parts.push(`$${params.push(personId)} = ANY(people)`);
    if (caseId) parts.push(`$${params.push(caseId)} = ANY(case_ids)`);
    return { sql: parts.join(' AND '), params };
  }

  return {
    async getThesis(id) {
      return toThesis(await one('SELECT * FROM scx_theses WHERE id = $1', [id]));
    },

    async listTheses(filter = {}) {
      const { sql, params } = thesisWhere(filter);
      return (await rows(`SELECT * FROM scx_theses WHERE ${sql} ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, lim(filter.limit, 50), off(filter.offset)])).map(toThesis);
    },

    async countTheses(filter = {}) {
      const { sql, params } = thesisWhere(filter);
      return (await one(`SELECT count(*)::int AS n FROM scx_theses WHERE ${sql}`, params)).n;
    },

    async saveThesis(t, { expectedVersion = 0 } = {}) {
      const values = [t.id, t.userId, t.unitId || null, t.status, peopleOf(t), (t.caseIds || []).filter((x) => typeof x === 'string'), JSON.stringify(without(t, THESIS_COLS))];
      return toThesis(await save(
        `INSERT INTO scx_theses (id, user_id, unit_id, status, people, case_ids, data, version, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, coalesce($8::timestamptz, now()), now()) ON CONFLICT (id) DO NOTHING RETURNING *`,
        'UPDATE scx_theses SET user_id = $2, unit_id = $3, status = $4, people = $5, case_ids = $6, data = $7, version = version + 1, updated_at = now() WHERE id = $1 AND version = $8 RETURNING *',
        values, t.createdAt, expectedVersion));
    },

    async getThesisEvent(id) {
      return toEvent(await one('SELECT * FROM scx_thesis_events WHERE id = $1', [id]));
    },

    async listThesisEvents({ thesisId, thesisIds, status, caseId, limit = 200, offset = 0 } = {}) {
      const params = [];
      const parts = ['true'];
      if (thesisId) parts.push(`thesis_id = $${params.push(thesisId)}`);
      if (Array.isArray(thesisIds)) parts.push(`thesis_id = ANY($${params.push(thesisIds)}::text[])`);
      const statuses = asList(status);
      if (statuses) parts.push(`status = ANY($${params.push(statuses)}::text[])`);
      if (caseId) parts.push(`case_id = $${params.push(caseId)}`);
      return (await rows(`SELECT * FROM scx_thesis_events WHERE ${parts.join(' AND ')} ORDER BY date, data->>'start', id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, lim(limit, 200), off(offset)])).map(toEvent);
    },

    async saveThesisEvent(e, { expectedVersion = 0 } = {}) {
      const values = [e.id, e.thesisId, e.date, e.status, e.caseId || null, JSON.stringify(without(e, EVENT_COLS))];
      return toEvent(await save(
        'INSERT INTO scx_thesis_events (id, thesis_id, date, status, case_id, data, version, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 1, coalesce($7::timestamptz, now()), now()) ON CONFLICT (id) DO NOTHING RETURNING *',
        'UPDATE scx_thesis_events SET thesis_id = $2, date = $3, status = $4, case_id = $5, data = $6, version = version + 1, updated_at = now() WHERE id = $1 AND version = $7 RETURNING *',
        values, e.createdAt, expectedVersion));
    },

    async createThesisSubmission(s) {
      try {
        const made = await one(`INSERT INTO scx_thesis_submissions (id, thesis_id, status, case_id, round, data, created_at) VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()))
          ON CONFLICT (id) DO NOTHING RETURNING *`, [s.id, s.thesisId, s.status || 'pending', s.caseId || null, Number(s.round) || 1, JSON.stringify(without(s, SUB_COLS)), s.createdAt || null]);
        if (!made) throw new ConflictError('id');
        return toSub(made);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('pending');
        throw err;
      }
    },

    async getThesisSubmission(id) {
      return toSub(await one('SELECT * FROM scx_thesis_submissions WHERE id = $1', [id]));
    },

    async listThesisSubmissions({ thesisId, caseId, status } = {}) {
      const params = [];
      const parts = ['true'];
      if (thesisId) parts.push(`thesis_id = $${params.push(thesisId)}`);
      if (caseId) parts.push(`case_id = $${params.push(caseId)}`);
      const statuses = asList(status);
      if (statuses) parts.push(`status = ANY($${params.push(statuses)}::text[])`);
      return (await rows(`SELECT * FROM scx_thesis_submissions WHERE ${parts.join(' AND ')} ORDER BY round, id LIMIT 500`, params)).map(toSub);
    },

    async updateThesisSubmission(id, patch, { from } = {}) {
      const r = await one(`UPDATE scx_thesis_submissions SET status = coalesce($2, status), data = data || $3::jsonb WHERE id = $1 AND ($4::text IS NULL OR status = $4) RETURNING *`,
        [id, patch.status || null, JSON.stringify(patch.decidedAt !== undefined ? { decidedAt: patch.decidedAt } : {}), from || null]);
      return toSub(r);
    },
  };
};
