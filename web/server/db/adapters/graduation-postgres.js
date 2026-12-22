'use strict';

const LIMIT = 5000;
const RULE_DATA = ['categories', 'minGpax', 'normalYears', 'maxYears', 'tests', 'activityHours', 'equivalents', 'outsideMajor'];
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k] === undefined ? null : obj[k]]));

module.exports = function graduationPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const unique = (err) => err && err.code === '23505';
  const toRules = (r) => r && { curriculumId: r.curriculum_id, ...pick(r.data || {}, RULE_DATA), version: Number(r.version) || 0, updatedAt: iso(r.updated_at), updatedBy: r.updated_by || '' };
  const toApp = (r) => r && {
    id: r.id, userId: r.user_id, curriculumId: r.curriculum_id, termId: r.term_id, unitId: r.unit_id || null, digest: r.digest, honours: r.honours || null, status: r.status,
    caseId: r.case_id || null, version: Number(r.version) || 0, createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
  };

  function appWhere({ userId, status, termId, unitIds, caseId, curriculumId } = {}, params) {
    const where = [];
    const statuses = asList(status);
    if (userId) where.push(`user_id = $${params.push(userId)}`);
    if (termId) where.push(`term_id = $${params.push(termId)}`);
    if (caseId) where.push(`case_id = $${params.push(caseId)}`);
    if (curriculumId) where.push(`curriculum_id = $${params.push(curriculumId)}`);
    if (statuses) where.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  return {
    async getCurriculumRules(curriculumId) {
      return toRules(await one('SELECT * FROM scx_curriculum_rules WHERE curriculum_id = $1', [curriculumId]));
    },

    async saveCurriculumRules(rules, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const args = [rules.curriculumId, JSON.stringify(pick(rules, RULE_DATA)), rules.updatedBy || ''];
      let saved;
      try {
        saved = expected === 0
          ? await one(`INSERT INTO scx_curriculum_rules (curriculum_id, data, updated_by, version, updated_at) VALUES ($1, $2::jsonb, $3, 1, clock_timestamp())
                       ON CONFLICT (curriculum_id) DO NOTHING RETURNING *`, args)
          : await one(`UPDATE scx_curriculum_rules SET data = $2::jsonb, updated_by = $3, version = version + 1, updated_at = clock_timestamp()
                       WHERE curriculum_id = $1 AND version = $4 RETURNING *`, [...args, expected]);
      } catch (err) {
        if (unique(err)) throw new ConflictError('version');
        throw err;
      }
      if (!saved) throw new ConflictError('version');
      return toRules(saved);
    },

    async getGraduationApplication(id) {
      return toApp(await one('SELECT * FROM scx_graduation_applications WHERE id = $1', [id]));
    },

    async listGraduationApplications({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const where = appWhere(filter, params);
      return (await rows(`SELECT * FROM scx_graduation_applications ${where} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toApp);
    },

    async countGraduationApplications(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_graduation_applications ${appWhere(filter, params)}`, params);
      return r ? r.n : 0;
    },

    async saveGraduationApplication(app, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const args = [app.id, app.userId, app.curriculumId, app.termId, app.unitId || null, app.digest || '', app.honours || null, app.status, app.caseId || null, app.createdAt || null, app.decidedAt || null];
      let saved;
      try {
        saved = expected === 0
          ? await one(`INSERT INTO scx_graduation_applications (id, user_id, curriculum_id, term_id, unit_id, digest, honours, status, case_id, created_at, decided_at, version)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()), $11::timestamptz, 1) RETURNING *`, args)
          : await one(`UPDATE scx_graduation_applications SET user_id = $2, curriculum_id = $3, term_id = $4, unit_id = $5, digest = $6, honours = $7, status = $8, case_id = $9,
                       decided_at = $10::timestamptz, version = version + 1 WHERE id = $1 AND version = $11 RETURNING *`, [...args.slice(0, 9), args[10], expected]);
      } catch (err) {
        if (unique(err)) throw new ConflictError(String(err.constraint || '').includes('open') ? 'open' : 'version');
        throw err;
      }
      if (!saved) throw new ConflictError('version');
      return toApp(saved);
    },
  };
};
