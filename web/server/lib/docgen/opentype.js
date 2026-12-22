'use strict';

const u16 = (b, o) => b.readUInt16BE(o);
const i16 = (b, o) => b.readInt16BE(o);

function coverage(b, o) {
  const map = new Map();
  const format = u16(b, o);
  if (format === 1) {
    const n = u16(b, o + 2);
    for (let i = 0; i < n; i++) map.set(u16(b, o + 4 + i * 2), i);
  } else if (format === 2) {
    const n = u16(b, o + 2);
    for (let i = 0; i < n; i++) {
      const r = o + 4 + i * 6;
      const start = u16(b, r);
      const end = u16(b, r + 2);
      const index = u16(b, r + 4);
      for (let g = start; g <= end; g++) map.set(g, index + g - start);
    }
  }
  return map;
}

function classDef(b, o) {
  const map = new Map();
  if (!o) return map;
  const format = u16(b, o);
  if (format === 1) {
    const start = u16(b, o + 2);
    const n = u16(b, o + 4);
    for (let i = 0; i < n; i++) map.set(start + i, u16(b, o + 6 + i * 2));
  } else if (format === 2) {
    const n = u16(b, o + 2);
    for (let i = 0; i < n; i++) {
      const r = o + 4 + i * 6;
      const cls = u16(b, r + 4);
      for (let g = u16(b, r); g <= u16(b, r + 2); g++) map.set(g, cls);
    }
  }
  return map;
}

const classOf = (map, gid) => map.get(gid) || 0;

function readGdef(b, o) {
  const empty = { glyphClass: new Map(), markClass: new Map(), markSets: [] };
  if (o === null) return empty;
  const out = {
    glyphClass: classDef(b, u16(b, o + 4) ? o + u16(b, o + 4) : 0),
    markClass: classDef(b, u16(b, o + 10) ? o + u16(b, o + 10) : 0),
    markSets: [],
  };
  const minor = u16(b, o + 2);
  if (minor >= 2 && u16(b, o + 12)) {
    const at = o + u16(b, o + 12);
    const n = u16(b, at + 2);
    for (let i = 0; i < n; i++) out.markSets.push(coverage(b, at + b.readUInt32BE(at + 4 + i * 4)));
  }
  return out;
}

function lookupRecords(b, o, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ seq: u16(b, o + i * 4), lookup: u16(b, o + i * 4 + 2) });
  return out;
}

function valueRecord(b, o, format) {
  const v = { xPla: 0, yPla: 0, xAdv: 0, yAdv: 0 };
  let at = o;
  for (const [bit, key] of [[1, 'xPla'], [2, 'yPla'], [4, 'xAdv'], [8, 'yAdv']]) {
    if (format & bit) {
      v[key] = i16(b, at);
      at += 2;
    }
  }
  for (const bit of [0x10, 0x20, 0x40, 0x80]) if (format & bit) at += 2;
  return v;
}

const valueSize = (format) => {
  let n = 0;
  for (let bit = 1; bit <= 0x80; bit <<= 1) if (format & bit) n += 2;
  return n;
};

const anchor = (b, o) => ({ x: i16(b, o + 2), y: i16(b, o + 4) });

function anchorArray(b, o, classCount) {
  const n = u16(b, o);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const row = [];
    for (let c = 0; c < classCount; c++) {
      const off = u16(b, o + 2 + (i * classCount + c) * 2);
      row.push(off ? anchor(b, o + off) : null);
    }
    rows.push(row);
  }
  return rows;
}

function markArray(b, o) {
  const n = u16(b, o);
  const out = [];
  for (let i = 0; i < n; i++) out.push({ cls: u16(b, o + 2 + i * 4), anchor: anchor(b, o + u16(b, o + 4 + i * 4)) });
  return out;
}

function contextSubtable(b, o, type) {
  const format = u16(b, o);
  if (type === 'context') {
    if (format === 1 || format === 2) {
      const cov = coverage(b, o + u16(b, o + 2));
      const classes = format === 2 ? classDef(b, o + u16(b, o + 4)) : null;
      const setCount = u16(b, o + (format === 2 ? 6 : 4));
      const sets = [];
      for (let s = 0; s < setCount; s++) {
        const so = u16(b, o + (format === 2 ? 8 : 6) + s * 2);
        if (!so) {
          sets.push([]);
          continue;
        }
        const at = o + so;
        const rules = [];
        for (let r = 0; r < u16(b, at); r++) {
          const ro = at + u16(b, at + 2 + r * 2);
          const glyphCount = u16(b, ro);
          const substCount = u16(b, ro + 2);
          const input = [];
          for (let k = 0; k < glyphCount - 1; k++) input.push(u16(b, ro + 4 + k * 2));
          rules.push({ backtrack: [], input, lookahead: [], records: lookupRecords(b, ro + 4 + (glyphCount - 1) * 2, substCount) });
        }
        sets.push(rules);
      }
      return { kind: 'rules', format, cov, classes: classes && { input: classes }, sets };
    }
    if (format === 3) {
      const glyphCount = u16(b, o + 2);
      const substCount = u16(b, o + 4);
      const input = [];
      for (let k = 0; k < glyphCount; k++) input.push(coverage(b, o + u16(b, o + 6 + k * 2)));
      return { kind: 'coverages', backtrack: [], input, lookahead: [], records: lookupRecords(b, o + 6 + glyphCount * 2, substCount) };
    }
    return null;
  }
  if (format === 1 || format === 2) {
    const cov = coverage(b, o + u16(b, o + 2));
    const classes = format === 2 ? {
      backtrack: classDef(b, o + u16(b, o + 4)), input: classDef(b, o + u16(b, o + 6)), lookahead: classDef(b, o + u16(b, o + 8)),
    } : null;
    const head = format === 2 ? 10 : 4;
    const setCount = u16(b, o + head);
    const sets = [];
    for (let s = 0; s < setCount; s++) {
      const so = u16(b, o + head + 2 + s * 2);
      if (!so) {
        sets.push([]);
        continue;
      }
      const at = o + so;
      const rules = [];
      for (let r = 0; r < u16(b, at); r++) {
        let ro = at + u16(b, at + 2 + r * 2);
        const read = () => {
          const n = u16(b, ro);
          const list = [];
          for (let k = 0; k < n; k++) list.push(u16(b, ro + 2 + k * 2));
          ro += 2 + n * 2;
          return list;
        };
        const backtrack = read();
        const inputCount = u16(b, ro);
        const input = [];
        for (let k = 0; k < inputCount - 1; k++) input.push(u16(b, ro + 2 + k * 2));
        ro += 2 + (inputCount - 1) * 2;
        const lookahead = read();
        const substCount = u16(b, ro);
        rules.push({ backtrack, input, lookahead, records: lookupRecords(b, ro + 2, substCount) });
      }
      sets.push(rules);
    }
    return { kind: 'rules', format, cov, classes, sets };
  }
  if (format === 3) {
    let at = o + 2;
    const readCovs = () => {
      const n = u16(b, at);
      const list = [];
      for (let k = 0; k < n; k++) list.push(coverage(b, o + u16(b, at + 2 + k * 2)));
      at += 2 + n * 2;
      return list;
    };
    const backtrack = readCovs();
    const input = readCovs();
    const lookahead = readCovs();
    const substCount = u16(b, at);
    return { kind: 'coverages', backtrack, input, lookahead, records: lookupRecords(b, at + 2, substCount) };
  }
  return null;
}

function gsubSubtable(b, o, type) {
  const format = u16(b, o);
  if (type === 1) {
    const cov = coverage(b, o + u16(b, o + 2));
    if (format === 1) return { type, cov, delta: i16(b, o + 4) };
    const subs = [];
    for (let i = 0; i < u16(b, o + 4); i++) subs.push(u16(b, o + 6 + i * 2));
    return { type, cov, subs };
  }
  if (type === 2) {
    const cov = coverage(b, o + u16(b, o + 2));
    const seqs = [];
    for (let i = 0; i < u16(b, o + 4); i++) {
      const so = o + u16(b, o + 6 + i * 2);
      const list = [];
      for (let k = 0; k < u16(b, so); k++) list.push(u16(b, so + 2 + k * 2));
      seqs.push(list);
    }
    return { type, cov, seqs };
  }
  if (type === 4) {
    const cov = coverage(b, o + u16(b, o + 2));
    const sets = [];
    for (let i = 0; i < u16(b, o + 4); i++) {
      const so = o + u16(b, o + 6 + i * 2);
      const ligs = [];
      for (let k = 0; k < u16(b, so); k++) {
        const lo = so + u16(b, so + 2 + k * 2);
        const comps = [];
        for (let c = 0; c < u16(b, lo + 2) - 1; c++) comps.push(u16(b, lo + 4 + c * 2));
        ligs.push({ glyph: u16(b, lo), comps });
      }
      sets.push(ligs);
    }
    return { type, cov, sets };
  }
  if (type === 5 || type === 6) {
    const sub = contextSubtable(b, o, type === 5 ? 'context' : 'chain');
    return sub && { type: 'ctx', ...sub };
  }
  return null;
}

function gposSubtable(b, o, type) {
  const format = u16(b, o);
  if (type === 1) {
    const cov = coverage(b, o + u16(b, o + 2));
    const vf = u16(b, o + 4);
    if (format === 1) return { type, cov, value: valueRecord(b, o + 6, vf) };
    const size = valueSize(vf);
    const values = [];
    for (let i = 0; i < u16(b, o + 6); i++) values.push(valueRecord(b, o + 8 + i * size, vf));
    return { type, cov, values };
  }
  if (type === 2) {
    const cov = coverage(b, o + u16(b, o + 2));
    const vf1 = u16(b, o + 4);
    const vf2 = u16(b, o + 6);
    const s1 = valueSize(vf1);
    const s2 = valueSize(vf2);
    if (format === 1) {
      const sets = [];
      for (let i = 0; i < u16(b, o + 8); i++) {
        const so = o + u16(b, o + 10 + i * 2);
        const pairs = new Map();
        for (let k = 0; k < u16(b, so); k++) {
          const r = so + 2 + k * (2 + s1 + s2);
          pairs.set(u16(b, r), { v1: valueRecord(b, r + 2, vf1), v2: valueRecord(b, r + 2 + s1, vf2) });
        }
        sets.push(pairs);
      }
      return { type, format, cov, sets, vf2 };
    }
    const c1 = classDef(b, o + u16(b, o + 8));
    const c2 = classDef(b, o + u16(b, o + 10));
    const n1 = u16(b, o + 12);
    const n2 = u16(b, o + 14);
    const matrix = [];
    for (let i = 0; i < n1; i++) {
      const row = [];
      for (let k = 0; k < n2; k++) {
        const r = o + 16 + (i * n2 + k) * (s1 + s2);
        row.push({ v1: valueRecord(b, r, vf1), v2: valueRecord(b, r + s1, vf2) });
      }
      matrix.push(row);
    }
    return { type, format, cov, c1, c2, matrix, vf2 };
  }
  if (type === 4 || type === 6) {
    const markCov = coverage(b, o + u16(b, o + 2));
    const baseCov = coverage(b, o + u16(b, o + 4));
    const classCount = u16(b, o + 6);
    return { type, markCov, baseCov, marks: markArray(b, o + u16(b, o + 8)), bases: anchorArray(b, o + u16(b, o + 10), classCount) };
  }
  if (type === 5) {
    const markCov = coverage(b, o + u16(b, o + 2));
    const ligCov = coverage(b, o + u16(b, o + 4));
    const classCount = u16(b, o + 6);
    const lo = o + u16(b, o + 10);
    const ligs = [];
    for (let i = 0; i < u16(b, lo); i++) ligs.push(anchorArray(b, lo + u16(b, lo + 2 + i * 2), classCount));
    return { type, markCov, ligCov, marks: markArray(b, o + u16(b, o + 8)), ligs };
  }
  if (type === 7 || type === 8) {
    const sub = contextSubtable(b, o, type === 7 ? 'context' : 'chain');
    return sub && { type: 'ctx', ...sub };
  }
  return null;
}

function readTable(b, o, isGpos) {
  const scriptList = o + u16(b, o + 4);
  const featureList = o + u16(b, o + 6);
  const lookupList = o + u16(b, o + 8);
  const scripts = new Map();
  for (let i = 0; i < u16(b, scriptList); i++) {
    const r = scriptList + 2 + i * 6;
    const tag = b.toString('latin1', r, r + 4);
    const so = scriptList + u16(b, r + 4);
    const dl = u16(b, so);
    if (!dl) continue;
    const lo = so + dl;
    const features = [];
    const required = u16(b, lo + 2);
    if (required !== 0xffff) features.push(required);
    for (let k = 0; k < u16(b, lo + 4); k++) features.push(u16(b, lo + 6 + k * 2));
    scripts.set(tag, features);
  }
  const features = [];
  for (let i = 0; i < u16(b, featureList); i++) {
    const r = featureList + 2 + i * 6;
    const fo = featureList + u16(b, r + 4);
    const lookups = [];
    for (let k = 0; k < u16(b, fo + 2); k++) lookups.push(u16(b, fo + 4 + k * 2));
    features.push({ tag: b.toString('latin1', r, r + 4), lookups });
  }
  const lookups = [];
  for (let i = 0; i < u16(b, lookupList); i++) {
    const lo = lookupList + u16(b, lookupList + 2 + i * 2);
    let type = u16(b, lo);
    const flag = u16(b, lo + 2);
    const count = u16(b, lo + 4);
    const subs = [];
    for (let k = 0; k < count; k++) {
      let so = lo + u16(b, lo + 6 + k * 2);
      let t = type;
      if ((isGpos && type === 9) || (!isGpos && type === 7)) {
        t = u16(b, so + 2);
        so += b.readUInt32BE(so + 4);
      }
      const sub = isGpos ? gposSubtable(b, so, t) : gsubSubtable(b, so, t);
      if (sub) subs.push(sub);
    }
    if ((isGpos && type === 9) || (!isGpos && type === 7)) type = -1;
    const markSet = flag & 0x10 ? u16(b, lo + 6 + count * 2) : -1;
    lookups.push({ flag, subs, markSet });
  }
  return { scripts, features, lookups };
}

function readLayout(buf, tables) {
  const at = (tag) => (tables[tag] ? tables[tag].offset : null);
  const safe = (fn, fallback) => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const gdef = safe(() => readGdef(buf, at('GDEF')), readGdef(buf, null));
  const gsub = at('GSUB') === null ? null : safe(() => readTable(buf, at('GSUB'), false), null);
  const gpos = at('GPOS') === null ? null : safe(() => readTable(buf, at('GPOS'), true), null);
  return { gdef, gsub, gpos };
}

function lookupsFor(table, scriptTags, featureTags) {
  if (!table) return [];
  let indices = null;
  for (const tag of scriptTags) {
    if (table.scripts.has(tag)) {
      indices = table.scripts.get(tag);
      break;
    }
  }
  if (!indices) return [];
  const out = new Set();
  for (const fi of indices) {
    const f = table.features[fi];
    if (f && featureTags.includes(f.tag)) f.lookups.forEach((l) => out.add(l));
  }
  return [...out].sort((a, b) => a - b);
}

module.exports = { readLayout, lookupsFor, classOf };
