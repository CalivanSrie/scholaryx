'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const blankAnswers = (form) => Object.fromEntries(((form && form.questions) || []).filter((q) => q.kind === 'scale').map((q) => [q.key, [0, 0, 0, 0, 0]]));

module.exports = function evaluationPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toForm = (r) => r && {
    key: r.key, name: r.name || { en: '', th: '' }, questions: r.questions || [], active: r.active !== false, version: Number(r.version) || 0, updatedAt: iso(r.updated_at), updatedBy: r.updated_by || '',
  };
  const toRound = (r) => r && {
    id: r.id, termId: r.term_id, unitId: r.unit_id, unitIds: r.unit_ids || [], form: r.form || null, opensOn: r.opens_on, closesOn: r.closes_on, opensAt: iso(r.opens_at), closesAt: iso(r.closes_at),
    minResponses: Number(r.min_responses) || 0, exemptSectionIds: r.exempt_section_ids || [], sectionIds: r.section_ids || [], sectionCount: Number(r.section_count) || 0, status: r.status,
    caseId: r.case_id || null, digest: r.digest || '', note: r.note || '', editors: r.editors || [], createdBy: r.created_by, version: Number(r.version) || 0, createdAt: iso(r.created_at),
    approvedAt: iso(r.approved_at), closedAt: iso(r.closed_at),
  };
  const toTally = (r) => r && {
    roundId: r.round_id, sectionId: r.section_id, termId: r.term_id, unitId: r.unit_id || null, courseCode: r.course_code, section: r.section_no || '', n: Number(r.n) || 0, answers: r.answers || {},
    comments: r.comments || [], teacherIds: r.teacher_ids || [], enrolled: Number(r.enrolled) || 0, closed: Boolean(r.closed),
  };
  const SECTION_NO = '(SELECT s.section FROM scx_sections s WHERE s.id = t.section_id) AS section_no';

  function roundWhere({ termId, status, unitIds, createdBy } = {}, params) {
    const out = [];
    if (termId) out.push(`term_id = $${params.push(String(termId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (createdBy) out.push(`created_by = $${params.push(String(createdBy))}`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function tallyWhere({ roundId, roundIds, sectionIds, unitIds, termId, courseCode, teacherId, minN, closed, released, sheets } = {}, params) {
    const out = [];
    if (roundId) out.push(`t.round_id = $${params.push(String(roundId))}`);
    if (Array.isArray(roundIds)) out.push(`t.round_id = ANY($${params.push(roundIds.map(String))}::text[])`);
    if (Array.isArray(sectionIds)) out.push(`t.section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
    if (Array.isArray(unitIds)) out.push(`t.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (termId) out.push(`t.term_id = $${params.push(String(termId))}`);
    if (courseCode) out.push(`t.course_code = $${params.push(String(courseCode))}`);
    if (teacherId) out.push(`t.teacher_ids @> $${params.push(JSON.stringify([String(teacherId)]))}::jsonb`);
    if (minN !== undefined && minN !== null) out.push(`t.n >= $${params.push(Number(minN))}::int`);
    if (closed !== undefined && closed !== null) out.push(`t.closed = $${params.push(Boolean(closed))}`);
    if (released) {
      out.push('EXISTS (SELECT 1 FROM scx_evaluation_rounds r WHERE r.id = t.round_id AND r.status = \'closed\' AND t.closed AND t.n >= r.min_responses)');
      if (sheets) out.push('EXISTS (SELECT 1 FROM scx_grade_sheets g WHERE g.section_id = t.section_id AND g.status = \'published\')');
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  return {
    async getEvaluationForm(key) {
      return toForm(await one('SELECT * FROM scx_evaluation_forms WHERE key = $1', [String(key)]));
    },

    async listEvaluationForms() {
      return (await rows('SELECT * FROM scx_evaluation_forms ORDER BY key')).map(toForm);
    },

    async saveEvaluationForm(f, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [String(f.key), JSON.stringify({ en: String((f.name && f.name.en) || ''), th: String((f.name && f.name.th) || '') }), JSON.stringify(f.questions || []), f.active !== false, String(f.updatedBy || '')];
      if (expected === 0) {
        const r = await one(`INSERT INTO scx_evaluation_forms (key, name, questions, active, version, updated_at, updated_by) VALUES ($1, $2::jsonb, $3::jsonb, $4, 1, now(), $5)
          ON CONFLICT (key) DO NOTHING RETURNING *`, vals);
        if (!r) throw new ConflictError('version');
        return toForm(r);
      }
      const r = await one(`UPDATE scx_evaluation_forms SET name = $2::jsonb, questions = $3::jsonb, active = $4, updated_by = $5, updated_at = now(), version = version + 1
        WHERE key = $1 AND version = $6 RETURNING *`, [...vals, expected]);
      if (!r) throw new ConflictError('version');
      return toForm(r);
    },

    async getEvaluationRound(id) {
      return toRound(await one('SELECT * FROM scx_evaluation_rounds WHERE id = $1', [String(id)]));
    },

    async listEvaluationRounds({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = roundWhere(filter, params);
      return (await rows(`SELECT * FROM scx_evaluation_rounds ${w} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRound);
    },

    async countEvaluationRounds(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_evaluation_rounds ${roundWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveEvaluationRound(r, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [r.id || `evr_${crypto.randomUUID()}`, r.termId, r.unitId, JSON.stringify(r.unitIds || []), JSON.stringify(r.form || {}), r.opensOn, r.closesOn, r.opensAt, r.closesAt,
        Number(r.minResponses) || 0, JSON.stringify(r.exemptSectionIds || []), JSON.stringify(r.sectionIds || []), Number(r.sectionCount) || 0, r.status, r.caseId || null, r.digest || '', r.note || '',
        JSON.stringify(r.editors || []), r.createdBy, r.approvedAt || null, r.closedAt || null];
      if (expected === 0) {
        const made = await one(`INSERT INTO scx_evaluation_rounds (id, term_id, unit_id, unit_ids, form, opens_on, closes_on, opens_at, closes_at, min_responses, exempt_section_ids, section_ids, section_count,
          status, case_id, digest, note, editors, created_by, approved_at, closed_at, version, created_at)
          VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8::timestamptz, $9::timestamptz, $10, $11::jsonb, $12::jsonb, $13, $14, $15, $16, $17, $18::jsonb, $19, $20::timestamptz, $21::timestamptz, 1,
          coalesce($22::timestamptz, now())) ON CONFLICT (id) DO NOTHING RETURNING *`, [...vals, r.createdAt || null]);
        if (!made) throw new ConflictError('version');
        return toRound(made);
      }
      const saved = await one(`UPDATE scx_evaluation_rounds SET term_id = $2, unit_id = $3, unit_ids = $4::jsonb, form = $5::jsonb, opens_on = $6, closes_on = $7, opens_at = $8::timestamptz,
        closes_at = $9::timestamptz, min_responses = $10, exempt_section_ids = $11::jsonb, section_ids = $12::jsonb, section_count = $13, status = $14, case_id = $15, digest = $16, note = $17,
        editors = $18::jsonb, created_by = $19, approved_at = $20::timestamptz, closed_at = $21::timestamptz, version = version + 1 WHERE id = $1 AND version = $22 RETURNING *`, [...vals, expected]);
      if (!saved) throw new ConflictError('version');
      return toRound(saved);
    },

    async publishEvaluationRound({ roundId, expectedVersion, unitIds, sectionIds, at }) {
      let out = null;
      await inTransaction(async (q) => {
        const r = (await q('SELECT * FROM scx_evaluation_rounds WHERE id = $1 FOR UPDATE', [String(roundId)]))[0];
        if (!r || Number(r.version) !== Number(expectedVersion) || r.status !== 'pending') throw new ConflictError('version');
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`scx_evaluation_term:${r.term_id}`]);
        const ids = (sectionIds || []).map(String);
        const taken = await q(`SELECT 1 AS x FROM scx_evaluation_tallies t JOIN scx_evaluation_rounds o ON o.id = t.round_id
          WHERE t.section_id = ANY($1::text[]) AND t.round_id <> $2 AND o.term_id = $3 AND o.status IN ('pending', 'published', 'closed') LIMIT 1`, [ids, r.id, r.term_id]);
        if (taken.length) throw new ConflictError('round_overlap');
        await q('DELETE FROM scx_evaluation_tallies WHERE round_id = $1', [r.id]);
        const made = await q(`INSERT INTO scx_evaluation_tallies (round_id, section_id, term_id, unit_id, course_code, n, answers, comments, teacher_ids, enrolled, closed)
          SELECT $1, s.id, s.term_id, s.unit_id, s.course_code, 0, $3::jsonb, '[]'::jsonb, '[]'::jsonb, 0, FALSE FROM scx_sections s WHERE s.id = ANY($2::text[]) RETURNING section_id`,
        [r.id, ids, JSON.stringify(blankAnswers(r.form))]);
        out = toRound((await q(`UPDATE scx_evaluation_rounds SET status = 'published', unit_ids = $2::jsonb, section_count = $3, approved_at = coalesce($4::timestamptz, now()), version = version + 1
          WHERE id = $1 RETURNING *`, [r.id, JSON.stringify(unitIds || []), made.length, at || null]))[0]);
      });
      return out;
    },

    async cancelEvaluationRound({ roundId, expectedVersion, at }) {
      let out = null;
      await inTransaction(async (q) => {
        const r = (await q('SELECT id, version FROM scx_evaluation_rounds WHERE id = $1 FOR UPDATE', [String(roundId)]))[0];
        if (!r || Number(r.version) !== Number(expectedVersion)) throw new ConflictError('version');
        if ((await q('SELECT 1 AS x FROM scx_evaluation_done WHERE round_id = $1 LIMIT 1', [r.id])).length) throw new ConflictError('already_open');
        await q('DELETE FROM scx_evaluation_tallies WHERE round_id = $1', [r.id]);
        out = toRound((await q(`UPDATE scx_evaluation_rounds SET status = 'cancelled', closed_at = coalesce($2::timestamptz, now()), version = version + 1 WHERE id = $1 RETURNING *`, [r.id, at || null]))[0]);
      });
      return out;
    },

    async closeEvaluationRound({ roundId, at }) {
      let out = null;
      await inTransaction(async (q) => {
        const r = (await q('SELECT id, status FROM scx_evaluation_rounds WHERE id = $1 FOR UPDATE', [String(roundId)]))[0];
        if (!r || r.status !== 'published') return;
        await q(`UPDATE scx_evaluation_tallies t SET teacher_ids = coalesce((SELECT s.teacher_ids FROM scx_sections s WHERE s.id = t.section_id), '[]'::jsonb), closed = TRUE,
          enrolled = (SELECT count(*)::int FROM scx_enrollments e WHERE e.section_id = t.section_id AND e.status = 'enrolled') WHERE t.round_id = $1`, [r.id]);
        out = toRound((await q(`UPDATE scx_evaluation_rounds SET status = 'closed', closed_at = coalesce($2::timestamptz, now()), version = version + 1 WHERE id = $1 RETURNING *`, [r.id, at || null]))[0]);
      });
      return out;
    },

    async evaluationTargets({ userId, termId } = {}) {
      const params = [String(userId)];
      const term = termId ? `AND e.term_id = $${params.push(String(termId))}` : '';
      return (await rows(`SELECT t.round_id, t.section_id, t.term_id, r.opens_at, r.closes_at, r.status, (d.user_id IS NOT NULL) AS done
        FROM scx_enrollments e JOIN scx_evaluation_tallies t ON t.section_id = e.section_id JOIN scx_evaluation_rounds r ON r.id = t.round_id
        LEFT JOIN scx_evaluation_done d ON d.round_id = t.round_id AND d.section_id = t.section_id AND d.user_id = e.user_id
        WHERE e.user_id = $1 AND e.status = 'enrolled' AND r.status IN ('published', 'closed') ${term} ORDER BY r.closes_at, t.section_id`, params))
        .map((r) => ({ roundId: r.round_id, sectionId: r.section_id, termId: r.term_id, opensAt: iso(r.opens_at), closesAt: iso(r.closes_at), status: r.status, done: Boolean(r.done) }));
    },

    async evaluationPending({ userId, sectionIds, now } = {}) {
      const ids = [...new Set((sectionIds || []).map(String))];
      if (!ids.length) return [];
      return (await rows(`SELECT DISTINCT t.section_id FROM scx_evaluation_tallies t JOIN scx_evaluation_rounds r ON r.id = t.round_id
        JOIN scx_enrollments e ON e.section_id = t.section_id AND e.user_id = $1 AND e.status = 'enrolled'
        WHERE t.section_id = ANY($2::text[]) AND r.status IN ('published', 'closed') AND r.opens_at <= $3::timestamptz
          AND NOT EXISTS (SELECT 1 FROM scx_evaluation_done d WHERE d.round_id = t.round_id AND d.section_id = t.section_id AND d.user_id = $1)`,
      [String(userId), ids, now || new Date().toISOString()])).map((r) => r.section_id);
    },

    async recordEvaluation({ roundId, sectionId, userId, counted, answers, comment }) {
      let counts = false;
      await inTransaction(async (q) => {
        const t = (await q('SELECT answers, comments, closed FROM scx_evaluation_tallies WHERE round_id = $1 AND section_id = $2 FOR UPDATE', [String(roundId), String(sectionId)]))[0];
        if (!t) throw new ConflictError('tally');
        counts = Boolean(counted) && !t.closed;
        const made = await q(`INSERT INTO scx_evaluation_done (round_id, section_id, user_id, counted) VALUES ($1, $2, $3, $4)
          ON CONFLICT DO NOTHING RETURNING round_id`, [String(roundId), String(sectionId), String(userId), counts]);
        if (!made.length) throw new ConflictError('done');
        if (!counts) return;
        const next = t.answers || {};
        for (const [key, value] of Object.entries(answers || {})) {
          if (!Array.isArray(next[key]) || !Number.isInteger(value) || value < 1 || value > 5) continue;
          next[key][value - 1] = (Number(next[key][value - 1]) || 0) + 1;
        }
        const comments = Array.isArray(t.comments) ? t.comments : [];
        if (typeof comment === 'string' && comment) comments.splice(crypto.randomInt(0, comments.length + 1), 0, comment);
        await q('UPDATE scx_evaluation_tallies SET n = n + 1, answers = $3::jsonb, comments = $4::jsonb WHERE round_id = $1 AND section_id = $2',
          [String(roundId), String(sectionId), JSON.stringify(next), JSON.stringify(comments)]);
      });
      return { done: true, counted: counts };
    },

    async listEvaluationTallies({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = tallyWhere(filter, params);
      return (await rows(`SELECT t.*, ${SECTION_NO} FROM scx_evaluation_tallies t ${w} ORDER BY t.term_id, t.course_code, t.section_id, t.round_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params))
        .map(toTally);
    },

    async evaluationTotals(filter = {}) {
      const params = [];
      const w = tallyWhere(filter, params);
      const head = await one(`SELECT count(*)::int AS sections, coalesce(sum(t.n), 0)::int AS n, coalesce(array_agg(DISTINCT t.round_id), '{}') AS round_ids
        FROM scx_evaluation_tallies t ${w}`, params);
      const sums = await rows(`SELECT a.key, coalesce(sum((a.value->>0)::int), 0)::int AS c1, coalesce(sum((a.value->>1)::int), 0)::int AS c2, coalesce(sum((a.value->>2)::int), 0)::int AS c3,
          coalesce(sum((a.value->>3)::int), 0)::int AS c4, coalesce(sum((a.value->>4)::int), 0)::int AS c5
        FROM scx_evaluation_tallies t CROSS JOIN LATERAL jsonb_each(t.answers) a ${w} ${w ? 'AND' : 'WHERE'} jsonb_typeof(a.value) = 'array' GROUP BY a.key`, params);
      return {
        sections: head ? Number(head.sections) || 0 : 0, n: head ? Number(head.n) || 0 : 0, roundIds: head && Array.isArray(head.round_ids) ? [...head.round_ids].sort() : [],
        answers: Object.fromEntries(sums.map((r) => [r.key, [r.c1, r.c2, r.c3, r.c4, r.c5].map((c) => Number(c) || 0)])),
      };
    },

    async countEvaluationTallies(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_evaluation_tallies t ${tallyWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async getEvaluationTally(roundId, sectionId) {
      return toTally(await one(`SELECT t.*, ${SECTION_NO} FROM scx_evaluation_tallies t WHERE t.round_id = $1 AND t.section_id = $2`, [String(roundId), String(sectionId)]));
    },

    async evaluationProgress({ roundId, by = 'unit', unitIds, limit, offset = 0 } = {}) {
      const params = [String(roundId)];
      const units = Array.isArray(unitIds) ? `AND t.unit_id = ANY($${params.push(unitIds.map(String))}::text[])` : '';
      const paged = limit === undefined || limit === null ? '' : `LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`;
      const eligible = '(SELECT count(*) FROM scx_enrollments e WHERE e.section_id = t.section_id AND e.status = \'enrolled\')';
      const done = '(SELECT count(*) FROM scx_evaluation_done d WHERE d.round_id = t.round_id AND d.section_id = t.section_id)';
      if (by === 'section') {
        const list = await rows(`SELECT t.section_id AS k, t.course_code, ${SECTION_NO}, ${eligible}::int AS eligible, ${done}::int AS done
          FROM scx_evaluation_tallies t WHERE t.round_id = $1 ${units} ORDER BY t.section_id ${paged}`, params);
        return list.map((r) => ({ sectionId: r.k, courseCode: r.course_code || '', section: r.section_no || '', done: Number(r.done) || 0, eligible: Number(r.eligible) || 0 }));
      }
      const list = await rows(`SELECT coalesce(t.unit_id, '') AS k, sum(${eligible})::int AS eligible, sum(${done})::int AS done
        FROM scx_evaluation_tallies t WHERE t.round_id = $1 ${units} GROUP BY coalesce(t.unit_id, '') ORDER BY coalesce(t.unit_id, '') ${paged}`, params);
      return list.map((r) => ({ unitId: r.k, done: Number(r.done) || 0, eligible: Number(r.eligible) || 0 }));
    },
  };
};
