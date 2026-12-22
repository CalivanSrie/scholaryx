'use strict';

const KEY = /^[a-z][a-zA-Z0-9]{1,30}(\.[a-zA-Z0-9]{1,30}){1,2}$/;
const DIM = /^[a-z][a-zA-Z0-9]{1,30}$/;
const UNITS = ['people', 'percent', 'cases', 'satang'];
const SUPPRESS = ['always', 'people', 'never'];
const BASE_RIGHT = 'dashboard.view';

const registry = new Map();

const plainName = (n) => n && typeof n === 'object' && typeof n.en === 'string' && n.en.trim() !== '' && typeof n.th === 'string';

function defineMetric(def) {
  const d = def || {};
  if (!KEY.test(String(d.key || ''))) throw new Error(`metrics: bad key "${d.key}"`);
  if (registry.has(d.key)) throw new Error(`metrics: "${d.key}" is already defined`);
  if (d.feature !== null && d.feature !== undefined && typeof d.feature !== 'string') throw new Error(`metrics: ${d.key} feature`);
  if (!plainName(d.name)) throw new Error(`metrics: ${d.key} name`);
  if (!UNITS.includes(d.unit)) throw new Error(`metrics: ${d.key} unit`);
  if (!SUPPRESS.includes(d.suppress)) throw new Error(`metrics: ${d.key} suppress`);
  if (!Array.isArray(d.dims) || !d.dims.length || d.dims.some((x) => !DIM.test(String(x)))) throw new Error(`metrics: ${d.key} dims`);
  if (typeof d.compute !== 'function') throw new Error(`metrics: ${d.key} compute`);
  const extra = Array.isArray(d.rights) ? d.rights.filter((r) => typeof r === 'string' && r && r !== BASE_RIGHT) : [];
  const fixed = Array.isArray(d.fixed) ? d.fixed.filter((x) => DIM.test(String(x)) && !d.dims.includes(x)) : [];
  const measures = Array.isArray(d.measures) ? d.measures.map(String) : [];
  const measureUnits = d.measureUnits && typeof d.measureUnits === 'object' ? d.measureUnits : {};
  for (const [m, u] of Object.entries(measureUnits)) if (!measures.includes(m) || !UNITS.includes(u) || u === 'percent') throw new Error(`metrics: ${d.key} measure unit ${m}`);
  const out = Object.freeze({
    key: d.key,
    feature: d.feature || null,
    rights: Object.freeze([BASE_RIGHT, ...new Set(extra)]),
    name: Object.freeze({ en: d.name.en, th: d.name.th || d.name.en }),
    unit: d.unit,
    dims: Object.freeze([...new Set(d.dims)]),
    fixed: Object.freeze(fixed),
    measures: Object.freeze(measures),
    measureUnits: Object.freeze({ ...measureUnits }),
    views: Object.freeze((Array.isArray(d.views) ? d.views : []).filter((v) => Array.isArray(v) && v.length && v.every((x) => d.dims.includes(x))).map((v) => Object.freeze([...v]))),
    dimFeatures: Object.freeze({ ...(d.dimFeatures || {}) }),
    suppress: d.suppress,
    compute: d.compute,
    tile: typeof d.tile === 'function' ? d.tile : null,
    tilePin: typeof d.tilePin === 'function' ? d.tilePin : null,
  });
  registry.set(out.key, out);
  return out;
}

const get = (key) => registry.get(key) || null;
const unitOf = (def, measure) => (def && measure !== undefined && measure !== null && Object.prototype.hasOwnProperty.call(def.measureUnits || {}, String(measure)) ? def.measureUnits[String(measure)] : def ? def.unit : null);
const list = () => [...registry.values()];

const L = (en, th) => ({ en, th });
const RECORD_DIMS = { curriculum: 'studentRecords', admitYear: 'studentRecords', status: 'studentRecords' };
const sum = (rows, f = 'value') => rows.reduce((n, r) => n + (Number(r[f]) || 0), 0);
const measureTile = (measure) => (rows) => ({ value: sum(rows.filter((r) => r.measure === measure)) });
const percent = (count, of) => (of > 0 ? Math.round((1000 * count) / of) / 10 : null);

const plain = (key) => (ctx, q) => ctx.rows(key, q);

function builtIns() {
  if (registry.has('students.active')) return;
  defineMetric({ key: 'students.active', feature: 'academics', rights: [], name: L('Active students', 'นักศึกษาปัจจุบัน'), unit: 'people', dims: ['unit', 'curriculum', 'admitYear', 'status'], dimFeatures: RECORD_DIMS, suppress: 'people', compute: plain('students.active') });
  defineMetric({
    key: 'students.new', feature: 'studentRecords', rights: [], name: L('New students this year', 'นักศึกษาใหม่ปีนี้'), unit: 'people', dims: ['unit', 'admitYear'], suppress: 'people',
    compute: (ctx, q) => ctx.rows('students.new', { ...q, year: Number.isInteger(q.year) ? q.year : (q.by || []).includes('admitYear') ? null : q.currentYear || ctx.currentYear() }),
  });
  defineMetric({ key: 'students.graduated', feature: 'graduation', rights: [], name: L('Graduates', 'ผู้สำเร็จการศึกษา'), unit: 'people', dims: ['unit', 'term'], suppress: 'people', compute: plain('students.graduated') });
  defineMetric({
    key: 'students.retention', feature: 'studentRecords', rights: [], name: L('Retention rate', 'อัตราคงอยู่'), unit: 'percent', dims: ['unit', 'admitYear'], fixed: ['after'], views: [['admitYear']], suppress: 'people',
    compute: async (ctx, q) => (await ctx.rows('students.retention', q)).map((r) => ({ ...r, count: r.value, value: percent(r.value, r.of) })),
    tile: (rows, o) => {
      const first = (o.after || [])[0];
      const picked = rows.filter((r) => r.after === first);
      const of = sum(picked, 'of');
      const count = sum(picked, 'count');
      return { value: percent(count, of), of, count };
    },
    tilePin: (o) => ({ after: (o.after || [])[0] }),
  });
  defineMetric({ key: 'grades.distribution', feature: 'grades', rights: [], name: L('Grade distribution', 'การกระจายเกรด'), unit: 'cases', dims: ['unit', 'term', 'letter'], views: [['letter']], suppress: 'always', compute: plain('grades.distribution') });
  defineMetric({ key: 'standing.status', feature: 'academicStanding', rights: [], name: L('Academic standing', 'สถานภาพทางวิชาการ'), unit: 'people', dims: ['unit', 'term', 'status'], suppress: 'always', compute: plain('standing.status') });
  defineMetric({ key: 'workflow.pending', feature: 'workflow', rights: [], name: L('Pending work', 'งานค้าง'), unit: 'cases', dims: ['unit', 'type', 'age'], views: [['age']], suppress: 'never', compute: plain('workflow.pending') });
  defineMetric({ key: 'requests.byStatus', feature: 'requests', rights: [], name: L('Document requests', 'คำร้องขอเอกสาร'), unit: 'cases', dims: ['status'], suppress: 'never', compute: plain('requests.byStatus') });
  defineMetric({ key: 'registration.requests', feature: 'registration', rights: [], name: L('Registration requests', 'คำขอลงทะเบียน'), unit: 'cases', dims: ['unit', 'term', 'status'], suppress: 'never', compute: plain('registration.requests') });
  defineMetric({ key: 'attendance.atRisk', feature: 'attendance', rights: [], name: L('Students at risk from absences', 'นักศึกษาเสี่ยงจากการขาดเรียน'), unit: 'people', dims: ['unit', 'term', 'level'], suppress: 'people', compute: plain('attendance.atRisk') });
  defineMetric({
    key: 'fees.totals', feature: 'fees', rights: ['fees.view'], name: L('Fees', 'ค่าธรรมเนียม'), unit: 'satang', dims: ['unit', 'term'], fixed: ['measure'],
    measures: ['charged', 'paid', 'credited', 'outstanding', 'overdue'], measureUnits: { overdue: 'cases' }, suppress: 'never', compute: plain('fees.totals'), tile: measureTile('outstanding'),
  });
  defineMetric({
    key: 'scholarships.awards', feature: 'scholarships', rights: ['scholarships.manage'], name: L('Scholarship awards', 'ผลการให้ทุน'), unit: 'people', dims: ['unit', 'callStatus'], fixed: ['measure'],
    measures: ['awards', 'satang'], measureUnits: { satang: 'satang' }, suppress: 'people', compute: plain('scholarships.awards'), tile: measureTile('awards'),
  });
  defineMetric({ key: 'issues.open', feature: 'issues', rights: ['issues.manage'], name: L('Open problem reports', 'เรื่องแจ้งปัญหาที่ยังไม่ปิด'), unit: 'cases', dims: ['unit', 'category', 'overdue'], suppress: 'never', compute: plain('issues.open') });
}

function tileOf(def, rows, o = {}) {
  if (def.tile) return def.tile(rows, o);
  const out = { value: sum(rows) };
  if (rows.some((r) => r.of !== undefined)) out.of = sum(rows, 'of');
  return out;
}

module.exports = { defineMetric, get, list, builtIns, tileOf, percent, unitOf, BASE_RIGHT, UNITS, SUPPRESS };
