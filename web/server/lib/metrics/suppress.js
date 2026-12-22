'use strict';

const LOW_KINDS = new Set(['department', 'program']);
const PASSES = 20;

const positive = (n) => typeof n === 'number' && n > 0;

function cellsOf(def, rows, by) {
  const cellDims = [...new Set([...by, ...def.fixed])].filter((d) => d !== 'measure');
  const first = def.measures[0] || null;
  const cells = new Map();
  for (const r of rows) {
    const id = JSON.stringify(cellDims.map((d) => (r[d] === undefined ? null : r[d])));
    if (!cells.has(id)) cells.set(id, { id, dims: Object.fromEntries(cellDims.map((d) => [d, r[d] === undefined ? null : r[d]])), rows: [], test: 0, hidden: false });
    const c = cells.get(id);
    c.rows.push(r);
    if (def.unit === 'percent') c.test = Number(r.of) || 0;
    else if (!first || r.measure === first) c.test = Number(r.value) || 0;
  }
  return { cellDims, cells: [...cells.values()] };
}

function apply(def, rows, { by = [], k = 5, kindOf = () => '', selected = '' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const percent = def.unit === 'percent';
  const { cellDims, cells } = cellsOf(def, list, by);
  const counted = by.filter((d) => !def.fixed.includes(d)).length;
  const low = (c) => LOW_KINDS.has(kindOf(cellDims.includes('unit') ? c.dims.unit : selected));
  const primary = (c) => {
    if (percent) return c.test < k;
    if (!positive(c.test) || c.test >= k) return false;
    if (def.suppress === 'always') return true;
    if (def.suppress === 'people') return counted >= 2 && low(c);
    return false;
  };
  for (const c of cells) c.hidden = primary(c);
  if (cells.some((c) => c.hidden) && cellDims.length) {
    for (let pass = 0; pass < PASSES; pass += 1) {
      let changed = false;
      for (const d of cellDims) {
        const lines = new Map();
        for (const c of cells) {
          const id = JSON.stringify(cellDims.filter((x) => x !== d).map((x) => c.dims[x]));
          if (!lines.has(id)) lines.set(id, []);
          lines.get(id).push(c);
        }
        for (const line of lines.values()) {
          if (line.length < 2 || line.filter((c) => c.hidden).length !== 1) continue;
          const next = line.filter((c) => !c.hidden && positive(c.test)).sort((a, b) => a.test - b.test || (a.id < b.id ? -1 : 1))[0];
          if (next) {
            next.hidden = true;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  }
  const hiddenIds = new Set(cells.filter((c) => c.hidden).map((c) => c.id));
  const out = list.map((r) => {
    const id = JSON.stringify(cellDims.map((d) => (r[d] === undefined ? null : r[d])));
    const { count, ...rest } = r;
    if (!hiddenIds.has(id)) return { ...rest, suppressed: false };
    return { ...rest, value: null, ...(rest.of !== undefined ? { of: null } : {}), suppressed: true };
  });
  return { rows: out, suppressed: hiddenIds.size > 0 };
}

function tile(def, t, k) {
  const of = t.of === undefined ? undefined : Number(t.of) || 0;
  let hidden = false;
  if (def.unit === 'percent') hidden = of === undefined || of < k;
  else if (def.suppress === 'always') hidden = positive(t.value) && t.value < k;
  if (hidden) return { value: null, ...(of !== undefined ? { of: null } : {}), suppressed: true };
  return { value: t.value === undefined ? null : t.value, ...(of !== undefined ? { of } : {}), suppressed: false };
}

module.exports = { apply, tile, LOW_KINDS };
