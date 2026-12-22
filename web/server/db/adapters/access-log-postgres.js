'use strict';

const LIMIT = 5000;
const BATCH = 500;
const KINDS = new Set(['user', 'apikey', 'system']);
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v.map(String) : [String(v)]);
const instant = (v) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

module.exports = function accessLogPostgres({ rows, one }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toRow = (r) => r && {
    id: r.id, subjectId: r.subject_id, viewerId: r.viewer_id || null, viewerKind: r.viewer_kind, viewerRef: r.viewer_ref || null, what: r.what, ref: r.ref || '', unitId: r.unit_id || null, at: iso(r.at),
  };
  const toView = (r) => ({ at: iso(r.at), source: r.source, what: r.what, viewerId: r.viewer_id || null, viewerKind: r.viewer_kind, viewerRef: r.viewer_ref || null });

  function where({ subjectId, viewerId, what, unitIds, from, to } = {}, params) {
    const out = [];
    if (subjectId) out.push(`subject_id = $${params.push(String(subjectId))}`);
    if (viewerId) out.push(`viewer_id = $${params.push(String(viewerId))}`);
    const whats = asList(what);
    if (whats) out.push(`what = ANY($${params.push(whats)}::text[])`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (instant(from)) out.push(`at >= $${params.push(instant(from))}::timestamptz`);
    if (instant(to)) out.push(`at < $${params.push(instant(to))}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function parts({ subjectId, from, to, sources, accessWhats } = {}, params) {
    const id = `$${params.push(String(subjectId || ''))}`;
    const want = asList(sources) || ['grades', 'records', 'access'];
    const time = [];
    if (instant(from)) time.push(`at >= $${params.push(instant(from))}::timestamptz`);
    if (instant(to)) time.push(`at < $${params.push(instant(to))}::timestamptz`);
    const extra = time.length ? ` AND ${time.join(' AND ')}` : '';
    const whats = asList(accessWhats);
    const kinds = whats ? ` AND what = ANY($${params.push(whats)}::text[])` : '';
    const out = [];
    if (want.includes('grades')) {
      out.push({
        select: `SELECT id, at, 'grades'::text AS source, 'grades.' || what AS what, viewer_id, 'user'::text AS viewer_kind, NULL::text AS viewer_ref FROM scx_grade_views WHERE student_id = ${id} AND viewer_id <> ${id}${extra}`,
        count: `SELECT count(*) FROM scx_grade_views WHERE student_id = ${id} AND viewer_id <> ${id}${extra}`,
      });
    }
    if (want.includes('records')) {
      out.push({
        select: `SELECT id, at, 'records'::text AS source, 'records.' || what AS what, viewer_id, 'user'::text AS viewer_kind, NULL::text AS viewer_ref FROM scx_record_views WHERE record_user_id = ${id} AND viewer_id <> ${id}${extra}`,
        count: `SELECT count(*) FROM scx_record_views WHERE record_user_id = ${id} AND viewer_id <> ${id}${extra}`,
      });
    }
    if (want.includes('access')) {
      out.push({
        select: `SELECT id, at, 'access'::text AS source, what, viewer_id, viewer_kind, viewer_ref FROM scx_data_access WHERE subject_id = ${id} AND viewer_id IS DISTINCT FROM ${id}${extra}${kinds}`,
        count: `SELECT count(*) FROM scx_data_access WHERE subject_id = ${id} AND viewer_id IS DISTINCT FROM ${id}${extra}${kinds}`,
      });
    }
    return out;
  }

  return {
    async addDataAccess(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return 0;
      if (items.length > BATCH) throw new Error(`addDataAccess takes at most ${BATCH} rows`);
      for (const r of items) {
        if (!r || typeof r.id !== 'string' || !r.id || typeof r.subjectId !== 'string' || !r.subjectId || typeof r.what !== 'string' || !r.what) throw new Error('a data access row needs an id, a subject and what');
      }
      const col = (f) => items.map(f);
      const done = await rows(`INSERT INTO scx_data_access (id, subject_id, viewer_id, viewer_kind, viewer_ref, what, ref, unit_id, at)
        SELECT t.id, t.subject_id, t.viewer_id, t.viewer_kind, t.viewer_ref, t.what, t.ref, t.unit_id, coalesce(t.at, now())
        FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::timestamptz[])
          AS t(id, subject_id, viewer_id, viewer_kind, viewer_ref, what, ref, unit_id, at)
        ON CONFLICT (id) DO NOTHING RETURNING id`, [
        col((r) => r.id), col((r) => r.subjectId), col((r) => (r.viewerId ? String(r.viewerId) : null)), col((r) => (KINDS.has(r.viewerKind) ? r.viewerKind : 'user')),
        col((r) => (r.viewerRef ? String(r.viewerRef) : null)), col((r) => r.what), col((r) => String(r.ref || '').slice(0, 80)), col((r) => (r.unitId ? String(r.unitId) : null)),
        col((r) => instant(r.at)),
      ]);
      return done.length;
    },

    async listDataAccess({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = where(filter, params);
      return (await rows(`SELECT * FROM scx_data_access ${w} ORDER BY at DESC, id COLLATE "C" DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toRow);
    },

    async countDataAccess(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_data_access ${where(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async listPersonalViews({ limit = 50, offset = 0, ...filter } = {}) {
      if (!filter.subjectId) return [];
      const params = [];
      const list = parts(filter, params);
      if (!list.length) return [];
      const top = `$${params.push(lim(limit) + off(offset))}`;
      const union = list.map((p) => `(${p.select} ORDER BY at DESC, id COLLATE "C" DESC LIMIT ${top})`).join(' UNION ALL ');
      const sql = `SELECT * FROM (${union}) v ORDER BY at DESC, id COLLATE "C" DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`;
      return (await rows(sql, params)).map(toView);
    },

    async countPersonalViews(filter = {}) {
      if (!filter.subjectId) return 0;
      const params = [];
      const list = parts(filter, params);
      if (!list.length) return 0;
      const r = await one(`SELECT (${list.map((p) => `(${p.count})`).join(' + ')})::int AS n`, params);
      return r ? Number(r.n) : 0;
    },

    async dataAccessHeavy({ from, to, unitIds, minSubjects = 50, limit = 200 } = {}) {
      const params = [];
      const w = where({ from, to, unitIds }, params);
      const min = Math.max(1, Math.floor(Number(minSubjects) || 1));
      const list = await rows(`SELECT viewer_kind, viewer_id, CASE WHEN viewer_id IS NULL THEN viewer_ref END AS viewer_ref, count(DISTINCT subject_id)::int AS subjects, count(*)::int AS reads
        FROM scx_data_access ${w}
        GROUP BY viewer_kind, viewer_id, CASE WHEN viewer_id IS NULL THEN viewer_ref END
        HAVING count(DISTINCT subject_id) >= $${params.push(min)}
        ORDER BY subjects DESC, coalesce(viewer_id, CASE WHEN viewer_id IS NULL THEN viewer_ref END) COLLATE "C"
        LIMIT $${params.push(lim(limit))}`, params);
      return list.map((r) => ({ viewerId: r.viewer_id || null, viewerKind: r.viewer_kind, viewerRef: r.viewer_ref || null, subjects: Number(r.subjects), reads: Number(r.reads) }));
    },

    async countDataAccessBefore({ before }) {
      return (await one('SELECT count(*)::int AS n FROM scx_data_access WHERE at < $1::timestamptz', [before])).n;
    },

    async deleteDataAccessBefore({ before, limit }) {
      return (await one(`WITH d AS (DELETE FROM scx_data_access WHERE id IN (SELECT id FROM scx_data_access WHERE at < $1::timestamptz ORDER BY at LIMIT $2) RETURNING 1)
        SELECT count(*)::int AS n FROM d`, [before, Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },
  };
};
