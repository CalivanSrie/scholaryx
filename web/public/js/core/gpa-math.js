const P = 100;
const C = 10;

const toP = (points) => Math.round(Number(points) * P);
const toC = (credits) => Math.round(Number(credits) * C);

function floorDiv(a, b) {
  let q = Math.floor(a / b);
  if (q * b > a) q -= 1;
  if ((q + 1) * b <= a) q += 1;
  return q;
}

function ceilDiv(a, b) {
  return -floorDiv(-a, b);
}

export function truncate(n, d = 2) {
  const x = Number(n);
  if (!Number.isFinite(x)) return null;
  const f = 10 ** d;
  const scaled = Math.round(Math.abs(x) * f * 1e6) / 1e6;
  return (Math.sign(x) * Math.floor(scaled)) / f;
}

const counts = (row) => row && !row.locked;
const inChoice = (row) => counts(row) && (row.gpa === true || row.earn === true);
const hasPoints = (row) => row.points !== null && row.points !== undefined;
const rankOf = (row) => (hasPoints(row) ? toP(row.points) : -1);
const orderOf = (row) => [Number(row.order) || 0, String(row.publishedAt || ''), String(row.id || row.gradeId || '')];

function later(a, b) {
  const x = orderOf(a);
  const y = orderOf(b);
  if (x[0] !== y[0]) return x[0] > y[0];
  if (x[1] !== y[1]) return x[1] > y[1];
  return x[2] > y[2];
}

export function markRepeats(rows, repeat = 'latest') {
  const out = rows.map((r) => ({ ...r, repeat: 'counted', earnCounted: counts(r) && r.earn === true }));
  const groups = new Map();
  out.forEach((r, i) => {
    if (!inChoice(r)) return;
    const key = String(r.courseCode || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    if (repeat === 'all') {
      const earning = list.filter((i) => out[i].earn === true);
      let keep = -1;
      for (const i of earning) if (keep < 0 || later(out[i], out[keep])) keep = i;
      for (const i of earning) out[i].earnCounted = i === keep;
      continue;
    }
    const failTop = Math.max(-1, ...list.filter((i) => hasPoints(out[i]) && out[i].earn !== true).map((i) => rankOf(out[i])));
    const best = (r) => (!hasPoints(r) && r.earn === true ? failTop + 0.5 : rankOf(r));
    let keep = list[0];
    for (const i of list.slice(1)) {
      const a = out[i];
      const b = out[keep];
      if (repeat === 'best') {
        if (best(a) > best(b) || (best(a) === best(b) && later(a, b))) keep = i;
      } else if (later(a, b)) keep = i;
    }
    for (const i of list) {
      if (i === keep) continue;
      out[i].repeat = 'superseded';
      out[i].earnCounted = false;
    }
  }
  return out;
}

export function summarize(rows, opts = {}) {
  const d = opts.decimals === 3 ? 3 : 2;
  const marked = opts.marked ? rows : markRepeats(rows, opts.repeat || 'latest');
  let register = 0;
  let earn = 0;
  let ca = 0;
  let pc = 0;
  for (const r of marked) {
    const c = toC(r.credits);
    if (!Number.isFinite(c) || c < 0) continue;
    if (r.register === true) register += c;
    if (!counts(r) || r.repeat === 'superseded') continue;
    if (r.earnCounted === true || (r.earnCounted === undefined && r.earn === true)) earn += c;
    if (r.gpa === true && r.points !== null && r.points !== undefined) {
      ca += c;
      pc += toP(r.points) * c;
    }
  }
  const f = 10 ** d;
  return {
    register: register / C,
    earn: earn / C,
    ca: ca / C,
    gp: floorDiv(pc * f, P * C) / f,
    gpa: ca === 0 ? null : floorDiv(pc * f, ca * P) / f,
  };
}

const TERM_ID = /^([0-9]{4})-([a-z0-9]{1,8})$/;
const termKey = (id) => TERM_ID.exec(String(id));

function compareTermIds(a, b) {
  const x = termKey(a);
  const y = termKey(b);
  return (Number(x[1]) - Number(y[1])) || x[2].localeCompare(y[2], 'en', { numeric: true });
}

export function cumulative(termsInOrder, rows, opts = {}) {
  const known = termsInOrder.map((t) => (typeof t === 'string' ? t : t.termId || t.id));
  const seen = new Set(known);
  const extra = [...new Set(rows.map((r) => String(r.termId)).filter((id) => !seen.has(id)))];
  const list = [...known];
  for (const id of extra.filter((x) => termKey(x)).sort(compareTermIds)) {
    const at = list.findIndex((k) => !termKey(k) || compareTermIds(k, id) > 0);
    list.splice(at < 0 ? list.length : at, 0, id);
  }
  list.push(...extra.filter((x) => !termKey(x)).sort());
  const order = new Map(list.map((id, i) => [id, i]));
  const placed = rows.map((r) => ({ ...r, order: order.get(String(r.termId)) }));
  const repeat = opts.repeat || 'latest';
  const all = markRepeats(placed, repeat);
  const ids = [...order.keys()].filter((id) => placed.some((r) => r.termId === id));
  return ids.map((termId) => {
    const idx = order.get(termId);
    const mine = placed.filter((r) => r.termId === termId);
    const upTo = placed.filter((r) => r.order <= idx);
    return {
      termId,
      rows: all.filter((r) => r.termId === termId),
      term: summarize(mine, { ...opts, repeat }),
      cumulative: summarize(upTo, { ...opts, repeat }),
    };
  });
}

export function courseTotal(components, scores) {
  if (!Array.isArray(components) || !components.length) return null;
  let sum = 0;
  for (const c of components) {
    const s = scores ? scores[c.id] : undefined;
    if (s === null || s === undefined || s === '' || !Number.isFinite(Number(s))) return null;
    sum += (Number(s) / Number(c.max)) * Number(c.weight);
  }
  return Math.round(sum * 100 + 1e-7) / 100;
}

export function cutoffOf(entry, cutoffs) {
  const v = cutoffs && cutoffs[entry.letter];
  return v === undefined || v === null ? entry.min : Number(v);
}

export function proposeLetter(total, cutoffs, scale, mode = 'letter') {
  if (total === null || total === undefined || !Number.isFinite(Number(total))) return null;
  const t = Number(total);
  if (mode === 'su') {
    const s = cutoffs && cutoffs.S !== undefined && cutoffs.S !== null ? Number(cutoffs.S) : 50;
    return t >= s ? 'S' : 'U';
  }
  const list = (scale || []).filter((e) => e.gpa === true && e.points !== null && e.points !== undefined).sort((a, b) => toP(b.points) - toP(a.points));
  for (const e of list) {
    const cut = cutoffOf(e, cutoffs);
    if (cut !== null && cut !== undefined && cut <= t) return e.letter;
  }
  return null;
}

export function maxPointsOf(scale) {
  const list = (scale || []).filter((e) => e.gpa === true && e.points !== null && e.points !== undefined).map((e) => Number(e.points));
  return list.length ? Math.max(...list) : 0;
}

export function lowestPassingOf(scale) {
  const list = (scale || []).filter((e) => e.gpa === true && e.earn === true && e.points !== null && e.points !== undefined).map((e) => Number(e.points));
  return list.length ? Math.min(...list) : 0;
}

export function neededAverage({ ca, gp, remaining, target, scale, decimals = 2 }) {
  const d = decimals === 3 ? 3 : 2;
  const f = 10 ** d;
  const c = toC(ca || 0);
  const r = toC(remaining || 0);
  const g = Math.round(Number(gp || 0) * 1000);
  const t = Math.round(Number(target) * 10000);
  const m = toP(maxPointsOf(scale));
  const low = lowestPassingOf(scale);
  if (r <= 0) {
    const now = c > 0 ? floorDiv(g * f, c * P) / f : null;
    return { needed: null, state: now !== null && now >= Number(target) ? 'already' : 'impossible', maxPossible: now };
  }
  const needed = ceilDiv((t * (c + r) - 100 * g) * f, 10000 * r) / f;
  const maxPossible = floorDiv((g + m * r) * f, P * (c + r)) / f;
  if (needed > m / P) return { needed, state: 'impossible', maxPossible };
  if (needed <= low) return { needed, state: 'already', maxPossible };
  return { needed, state: 'possible', maxPossible };
}

