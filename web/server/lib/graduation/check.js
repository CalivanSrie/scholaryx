'use strict';

const { sha256 } = require('../grades/digest');

const LOCK = '-LOCK-';
const MAX_ATTEMPTS = 8;
const toC = (credits) => Math.round(Number(credits) * 10);
const toP = (points) => Math.round(Number(points) * 100);

function floorDiv(a, b) {
  let q = Math.floor(a / b);
  if (q * b > a) q -= 1;
  if ((q + 1) * b <= a) q += 1;
  return q;
}

const gpaOf = (pc, cg, d) => (cg === 0 ? null : floorDiv(pc * 10 ** d, cg * 100) / 10 ** d);
const truncate = (n, d) => (n === null ? null : Math.floor(n * 10 ** d + 1e-7) / 10 ** d);
const zero = () => ({ ca: 0, cs: 0, cw: 0, cg: 0, pc: 0, csOwn: 0 });
const add = (a, b) => ({ ca: a.ca + b.ca, cs: a.cs + b.cs, cw: a.cw + b.cw, cg: a.cg + b.cg, pc: a.pc + b.pc, csOwn: a.csOwn + b.csOwn });

function placement(curriculum, rules) {
  const byCode = new Map((curriculum.courses || []).map((c) => [c.courseCode, c.categoryKey]));
  const alias = new Map();
  for (const e of rules.equivalents || []) {
    if (!byCode.has(e.courseCode)) continue;
    for (const other of e.equals || []) if (!byCode.has(other) && !alias.has(other)) alias.set(other, e.courseCode);
  }
  return (code) => {
    if (byCode.has(code)) return { code, categoryKey: byCode.get(code) };
    if (alias.has(code)) return { code: alias.get(code), categoryKey: byCode.get(alias.get(code)) };
    return null;
  };
}

function digestOf({ curriculumId, rulesVersion, rows, transfers, tests }) {
  return sha256({
    curriculumId,
    rulesVersion: Number(rulesVersion) || 0,
    rows: rows.map((r) => [r.courseCode, r.termId, r.locked ? LOCK : r.letter || '', Number(r.credits) || 0])
      .sort((a, b) => (a.join('|') < b.join('|') ? -1 : a.join('|') > b.join('|') ? 1 : 0)),
    transfers: transfers.map((t) => [t.courseCode, Number(t.credits) || 0]).sort((a, b) => (a.join('|') < b.join('|') ? -1 : 1)),
    tests: (tests || []).map((t) => [t.typeKey, t.passed === true]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  });
}

function compute({
  curriculum, courseInfo = new Map(), rules, rows = [], inProgress = [], transfers = [], tests = null, activities = null, gpax = null, decimals = 2, repeat = 'latest',
  math, termOrder = new Map(), yearOfStudy = null,
}) {
  const d = decimals === 3 ? 3 : 2;
  const place = placement(curriculum, rules);
  const groups = new Map();
  const groupOf = (code, placed) => {
    const key = placed ? placed.code : code;
    if (!groups.has(key)) groups.set(key, { courseCode: key, categoryKey: placed ? placed.categoryKey : null, inCurriculum: Boolean(placed), rows: [], waiting: 0, transfer: 0 });
    return groups.get(key);
  };
  for (const c of curriculum.courses || []) groupOf(c.courseCode, { code: c.courseCode, categoryKey: c.categoryKey });
  for (const r of rows) groupOf(r.courseCode, place(r.courseCode)).rows.push(r);
  for (const e of inProgress) groupOf(e.courseCode, place(e.courseCode)).waiting += toC(e.credits);
  for (const t of transfers) groupOf(t.courseCode, place(t.courseCode)).transfer += toC(t.credits);

  const freeKey = Object.entries(rules.categories || {}).find(([, v]) => v && v.free)?.[0] || null;
  const courses = [];
  const notCounted = [];
  let hiddenOutside = 0;
  const ownSums = new Map();
  for (const g of groups.values()) {
    const placedRows = g.rows.map((r) => ({ ...r, id: r.gradeId, courseCode: g.courseCode, order: termOrder.has(r.termId) ? termOrder.get(r.termId) : 0 }));
    const marked = math.markRepeats(placedRows, repeat);
    let ca = 0;
    let cs = 0;
    let cw = g.waiting;
    let cg = 0;
    let pc = 0;
    for (const r of marked) {
      const c = toC(r.credits);
      if (r.locked) {
        cw += c;
        continue;
      }
      if (r.letter === 'I' && r.repeat !== 'superseded') cw += c;
      if (r.repeat === 'superseded') continue;
      if (r.gpa || r.earn) ca += c;
      if (r.earnCounted === true) cs += c;
      if (r.gpa && r.points !== null && r.points !== undefined) {
        cg += c;
        pc += toP(r.points) * c;
      }
    }
    const csOwn = cs;
    cs += g.transfer;
    const scored = g.rows.filter((r) => !r.locked && r.points !== null && r.points !== undefined).map((r) => Number(r.points));
    const attempts = [...g.rows].sort((a, b) => (termOrder.get(a.termId) || 0) - (termOrder.get(b.termId) || 0) || String(a.gradeId).localeCompare(String(b.gradeId)))
      .slice(0, MAX_ATTEMPTS).map((r) => ({ letter: r.locked ? LOCK : r.letter || '', termId: r.termId }));
    let categoryKey = g.categoryKey;
    if (!g.inCurriculum) categoryKey = freeKey && (cs > 0 || cw > 0) ? freeKey : null;
    const info = courseInfo.get(g.courseCode) || {};
    const course = {
      categoryKey, courseCode: g.courseCode, name: info.name || { en: g.courseCode, th: g.courseCode },
      credits: info.credits !== undefined ? Number(info.credits) : g.rows.length ? Number(g.rows[0].credits) : 0, creditPattern: info.creditPattern || '',
      ca: ca / 10, cs: cs / 10, cw: cw / 10, cg: cg / 10, pt: pc / 1000, avg: scored.length ? truncate(scored.reduce((a, b) => a + b, 0) / scored.length, d) : null,
      max: scored.length ? Math.max(...scored) : null, attempts, transferred: g.transfer / 10, inCurriculum: g.inCurriculum,
    };
    if (!categoryKey) {
      if (g.rows.length || g.transfer) notCounted.push(course);
      hiddenOutside += g.rows.filter((r) => r.locked).reduce((n, r) => n + toC(r.credits), 0);
      continue;
    }
    courses.push(course);
    const s = ownSums.get(categoryKey) || zero();
    ownSums.set(categoryKey, add(s, { ca, cs, cw, cg, pc, csOwn }));
  }

  const meta = new Map((curriculum.categories || []).map((c) => [c.key, c]));
  const childrenOf = new Map();
  for (const key of meta.keys()) {
    const parent = (rules.categories[key] || {}).parentKey || null;
    const at = parent && meta.has(parent) ? parent : null;
    if (!childrenOf.has(at)) childrenOf.set(at, []);
    childrenOf.get(at).push(key);
  }
  const ordered = (list) => [...(list || [])].sort((a, b) => ((rules.categories[a] || {}).order || 99) - ((rules.categories[b] || {}).order || 99) || a.localeCompare(b));
  const outside = new Set(rules.outsideMajor || []);
  const major = zero();
  const build = (key, prefix, i, inMajor) => {
    const number = prefix ? `${prefix}.${i + 1}` : String(i + 1);
    const here = inMajor && !outside.has(key);
    const own = ownSums.get(key) || zero();
    if (here) Object.assign(major, add(major, own));
    const children = ordered(childrenOf.get(key)).map((k, j) => build(k, number, j, here));
    const sums = children.reduce((acc, ch) => add(acc, ch.sums), own);
    const r = rules.categories[key] || {};
    const minCredits = Number((meta.get(key) || {}).minCredits) || 0;
    const gpa = gpaOf(sums.pc, sums.cg, d);
    const passed = sums.cs >= toC(minCredits) && (r.minGpa === null || r.minGpa === undefined || (gpa !== null && gpa >= r.minGpa)) && children.every((c) => c.passed);
    return {
      key, number, name: (meta.get(key) || {}).name || { en: key, th: key }, credits: minCredits, ca: sums.ca / 10, cs: sums.cs / 10, cw: sums.cw / 10, cg: sums.cg / 10,
      pt: sums.pc / 1000, gpa, minGpa: r.minGpa === undefined ? null : r.minGpa, free: r.free === true, passed, children, sums,
    };
  };
  const tree = ordered(childrenOf.get(null)).map((k, i) => build(k, '', i, true));
  const strip = (n) => {
    const { sums, ...rest } = n;
    return { ...rest, children: n.children.map(strip) };
  };
  const total = tree.reduce((acc, n) => add(acc, n.sums), zero());
  const totalCredits = Number(curriculum.totalCredits) || 0;
  const testLines = Array.isArray(tests) ? tests.map((t) => ({ typeKey: t.typeKey, name: t.name, passed: t.passed === true })) : null;
  const minGpax = Number(rules.minGpax);
  const gpaxOk = gpax !== null && gpax !== undefined && gpax >= minGpax;
  const categoriesOk = tree.every((n) => n.passed);
  const creditsOk = total.cs >= toC(totalCredits);
  const testsOk = !testLines || testLines.every((t) => t.passed);
  const activityOk = !activities || activities.passed === true;
  const passed = categoriesOk && creditsOk && gpaxOk && testsOk && activityOk && total.cw === 0 && hiddenOutside === 0;
  const registered = courses.reduce((n, c) => n + toC(c.ca) + toC(c.cw), 0);
  return {
    summary: {
      passed,
      credits: { total: totalCredits, registered: registered / 10, passed: total.cs / 10, waiting: (total.cw + hiddenOutside) / 10, missing: Math.max(0, toC(totalCredits) - total.cs) / 10, ok: creditsOk },
      tests: testLines,
      activities: activities ? { required: activities.required, done: activities.done, passed: activities.passed === true, ...(activities.code ? { code: activities.code } : {}) } : null,
      years: { maxYears: rules.maxYears, normalYears: rules.normalYears, yearOfStudy },
      gpax: { min: minGpax, actual: gpax === undefined ? null : gpax, passed: gpaxOk },
      major: { registered: major.ca / 10, passed: major.csOwn / 10, gpa: gpaOf(major.pc, major.cg, d) },
      categoriesPassed: categoriesOk,
    },
    categories: tree.map(strip),
    courses: courses.sort((a, b) => String(a.categoryKey).localeCompare(String(b.categoryKey)) || a.courseCode.localeCompare(b.courseCode)),
    notCounted,
    digest: digestOf({ curriculumId: curriculum.id, rulesVersion: rules.version, rows, transfers, tests: testLines }),
  };
}

function honoursOf({ gpax, rows = [], transfers = [], yearOfStudy = null, normalYears = 4, settings }) {
  const h = settings || {};
  if (gpax === null || gpax === undefined) return null;
  if (!h.allowTransfer && transfers.length) return null;
  if (h.noFOrU && rows.some((r) => r.letter === 'U' || (r.gpa && !r.earn && !r.locked))) return null;
  if (h.noRepeat) {
    const seen = new Set();
    for (const r of rows.filter((x) => x.register)) {
      if (seen.has(r.courseCode)) return null;
      seen.add(r.courseCode);
    }
  }
  if (h.withinNormalYears && yearOfStudy !== null && yearOfStudy > normalYears) return null;
  if (gpax >= h.first) return 'first';
  if (gpax >= h.second) return 'second';
  return null;
}

module.exports = { compute, honoursOf, digestOf, placement, LOCK };
