'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const num = (v) => (v === null || v === undefined ? null : Number(v));

module.exports = function assignmentsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toAssignment = (r) => r && {
    id: r.id, sectionId: r.section_id, termId: r.term_id, unitId: r.unit_id || null, title: r.title, instructions: r.instructions || '', attachmentIds: r.attachment_ids || [],
    opensAt: iso(r.opens_at), dueAt: iso(r.due_at), lateUntil: iso(r.late_until), latePenaltyPercent: Number(r.late_penalty_percent) || 0, maxScore: num(r.max_score),
    maxFiles: Number(r.max_files) || 0, allowText: r.allow_text === true, gradeComponentId: r.grade_component_id || null, scoresReleased: r.scores_released === true,
    releasedAt: iso(r.released_at), status: r.status, editors: r.editors || [], createdBy: r.created_by || null, publishedAt: iso(r.published_at),
    version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toSubmission = (r) => r && {
    assignmentId: r.assignment_id, userId: r.user_id, sectionId: r.section_id, attempt: Number(r.attempt) || 0, fileIds: r.file_ids || [], text: r.body || '',
    submittedAt: iso(r.submitted_at), late: r.late === true, status: r.status, resubmitUntil: iso(r.resubmit_until), score: num(r.score), feedback: r.feedback || '', note: r.note || '',
    scoredBy: r.scored_by || null, scoredAt: iso(r.scored_at), version: Number(r.version) || 0,
  };
  const toEvent = (r) => r && {
    id: r.id, assignmentId: r.assignment_id, userId: r.user_id || '', what: r.what, late: r.late === true, from: r.from_value === null ? null : r.from_value,
    to: r.to_value === null ? null : r.to_value, by: r.by_id || '', at: iso(r.at),
  };

  function assignmentWhere({ sectionId, sectionIds, termId, status, publishedSince, dueFrom, dueTo } = {}, params) {
    const out = [];
    if (sectionId) out.push(`section_id = $${params.push(String(sectionId))}`);
    if (Array.isArray(sectionIds)) out.push(`section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
    if (termId) out.push(`term_id = $${params.push(String(termId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (publishedSince) out.push(`published_at >= $${params.push(publishedSince)}::timestamptz`);
    if (dueFrom) out.push(`due_at >= $${params.push(dueFrom)}::timestamptz`);
    if (dueTo) out.push(`due_at <= $${params.push(dueTo)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function submissionWhere({ assignmentId, assignmentIds, userId, status } = {}, params) {
    const out = [];
    if (assignmentId) out.push(`assignment_id = $${params.push(String(assignmentId))}`);
    if (Array.isArray(assignmentIds)) out.push(`assignment_id = ANY($${params.push(assignmentIds.map(String))}::text[])`);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function eventWhere({ assignmentId, userId, what, since } = {}, params) {
    const out = [];
    if (assignmentId) out.push(`assignment_id = $${params.push(String(assignmentId))}`);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    const whats = asList(what);
    if (whats) out.push(`what = ANY($${params.push(whats.map(String))}::text[])`);
    if (since) out.push(`at >= $${params.push(since)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const SUBMISSION_COLS = 'assignment_id, user_id, section_id, attempt, file_ids, body, submitted_at, late, status, resubmit_until, score, feedback, note, scored_by, scored_at, version';
  const submissionVals = (s) => [String(s.assignmentId), String(s.userId), s.sectionId || null, Number(s.attempt) || 0, JSON.stringify(Array.isArray(s.fileIds) ? s.fileIds : []), s.text || '',
    s.submittedAt || null, s.late === true, s.status || 'none', s.resubmitUntil || null, s.score === null || s.score === undefined ? null : Number(s.score), s.feedback || '', s.note || '',
    s.scoredBy || null, s.scoredAt || null];
  async function writeSubmission(q, s, expected) {
    const vals = submissionVals(s);
    if (expected === 0) {
      return (await q(`INSERT INTO scx_submissions (${SUBMISSION_COLS})
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz, $8, $9, $10::timestamptz, $11, $12, $13, $14, $15::timestamptz, 1) ON CONFLICT DO NOTHING RETURNING *`, vals))[0] || null;
    }
    return (await q(`UPDATE scx_submissions SET section_id = $3, attempt = $4, file_ids = $5::jsonb, body = $6, submitted_at = $7::timestamptz, late = $8, status = $9,
      resubmit_until = $10::timestamptz, score = $11, feedback = $12, note = $13, scored_by = $14, scored_at = $15::timestamptz, version = version + 1
      WHERE assignment_id = $1 AND user_id = $2 AND version = $16 RETURNING *`, [...vals, expected]))[0] || null;
  }
  async function insertEvents(q, list) {
    if (!list.length) return [];
    return q(`INSERT INTO scx_submission_events (id, assignment_id, user_id, what, late, from_value, to_value, by_id, at)
      SELECT x.id, x.assignment_id, x.user_id, x.what, x.late, x.from_value, x.to_value, x.by_id, x.at
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::text[], $7::text[], $8::text[], $9::timestamptz[]) WITH ORDINALITY
      AS x (id, assignment_id, user_id, what, late, from_value, to_value, by_id, at, n) ORDER BY x.n RETURNING *`, [
      list.map(() => `ase_${crypto.randomUUID()}`), list.map((e) => String(e.assignmentId)), list.map((e) => String(e.userId || '')), list.map((e) => String(e.what)),
      list.map((e) => e.late === true), list.map((e) => (e.from === undefined || e.from === null ? null : String(e.from))), list.map((e) => (e.to === undefined || e.to === null ? null : String(e.to))),
      list.map((e) => String(e.by || '')), list.map((e) => e.at || new Date().toISOString())]);
  }

  return {
    async getAssignment(id) {
      return toAssignment(await one('SELECT * FROM scx_assignments WHERE id = $1', [String(id)]));
    },

    async listAssignments({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = assignmentWhere(filter, params);
      return (await rows(`SELECT * FROM scx_assignments ${w} ORDER BY due_at, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toAssignment);
    },

    async countAssignments(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_assignments ${assignmentWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveAssignment(a, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [a.id || `asg_${crypto.randomUUID()}`, a.sectionId, a.termId, a.unitId || null, a.title, a.instructions || '', JSON.stringify(Array.isArray(a.attachmentIds) ? a.attachmentIds : []),
        a.opensAt || null, a.dueAt, a.lateUntil || null, Number(a.latePenaltyPercent) || 0, a.maxScore === null || a.maxScore === undefined ? 0 : Number(a.maxScore), Number(a.maxFiles) || 0,
        a.allowText === true, a.gradeComponentId || null, a.scoresReleased === true, a.releasedAt || null, a.status, JSON.stringify(Array.isArray(a.editors) ? a.editors : []), a.createdBy || null,
        a.publishedAt || null];
      if (expected === 0) {
        try {
          return toAssignment(await one(`INSERT INTO scx_assignments (id, section_id, term_id, unit_id, title, instructions, attachment_ids, opens_at, due_at, late_until, late_penalty_percent,
            max_score, max_files, allow_text, grade_component_id, scores_released, released_at, status, editors, created_by, published_at, version, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, $9::timestamptz, $10::timestamptz, $11, $12, $13, $14, $15, $16, $17::timestamptz, $18, $19::jsonb, $20, $21::timestamptz,
            1, coalesce($22::timestamptz, now()), now()) RETURNING *`, [...vals, a.createdAt || null]));
        } catch (err) {
          if (err.code === '23505') throw new ConflictError('version');
          throw err;
        }
      }
      const r = await one(`UPDATE scx_assignments SET section_id = $2, term_id = $3, unit_id = $4, title = $5, instructions = $6, attachment_ids = $7::jsonb, opens_at = $8::timestamptz,
        due_at = $9::timestamptz, late_until = $10::timestamptz, late_penalty_percent = $11, max_score = $12, max_files = $13, allow_text = $14, grade_component_id = $15, scores_released = $16,
        released_at = $17::timestamptz, status = $18, editors = $19::jsonb, created_by = $20, published_at = $21::timestamptz, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $22 RETURNING *`, [...vals, expected]);
      if (!r) throw new ConflictError('version');
      return toAssignment(r);
    },

    async deleteAssignment(id, { expectedVersion = 0 } = {}) {
      await inTransaction(async (q) => {
        const cur = (await q('SELECT status, version FROM scx_assignments WHERE id = $1 FOR UPDATE', [String(id)]))[0];
        if (!cur || Number(cur.version) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
        if (cur.status !== 'draft') throw new ConflictError('not_draft');
        await q('DELETE FROM scx_submissions WHERE assignment_id = $1', [String(id)]);
        await q('DELETE FROM scx_assignments WHERE id = $1', [String(id)]);
      });
      return true;
    },

    async getSubmission(assignmentId, userId) {
      return toSubmission(await one('SELECT * FROM scx_submissions WHERE assignment_id = $1 AND user_id = $2', [String(assignmentId), String(userId)]));
    },

    async listSubmissions({ limit = 5000, offset = 0, ...filter } = {}) {
      const params = [];
      const w = submissionWhere(filter, params);
      return (await rows(`SELECT * FROM scx_submissions ${w} ORDER BY assignment_id, user_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toSubmission);
    },

    async countSubmissions(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_submissions ${submissionWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveSubmission(s, { expectedVersion = 0, event = null } = {}) {
      let saved = null;
      await inTransaction(async (q) => {
        saved = await writeSubmission(q, s, Number(expectedVersion) || 0);
        if (!saved) throw new ConflictError('version');
        if (event) await insertEvents(q, [{ assignmentId: s.assignmentId, userId: s.userId, ...event }]);
      });
      return toSubmission(saved);
    },

    async saveScores(assignmentId, { items = [], events = [] } = {}) {
      const results = [];
      await inTransaction(async (q) => {
        const written = new Set();
        for (const { submission, expectedVersion = 0 } of items) {
          const r = await writeSubmission(q, { ...submission, assignmentId }, Number(expectedVersion) || 0);
          if (!r) {
            results.push({ userId: submission.userId, ok: false, error: 'submission_changed' });
            continue;
          }
          written.add(String(submission.userId));
          results.push({ userId: submission.userId, ok: true, version: Number(r.version) });
        }
        await insertEvents(q, events.filter((e) => written.has(String(e.userId))).map((e) => ({ ...e, assignmentId })));
      });
      return results;
    },

    async submissionCounts(assignmentIds, { userIds = null } = {}) {
      const ids = [...new Set((Array.isArray(assignmentIds) ? assignmentIds : []).map(String))];
      if (!ids.length) return [];
      const only = Array.isArray(userIds) ? userIds.map(String) : null;
      const list = await rows(`SELECT x.id, count(s.user_id) FILTER (WHERE s.submitted_at IS NOT NULL)::int AS submitted,
        count(s.user_id) FILTER (WHERE s.submitted_at IS NOT NULL AND s.late)::int AS late, count(s.user_id) FILTER (WHERE s.status = 'returned')::int AS returned,
        count(s.user_id) FILTER (WHERE s.status = 'scored')::int AS scored
        FROM unnest($1::text[]) WITH ORDINALITY AS x (id, n) LEFT JOIN scx_submissions s ON s.assignment_id = x.id AND ($2::text[] IS NULL OR s.user_id = ANY($2::text[])) GROUP BY x.id, x.n ORDER BY x.n`, [ids, only]);
      return list.map((r) => ({ assignmentId: r.id, submitted: Number(r.submitted), late: Number(r.late), returned: Number(r.returned), scored: Number(r.scored) }));
    },

    async addSubmissionEvents(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return [];
      let made = [];
      await inTransaction(async (q) => {
        made = await insertEvents(q, items);
      });
      return made.map(toEvent);
    },

    async listSubmissionEvents({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = eventWhere(filter, params);
      return (await rows(`SELECT * FROM scx_submission_events ${w} ORDER BY at DESC, seq DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toEvent);
    },
  };
};
