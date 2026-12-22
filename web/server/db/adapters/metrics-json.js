'use strict';

const crypto = require('node:crypto');

const ROW_LIMIT = 500;
const WIDE_LIMIT = 20000;
const SNAP_LIMIT = 400;
const DAY = 864e5;
const OPEN_ISSUES = new Set(['new', 'assigned', 'in_progress', 'waiting']);
const RETAINED = new Set(['studying', 'leave', 'suspended', 'graduated']);
const MEASURES = {
  fees: ['charged', 'paid', 'credited', 'outstanding', 'overdue'],
  scholarships: ['awards', 'satang'],
};

const filled = (v) => typeof v === 'string' && v.trim() !== '';
const text = (v) => (filled(v) ? v : null);
const yearOf = (v) => (/^\d{4}$/.test(String(v === undefined || v === null ? '' : v)) ? Number(v) : null);
const isStudent = (u) => (Array.isArray(u.roles) && u.roles.length ? u.roles.some((r) => r && r.roleId === 'student') : !u.orgUnitId && u.role === 'student');
const ageOf = (createdAt, nowMs) => {
  const days = Math.floor((nowMs - Date.parse(createdAt || '')) / DAY);
  if (!Number.isFinite(days) || days < 3) return '0-2';
  if (days < 7) return '3-6';
  if (days < 14) return '7-13';
  return '14+';
};
const cmp = (a, b) => {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
const lim = (n, d, max) => Math.max(0, Math.min(max, Math.floor(Number(n === undefined ? d : n) || 0)));

module.exports = function metricsJson({ data, persist, copy }) {
  data.metricSnapshots = data.metricSnapshots || [];
  const arr = (k) => (Array.isArray(data[k]) ? data[k] : []);
  const recordOf = () => new Map(arr('studentRecords').map((r) => [r.userId, r.open || {}]));

  const studentRows = (onlyActive) => {
    const recs = recordOf();
    return arr('users').filter((u) => isStudent(u) && (!onlyActive || u.active !== false)).map((u) => {
      const open = recs.get(u.id) || {};
      return { unitId: u.orgUnitId || null, curriculum: text(open.curriculumId), admitYear: yearOf(open['admission.year']), status: text(open.status) };
    });
  };

  const SOURCES = {
    'students.active': { agg: 'count', rows: () => studentRows(true) },
    'students.new': { agg: 'count', rows: () => studentRows(true).filter((r) => r.admitYear !== null) },
    'students.graduated': {
      agg: 'count',
      rows: () => arr('graduationApplications').filter((g) => g.status === 'approved').map((g) => ({ unitId: g.unitId || null, term: g.termId || null })),
    },
    'students.retention': {
      agg: 'ratio',
      rows: (q) => {
        const out = [];
        for (const r of studentRows(false)) {
          if (r.admitYear === null || r.status === null) continue;
          for (const after of q.after) {
            if (r.admitYear + after > q.currentYear) continue;
            out.push({ unitId: r.unitId, admitYear: r.admitYear, after, v: RETAINED.has(r.status) ? 1 : 0 });
          }
        }
        return out;
      },
    },
    'grades.distribution': {
      agg: 'count',
      rows: () => arr('grades').filter((g) => (g.status || 'current') === 'current' && filled(g.publishedAt))
        .map((g) => ({ unitId: g.unitId || null, term: g.termId || null, letter: g.letter || null })),
    },
    'standing.status': {
      agg: 'count',
      rows: () => arr('academicStanding').filter((s) => s.published === true).map((s) => ({ unitId: s.unitId || null, term: s.termId || null, status: s.status || null })),
    },
    'workflow.pending': {
      agg: 'count',
      rows: (q) => {
        const now = Date.parse(q.nowIso);
        return arr('cases').filter((c) => c.status === 'pending').map((c) => ({ unitId: c.unitId || null, type: c.type || null, age: ageOf(c.createdAt, now) }));
      },
    },
    'requests.byStatus': {
      agg: 'count',
      rows: () => {
        const home = new Map(arr('users').map((u) => [u.id, u.orgUnitId || null]));
        return arr('requests').map((r) => ({ unitId: home.has(r.userId) ? home.get(r.userId) : null, status: r.status || null }));
      },
    },
    'registration.requests': {
      agg: 'count',
      rows: () => arr('regRequests').filter((r) => r.status !== 'draft').map((r) => ({ unitId: r.unitId || null, term: r.termId || null, status: r.status || null })),
    },
    'attendance.atRisk': {
      agg: 'distinct',
      rows: () => arr('attendanceWarnings').map((w) => ({ unitId: w.unitId || null, term: w.termId || null, level: w.level || null, user: w.userId })),
    },
    'fees.totals': {
      agg: 'sum',
      rows: (q) => {
        const sums = new Map();
        for (const e of arr('feeEntries')) {
          if (!sums.has(e.invoiceId)) sums.set(e.invoiceId, { charged: 0, paid: 0, credited: 0 });
          const s = sums.get(e.invoiceId);
          const n = Number(e.amountSatang) || 0;
          if (e.bucket === 'charge') s.charged += n;
          else if (e.bucket === 'payment') s.paid -= n;
          else if (e.bucket === 'credit') s.credited -= n;
        }
        const out = [];
        for (const i of arr('feeInvoices')) {
          const s = sums.get(i.id) || { charged: 0, paid: 0, credited: 0 };
          const outstanding = s.charged - s.paid - s.credited;
          const overdue = i.status === 'issued' && outstanding > 0 && String(i.dueOn || '') < q.today ? 1 : 0;
          const values = { ...s, outstanding, overdue };
          for (const m of MEASURES.fees) out.push({ unitId: i.unitId || null, term: i.termId || null, measure: m, v: values[m] });
        }
        return out;
      },
    },
    'scholarships.awards': {
      agg: 'sum',
      rows: () => {
        const calls = new Map(arr('scholarshipCalls').map((c) => [c.id, c]));
        const out = [];
        for (const a of arr('scholarshipAwards')) {
          const c = calls.get(a.callId);
          if (a.status !== 'active' || !c) continue;
          out.push({ unitId: c.unitId || null, callStatus: c.status || null, measure: 'awards', v: 1 });
          out.push({ unitId: c.unitId || null, callStatus: c.status || null, measure: 'satang', v: Number(a.amountSatang) || 0 });
        }
        return out;
      },
    },
    'issues.open': {
      agg: 'count',
      rows: (q) => {
        const now = Date.parse(q.nowIso);
        return arr('issues').filter((i) => OPEN_ISSUES.has(i.status))
          .map((i) => ({ unitId: i.unitId || null, category: i.category || null, overdue: Date.parse(i.dueAt || '') < now ? 'yes' : 'no' }));
      },
    },
  };

  const toSnap = (s) => s && copy(s);

  return {
    async metricRows(key, q = {}) {
      const src = SOURCES[key];
      if (!src) return null;
      const by = [...new Set([...(q.by || []), ...(q.fixed || [])])];
      const scope = Array.isArray(q.unitIds) ? new Set(q.unitIds) : null;
      const buckets = Array.isArray(q.buckets) ? new Map(q.buckets) : new Map();
      const termFilter = q.termId && !by.includes('term') ? q.termId : '';
      const year = Number.isInteger(q.year) ? q.year : null;
      const groups = new Map();
      for (const r of src.rows({ ...q, after: Array.isArray(q.after) ? q.after : [], currentYear: Number(q.currentYear) || 0, today: String(q.today || ''), nowIso: q.nowIso || new Date().toISOString() })) {
        if (scope && !scope.has(r.unitId)) continue;
        if (termFilter && 'term' in r && r.term !== termFilter) continue;
        if (year !== null && 'admitYear' in r && r.admitYear !== year) continue;
        const cell = {};
        for (const d of by) cell[d] = d === 'unit' ? (buckets.get(r.unitId) || q.selected || null) : (r[d] === undefined ? null : r[d]);
        const id = JSON.stringify(by.map((d) => cell[d]));
        if (!groups.has(id)) groups.set(id, { cell, n: 0, v: 0, users: new Set() });
        const g = groups.get(id);
        g.n += 1;
        g.v += Number(r.v) || 0;
        if (src.agg === 'distinct') g.users.add(r.user);
      }
      const out = [...groups.values()].map((g) => {
        if (src.agg === 'ratio') return { ...g.cell, value: g.v, of: g.n };
        if (src.agg === 'distinct') return { ...g.cell, value: g.users.size };
        if (src.agg === 'sum') return { ...g.cell, value: g.v };
        return { ...g.cell, value: g.n };
      });
      if (!by.length && !out.length) out.push(src.agg === 'ratio' ? { value: 0, of: 0 } : { value: 0 });
      out.sort((a, b) => {
        for (const d of by) {
          const c = cmp(a[d], b[d]);
          if (c) return c;
        }
        return 0;
      });
      return out.slice(0, Number.isInteger(q.limit) ? Math.max(1, Math.min(WIDE_LIMIT, q.limit)) : ROW_LIMIT);
    },

    async saveMetricSnapshot(s) {
      const key = (x) => [x.metric, x.unitId, x.termId || '', x.byKey, x.day].join('|');
      const row = {
        metric: String(s.metric), unitId: String(s.unitId), termId: s.termId || null, byKey: String(s.byKey || ''), day: String(s.day),
        rows: copy(Array.isArray(s.rows) ? s.rows.slice(0, ROW_LIMIT) : []), computedAt: s.computedAt || new Date().toISOString(),
      };
      const at = data.metricSnapshots.findIndex((x) => key(x) === key(row));
      if (at >= 0) data.metricSnapshots[at] = { ...data.metricSnapshots[at], rows: row.rows, computedAt: row.computedAt };
      else data.metricSnapshots.push({ id: s.id || `ms_${crypto.randomUUID()}`, ...row });
      await persist();
      return toSnap(data.metricSnapshots[at >= 0 ? at : data.metricSnapshots.length - 1]);
    },

    async listMetricSnapshots({ metric, unitId, termId, byKey, from, to, limit } = {}) {
      return data.metricSnapshots
        .filter((s) => (!metric || s.metric === metric) && (!unitId || s.unitId === unitId) && (termId === undefined || (s.termId || null) === (termId || null))
          && (byKey === undefined || s.byKey === byKey) && (!from || s.day >= from) && (!to || s.day <= to))
        .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : cmp(a.id, b.id)))
        .slice(0, lim(limit, 60, SNAP_LIMIT))
        .map(toSnap);
    },

    async countMetricSnapshotsBefore({ day }) {
      return data.metricSnapshots.filter((s) => String(s.day) < day).length;
    },

    async deleteMetricSnapshotsBefore({ day, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let removed = 0;
      data.metricSnapshots = data.metricSnapshots.filter((s) => {
        if (removed >= max || !(String(s.day) < day)) return true;
        removed += 1;
        return false;
      });
      if (removed) await persist();
      return removed;
    },
  };
};
