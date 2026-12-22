'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const OPEN = ['new', 'assigned', 'in_progress', 'waiting'];
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);

module.exports = function issuesPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toIssue = (r) => r && {
    id: r.id, ref: r.ref, reporterId: r.reporter_id, category: r.category, unitId: r.unit_id, campusId: r.campus_id || null, building: r.building || '', room: r.room || '', place: r.place || '',
    title: r.title, description: r.description || '', photoIds: r.photo_ids || [], priority: r.priority, status: r.status, assigneeId: r.assignee_id || null, dueAt: iso(r.due_at),
    resolvedAt: iso(r.resolved_at), closedAt: iso(r.closed_at), reopened: Number(r.reopened) || 0, rating: r.rating === null || r.rating === undefined ? null : Number(r.rating),
    ratingNote: r.rating_note || '', ratedAt: iso(r.rated_at), version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toEvent = (r) => r && {
    id: r.id, issueId: r.issue_id, what: r.what, from: r.from_value === null ? null : r.from_value, to: r.to_value === null ? null : r.to_value, text: r.body || '', photoIds: r.photo_ids || [],
    internal: r.internal === true, by: r.by_id || '', at: iso(r.at),
  };

  function issueWhere({ unitIds, reporterId, assigneeId, unassigned, status, category, priority, overdueAt, q, from, to, updatedSince } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (reporterId) out.push(`reporter_id = $${params.push(String(reporterId))}`);
    if (assigneeId) out.push(`assignee_id = $${params.push(String(assigneeId))}`);
    if (unassigned) out.push('assignee_id IS NULL');
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (category) out.push(`category = $${params.push(String(category))}`);
    if (priority) out.push(`priority = $${params.push(String(priority))}`);
    if (overdueAt) out.push(`(status = ANY($${params.push(OPEN)}::text[]) AND due_at < $${params.push(overdueAt)}::timestamptz)`);
    const needle = String(q || '').normalize('NFC').trim();
    if (needle) {
      const n = params.push(needle);
      out.push(`(ref = upper($${n}) OR strpos(lower(title), lower($${n})) > 0)`);
    }
    if (from) out.push(`created_at >= $${params.push(from)}::timestamptz`);
    if (to) out.push(`created_at < $${params.push(to)}::timestamptz`);
    if (updatedSince) out.push(`updated_at >= $${params.push(updatedSince)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const insertEvents = async (q, list) => {
    if (!list.length) return;
    await q(`INSERT INTO scx_issue_events (id, issue_id, what, from_value, to_value, body, photo_ids, internal, by_id, at)
      SELECT x.id, x.issue_id, x.what, x.from_value, x.to_value, x.body, x.photo_ids::jsonb, x.internal, x.by_id, x.at
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::boolean[], $9::text[], $10::timestamptz[]) WITH ORDINALITY
      AS x (id, issue_id, what, from_value, to_value, body, photo_ids, internal, by_id, at, n) ORDER BY x.n`, [
      list.map(() => `ise_${crypto.randomUUID()}`), list.map((e) => String(e.issueId)), list.map((e) => String(e.what)), list.map((e) => (e.from === undefined || e.from === null ? null : String(e.from))),
      list.map((e) => (e.to === undefined || e.to === null ? null : String(e.to))), list.map((e) => e.text || ''), list.map((e) => JSON.stringify(Array.isArray(e.photoIds) ? e.photoIds : [])),
      list.map((e) => e.internal === true), list.map((e) => String(e.by || '')), list.map((e) => e.at || new Date().toISOString())]);
  };
  const issueVals = (i) => [i.ref, i.reporterId, i.category, i.unitId, i.campusId || null, i.building || '', i.room || '', i.place || '', i.title, i.description || '',
    JSON.stringify(Array.isArray(i.photoIds) ? i.photoIds : []), i.priority, i.status, i.assigneeId || null, i.dueAt, i.resolvedAt || null, i.closedAt || null, Number(i.reopened) || 0,
    i.rating === null || i.rating === undefined ? null : Number(i.rating), i.ratingNote || '', i.ratedAt || null];

  return {
    async addIssue(issue, event = null) {
      const id = issue.id || `iss_${crypto.randomUUID()}`;
      let saved = null;
      try {
        await inTransaction(async (q) => {
          saved = (await q(`INSERT INTO scx_issues (ref, reporter_id, category, unit_id, campus_id, building, room, place, title, description, photo_ids, priority, status, assignee_id, due_at,
            resolved_at, closed_at, reopened, rating, rating_note, rated_at, id, version, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15::timestamptz, $16::timestamptz, $17::timestamptz, $18, $19, $20, $21::timestamptz, $22, 1,
            coalesce($23::timestamptz, now()), coalesce($23::timestamptz, now())) RETURNING *`, [...issueVals(issue), id, issue.createdAt || null]))[0];
          if (event) await insertEvents(q, [{ ...event, issueId: id }]);
        });
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('ref');
        throw err;
      }
      return toIssue(saved);
    },

    async getIssue(id) {
      return toIssue(await one('SELECT * FROM scx_issues WHERE id = $1', [String(id)]));
    },

    async getIssueByRef(ref) {
      return toIssue(await one('SELECT * FROM scx_issues WHERE ref = upper($1)', [String(ref || '')]));
    },

    async listIssues({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = issueWhere(filter, params);
      return (await rows(`SELECT * FROM scx_issues ${w} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toIssue);
    },

    async countIssues(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_issues ${issueWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveIssue(issue, { expectedVersion = 0, events = [] } = {}) {
      let saved = null;
      await inTransaction(async (q) => {
        saved = (await q(`UPDATE scx_issues SET ref = $1, reporter_id = $2, category = $3, unit_id = $4, campus_id = $5, building = $6, room = $7, place = $8, title = $9, description = $10,
          photo_ids = $11::jsonb, priority = $12, status = $13, assignee_id = $14, due_at = $15::timestamptz, resolved_at = $16::timestamptz, closed_at = $17::timestamptz, reopened = $18,
          rating = $19, rating_note = $20, rated_at = $21::timestamptz, version = version + 1, updated_at = now() WHERE id = $22 AND version = $23 RETURNING *`,
        [...issueVals(issue), String(issue.id), Number(expectedVersion) || 0]))[0];
        if (!saved) throw new ConflictError('version');
        await insertEvents(q, events.map((e) => ({ ...e, issueId: saved.id })));
      });
      return toIssue(saved);
    },

    async appendIssueEvents(issueId, { expectedVersion = 0, events = [] } = {}) {
      let cur = null;
      await inTransaction(async (q) => {
        cur = (await q('SELECT * FROM scx_issues WHERE id = $1 AND version = $2 FOR SHARE', [String(issueId), Number(expectedVersion) || 0]))[0];
        if (!cur) throw new ConflictError('version');
        await insertEvents(q, events.map((e) => ({ ...e, issueId: cur.id })));
      });
      return toIssue(cur);
    },

    async listIssueEvents({ issueId, issueIds, internal, what, since, photoId, limit = 200, offset = 0 } = {}) {
      const params = [];
      const out = [];
      if (issueId) out.push(`issue_id = $${params.push(String(issueId))}`);
      if (Array.isArray(issueIds)) out.push(`issue_id = ANY($${params.push(issueIds.map(String))}::text[])`);
      if (internal !== undefined && internal !== null) out.push(`internal = $${params.push(internal === true)}`);
      const whats = asList(what);
      if (whats) out.push(`what = ANY($${params.push(whats.map(String))}::text[])`);
      if (since) out.push(`at >= $${params.push(since)}::timestamptz`);
      if (photoId) out.push(`photo_ids ? $${params.push(String(photoId))}::text`);
      return (await rows(`SELECT * FROM scx_issue_events ${out.length ? `WHERE ${out.join(' AND ')}` : ''} ORDER BY at, seq LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toEvent);
    },

    async issueCounts({ unitIds, from, to, now } = {}) {
      const params = [now || new Date().toISOString(), OPEN];
      const out = [];
      if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      if (from) out.push(`created_at >= $${params.push(from)}::timestamptz`);
      if (to) out.push(`created_at < $${params.push(to)}::timestamptz`);
      const list = await rows(`SELECT unit_id, category, status, count(*)::int AS n, count(*) FILTER (WHERE status = ANY($2::text[]) AND due_at < $1::timestamptz)::int AS overdue,
        coalesce(sum(rating), 0)::int AS rating_sum, count(rating)::int AS rating_count,
        coalesce(sum(extract(epoch FROM resolved_at - created_at) / 3600) FILTER (WHERE resolved_at IS NOT NULL), 0)::float8 AS hours
        FROM scx_issues ${out.length ? `WHERE ${out.join(' AND ')}` : ''} GROUP BY unit_id, category, status ORDER BY unit_id, category, status`, params);
      return list.map((r) => ({
        unitId: r.unit_id, category: r.category, status: r.status, count: Number(r.n), overdue: Number(r.overdue), ratingSum: Number(r.rating_sum), ratingCount: Number(r.rating_count),
        resolveHoursSum: Number(r.hours),
      }));
    },

    async closeResolvedIssues({ before, at } = {}) {
      const stamp = at || new Date().toISOString();
      let n = 0;
      await inTransaction(async (q) => {
        const closed = await q(`UPDATE scx_issues SET status = 'closed', closed_at = $2::timestamptz, version = version + 1, updated_at = $2::timestamptz
          WHERE status = 'resolved' AND resolved_at < $1::timestamptz RETURNING id`, [before, stamp]);
        n = closed.length;
        await insertEvents(q, closed.map((r) => ({ issueId: r.id, what: 'status', from: 'resolved', to: 'closed', by: 'system', at: stamp })));
      });
      return n;
    },

    async issuePhotoUse({ ids } = {}) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
      if (!list.length) return [];
      const found = await rows(`SELECT DISTINCT v FROM (
        SELECT jsonb_array_elements_text(photo_ids) AS v FROM scx_issues WHERE photo_ids ?| $1::text[]
        UNION ALL SELECT jsonb_array_elements_text(photo_ids) FROM scx_issue_events WHERE photo_ids ?| $1::text[]) x WHERE v = ANY($1::text[])`, [list]);
      return found.map((r) => r.v);
    },

    async countIssuePhotosClosedBefore({ before }) {
      return (await one(`SELECT count(*)::int AS n FROM scx_issues i WHERE i.status IN ('closed', 'rejected') AND i.closed_at < $1::timestamptz
        AND (jsonb_array_length(i.photo_ids) > 0 OR EXISTS (SELECT 1 FROM scx_issue_events e WHERE e.issue_id = i.id AND jsonb_array_length(e.photo_ids) > 0))`, [before])).n;
    },

    async issuePhotosClosedBefore({ before, limit }) {
      const list = await rows(`SELECT i.id, i.reporter_id, i.photo_ids,
          coalesce((SELECT jsonb_agg(jsonb_build_object('by', e.by_id, 'ids', e.photo_ids) ORDER BY e.at, e.seq) FROM scx_issue_events e
            WHERE e.issue_id = i.id AND jsonb_array_length(e.photo_ids) > 0), '[]'::jsonb) AS events
        FROM scx_issues i WHERE i.status IN ('closed', 'rejected') AND i.closed_at < $1::timestamptz
          AND (jsonb_array_length(i.photo_ids) > 0 OR EXISTS (SELECT 1 FROM scx_issue_events e WHERE e.issue_id = i.id AND jsonb_array_length(e.photo_ids) > 0))
        ORDER BY i.closed_at, i.id LIMIT $2`, [before, Math.max(0, Math.floor(Number(limit) || 0))]);
      return list.map((r) => ({
        issueId: r.id,
        files: [...(r.photo_ids || []).map((id) => ({ owner: r.reporter_id, id })), ...(r.events || []).flatMap((e) => (e.ids || []).map((id) => ({ owner: e.by, id })))],
      }));
    },

    async clearIssuePhotos({ issueIds, before }) {
      const ids = [...new Set((Array.isArray(issueIds) ? issueIds : []).map(String))];
      if (!ids.length) return 0;
      return (await one(`WITH x AS (SELECT id FROM scx_issues WHERE id = ANY($1::text[]) AND status IN ('closed', 'rejected') AND closed_at < $2::timestamptz),
        e AS (UPDATE scx_issue_events SET photo_ids = '[]'::jsonb WHERE issue_id IN (SELECT id FROM x) AND jsonb_array_length(photo_ids) > 0 RETURNING 1),
        d AS (UPDATE scx_issues SET photo_ids = '[]'::jsonb, version = version + 1 WHERE id IN (SELECT id FROM x) RETURNING 1)
        SELECT (SELECT count(*) FROM d)::int AS n, (SELECT count(*) FROM e)::int AS m`, [ids, before])).n;
    },
  };
};
