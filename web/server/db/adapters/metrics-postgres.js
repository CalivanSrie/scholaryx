'use strict';

const crypto = require('node:crypto');

const ROW_LIMIT = 500;
const WIDE_LIMIT = 20000;
const SNAP_LIMIT = 400;
const COLUMN = {
  unit: 'd_unit', curriculum: 'd_curriculum', admitYear: 'd_admit_year', status: 'd_status', term: 'd_term', letter: 'd_letter', type: 'd_type', age: 'd_age',
  after: 'd_after', level: 'd_level', category: 'd_category', overdue: 'd_overdue', callStatus: 'd_call_status', measure: 'd_measure',
};
const NUMERIC = new Set(['admitYear', 'after']);
const STUDENT = `(EXISTS (SELECT 1 FROM scx_user_roles ur WHERE ur.user_id = u.id AND ur.role_id = 'student')
  OR (u.org_unit_id IS NULL AND u.role = 'student' AND NOT EXISTS (SELECT 1 FROM scx_user_roles ur WHERE ur.user_id = u.id)))`;
const TEXT = (x) => `nullif(btrim(coalesce(${x}, '')), '')`;
const YEAR = "(CASE WHEN (r.open->>'admission.year') ~ '^[0-9]{4}$' THEN (r.open->>'admission.year')::int END)";
const STUDENTS = (activeOnly) => `SELECT u.org_unit_id AS unit_id, ${TEXT("r.open->>'curriculumId'")} AS d_curriculum, ${YEAR} AS d_admit_year,
    ${TEXT("r.open->>'status'")} AS d_status, 1::bigint AS v, NULL::text AS uid
  FROM scx_users u LEFT JOIN scx_student_records r ON r.user_id = u.id WHERE ${activeOnly ? 'u.active AND ' : ''}${STUDENT}`;

const SOURCES = {
  'students.active': { agg: 'count', dims: ['curriculum', 'admitYear', 'status'], sql: () => STUDENTS(true) },
  'students.new': { agg: 'count', dims: ['admitYear'], sql: () => `SELECT * FROM (${STUDENTS(true)}) s WHERE s.d_admit_year IS NOT NULL` },
  'students.graduated': {
    agg: 'count', dims: ['term'],
    sql: () => "SELECT g.unit_id, g.term_id AS d_term, 1::bigint AS v, NULL::text AS uid FROM scx_graduation_applications g WHERE g.status = 'approved'",
  },
  'students.retention': {
    agg: 'ratio', dims: ['admitYear', 'after'],
    sql: (p) => `SELECT s.unit_id, s.d_admit_year, a.n AS d_after,
        (CASE WHEN s.d_status IN ('studying', 'leave', 'suspended', 'graduated') THEN 1 ELSE 0 END)::bigint AS v, NULL::text AS uid
      FROM (${STUDENTS(false)}) s CROSS JOIN unnest(${p.after}) AS a(n)
      WHERE s.d_admit_year IS NOT NULL AND s.d_status IS NOT NULL AND s.d_admit_year + a.n <= ${p.year}`,
  },
  'grades.distribution': {
    agg: 'count', dims: ['term', 'letter'],
    sql: () => "SELECT g.unit_id, g.term_id AS d_term, g.letter AS d_letter, 1::bigint AS v, NULL::text AS uid FROM scx_grades g WHERE g.status = 'current' AND g.published_at IS NOT NULL",
  },
  'standing.status': {
    agg: 'count', dims: ['term', 'status'],
    sql: () => 'SELECT s.unit_id, s.term_id AS d_term, s.status AS d_status, 1::bigint AS v, NULL::text AS uid FROM scx_academic_standing s WHERE s.published',
  },
  'workflow.pending': {
    agg: 'count', dims: ['type', 'age'],
    sql: (p) => `SELECT c.unit_id, c.type AS d_type,
        CASE WHEN c.created_at > ${p.now} - interval '3 days' THEN '0-2' WHEN c.created_at > ${p.now} - interval '7 days' THEN '3-6'
          WHEN c.created_at > ${p.now} - interval '14 days' THEN '7-13' ELSE '14+' END AS d_age, 1::bigint AS v, NULL::text AS uid
      FROM scx_cases c WHERE c.status = 'pending'`,
  },
  'requests.byStatus': {
    agg: 'count', dims: ['status'],
    sql: () => 'SELECT u.org_unit_id AS unit_id, q.status AS d_status, 1::bigint AS v, NULL::text AS uid FROM scx_requests q LEFT JOIN scx_users u ON u.id = q.user_id',
  },
  'registration.requests': {
    agg: 'count', dims: ['term', 'status'],
    sql: () => "SELECT x.unit_id, x.term_id AS d_term, x.status AS d_status, 1::bigint AS v, NULL::text AS uid FROM scx_registration_requests x WHERE x.status <> 'draft'",
  },
  'attendance.atRisk': {
    agg: 'distinct', dims: ['term', 'level'],
    sql: () => 'SELECT w.unit_id, w.term_id AS d_term, w.level AS d_level, 1::bigint AS v, w.user_id AS uid FROM scx_attendance_warnings w',
  },
  'fees.totals': {
    agg: 'sum', dims: ['term', 'measure'],
    sql: (p) => `SELECT i.unit_id, i.term_id AS d_term, m.measure AS d_measure, m.v, NULL::text AS uid
      FROM scx_fee_invoices i
      LEFT JOIN LATERAL (SELECT coalesce(sum(e.amount_satang) FILTER (WHERE e.bucket = 'charge'), 0) AS charged,
          coalesce(-sum(e.amount_satang) FILTER (WHERE e.bucket = 'payment'), 0) AS paid, coalesce(-sum(e.amount_satang) FILTER (WHERE e.bucket = 'credit'), 0) AS credited
        FROM scx_fee_entries e WHERE e.invoice_id = i.id) s ON true
      CROSS JOIN LATERAL (VALUES ('charged', s.charged), ('paid', s.paid), ('credited', s.credited), ('outstanding', s.charged - s.paid - s.credited),
        ('overdue', CASE WHEN i.status = 'issued' AND s.charged - s.paid - s.credited > 0 AND i.due_on < ${p.today} THEN 1 ELSE 0 END)) AS m(measure, v)`,
  },
  'scholarships.awards': {
    agg: 'sum', dims: ['callStatus', 'measure'],
    sql: () => `SELECT c.unit_id, c.status AS d_call_status, m.measure AS d_measure, m.v, NULL::text AS uid
      FROM scx_scholarship_awards a JOIN scx_scholarship_calls c ON c.id = a.call_id
      CROSS JOIN LATERAL (VALUES ('awards', 1::bigint), ('satang', a.amount_satang)) AS m(measure, v)
      WHERE a.status = 'active'`,
  },
  'issues.open': {
    agg: 'count', dims: ['category', 'overdue'],
    sql: (p) => `SELECT i.unit_id, i.category AS d_category, CASE WHEN i.due_at < ${p.now} THEN 'yes' ELSE 'no' END AS d_overdue, 1::bigint AS v, NULL::text AS uid
      FROM scx_issues i WHERE i.status IN ('new', 'assigned', 'in_progress', 'waiting')`,
  },
};

const AGG = {
  count: { value: 'count(*)', of: null },
  distinct: { value: 'count(DISTINCT src.uid)', of: null },
  sum: { value: 'coalesce(sum(src.v), 0)', of: null },
  ratio: { value: 'coalesce(sum(src.v), 0)', of: 'count(*)' },
};

const lim = (n, d, max) => Math.max(0, Math.min(max, Math.floor(Number(n === undefined ? d : n) || 0)));
const num = (v) => (v === null || v === undefined ? null : Number(v));

module.exports = function metricsPostgres({ rows, one }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toSnap = (r) => r && {
    id: r.id, metric: r.metric, unitId: r.unit_id, termId: r.term_id || null, byKey: r.by_key, day: r.day, rows: Array.isArray(r.rows) ? r.rows : [], computedAt: iso(r.computed_at),
  };

  return {
    async metricRows(key, q = {}) {
      const src = SOURCES[key];
      if (!src) return null;
      const known = new Set(['unit', ...src.dims]);
      const by = [...new Set([...(q.by || []), ...(q.fixed || [])])].filter((d) => known.has(d));
      const params = [];
      const made = {};
      const lazy = (name, value, cast) => () => {
        if (!made[name]) made[name] = `$${params.push(value)}::${cast}`;
        return made[name];
      };
      const p = Object.defineProperties({}, {
        today: { get: lazy('today', String(q.today || ''), 'text') },
        now: { get: lazy('now', q.nowIso || new Date().toISOString(), 'timestamptz') },
        after: { get: lazy('after', (Array.isArray(q.after) ? q.after : []).map(Number), 'int[]') },
        year: { get: lazy('year', Number(q.currentYear) || 0, 'int') },
      });
      const inner = src.sql(p);
      const where = [];
      if (Array.isArray(q.unitIds)) where.push(`src.unit_id = ANY($${params.push(q.unitIds.map(String))}::text[])`);
      if (q.termId && src.dims.includes('term') && !by.includes('term')) where.push(`src.d_term = $${params.push(String(q.termId))}::text`);
      if (Number.isInteger(q.year) && src.dims.includes('admitYear')) where.push(`src.d_admit_year = $${params.push(q.year)}::int`);
      const useBuckets = by.includes('unit');
      const join = useBuckets
        ? `LEFT JOIN unnest($${params.push((q.buckets || []).map((b) => String(b[0])))}::text[], $${params.push((q.buckets || []).map((b) => String(b[1])))}::text[]) AS b(unit_id, bucket) ON b.unit_id = src.unit_id`
        : '';
      const exprs = by.map((d) => (d === 'unit' ? `coalesce(b.bucket, $${params.push(String(q.selected || ''))}::text)` : `src.${COLUMN[d]}`));
      const cols = by.map((d, i) => `${exprs[i]} AS ${COLUMN[d]}`);
      const agg = AGG[src.agg];
      const select = [...cols, `${agg.value} AS value`, ...(agg.of ? [`${agg.of} AS of`] : [])].join(', ');
      const group = by.length ? `GROUP BY ${by.map((_, i) => i + 1).join(', ')} ORDER BY ${by.map((d, i) => (NUMERIC.has(d) ? exprs[i] : `${exprs[i]} COLLATE "C"`)).join(', ')}` : '';
      const sql = `WITH src AS (${inner}) SELECT ${select} FROM src ${join} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ${group} LIMIT ${Number.isInteger(q.limit) ? Math.max(1, Math.min(WIDE_LIMIT, q.limit)) : ROW_LIMIT}`;
      const found = await rows(sql, params);
      return found.map((r) => {
        const out = {};
        for (const d of by) out[d] = NUMERIC.has(d) ? num(r[COLUMN[d]]) : (r[COLUMN[d]] === undefined ? null : r[COLUMN[d]]);
        out.value = Number(r.value) || 0;
        if (agg.of) out.of = Number(r.of) || 0;
        return out;
      });
    },

    async saveMetricSnapshot(s) {
      return toSnap(await one(`INSERT INTO scx_metric_snapshots (id, metric, unit_id, term_id, by_key, day, rows, computed_at)
        VALUES ($1, $2, $3, $4, $5, $6::date, $7::jsonb, coalesce($8::timestamptz, now()))
        ON CONFLICT (metric, unit_id, (coalesce(term_id, '')), by_key, day) DO UPDATE SET rows = EXCLUDED.rows, computed_at = EXCLUDED.computed_at
        RETURNING id, metric, unit_id, term_id, by_key, to_char(day, 'YYYY-MM-DD') AS day, rows, computed_at`,
      [s.id || `ms_${crypto.randomUUID()}`, String(s.metric), String(s.unitId), s.termId || null, String(s.byKey || ''), String(s.day),
        JSON.stringify(Array.isArray(s.rows) ? s.rows.slice(0, ROW_LIMIT) : []), s.computedAt || null]));
    },

    async listMetricSnapshots({ metric, unitId, termId, byKey, from, to, limit } = {}) {
      const params = [];
      const where = [];
      if (metric) where.push(`metric = $${params.push(String(metric))}`);
      if (unitId) where.push(`unit_id = $${params.push(String(unitId))}`);
      if (termId !== undefined) where.push(`coalesce(term_id, '') = $${params.push(String(termId || ''))}`);
      if (byKey !== undefined) where.push(`by_key = $${params.push(String(byKey))}`);
      if (from) where.push(`day >= $${params.push(String(from))}::date`);
      if (to) where.push(`day <= $${params.push(String(to))}::date`);
      const found = await rows(`SELECT id, metric, unit_id, term_id, by_key, to_char(day, 'YYYY-MM-DD') AS day, rows, computed_at FROM scx_metric_snapshots
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY day DESC, id COLLATE "C" LIMIT $${params.push(lim(limit, 60, SNAP_LIMIT))}`, params);
      return found.map(toSnap);
    },

    async countMetricSnapshotsBefore({ day }) {
      return (await one('SELECT count(*)::int AS n FROM scx_metric_snapshots WHERE day < $1::date', [String(day)])).n;
    },

    async deleteMetricSnapshotsBefore({ day, limit }) {
      return (await one(`WITH d AS (DELETE FROM scx_metric_snapshots WHERE id IN (SELECT id FROM scx_metric_snapshots WHERE day < $1::date ORDER BY day LIMIT $2) RETURNING 1)
        SELECT count(*)::int AS n FROM d`, [String(day), Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },
  };
};
