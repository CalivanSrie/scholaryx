'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const DAY = 864e5;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const NAME_MARK = 'Marker Student 50317';
const GPA_MARK = 3.917;
const copy = (v) => JSON.parse(JSON.stringify(v));

function metricsFixture(units, extra = {}) {
  const users = [];
  const studentRecords = [];
  let n = 0;
  const student = (unitId, { year = 2024, status = 'studying', curriculum = 'cur_dash_a', active = true, name = '' } = {}) => {
    n += 1;
    const id = `dash_s${n}`;
    users.push({ id, studentId: `d${String(n).padStart(4, '0')}`, name: name || `Dash Student ${n}`, role: 'student', orgUnitId: unitId, active, roles: [{ roleId: 'student', scopeUnitId: unitId }] });
    studentRecords.push({ userId: id, open: { curriculumId: curriculum, 'admission.year': year, status }, sealed: '', version: 1 });
    return id;
  };
  const dept = [];
  for (let i = 0; i < 8; i += 1) dept.push(student(units.dept.id, { year: 2024, name: i === 0 ? NAME_MARK : '' }));
  dept.push(student(units.dept.id, { year: 2024, status: 'leave' }));
  for (let i = 0; i < 3; i += 1) dept.push(student(units.dept.id, { year: 2025 }));
  dept.push(student(units.dept.id, { year: 2024, status: 'resigned', active: false }));
  const far = [student(units.dept2.id, { year: 2025, curriculum: 'cur_dash_b' }), student(units.dept2.id, { year: 2025, curriculum: 'cur_dash_b' }), student(units.dept2.id, { year: 2025, curriculum: 'cur_dash_b', status: 'dismissed' })];
  users.push({ id: 'dash_teacher', studentId: 't1', name: 'Dash Teacher', role: 'teacher', orgUnitId: units.dept.id, active: true, roles: [{ roleId: 'teacher', scopeUnitId: units.dept.id }] });
  const grades = [];
  const letters = { A: 6, B: 3, C: 7, D: 1 };
  let g = 0;
  for (const [letter, count] of Object.entries(letters)) {
    for (let i = 0; i < count; i += 1) {
      g += 1;
      grades.push({ id: `dg${g}`, userId: dept[g % dept.length], termId: '2569-1', sectionId: '2569-1|EX101|01', courseCode: `EX1${g}`, unitId: units.dept.id, letter, status: 'current', publishedAt: ago(3), gpa: GPA_MARK });
    }
  }
  grades.push({ id: 'dg_hidden', userId: dept[0], termId: '2569-1', courseCode: 'EX900', unitId: units.dept.id, letter: 'A', status: 'current', publishedAt: null });
  grades.push({ id: 'dg_void', userId: dept[1], termId: '2569-1', courseCode: 'EX901', unitId: units.dept.id, letter: 'F', status: 'void', publishedAt: ago(9) });
  grades.push({ id: 'dg_old', userId: dept[1], termId: '2568-2', courseCode: 'EX902', unitId: units.dept.id, letter: 'B', status: 'current', publishedAt: ago(90) });
  const academicStanding = [
    ...dept.slice(0, 10).map((u) => ({ userId: u, termId: '2569-1', unitId: units.dept.id, status: 'normal', gpax: GPA_MARK, published: true })),
    ...dept.slice(10, 12).map((u) => ({ userId: u, termId: '2569-1', unitId: units.dept.id, status: 'probation', gpax: GPA_MARK, published: true })),
    { userId: far[0], termId: '2569-1', unitId: units.dept2.id, status: 'retire', gpax: GPA_MARK, published: false },
  ];
  const cases = [
    { id: 'dc1', type: 'records.change', unitId: units.dept.id, status: 'pending', createdAt: ago(1), title: { en: NAME_MARK } },
    { id: 'dc2', type: 'records.change', unitId: units.dept.id, status: 'pending', createdAt: ago(5) },
    { id: 'dc3', type: 'grades.sheet', unitId: units.dept.id, status: 'pending', createdAt: ago(20) },
    { id: 'dc4', type: 'grades.sheet', unitId: units.dept2.id, status: 'approved', createdAt: ago(20) },
  ];
  const requests = [
    { id: 'dr1', userId: dept[0], status: 'submitted', note: NAME_MARK }, { id: 'dr2', userId: dept[1], status: 'submitted' }, { id: 'dr3', userId: far[0], status: 'approved' },
  ];
  const regRequests = [
    ...dept.slice(0, 4).map((u, i) => ({ id: `drr${i}`, userId: u, termId: '2569-1', status: 'pending', unitId: units.dept.id })),
    { id: 'drr_draft', userId: dept[5], termId: '2569-1', status: 'draft', unitId: units.dept.id },
  ];
  const attendanceWarnings = [
    { sectionId: 'a', userId: dept[0], level: 'warn', termId: '2569-1', unitId: units.dept.id },
    { sectionId: 'b', userId: dept[0], level: 'warn', termId: '2569-1', unitId: units.dept.id },
    { sectionId: 'b', userId: dept[1], level: 'limit', termId: '2569-1', unitId: units.dept.id },
  ];
  const feeInvoices = [
    { id: 'di1', studentId: dept[0], unitId: units.dept.id, termId: '2569-1', status: 'issued', totalSatang: 1234567, dueOn: '2000-01-01' },
    { id: 'di2', studentId: dept[1], unitId: units.dept.id, termId: '2569-1', status: 'issued', totalSatang: 50000, dueOn: '2000-01-01' },
    { id: 'di3', studentId: far[0], unitId: units.dept2.id, termId: '2569-1', status: 'issued', totalSatang: 70000, dueOn: '2999-01-01' },
  ];
  const feeEntries = [
    { id: 'de1', invoiceId: 'di1', bucket: 'charge', amountSatang: 1234567 }, { id: 'de2', invoiceId: 'di1', bucket: 'payment', amountSatang: -400000 },
    { id: 'de3', invoiceId: 'di2', bucket: 'charge', amountSatang: 50000 }, { id: 'de4', invoiceId: 'di2', bucket: 'payment', amountSatang: -30000 }, { id: 'de5', invoiceId: 'di2', bucket: 'credit', amountSatang: -20000 },
    { id: 'de6', invoiceId: 'di3', bucket: 'charge', amountSatang: 70000 },
  ];
  const scholarshipCalls = [{ id: 'dsc1', unitId: units.fac.id, status: 'announced' }];
  const scholarshipAwards = [
    { id: 'dsa1', callId: 'dsc1', studentId: dept[0], amountSatang: 1000000, status: 'active' }, { id: 'dsa2', callId: 'dsc1', studentId: dept[1], amountSatang: 1000000, status: 'active' },
    { id: 'dsa3', callId: 'dsc1', studentId: dept[2], amountSatang: 1000000, status: 'withdrawn' },
  ];
  const issues = [
    { id: 'di_1', unitId: units.dept.id, category: 'it', status: 'new', dueAt: ago(1), title: NAME_MARK }, { id: 'di_2', unitId: units.dept.id, category: 'it', status: 'in_progress', dueAt: ago(-3) },
    { id: 'di_3', unitId: units.dept.id, category: 'it', status: 'closed', dueAt: ago(9) },
  ];
  const graduationApplications = [
    { id: 'dga1', userId: dept[2], termId: '2569-1', unitId: units.dept.id, status: 'approved' }, { id: 'dga2', userId: dept[3], termId: '2569-1', unitId: units.dept.id, status: 'approved' },
    { id: 'dga3', userId: dept[4], termId: '2569-1', unitId: units.dept.id, status: 'pending' },
  ];
  return {
    users, studentRecords, grades, academicStanding, cases, requests, regRequests, attendanceWarnings, feeInvoices, feeEntries, scholarshipCalls, scholarshipAwards, issues, graduationApplications, ...extra,
  };
}

async function dashboardWorld(root) {
  const w = await examWorld(root);
  const { db, access, ids, units } = w;
  const role = (id, permissions) => db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await role('dash_view', ['dashboard.view']);
  await role('dash_all', ['dashboard.view', 'fees.view', 'scholarships.manage', 'issues.manage']);
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `dv${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.dashRoot = await person('Dash Root', [{ roleId: 'dash_all', scopeUnitId: units.top.id }], units.top.id);
  ids.dashFac = await person('Dash Faculty', [{ roleId: 'dash_view', scopeUnitId: units.fac.id }], units.fac.id);
  ids.dashFar = await person('Dash Far', [{ roleId: 'dash_view', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.dashDept = await person('Dash Department', [{ roleId: 'dash_view', scopeUnitId: units.dept.id }], units.dept.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const data = metricsFixture(units);
  const store = require('../../server/db/adapters/metrics-json')({ data, persist: async () => {}, copy });
  const calls = [];
  db.metricRows = async (key, query) => {
    calls.push(key);
    return store.metricRows(key, query);
  };
  db.saveMetricSnapshot = store.saveMetricSnapshot;
  db.listMetricSnapshots = store.listMetricSnapshots;
  const routes = [];
  const ctx = { ...w.ctx, jobs: null, auth: { listSessions: () => [] } };
  require('../../server/api/dashboard').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.split(/(:\w+)/).map((part) => {
      if (!/^:\w+$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      keys.push(part.slice(1));
      return '([^/]+)';
    }).join('')}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const sent = { head: null, body: null };
    const res = { writeHead: (status, head) => { sent.status = status; sent.head = head; }, end: (b) => { sent.body = b; } };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: 200, sent };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const x = require('../../server/lib/metrics').forCtx(ctx);
  const warnings = [];
  x.log = { warn: (m) => warnings.push(m), error() {}, log() {} };
  return { ...w, x, call, data, store, calls, warnings, routeCtx: ctx };
}

const tileOf = (out, key) => out.tiles.find((t) => t.metric === key);

async function dashboardChecks({ check, root }) {
  const w = await dashboardWorld(root);
  const { x, ids, user, units, refused, audits, call, calls, data, off, store } = w;
  try {
    await check('dashboard: the root view counts every built-in metric on the fixture with one aggregate query each, published grades only', async () => {
      calls.length = 0;
      const out = await x.overview(await user('dashRoot'), q());
      assert.equal(out.unit.id, units.top.id);
      assert.equal(out.term, '2569-1');
      const keys = out.tiles.map((t) => t.metric);
      assert.deepEqual(keys.slice().sort(), ['attendance.atRisk', 'fees.totals', 'grades.distribution', 'issues.open', 'registration.requests', 'requests.byStatus', 'scholarships.awards',
        'standing.status', 'students.active', 'students.graduated', 'students.new', 'students.retention', 'workflow.pending']);
      for (const k of new Set(calls)) assert.equal(calls.filter((c) => c === k).length, 1, `${k} computed once`);
      assert.equal(tileOf(out, 'students.active').value, 15);
      assert.equal(tileOf(out, 'students.new').value, 0, 'nobody was admitted in 2026');
      assert.equal(tileOf(out, 'students.graduated').value, 2);
      assert.equal(tileOf(out, 'grades.distribution').value, 17);
      assert.equal(tileOf(out, 'standing.status').value, 12);
      assert.equal(tileOf(out, 'workflow.pending').value, 3);
      assert.equal(tileOf(out, 'requests.byStatus').value, 3);
      assert.equal(tileOf(out, 'registration.requests').value, 4);
      assert.equal(tileOf(out, 'attendance.atRisk').value, 2);
      assert.equal(tileOf(out, 'fees.totals').value, 834567 + 70000);
      assert.equal(tileOf(out, 'scholarships.awards').value, 2);
      assert.equal(tileOf(out, 'issues.open').value, 2);
      const ret = tileOf(out, 'students.retention');
      assert.deepEqual([ret.value, ret.of, ret.suppressed], [87.5, 16, false]);
      assert.ok(out.metrics.every((m) => m.name.en && Array.isArray(m.dims)));
    });

    await check('dashboard: breakdowns group by the child units, letters, ages and measures; small cells are hidden as "fewer than k", never 0', async () => {
      const root = await user('dashRoot');
      const grades = await x.detail(await x.prepare(root, 'grades.distribution', q({ by: 'letter' })));
      assert.deepEqual(grades.rows.map((r) => [r.letter, r.value]), [['A', 6], ['B', null], ['C', 7], ['D', null]]);
      assert.equal(grades.suppressed, true);
      assert.ok(grades.rows.filter((r) => r.suppressed).every((r) => r.value === null));
      const byUnit = await x.detail(await x.prepare(root, 'students.active', q()));
      assert.deepEqual(byUnit.rows.map((r) => [r.unit, r.value]), [[units.campus.id, 15]]);
      assert.equal(byUnit.names.unit[units.campus.id].code, 'ex-campus');
      const fac = await x.detail(await x.prepare(root, 'students.active', q({ unitId: units.campus.id })));
      assert.deepEqual(fac.rows.map((r) => [r.unit, r.value]).sort(), [[units.fac.id, 12], [units.fac2.id, 3]].sort());
      const ages = await x.detail(await x.prepare(root, 'workflow.pending', q({ by: 'age' })));
      assert.deepEqual(ages.rows.map((r) => [r.age, r.value]), [['0-2', 1], ['14+', 1], ['3-6', 1]]);
      const fees = await x.detail(await x.prepare(root, 'fees.totals', q()));
      const m = Object.fromEntries(fees.rows.map((r) => [r.measure, r.value]));
      assert.deepEqual(m, { charged: 1354567, credited: 20000, outstanding: 904567, overdue: 1, paid: 430000 });
      const status = await x.detail(await x.prepare(root, 'students.active', q({ by: 'status,admitYear', unitId: units.dept.id })));
      assert.ok(status.rows.some((r) => r.suppressed), 'two dimensions below faculty level hide small cells');
      const retention = await x.detail(await x.prepare(root, 'students.retention', q({ by: 'admitYear' })));
      assert.deepEqual(retention.rows.map((r) => [r.admitYear, r.after, r.value, r.of]), [[2024, 1, 90, 10], [2024, 2, 90, 10], [2025, 1, 83.3, 6]]);
      assert.ok(retention.rows.every((r) => !('count' in r)));
    });

    await check('dashboard: a metric needs dashboard.view and its extra right over the unit; units outside scope are 404; people without the right get 403', async () => {
      const fac = await x.overview(await user('dashFac'), q());
      assert.equal(fac.unit.id, units.fac.id);
      const keys = fac.tiles.map((t) => t.metric);
      for (const k of ['fees.totals', 'scholarships.awards', 'issues.open']) assert.ok(!keys.includes(k), `${k} needs its own right`);
      assert.equal(tileOf(fac, 'students.active').value, 12);
      await refused(x.prepare(await user('dashFac'), 'fees.totals', q()), 'not_found', 404);
      await refused(x.overview(await user('dashFac'), q({ unitId: units.fac2.id })), 'not_found', 404);
      await refused(x.overview(await user('dashFac'), q({ unitId: units.top.id })), 'not_found', 404);
      await refused(x.prepare(await user('dashFar'), 'students.active', q({ unitId: units.dept.id })), 'not_found', 404);
      await refused(x.overview(await user('teacher'), q()), 'forbidden', 403);
      await refused(x.overview(await user('admin'), q()), 'forbidden', 403);
      const dept = await x.overview(await user('dashDept'), q());
      assert.equal(dept.unit.id, units.dept.id);
      assert.deepEqual(dept.units.map((u) => u.id), [units.dept.id]);
      await refused(x.prepare(await user('dashRoot'), 'no.such', q()), 'not_found', 404);
      await refused(x.prepare(await user('dashRoot'), 'students.active', q({ by: 'letter' })), 'invalid_fields', 400);
      await refused(x.prepare(await user('dashRoot'), 'students.active', q({ termId: '2999-9' })), 'not_found', 404);
      assert.deepEqual((await call('GET', '/api/dashboard', { user: await user('dashRoot') })).status, 200);
      const held = { ...(await user('dashFac')), active: false };
      await refused(x.overview(held, q()), 'forbidden', 403);
    });

    await check('dashboard: custom breakdowns are limited to 20 an hour per person, the default view is not', async () => {
      const u = await user('dashDept');
      for (let i = 0; i < 20; i += 1) assert.equal((await call('GET', '/api/dashboard/metrics/students.active', { user: u, query: { by: 'status' } })).status, 200);
      const over = await call('GET', '/api/dashboard/metrics/students.active', { user: u, query: { by: 'status' } });
      assert.equal(over.code, 'too_many_breakdowns');
      assert.equal(over.status, 429);
      assert.equal((await call('GET', '/api/dashboard/metrics/students.active', { user: u })).status, 200);
    });

    await check('dashboard: the CSV holds the same suppressed rows, is audited with the metric and unit only, and is not cached', async () => {
      audits.length = 0;
      const r = await call('GET', '/api/dashboard/metrics/grades.distribution.csv', { user: await user('dashRoot'), query: { by: 'letter' } });
      assert.equal(r.status, 200);
      assert.equal(r.sent.head['Cache-Control'], 'no-store');
      const text = r.sent.body.toString('utf8');
      assert.match(text, /"letter","value","suppressed"/);
      assert.match(text, /"B","","yes"/);
      assert.ok(!text.includes('"B","0"'));
      const a = audits.find((e) => e.action === 'dashboard_exported');
      assert.equal(a.name, `metric=grades.distribution unit=${units.top.id} rows=4`);
    });

    await check('dashboard: the snapshot job stores the default views of the root, campuses and faculties, bounded per run by its cursor, a full pass at most once an hour', async () => {
      x.perRun = 10;
      const total = x.pairs().length;
      assert.equal(total, 13 * x.snapUnits().length);
      assert.ok(x.snapUnits().includes(units.fac.id) && x.snapUnits().includes(units.campus.id) && !x.snapUnits().includes(units.dept.id));
      const first = await x.runCompute();
      assert.deepEqual([first.saved, first.next, first.done], [10, 10, false]);
      assert.deepEqual({ day: x.cursor().day, next: x.cursor().next }, { day: x.today(), next: 10 });
      let last = first;
      for (let i = 0; i < 10 && !last.done; i += 1) last = await x.runCompute();
      assert.equal(last.done, true);
      assert.equal(data.metricSnapshots.length, total);
      const again = await x.runCompute();
      assert.deepEqual([again.done, again.saved], [true, 0]);
      const snap = data.metricSnapshots.find((s) => s.metric === 'grades.distribution' && s.unitId === units.top.id);
      assert.equal(snap.termId, '2569-1');
      assert.equal(snap.byKey, 'unit');
      assert.ok(!data.metricSnapshots.find((s) => s.metric === 'workflow.pending').termId);
      calls.length = 0;
      const out = await x.overview(await user('dashRoot'), q());
      assert.equal(calls.length, 0, 'today\'s snapshots answer the default view');
      assert.equal(tileOf(out, 'grades.distribution').trend.length, 1);
      assert.equal(tileOf(out, 'grades.distribution').trend[0].day, x.today());
      x.perRun = 200;
    });

    await check('dashboard: a tile trend hides a small "always" total the same way as the tile', async () => {
      const def = x.defs.get('grades.distribution');
      await store.saveMetricSnapshot({ metric: def.key, unitId: units.top.id, termId: '2569-1', byKey: 'unit', day: x.dayBefore(x.today(), 1), rows: [{ unit: units.campus.id, value: 3 }], computedAt: ago(1) });
      const out = await x.overview(await user('dashRoot'), q());
      const trend = tileOf(out, 'grades.distribution').trend;
      assert.deepEqual(trend.map((t) => [t.value, t.suppressed]), [[null, true], [17, false]]);
    });

    await check('dashboard: settings are bounded, refuse unknown keys before the password, need admin.settings at the root, and are audited with numbers only', async () => {
      const admin = await user('admin');
      assert.throws(() => x.readSettings({ minCell: 2 }), (e) => e.code === 'invalid_fields' && e.status === 400);
      assert.throws(() => x.readSettings({ minCell: 21 }));
      assert.throws(() => x.readSettings({ retentionAfter: [] }));
      assert.throws(() => x.readSettings({ retentionAfter: [1, 1] }));
      assert.throws(() => x.readSettings({ colour: 'red' }));
      assert.deepEqual(x.readSettings({ minCell: 7, retentionAfter: [2, 1] }), { minCell: 7, retentionAfter: [1, 2] });
      const unknown = await call('POST', '/api/dashboard/settings', { user: admin, body: { minCell: 6, colour: 'red', password: 'nope' } });
      assert.deepEqual([unknown.status, unknown.code], [400, 'invalid_fields']);
      const wrong = await call('POST', '/api/dashboard/settings', { user: admin, body: { minCell: 6 } });
      assert.ok(wrong.status >= 400 && wrong.status < 500 && wrong.code !== 'invalid_fields', `${wrong.code}`);
      assert.equal((await call('GET', '/api/dashboard/settings', { user: await user('dashRoot') })).status, 403);
      assert.deepEqual((await call('GET', '/api/dashboard/settings', { user: admin })).out.settings, { minCell: 5, retentionAfter: [1, 2] });
      const { hashPassword } = require('../../server/lib/password');
      await w.db.updateUser(ids.admin, { passwordHash: await hashPassword('dash-check-pass-77') });
      audits.length = 0;
      const ok = await call('POST', '/api/dashboard/settings', { user: await user('admin'), body: { minCell: 8, retentionAfter: [1], password: 'dash-check-pass-77' } });
      assert.equal(ok.status, 200, `${ok.code}`);
      assert.deepEqual(x.config(), { minCell: 8, retentionAfter: [1] });
      const a = audits.find((e) => e.action === 'dashboard_settings_changed');
      assert.equal(a.name, 'minCell=8 retentionAfter=1');
      const grades = await x.detail(await x.prepare(await user('dashRoot'), 'grades.distribution', q({ by: 'letter' })));
      assert.deepEqual(grades.rows.map((r) => r.value), [null, null, null, null], 'k = 8 hides 6, 3, 7 and 1');
      w.settings.saveOverrides({ ...w.settings.getOverrides(), execDashboard: { minCell: 5, retentionAfter: [1, 2] } });
    });

    await check('dashboard: no answer, CSV, snapshot or audit line holds a name, student number, GPA, case title or a row per person', async () => {
      const root = await user('dashRoot');
      const blobs = [JSON.stringify(await x.overview(root, q())), JSON.stringify(data.metricSnapshots), JSON.stringify(audits), JSON.stringify(w.warnings)];
      for (const def of x.defs.list()) {
        for (const by of x.byDims(def)) blobs.push(JSON.stringify(await x.detail(await x.prepare(root, def.key, q({ by })))));
      }
      const all = blobs.join('\n');
      for (const bad of [NAME_MARK, String(GPA_MARK), 'dash_s1"', 'd0001', 'dash_teacher', '1234567']) assert.ok(!all.includes(bad), `found ${bad}`);
      for (const s of data.metricSnapshots) assert.ok(s.rows.every((r) => !('userId' in r) && !('user' in r) && !('studentId' in r)));
    });

    await check('dashboard: switched off, its metrics, session key and job are gone; a metric of a switched-off system is absent; on again, the data is intact', async () => {
      off.add('fees');
      const without = await x.overview(await user('dashRoot'), q());
      assert.ok(!without.tiles.some((t) => t.metric === 'fees.totals'));
      await refused(x.prepare(await user('dashRoot'), 'fees.totals', q()), 'not_found', 404);
      off.delete('fees');
      off.add('studentRecords');
      const info = (await x.overview(await user('dashRoot'), q())).metrics.find((m) => m.key === 'students.active');
      assert.deepEqual(info.dims, ['unit'], 'record dimensions need studentRecords');
      assert.ok(!(await x.overview(await user('dashRoot'), q())).tiles.some((t) => t.metric === 'students.retention'));
      off.delete('studentRecords');
      off.add('execDashboard');
      assert.equal(x.on(), false);
      const r = await call('GET', '/api/dashboard', { user: await user('dashRoot') });
      assert.deepEqual([r.status, r.code], [404, 'not_found']);
      const ran = [];
      require('../../server/lib/metrics/jobs').registerJobs({ ...w.routeCtx, jobs: { has: () => false, every: (name, o, fn) => ran.push({ name, o, fn }) } });
      assert.equal(ran[0].name, 'dashboard.compute');
      assert.deepEqual(ran[0].o, { minutes: 60, feature: 'execDashboard' });
      off.delete('execDashboard');
      assert.equal(x.on(), true);
      assert.ok(data.metricSnapshots.length > 13);
      assert.deepEqual(x.session(await user('dashFac')), { view: true, settings: false });
      assert.deepEqual(x.session(await user('admin')), { view: false, settings: true });
      assert.deepEqual(x.session(await user('teacher')), { view: false, settings: false });
    });
  } finally {
    w.cleanup();
  }
}

async function dashboardAdapterChecks({ check, root }) {
  await check('dashboard adapter: json and the documented rules agree on buckets, term and year filters, empty totals and sorting', async () => {
    const units = { dept: { id: 'u_dept' }, dept2: { id: 'u_dept2' }, fac: { id: 'u_fac' } };
    const store = require('../../server/db/adapters/metrics-json')({ data: metricsFixture(units), persist: async () => {}, copy });
    const base = { today: '2026-11-29', nowIso: new Date().toISOString(), currentYear: 2026, after: [1, 2], selected: 'u_fac' };
    assert.deepEqual(await store.metricRows('students.active', { ...base, by: [] }), [{ value: 15 }]);
    assert.deepEqual(await store.metricRows('students.active', { ...base, by: [], unitIds: ['nowhere'] }), [{ value: 0 }]);
    assert.deepEqual(await store.metricRows('students.retention', { ...base, by: [], unitIds: ['nowhere'] }), [{ value: 0, of: 0 }]);
    assert.deepEqual(await store.metricRows('students.active', { ...base, by: ['unit'], buckets: [['u_dept', 'u_dept']] }), [{ unit: 'u_dept', value: 12 }, { unit: 'u_fac', value: 3 }]);
    assert.deepEqual(await store.metricRows('students.active', { ...base, by: ['admitYear'], year: 2025 }), [{ admitYear: 2025, value: 6 }]);
    assert.deepEqual(await store.metricRows('grades.distribution', { ...base, by: ['letter'], termId: '2568-2' }), [{ letter: 'B', value: 1 }]);
    assert.deepEqual((await store.metricRows('grades.distribution', { ...base, by: ['term'], termId: '2568-2' })).map((r) => r.term), ['2568-2', '2569-1']);
    assert.equal(await store.metricRows('no.such', base), null);
    const s = await store.saveMetricSnapshot({ metric: 'm.x', unitId: 'u', termId: null, byKey: 'unit', day: '2026-11-28', rows: [{ value: 1 }] });
    await store.saveMetricSnapshot({ metric: 'm.x', unitId: 'u', termId: null, byKey: 'unit', day: '2026-11-28', rows: [{ value: 2 }] });
    await store.saveMetricSnapshot({ metric: 'm.x', unitId: 'u', termId: null, byKey: 'unit', day: '2026-11-29', rows: [{ value: 3 }] });
    const list = await store.listMetricSnapshots({ metric: 'm.x', unitId: 'u', termId: null, byKey: 'unit' });
    assert.deepEqual(list.map((x) => [x.day, x.rows[0].value]), [['2026-11-29', 3], ['2026-11-28', 2]]);
    assert.equal(list[1].id, s.id, 'the same day is updated in place');
  });
  await check('dashboard page: every metric value is shown in its own unit, so a satang measure (scholarship amounts) is money in baht, never a raw satang count', async () => {
    const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'dashboard.js'), 'utf8');
    const part = (re) => {
      const m = src.match(re);
      assert.ok(m, String(re));
      return m[0];
    };
    const code = [part(/const MEASURE_UNIT = [^;]+;/), part(/const COUNT_MEASURES = [^;]+;/), part(/function formatValue\([\s\S]*?\n}\n/), 'return formatValue;'].join('\n');
    const money = [];
    const formatValue = new Function('t', 'getLang', 'formatNumber', 'formatMoney', 'isCurrency', 'state', 'fewer', code)(
      (k, o) => `${k}:${JSON.stringify(o)}`, () => 'en', (n) => `num:${n}`, (v, cur) => { money.push(v); return `money:${cur}:${(v / 100).toFixed(2)}`; }, (c) => c === 'THB', { data: { currency: 'THB' } }, () => 'fewer',
    );
    const defs = require('../../server/lib/metrics/defs');
    defs.builtIns();
    const awards = defs.get('scholarships.awards');
    assert.ok(awards.measures.includes('satang'));
    assert.equal(formatValue(1234500, awards.unit, 'satang'), 'money:THB:12345.00', 'scholarship amounts in baht');
    assert.equal(formatValue(7, awards.unit, 'awards'), 'num:7');
    const fees = defs.get('fees.totals');
    assert.equal(formatValue(250000, fees.unit, 'outstanding'), 'money:THB:2500.00');
    assert.equal(formatValue(3, fees.unit, 'overdue'), 'num:3', 'overdue invoices are a count');
    for (const def of defs.list()) {
      for (const m of def.measures) {
        const shown = formatValue(100, def.unit, m);
        if (m === 'satang' || (def.unit === 'satang' && m !== 'overdue')) assert.match(shown, /^money:/, `${def.key} ${m}`);
        else assert.doesNotMatch(shown, /^money:/, `${def.key} ${m}`);
      }
    }
  });
  void root;
}

async function dashboardScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) {
    const students = Math.max(500, Math.min(20000, Number(process.env.SCX_FIXTURE_STUDENTS) || 2000));
    await check(`dashboard scale (json): ${students} students, each metric answers in one call with at most 500 rows`, async () => {
      const units = { dept: { id: 'u_dept' }, dept2: { id: 'u_dept2' }, fac: { id: 'u_fac' } };
      const data = metricsFixture(units);
      for (let i = 0; i < students; i += 1) {
        const id = `big${i}`;
        data.users.push({ id, studentId: `b${i}`, name: `Big ${i}`, role: 'student', orgUnitId: i % 2 ? 'u_dept' : 'u_dept2', active: true, roles: [{ roleId: 'student', scopeUnitId: 'u_dept' }] });
        data.studentRecords.push({ userId: id, open: { curriculumId: `cur${i % 40}`, 'admission.year': 2015 + (i % 12), status: i % 9 ? 'studying' : 'resigned' } });
        data.grades.push({ id: `bg${i}`, userId: id, termId: '2569-1', unitId: 'u_dept', letter: ['A', 'B', 'C', 'D', 'F'][i % 5], status: 'current', publishedAt: ago(1) });
      }
      const store = require('../../server/db/adapters/metrics-json')({ data, persist: async () => {}, copy });
      const base = { today: '2026-11-29', nowIso: new Date().toISOString(), currentYear: 2026, after: [1, 2], selected: 'u_fac' };
      const started = Date.now();
      for (const key of ['students.active', 'students.retention', 'grades.distribution']) {
        const rows = await store.metricRows(key, { ...base, by: key === 'grades.distribution' ? ['letter'] : ['admitYear'] });
        assert.ok(rows.length > 0 && rows.length <= 500);
      }
      const wide = await store.metricRows('students.active', { ...base, by: ['curriculum', 'admitYear', 'status'] });
      assert.equal(wide.length <= 500, true);
      assert.ok(Date.now() - started < 10000);
    });
    return;
  }
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `dx${crypto.randomBytes(4).toString('hex')}`;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`dashboard scale (postgres): ${students} students and 200,000 snapshot rows, every metric one aggregate query`, async () => {
      const unit = `ou_${tag}`;
      await client.query(`INSERT INTO scx_users (id, student_id, email, name, role, password_hash, org_unit_id)
        SELECT $1 || '_' || n, $1 || 's' || n, $1 || n || '@example.org', 'Student ' || n, 'student', 'x', NULL FROM generate_series(1, $2::int) n`, [tag, students]);
      await client.query(`INSERT INTO scx_student_records (user_id, open)
        SELECT $1 || '_' || n, jsonb_build_object('curriculumId', 'c' || (n % 40), 'admission.year', 2015 + (n % 12), 'status', CASE WHEN n % 9 = 0 THEN 'resigned' ELSE 'studying' END)
        FROM generate_series(1, $2::int) n`, [tag, students]);
      await client.query(`INSERT INTO scx_grades (id, user_id, term_id, course_code, unit_id, letter, status, published_at)
        SELECT $1 || 'g' || n, $1 || '_' || n, $1, 'C' || (n % 50), $3, (ARRAY['A','B','C','D','F'])[1 + n % 5], 'current', now() FROM generate_series(1, $2::int) n`, [tag, students * 3, unit]);
      await client.query(`INSERT INTO scx_metric_snapshots (id, metric, unit_id, term_id, by_key, day, rows)
        SELECT $1 || 'm' || n, 'm' || (n % 13), $1 || 'u' || (n % 50), NULL, 'unit', DATE '2020-01-01' + (n / 650), '[]'::jsonb FROM generate_series(1, 200000) n`, [tag]);
      await client.query('ANALYZE scx_users; ANALYZE scx_student_records; ANALYZE scx_grades; ANALYZE scx_metric_snapshots');
      const base = { today: '2026-11-29', nowIso: new Date().toISOString(), currentYear: 2026, after: [1, 2], selected: 'root', termId: tag };
      for (const key of ['students.active', 'students.new', 'students.graduated', 'students.retention', 'grades.distribution', 'standing.status', 'workflow.pending',
        'requests.byStatus', 'registration.requests', 'attendance.atRisk', 'fees.totals', 'scholarships.awards', 'issues.open']) {
        const c = await counted(() => db.metricRows(key, { ...base, by: ['unit'], buckets: [[unit, unit]] }));
        assert.equal(c.n, 1, `${key} one query`);
        assert.ok(Array.isArray(c.out) && c.out.length <= 500);
      }
      const letters = await db.metricRows('grades.distribution', { ...base, by: ['letter'], unitIds: [unit] });
      assert.deepEqual(letters.map((r) => [r.letter, r.value]), ['A', 'B', 'C', 'D', 'F'].map((l, i) => [l, Array.from({ length: students * 3 }, (_, n) => (n + 1) % 5).filter((r) => r === i).length]));
      const ret = await db.metricRows('students.retention', { ...base, by: ['admitYear'], fixed: ['after'], year: 2020 });
      assert.ok(ret.some((r) => r.admitYear === 2020 && r.after === 1 && r.of > 0));
      const snaps = await counted(() => db.listMetricSnapshots({ metric: 'm3', unitId: `${tag}u3`, termId: null, byKey: 'unit', from: '2020-01-01', to: '2021-01-01', limit: 30 }));
      assert.equal(snaps.n, 1);
    });
  } finally {
    await client.query('DELETE FROM scx_metric_snapshots WHERE id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_grades WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_student_records WHERE user_id LIKE $1', [`${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id LIKE $1', [`${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { dashboardChecks, dashboardAdapterChecks, dashboardScaleChecks, metricsFixture, NAME_MARK, dashboardWorld };
