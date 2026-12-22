'use strict';

const crypto = require('node:crypto');
const D = require('../metrics/defs');
const S = require('../metrics/suppress');
const C = require('../metrics/cube');
const money = require('../money');
const { toCsv } = require('../csv');
const { writeXlsx } = require('../imports/xlsx');

const MAX_CELLS = 20000;
const WHOLE_LIMIT = 20000;
const PREVIEW_ROWS = 50;
const GRID_LIMIT = 500;
const NONE = '\u0000';

const LABELS = {
  code: { en: 'Code', th: 'รหัส' },
  unit: { en: 'Unit', th: 'หน่วยงาน' },
  curriculum: { en: 'Curriculum', th: 'หลักสูตร' },
  admitYear: { en: 'Year of admission', th: 'ปีที่เข้าศึกษา' },
  rest: { en: 'Not in a listed unit', th: 'ไม่อยู่ในหน่วยงานที่แสดง' },
  noCurriculum: { en: 'No curriculum recorded', th: 'ไม่ระบุหลักสูตร' },
  noYear: { en: 'Not recorded', th: 'ไม่ระบุ' },
};

const keyOf = (v) => (v === null || v === undefined ? NONE : String(v));
const sum = (rows, f = 'value') => rows.reduce((n, r) => n + (Number(r[f]) || 0), 0);
const pickText = (pair, lang) => (pair && typeof pair === 'object' ? (typeof pair[lang] === 'string' && pair[lang]) || pair.en || '' : '');

function tooBig(fail, code, extra) {
  return fail(422, code, extra);
}

function bucketsOf(tree, unitId, kind) {
  const out = [];
  for (const id of tree.descendants(unitId)) {
    for (const a of tree.ancestors(id)) {
      const u = tree.byId.get(a);
      if (u && u.kind === kind) {
        out.push([id, a]);
        break;
      }
      if (a === unitId) break;
    }
  }
  return out;
}

const isAlways = (def) => Boolean(def) && def.suppress === 'always';
const hasAlways = (template) => template.columns.some((c) => isAlways(D.get(c.metric)));
const hasGuarded = (template) => template.columns.some((c) => C.guarded(D.get(c.metric)));

function partitionOf(tree, kind) {
  const out = new Map();
  for (const u of tree.list) {
    const home = tree.ancestors(u.id).find((a) => {
      const x = tree.byId.get(a);
      return x && x.kind === kind;
    });
    out.set(u.id, home || u.id);
  }
  return out;
}

function groupOf(tree, kind, bucket) {
  const u = tree.byId.get(bucket);
  return u && u.kind === kind && u.parentId ? u.parentId : bucket;
}

function belowLevel(tree, unitId, kind) {
  const home = tree.ancestors(unitId).find((a) => {
    const x = tree.byId.get(a);
    return x && x.kind === kind;
  });
  return Boolean(home) && home !== unitId;
}

function rowsWith(metrics, unitId, buckets) {
  return async (key, q = {}) => {
    const def = D.get(key);
    const by = Array.isArray(q.by) ? q.by : [];
    const out = await metrics.db.metricRows(key, {
      by, fixed: def ? def.fixed : [], unitIds: q.unitIds === undefined ? metrics.scopeOfUnit(unitId) : q.unitIds, buckets: by.includes('unit') ? buckets : null, selected: unitId,
      termId: q.termId || '', year: Number.isInteger(q.year) ? q.year : null, today: metrics.today(), nowIso: metrics.nowIso(), currentYear: Number(q.currentYear) || metrics.currentYear(),
      after: metrics.config().retentionAfter,
    });
    if (!Array.isArray(out)) throw metrics.fail(404, 'not_found');
    return out;
  };
}

function groupsOf(template) {
  const groups = new Map();
  for (const c of template.columns) {
    if (!groups.has(c.metric)) groups.set(c.metric, { def: D.get(c.metric), cols: [] });
    groups.get(c.metric).cols.push(c);
  }
  return groups;
}

async function gridsOf({ metrics, template, unitId, termId, year, k, fail }) {
  const rowDim = template.rows.by === 'none' ? null : template.rows.by;
  const tree = metrics.access.tree();
  const whole = rowDim === 'unit' && hasGuarded(template);
  const partition = whole ? partitionOf(tree, template.rows.unitKind) : null;
  const inside = tree.descendants(unitId);
  const buckets = !rowDim || rowDim !== 'unit' ? null : whole ? [...inside].map((id) => [id, partition.get(id)]) : bucketsOf(tree, unitId, template.rows.unitKind);
  const tset = await metrics.terms();
  const term = tset.list.find((t) => t.id === (termId || tset.current)) || null;
  const currentYear = metrics.yearOfTerm(term) || metrics.currentYear();
  const ctx = Object.assign(Object.create(metrics), { rows: rowsWith(metrics, unitId, buckets) });
  const rootId = tree.rootId;
  const wholeCtx = whole ? Object.assign(Object.create(metrics), { rows: rowsWith(metrics, rootId, [...partition.entries()]) }) : null;
  const grids = new Map();
  const pin = Number.isInteger(year) ? { admitYear: year } : {};
  const isBucket = (id) => partition && partition.get(id) === id;
  const nodeOf = (cube, id) => (tree.byId.get(id).kind === template.rows.unitKind ? cube.total(id) : cube.own(id));
  for (const [key, g] of groupsOf(template)) {
    const filterDims = [...new Set(g.cols.flatMap((c) => Object.keys(c.filter || {})))].filter((d) => !g.def.fixed.includes(d)).sort();
    const by = [...(rowDim ? [rowDim] : []), ...filterDims];
    const termOf = metrics.hasTerm(g.def) ? termId || '' : '';
    const cube = C.guarded(g.def) ? await metrics.cubeOf(g.def, termId || '') : null;
    if (cube && !cube.closed && (whole || rowDim !== 'unit')) {
      const list = whole ? [...inside].filter(isBucket).map((id) => [id, nodeOf(cube, id)]) : [[null, cube.total(unitId)]];
      const rows = cube.rowsOf({ list, by, pin, limit: GRID_LIMIT });
      if (rows.length >= GRID_LIMIT) throw tooBig(fail, 'too_many_rows', { metric: key });
      grids.set(key, { def: g.def, rows });
      continue;
    }
    if (whole && C.guarded(g.def)) {
      const got = await g.def.compute(wholeCtx, { unitIds: null, unitId: rootId, termId: termOf, year, by, filters: {}, currentYear });
      const raw = (Array.isArray(got) ? got : []).map((r) => ({ ...r, group: groupOf(tree, template.rows.unitKind, r.unit) }));
      if (raw.length >= WHOLE_LIMIT) throw tooBig(fail, 'too_many_rows', { metric: key });
      const out = S.apply(g.def, raw, { by: ['group', ...by], k, kindOf: metrics.kindOf, selected: rootId });
      const rows = raw.map((r, i) => ({ ...r, hidden: Boolean(out.rows[i] && out.rows[i].suppressed) })).filter((r) => inside.has(r.unit));
      if (rows.length >= GRID_LIMIT) throw tooBig(fail, 'too_many_rows', { metric: key });
      grids.set(key, { def: g.def, rows: rows.map((r) => ({ ...r, hidden: true })) });
      continue;
    }
    const got = await g.def.compute(ctx, {
      unitIds: metrics.scopeOfUnit(unitId), unitId, termId: termOf, year, by, filters: {}, currentYear,
    });
    const raw = Array.isArray(got) ? got : [];
    if (raw.length >= GRID_LIMIT) throw tooBig(fail, 'too_many_rows', { metric: key });
    const def = g.def.suppress === 'people' ? { ...g.def, suppress: 'never' } : g.def;
    const out = S.apply(def, raw, { by, k, kindOf: metrics.kindOf, selected: unitId });
    grids.set(key, { def: g.def, rows: raw.map((r, i) => ({ ...r, hidden: Boolean(cube || (out.rows[i] && out.rows[i].suppressed)) })) });
  }
  return { grids, rowDim, whole };
}

function cellOf({ col, grid, rowDim, rowKey, k }) {
  const def = grid.def;
  const filter = col.filter || {};
  const matches = (f) => (r) => (!rowDim || keyOf(r[rowDim]) === rowKey) && Object.entries(f).every(([d, v]) => String(r[d]) === String(v));
  const parts = grid.rows.filter(matches(filter));
  const hiddenIn = (list) => list.some((r) => r.hidden);
  if (def.unit === 'percent') {
    const count = sum(parts, 'count');
    const of = sum(parts, 'of');
    if (hiddenIn(parts) || of < k) return { value: null, suppressed: true };
    return { value: col.value === 'of' ? of : D.percent(count, of), suppressed: false };
  }
  if (col.value === 'percent') {
    const fixedOnly = Object.fromEntries(Object.entries(filter).filter(([d]) => def.fixed.includes(d)));
    const whole = grid.rows.filter(matches(fixedOnly));
    const of = sum(whole);
    if (hiddenIn(parts) || hiddenIn(whole) || (of > 0 && of < k)) return { value: null, suppressed: true };
    return { value: of > 0 ? D.percent(sum(parts), of) : null, suppressed: false };
  }
  if (hiddenIn(parts)) return { value: null, suppressed: true };
  return { value: sum(parts), suppressed: false };
}

function unitOf(tree, id) {
  const u = tree.byId.get(id);
  return u ? { id: u.id, kind: u.kind, code: u.code || '', name: u.name || {} } : null;
}

async function rowKeysOf({ metrics, template, unitId, grids, rowDim, whole }) {
  if (!rowDim) {
    const u = unitOf(metrics.access.tree(), unitId);
    return [{ key: NONE, code: u ? u.code : '', name: u ? u.name : {} }];
  }
  const seen = new Map();
  for (const g of grids.values()) for (const r of g.rows) if (!seen.has(keyOf(r[rowDim]))) seen.set(keyOf(r[rowDim]), r[rowDim] === undefined ? null : r[rowDim]);
  if (rowDim === 'unit') {
    const tree = metrics.access.tree();
    const inside = tree.descendants(unitId);
    const listed = tree.list.filter((u) => u.kind === template.rows.unitKind && u.active !== false && inside.has(u.id))
      .sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.code || '').localeCompare(String(b.code || '')) || (a.id < b.id ? -1 : 1));
    const out = listed.map((u) => ({ key: u.id, code: u.code || '', name: u.name || {} }));
    const have = new Set(out.map((r) => r.key));
    for (const [key, v] of seen) {
      if (have.has(key)) continue;
      const u = unitOf(tree, v);
      if (u && u.kind === template.rows.unitKind) out.push({ key, code: u.code, name: u.name });
      else out.push({ key, code: whole && u ? u.code : '', name: LABELS.rest, rest: true });
    }
    return out;
  }
  const values = [...seen.entries()].sort((a, b) => {
    const [x, y] = [a[1], b[1]];
    if (x === null) return y === null ? 0 : 1;
    if (y === null) return -1;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
  });
  if (rowDim === 'admitYear') return values.map(([key, v]) => ({ key, code: v === null ? '' : String(v), name: v === null ? LABELS.noYear : null }));
  const names = await metrics.namesFor(values.map(([, v]) => ({ curriculum: v })));
  return values.map(([key, v]) => {
    const c = v === null ? null : (names.curriculum || {})[v];
    return { key, code: c ? c.code || '' : '', name: v === null ? LABELS.noCurriculum : c ? c.name || {} : {} };
  });
}

async function buildTable({ metrics, template, unitId, termId, year, fail, limitRows = null }) {
  const k = metrics.config().minCell;
  const { grids, rowDim, whole } = await gridsOf({ metrics, template, unitId, termId, year, k, fail });
  const keys = await rowKeysOf({ metrics, template, unitId, grids, rowDim, whole });
  const cells = keys.length * template.columns.length;
  if (limitRows === null && cells > MAX_CELLS) throw tooBig(fail, 'too_many_cells', { cells, max: MAX_CELLS });
  const shown = limitRows === null ? keys : keys.slice(0, limitRows);
  const rows = shown.map((r) => ({
    key: r.key === NONE ? null : r.key, code: r.code, name: r.name, ...(r.rest ? { rest: true } : {}),
    cells: template.columns.map((col) => cellOf({ col, grid: grids.get(col.metric), rowDim, rowKey: r.key, k })),
  }));
  const columns = template.columns.map((c) => {
    const def = grids.get(c.metric).def;
    const base = D.unitOf(def, (c.filter || {}).measure);
    return { key: c.key, header: c.header, metric: c.metric, value: c.value, unit: c.value === 'percent' || (base === 'percent' && c.value !== 'of') ? 'percent' : base === 'percent' ? 'people' : base };
  });
  return { k, rowDim, labelKind: rowDim === 'unit' ? 'unit' : rowDim || 'unit', columns, rows, total: keys.length, cells, maxCells: MAX_CELLS, overLimit: cells > MAX_CELLS, more: keys.length > shown.length };
}

function labelHeaders(table, lang) {
  const kind = table.labelKind;
  if (kind === 'admitYear') return [pickText(LABELS.admitYear, lang)];
  return [pickText(LABELS.code, lang), pickText(kind === 'curriculum' ? LABELS.curriculum : LABELS.unit, lang)];
}

function fileRows(table, { lang, currency }) {
  const header = [...labelHeaders(table, lang), ...table.columns.map((c) => {
    const h = pickText(c.header, lang);
    return c.unit === 'satang' ? `${h} (${currency})` : c.unit === 'percent' ? `${h} (%)` : h;
  })];
  const rows = table.rows.map((r) => {
    const label = table.labelKind === 'admitYear' ? [r.name ? pickText(r.name, lang) : r.code] : [r.code, pickText(r.name, lang)];
    return [...label, ...r.cells.map((cell, i) => {
      if (cell.suppressed) return `<${table.k}`;
      if (cell.value === null || cell.value === undefined) return '';
      if (table.columns[i].unit === 'satang' && Number.isSafeInteger(cell.value)) return { number: money.plain(cell.value), decimals: 2 };
      return typeof cell.value === 'number' && Number.isFinite(cell.value) ? cell.value : String(cell.value);
    })];
  });
  return { header, rows };
}

function fileOf(table, { template, lang, currency }) {
  const { header, rows } = fileRows(table, { lang, currency });
  if (template.format === 'xlsx') {
    const body = writeXlsx([{ name: template.code, rows: [header, ...rows] }], { typed: true });
    return { body, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  }
  return { body: Buffer.from(toCsv(header, rows, { typed: true }), 'utf8'), mime: 'text/csv; charset=utf-8', ext: 'csv' };
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

module.exports = {
  buildTable, fileOf, fileRows, sha256, bucketsOf, partitionOf, groupOf, belowLevel, hasAlways, isAlways, MAX_CELLS, PREVIEW_ROWS, LABELS,
};
