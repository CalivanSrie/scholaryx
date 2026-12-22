'use strict';

const LIMIT = 5000;
const USER_LIMIT = 50000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const EMPTY = (x) => `(CASE WHEN jsonb_typeof(${x}) = 'array' THEN jsonb_array_length(${x}) ELSE 0 END) = 0`;
const BLANK = (x) => `coalesce(btrim(${x}, E' \\t\\r\\n'), '') = ''`;
const STUDENT = `(EXISTS (SELECT 1 FROM scx_user_roles r WHERE r.user_id = u.id AND r.role_id = 'student')
  OR (u.org_unit_id IS NULL AND u.role = 'student' AND NOT EXISTS (SELECT 1 FROM scx_user_roles r WHERE r.user_id = u.id)))`;
const PERSON = "btrim(u.student_id || ' ' || u.name)";
const SECTION = "s.course_code || ' ' || s.section || ' · ' || s.term_id";

const SOURCES = {
  students_no_advisor: (p) => `SELECT u.id AS ref, ${PERSON} AS label, coalesce(u.org_unit_id, ${p.root}) AS unit_id, ARRAY['no_advisor']::text[] AS detail
    FROM scx_users u WHERE u.active AND ${STUDENT} AND ${BLANK('u.advisor_id')}`,
  students_advisor_unconfirmed: (p) => `SELECT u.id AS ref, ${PERSON} AS label, coalesce(u.org_unit_id, ${p.root}) AS unit_id, ARRAY['advisor_unconfirmed']::text[] AS detail
    FROM scx_users u WHERE u.active AND ${STUDENT} AND NOT ${BLANK('u.advisor_id')} AND coalesce(u.advisor_records, '') <> u.advisor_id`,
  sections_no_teacher: (p) => `SELECT s.id AS ref, ${SECTION} AS label, coalesce(s.unit_id, ${p.root}) AS unit_id, ARRAY['no_teacher']::text[] AS detail
    FROM scx_sections s WHERE s.term_id = ANY(${p.terms}) AND ${EMPTY('s.teacher_ids')}`,
  terms_no_dates: (p) => `SELECT t.id AS ref, t.id AS label, ${p.root} AS unit_id,
      array_remove(ARRAY[CASE WHEN ${BLANK('t.starts_on')} THEN 'no_start'::text END, CASE WHEN ${BLANK('t.ends_on')} THEN 'no_end'::text END], NULL) AS detail
    FROM scx_terms t WHERE ${BLANK('t.starts_on')} OR ${BLANK('t.ends_on')}`,
  terms_no_events: (p) => `SELECT x.* FROM (SELECT t.id AS ref, t.id AS label, ${p.root} AS unit_id,
      array_remove(ARRAY[
        CASE WHEN NOT EXISTS (SELECT 1 FROM scx_calendar_events e WHERE e.term_id = t.id AND e.kind = 'registration') THEN 'no_registration'::text END,
        CASE WHEN NOT EXISTS (SELECT 1 FROM scx_calendar_events e WHERE e.term_id = t.id AND e.kind IN ('midterm', 'final')) THEN 'no_exams'::text END,
        CASE WHEN NOT EXISTS (SELECT 1 FROM scx_calendar_events e WHERE e.term_id = t.id AND e.kind = 'grade_submission') THEN 'no_grade_deadline'::text END], NULL) AS detail
    FROM scx_terms t WHERE t.id = ANY(${p.terms})) x WHERE cardinality(x.detail) > 0`,
  courses_no_english: (p) => `SELECT c.code AS ref, btrim(c.code || ' ' || coalesce(c.name->>'th', '')) AS label, coalesce(c.unit_id, ${p.root}) AS unit_id, ARRAY['no_english_name']::text[] AS detail
    FROM scx_courses c WHERE c.active AND ${BLANK("c.name->>'en'")}`,
  curricula_no_courses: (p) => `SELECT c.id AS ref, c.code AS label, coalesce(c.unit_id, ${p.root}) AS unit_id, ARRAY['no_courses']::text[] AS detail
    FROM scx_curricula c WHERE c.active AND ${EMPTY('c.courses')}`,
  accounts_no_unit: (p) => `SELECT u.id AS ref, ${PERSON} AS label, ${p.root} AS unit_id, ARRAY['no_unit']::text[] AS detail
    FROM scx_users u WHERE u.active AND u.org_unit_id IS NULL`,
  org_units_no_code: (p) => `SELECT o.id AS ref,
      CASE WHEN NOT ${BLANK("o.name->>'en'")} THEN o.name->>'en' ELSE coalesce(nullif(o.name->>'th', ''), o.id) END AS label,
      ${p.root} AS unit_id, ARRAY['no_code']::text[] AS detail
    FROM scx_org_units o WHERE o.active AND ${BLANK('o.code')}`,
  exam_slots_no_room: (p) => `SELECT x.id AS ref, x.section_id || ' · ' || x.kind AS label, coalesce(x.unit_id, ${p.root}) AS unit_id, ARRAY['no_room']::text[] AS detail
    FROM scx_exam_slots x WHERE x.status = 'published' AND x.term_id = ANY(${p.terms})
      AND ${EMPTY("x.data->'rooms'")}`,
  grades_missing: (p) => `SELECT s.id AS ref, ${SECTION} AS label, coalesce(s.unit_id, ${p.root}) AS unit_id,
      ARRAY[CASE WHEN g.section_id IS NULL THEN 'no_sheet' ELSE 'sheet_' || g.status END]::text[] AS detail
    FROM scx_sections s JOIN scx_terms t ON t.id = s.term_id LEFT JOIN scx_grade_sheets g ON g.section_id = s.id
    WHERE NOT ${BLANK('t.ends_on')} AND t.ends_on < ${p.today} AND t.status <> 'closed'
      AND (g.section_id IS NULL OR g.status NOT IN ('approved', 'published'))
      AND EXISTS (SELECT 1 FROM scx_enrollments e WHERE e.section_id = s.id AND e.status = 'enrolled')`,
  fee_items_unpriced: (p) => `SELECT f.id AS ref, f.code AS label, coalesce(f.unit_id, ${p.root}) AS unit_id, ARRAY['unpriced']::text[] AS detail
    FROM scx_fee_items f WHERE f.active AND f.default_satang = 0`,
};

module.exports = function qualityPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toIgnore = (r) => r && {
    id: r.id, check: r.check_key, ref: r.ref, reason: r.reason, until: r.until_on, unitId: r.unit_id || null, by: r.by_id || '', at: iso(r.at), version: Number(r.version) || 0,
  };

  function query(check, f, tail) {
    const src = SOURCES[check];
    if (!src) throw new ConflictError('check');
    const params = [];
    const made = {};
    const lazy = (key, value, cast) => () => {
      if (!made[key]) made[key] = `$${params.push(value)}::${cast}`;
      return made[key];
    };
    const p = Object.defineProperties({}, {
      root: { get: lazy('root', String(f.rootId || ''), 'text') },
      today: { get: lazy('today', String(f.today || ''), 'text') },
      terms: { get: lazy('terms', (Array.isArray(f.termIds) ? f.termIds : []).map(String), 'text[]') },
    });
    const where = [];
    if (Array.isArray(f.unitIds)) where.push(`src.unit_id = ANY($${params.push(f.unitIds.map(String))}::text[])`);
    if (Array.isArray(f.refs)) where.push(`src.ref = ANY($${params.push(f.refs.map(String))}::text[])`);
    if (f.ignored === true) where.push('i.id IS NOT NULL');
    else if (f.ignored !== 'all') where.push('i.id IS NULL');
    const checkParam = `$${params.push(check)}::text`;
    const sql = `WITH src AS (${src(p)})
      SELECT ${tail.select} FROM src
      LEFT JOIN scx_quality_ignores i ON i.check_key = ${checkParam} AND i.ref = src.ref AND i.until_on >= ${p.today}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${tail.after ? tail.after(params) : ''}`;
    return { sql, params };
  }

  async function count(check, f) {
    const { sql, params } = query(check, f, { select: 'count(*)::int AS n' });
    return Number((await one(sql, params)).n) || 0;
  }

  return {
    async qualityCount(check, f = {}) {
      return count(check, f);
    },

    async qualityList(check, f = {}) {
      const size = lim(f.limit === undefined ? 50 : f.limit);
      const from = off(f.offset);
      const { sql, params } = query(check, f, {
        select: 'src.ref, src.label, src.unit_id, src.detail, i.id AS ignore_id, i.reason AS ignore_reason, i.until_on AS ignore_until, i.version AS ignore_version, count(*) OVER () AS total',
        after: (ps) => `ORDER BY src.ref COLLATE "C" LIMIT $${ps.push(size)} OFFSET $${ps.push(from)}`,
      });
      const found = await rows(sql, params);
      const total = found.length ? Number(found[0].total) || 0 : (from > 0 ? await count(check, f) : 0);
      return {
        items: found.map((r) => ({
          ref: r.ref, label: r.label || '', unitId: r.unit_id || null, detail: Array.isArray(r.detail) ? r.detail : [],
          ignore: r.ignore_id ? { id: r.ignore_id, reason: r.ignore_reason, until: r.ignore_until, version: Number(r.ignore_version) || 0 } : null,
        })),
        total,
      };
    },

    async qualityTwoStepUsers({ roleIds = [] } = {}) {
      const ids = (Array.isArray(roleIds) ? roleIds : []).map(String);
      return (await rows(`SELECT u.*, coalesce((SELECT jsonb_agg(jsonb_build_object('roleId', ur.role_id, 'scopeUnitId', ur.scope_unit_id) ORDER BY ur.role_id, ur.scope_unit_id)
            FROM scx_user_roles ur WHERE ur.user_id = u.id), '[]'::jsonb) AS user_roles
        FROM scx_users u
        WHERE u.active AND coalesce(u.two_factor->>'enabled', 'false') <> 'true'
          AND (EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id AND x.role_id = ANY($1::text[]))
            OR (u.role = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id)))
        ORDER BY u.id COLLATE "C" LIMIT $2`, [ids, USER_LIMIT])).map((r) => ({
        id: r.id, studentId: r.student_id, name: r.name, role: r.role, active: r.active !== false, orgUnitId: r.org_unit_id || null, faculty: r.faculty || '',
        staffFaculties: Array.isArray(r.staff_faculties) ? r.staff_faculties : null, twoFactor: r.two_factor || null, roles: Array.isArray(r.user_roles) ? r.user_roles : [],
      }));
    },

    async getQualityIgnore(id) {
      return toIgnore(await one('SELECT * FROM scx_quality_ignores WHERE id = $1', [String(id)]));
    },

    async findQualityIgnore(check, ref) {
      return toIgnore(await one('SELECT * FROM scx_quality_ignores WHERE check_key = $1 AND ref = $2', [String(check), String(ref)]));
    },

    async listQualityIgnores({ check, refs, activeOn = '', limit = LIMIT } = {}) {
      const where = [];
      const params = [];
      if (check) where.push(`check_key = $${params.push(String(check))}`);
      if (Array.isArray(refs)) where.push(`ref = ANY($${params.push(refs.map(String))}::text[])`);
      if (activeOn) where.push(`until_on >= $${params.push(String(activeOn))}`);
      params.push(Math.max(0, Math.min(USER_LIMIT, Math.floor(Number(limit) || 0))));
      return (await rows(`SELECT * FROM scx_quality_ignores ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY check_key COLLATE "C", ref COLLATE "C" LIMIT $${params.length}`, params)).map(toIgnore);
    },

    async saveQualityIgnore(row, { expectedVersion = 0 } = {}) {
      const vals = [row.id, row.check, row.ref, row.reason, row.until, row.unitId || null, row.by || '', row.at || new Date().toISOString()];
      if (expectedVersion === 0) {
        try {
          return toIgnore(await one(`INSERT INTO scx_quality_ignores (id, check_key, ref, reason, until_on, unit_id, by_id, at, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, 1) RETURNING *`, vals));
        } catch (err) {
          if (err.code === '23505') throw new ConflictError('exists');
          throw err;
        }
      }
      const out = await one(`UPDATE scx_quality_ignores SET reason = $4, until_on = $5, unit_id = $6, by_id = $7, at = $8::timestamptz, version = version + 1
        WHERE id = $1 AND check_key = $2 AND ref = $3 AND version = $9 RETURNING *`, [...vals, expectedVersion]);
      if (!out) throw new ConflictError('version');
      return toIgnore(out);
    },

    async deleteQualityIgnore(id, { expectedVersion } = {}) {
      const gone = await one('DELETE FROM scx_quality_ignores WHERE id = $1 AND version = $2 RETURNING id', [String(id), Number(expectedVersion)]);
      if (gone) return true;
      if (await one('SELECT id FROM scx_quality_ignores WHERE id = $1', [String(id)])) throw new ConflictError('version');
      return false;
    },
  };
};
