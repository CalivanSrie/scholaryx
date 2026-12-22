'use strict';

const D = require('./defs');

const STAR = '\u0000*';
const ROWS = 500;
const has = (o, d) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, d) && o[d] !== undefined;
const cmp = (a, b) => {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
const LIMIT = 20000;

const guarded = (def) => Boolean(def) && (def.suppress === 'always' || def.unit === 'percent');

function dimsOf(def, dims) {
  return [...new Set([...dims, ...def.fixed])].filter((d) => d !== 'unit' && d !== 'term' && d !== 'measure');
}

function assignment(dims, row, pin = {}) {
  return dims.map((d) => {
    if (row && Object.prototype.hasOwnProperty.call(row, d)) return row[d] === undefined ? null : row[d];
    if (pin && Object.prototype.hasOwnProperty.call(pin, d) && pin[d] !== undefined) return pin[d];
    return STAR;
  });
}

function closed(dims) {
  return { dims, closed: true, hidden: () => true, total: (id) => `T:${id}`, own: (id) => `T:${id}`, rows: () => [] };
}

function build({ def, rows, tree, k, dims }) {
  const percent = def.unit === 'percent';
  const internal = (id) => (tree.children.get(id) || []).length > 0;
  const total = (id) => `T:${id}`;
  const own = (id) => (internal(id) ? `O:${id}` : `T:${id}`);
  const nodes = new Map();
  const cellOf = (node, a) => {
    if (!nodes.has(node)) nodes.set(node, new Map());
    const m = nodes.get(node);
    const key = JSON.stringify(a);
    if (!m.has(key)) m.set(key, { node, a, key, value: 0, of: 0, test: 0, hidden: false });
    return m.get(key);
  };
  const first = def.measures[0];
  const fixedBits = dims.reduce((n, d, i) => (def.fixed.includes(d) ? n | (1 << i) : n), 0);
  const masks = 1 << dims.length;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (def.measures.length && r.measure !== undefined && r.measure !== first) continue;
    const unit = tree.byId.has(r.unit) ? r.unit : tree.rootId;
    if (!unit) continue;
    const full = dims.map((d) => (r[d] === undefined ? null : r[d]));
    const value = percent ? Number(r.count === undefined ? r.value : r.count) || 0 : Number(r.value) || 0;
    const of = percent ? Number(r.of) || 0 : 0;
    if (!value && !of) continue;
    const targets = [...(internal(unit) ? [`O:${unit}`] : []), ...tree.ancestors(unit).map(total)];
    for (let mask = 0; mask < masks; mask += 1) {
      if (mask & fixedBits) continue;
      const a = full.map((v, i) => (mask & (1 << i) ? STAR : v));
      for (const t of targets) {
        const c = cellOf(t, a);
        c.value += value;
        c.of += of;
      }
    }
  }
  for (const m of nodes.values()) {
    for (const c of m.values()) {
      c.test = percent ? c.of : c.value;
      if (percent) c.hidden = c.of > 0 && c.of < k;
      else if (def.suppress === 'always') c.hidden = c.value > 0 && c.value < k;
    }
  }
  const lines = [];
  const tiers = [];
  for (const [node, m] of nodes) {
    const groups = new Map();
    for (const c of m.values()) {
      c.a.forEach((v, i) => {
        if (v === STAR || fixedBits & (1 << i)) return;
        const margin = c.a.map((x, j) => (j === i ? STAR : x));
        const id = `${i}|${JSON.stringify(margin)}`;
        if (!groups.has(id)) groups.set(id, { margin: m.get(JSON.stringify(margin)) || null, parts: [] });
        groups.get(id).parts.push(c);
      });
    }
    lines.push(...groups.values());
    if (!node.startsWith('T:')) continue;
    const id = node.slice(2);
    if (!internal(id)) continue;
    const below = [`O:${id}`, ...(tree.children.get(id) || []).map(total)].map((n) => nodes.get(n)).filter(Boolean);
    for (const [key, margin] of m) tiers.push({ margin, parts: below.map((x) => x.get(key)).filter(Boolean) });
  }
  const order = (x, y) => x.test - y.test || (x.node < y.node ? -1 : x.node > y.node ? 1 : x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
  const free = (c) => !c.hidden && c.test > 0;
  const sweep = (list) => {
    let changed = false;
    for (const line of list) {
      const all = line.margin ? [line.margin, ...line.parts] : line.parts;
      if (all.length < 2 || all.filter((c) => c.hidden).length !== 1) continue;
      const next = line.parts.filter(free).sort(order)[0] || (line.margin && free(line.margin) ? line.margin : null);
      if (next) {
        next.hidden = true;
        changed = true;
      }
    }
    return changed;
  };
  let again = true;
  while (again) {
    while (sweep(tiers));
    again = sweep(lines);
  }
  const hidden = (node, a) => {
    const m = nodes.get(node);
    const c = m && m.get(JSON.stringify(a));
    return Boolean(c && c.hidden);
  };
  const rowsOf = ({ list, by, pin = {}, limit = ROWS }) => {
    const named = [...by, ...def.fixed].filter((d) => d !== 'unit' && d !== 'measure');
    const want = dims.map((d) => (has(pin, d) ? { is: pin[d] } : named.includes(d) ? { any: true } : { is: STAR }));
    const byUnit = by.includes('unit');
    const out = [];
    for (const [u, node] of list) {
      const m = nodes.get(node);
      if (!m) continue;
      for (const c of m.values()) {
        if (!c.a.every((v, i) => (want[i].any ? v !== STAR : v === want[i].is))) continue;
        const row = byUnit ? { unit: u } : {};
        for (const d of named) if (dims.includes(d)) row[d] = c.a[dims.indexOf(d)];
        if (percent) Object.assign(row, { value: D.percent(c.value, c.of), of: c.of, count: c.value });
        else row.value = c.value;
        row.hidden = c.hidden;
        out.push(row);
      }
    }
    const order = [...(byUnit ? ['unit'] : []), ...named];
    out.sort((a, b) => {
      for (const d of order) {
        const c = cmp(a[d], b[d]);
        if (c) return c;
      }
      return 0;
    });
    return out.slice(0, limit);
  };
  const rowsAt = ({ unitId, by, pin = {}, children = [] }) => rowsOf({
    list: by.includes('unit') ? [[unitId, own(unitId)], ...children.map((c) => [c, total(c)])] : [[null, total(unitId)]], by, pin,
  });
  return { dims, closed: false, hidden, total, own, rows: rowsAt, rowsOf };
}

module.exports = { STAR, LIMIT, guarded, dimsOf, assignment, build, closed };
