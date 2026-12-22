'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n, d) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const iso = (v) => (v ? new Date(v).toISOString() : null);
const toView = (r) => r && { id: r.id, viewerId: r.viewer_id, at: iso(r.at), filter: r.filter || {}, count: Number(r.count) || 0, what: r.what };

module.exports = function classListsPostgres({ rows, one }) {
  function where(f) {
    const params = [];
    const parts = ['u.active'];
    if (Array.isArray(f.unitIds)) parts.push(`u.org_unit_id = ANY($${params.push(f.unitIds)}::text[])`);
    if (f.level) parts.push(`(r.open->>'level') = $${params.push(String(f.level))}`);
    if (f.programType) parts.push(`(r.open->>'programType') = $${params.push(String(f.programType))}`);
    if (f.curriculumId) parts.push(`(r.open->>'curriculumId') = $${params.push(String(f.curriculumId))}`);
    if (f.majorId) parts.push(`(r.open->>'majorId') = $${params.push(String(f.majorId))}`);
    if (f.admissionYear !== undefined && f.admissionYear !== null && f.admissionYear !== '') parts.push(`(r.open->>'admission.year') = $${params.push(String(f.admissionYear))}`);
    return { sql: parts.join(' AND '), params };
  }

  const toItem = (r) => {
    const th = r.name_th || r.name_en || r.name;
    const en = r.name_en || r.name_th || r.name;
    return { userId: r.id, studentId: r.student_id, name: { en, th }, status: r.status || null, cohortGroup: r.cohort_group || null };
  };

  return {
    async listClassList(filter = {}) {
      const { sql, params } = where(filter);
      const order = filter.sort === 'name' ? 'coalesce(nullif(r.open->>\'name.th\', \'\'), nullif(r.open->>\'name.en\', \'\'), u.name) COLLATE scx_name, u.student_id' : 'u.student_id, u.id';
      const from = `FROM scx_users u JOIN scx_student_records r ON r.user_id = u.id WHERE ${sql}`;
      const list = await rows(`SELECT u.id, u.student_id, u.name, r.open->>'name.th' AS name_th, r.open->>'name.en' AS name_en, r.open->>'status' AS status, r.open->>'cohortGroup' AS cohort_group
        ${from} ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, lim(filter.limit, 50), off(filter.offset)]);
      const count = await one(`SELECT count(*)::int AS n ${from}`, params);
      return { items: list.map(toItem), total: count ? count.n : 0 };
    },

    async addClassListView(v) {
      return toView(await one('INSERT INTO scx_class_list_views (id, viewer_id, at, filter, count, what) VALUES ($1, $2, coalesce($3::timestamptz, now()), $4, $5, $6) RETURNING *',
        [v.id || crypto.randomUUID(), String(v.viewerId || ''), v.at || null, JSON.stringify(v.filter || {}), Number(v.count) || 0, v.what]));
    },

    async listClassListViews({ viewerId, limit = 200, offset = 0 } = {}) {
      const params = [];
      const w = viewerId ? `WHERE viewer_id = $${params.push(viewerId)}` : '';
      return (await rows(`SELECT * FROM scx_class_list_views ${w} ORDER BY at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, lim(limit, 200), off(offset)])).map(toView);
    },

    async addRecordViews(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return 0;
      const col = (f) => items.map(f);
      await rows(`INSERT INTO scx_record_views (id, record_user_id, viewer_id, at, what)
        SELECT t.id, t.record_user_id, t.viewer_id, coalesce(t.at, now()), t.what FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[]) AS t(id, record_user_id, viewer_id, at, what)`,
      [col((v) => v.id || crypto.randomUUID()), col((v) => v.recordUserId), col((v) => v.viewerId), col((v) => v.at || null), col((v) => v.what)]);
      return items.length;
    },
  };
};
