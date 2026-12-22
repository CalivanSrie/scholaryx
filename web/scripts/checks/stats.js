'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');
const { metricsFixture, NAME_MARK } = require('./dashboard');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const copy = (v) => JSON.parse(JSON.stringify(v));
const prove = async () => {};
const L = (en, th = '') => ({ en, th });
const col = (key, metric, filter = {}, value = 'value', header = L(key)) => ({ key: key.length === 1 ? `col_${key}` : key, header, metric, filter, value });

function unzip(buf) {
  const out = {};
  let at = 0;
  while (at + 30 <= buf.length && buf.readUInt32LE(at) === 0x04034b50) {
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const name = buf.slice(at + 30, at + 30 + nameLen).toString('utf8');
    const start = at + 30 + nameLen + extra;
    out[name] = zlib.inflateRawSync(buf.slice(start, start + size)).toString('utf8');
    at = start + size;
  }
  return out;
}

async function statsWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  const role = (id, permissions) => db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await role('stats_exp', ['stats.export']);
  await role('stats_fees', ['stats.export', 'fees.view']);
  await role('stats_mgr', ['stats.manage']);
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `sx${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.exRoot = await person('Stats Root', [{ roleId: 'stats_exp', scopeUnitId: units.top.id }], units.top.id);
  ids.exFac = await person('Stats Faculty', [{ roleId: 'stats_exp', scopeUnitId: units.fac.id }], units.fac.id);
  ids.exFees = await person('Stats Fees', [{ roleId: 'stats_fees', scopeUnitId: units.top.id }], units.top.id);
  ids.mgr = await person('Stats Manager', [{ roleId: 'stats_mgr', scopeUnitId: units.top.id }], units.top.id);
  ids.mgrFac = await person('Stats Manager Faculty', [{ roleId: 'stats_mgr', scopeUnitId: units.fac.id }], units.fac.id);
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
  const routes = [];
  const ctx = { ...w.ctx, jobs: null, auth: { listSessions: () => [] } };
  require('../../server/api/stats').register((method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.split(/(:\w+)/).map((part) => {
      if (!/^:\w+$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      keys.push(part.slice(1));
      return '([^/]+)';
    }).join('')}$`);
    routes.push({ method, re, keys, handler, options });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    if (r.options.feature && !w.features.on(r.options.feature)) return { status: 404, code: 'not_found' };
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const sent = { head: null, body: null };
    const res = { writeHead: (status, head) => { sent.status = status; sent.head = head; }, end: (b) => { sent.body = b; }, setHeader() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: 200, sent };
    } catch (err) {
      return { err, status: err.status, code: err.code, detail: err.detail };
    }
  };
  const x = require('../../server/lib/stats').forCtx(ctx);
  await x.ensureSeeded();
  const make = async (template, who = 'mgr') => (await x.create(await w.user(who), { template: { headerLang: 'en', format: 'csv', ...template } }, { prove })).template;
  return { ...w, x, call, data, store, calls, routes, routeCtx: ctx, make };
}

const fileText = (r) => (Buffer.isBuffer(r.sent.body) ? r.sent.body.toString('utf8') : String(r.sent.body));

async function statsChecks({ check, root }) {
  const w = await statsWorld(root);
  const { x, db, ids, user, units, refused, audits, call, data, off, settings, make } = w;
  try {
    await check('stats: the three standard templates are added once (settings key statsSetup), name no agency and are not added again after a change', async () => {
      const list = await x.list(await user('mgr'), q());
      assert.deepEqual(list.templates.map((t) => t.code), ['GRADUATES', 'NEW_ENTRANTS', 'STUDENTS_BY_PROGRAM']);
      for (const t of list.templates) {
        assert.equal(t.agency, '');
        assert.equal(t.status, 'active');
        assert.ok(t.name.en && t.name.th);
      }
      assert.equal(settings.getOverrides().statsSetup, true);
      const grads = list.templates.find((t) => t.code === 'GRADUATES');
      await x.update(await user('mgr'), grads.id, { version: grads.version, template: { ...require('../../server/lib/stats/templates').fileOf(grads).template, status: 'retired' } }, { prove });
      assert.equal(await x.seed(), 0);
      const again = require('../../server/lib/stats').createStats({ db, settings, access: w.access, features: w.features, ctx: w.routeCtx });
      assert.equal(await again.seed(), 0, 'a second start adds nothing');
      assert.equal(await db.countStatsTemplates({}), 3);
      assert.equal((await db.getStatsTemplateByCode('GRADUATES')).status, 'retired');
      const exp = await x.list(await user('exRoot'), q());
      assert.deepEqual(exp.templates.map((t) => t.code), ['NEW_ENTRANTS', 'STUDENTS_BY_PROGRAM'], 'exporters see active templates only');
      assert.equal(exp.catalogue, undefined, 'the metric catalogue is for template managers');
      await refused(x.one(await user('exRoot'), grads.id), 'not_found', 404);
    });

    await check('stats: switched off (or with the dashboard off) every route is 404 before any rights check and the session key is gone; on again the templates are intact', async () => {
      for (const feature of ['statsExport', 'execDashboard']) {
        off.add(feature);
        try {
          if (feature === 'execDashboard') assert.equal(x.on(), false);
          for (const who of ['student', 'mgr', 'exRoot', 'admin']) {
            for (const [m, url] of [['GET', '/api/stats/templates'], ['POST', '/api/stats/templates'], ['GET', '/api/stats/runs'], ['POST', '/api/stats/templates/import']]) {
              const r = await call(m, url, { user: await user(who), body: {} });
              assert.deepEqual([r.status, r.code], [404, 'not_found'], `${feature} ${who} ${m} ${url}`);
            }
          }
        } finally {
          off.delete(feature);
        }
      }
      assert.equal(x.on(), true);
      assert.equal(await db.countStatsTemplates({}), 3);
      assert.deepEqual(x.session(await user('exFac')), { export: true, manage: false });
      assert.deepEqual(x.session(await user('mgr')), { export: false, manage: true });
      assert.deepEqual(x.session(await user('mgrFac')), { export: false, manage: false }, 'stats.manage counts at the root only');
      assert.deepEqual(x.session(await user('admin')), { export: false, manage: false });
    });

    const byDept = await make({
      code: 'GRADES_DEPT', name: L('Grades by department', 'เกรดตามภาควิชา'), rows: { by: 'unit', unitKind: 'department' }, params: ['term'],
      columns: [
        col('a', 'grades.distribution', { letter: 'A' }), col('b', 'grades.distribution', { letter: 'B' }), col('c', 'grades.distribution', { letter: 'C' }),
        col('d', 'grades.distribution', { letter: 'D' }), col('total', 'grades.distribution'), col('active', 'students.active'),
        col('leave', 'students.active', { status: 'leave' }), col('studying_share', 'students.active', { status: 'studying' }, 'percent'),
      ],
    });

    await check('stats: rights — people without stats.export get 403, a unit outside the scope is 404, writes need stats.manage at the root', async () => {
      for (const who of ['student', 'teacher', 'admin', 'mgr']) {
        assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: await user(who), body: {} })).status, 403, who);
        assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/export`, { user: await user(who), body: {} })).status, 403, who);
        assert.equal((await call('GET', '/api/stats/runs', { user: await user(who) })).status, 403, who);
      }
      for (const who of ['student', 'teacher', 'admin']) assert.equal((await call('GET', '/api/stats/templates', { user: await user(who) })).status, 403, who);
      for (const who of ['exRoot', 'exFac', 'mgrFac', 'admin', 'student']) {
        assert.equal((await call('POST', '/api/stats/templates', { user: await user(who), body: { template: {} } })).status, 403, who);
        assert.equal((await call('PUT', `/api/stats/templates/${byDept.id}`, { user: await user(who), body: { template: {}, version: 1 } })).status, 403, who);
        assert.equal((await call('POST', '/api/stats/templates/import', { user: await user(who), body: { file: {} } })).status, 403, who);
      }
      const fac = await user('exFac');
      assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: fac, body: { unitId: units.fac2.id } })).status, 404);
      assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: fac, body: { unitId: units.top.id } })).status, 404);
      assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: fac, body: { unitId: 'ou_nowhere' } })).status, 404);
      assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: fac, body: { unitId: units.fac.id, params: { termId: '2569-1' } } })).status, 200);
      assert.equal((await call('POST', '/api/stats/templates/st_bad/preview', { user: fac, body: {} })).status, 404);
      assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: fac, body: { colour: 1 } })).status, 400);
      assert.equal((await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: fac, body: { params: { termId: '2999-9' } } })).status, 400);
      const held = { ...fac, active: false };
      await refused(x.prepare(held, byDept.id, {}), 'forbidden', 403);
      const units2 = (await x.list(fac, q())).units.map((u) => u.id);
      assert.ok(units2.includes(units.fac.id) && units2.includes(units.dept.id) && !units2.includes(units.fac2.id) && !units2.includes(units.top.id));
    });

    await check('stats: a column whose metric needs an extra right the caller lacks refuses the whole export (403 metric_forbidden); with the right it runs', async () => {
      const fees = await make({ code: 'FEES', name: L('Fees'), rows: { by: 'none' }, columns: [col('charged', 'fees.totals', { measure: 'charged' }), col('active', 'students.active')] });
      const r = await call('POST', `/api/stats/templates/${fees.id}/preview`, { user: await user('exRoot'), body: {} });
      assert.deepEqual([r.status, r.code], [403, 'metric_forbidden']);
      assert.deepEqual(JSON.parse(r.detail).columns, ['charged']);
      const ok = await call('POST', `/api/stats/templates/${fees.id}/preview`, { user: await user('exFees'), body: {} });
      assert.equal(ok.status, 200);
      assert.equal(ok.out.columns[0].unit, 'satang');
      const csv = await call('POST', `/api/stats/templates/${fees.id}/export`, { user: await user('exFees'), body: {} });
      assert.match(fileText(csv), /"charged \(THB\)"/);
      assert.match(fileText(csv), /"13545\.67"/);
      off.add('fees');
      try {
        const gone = await call('POST', `/api/stats/templates/${fees.id}/preview`, { user: await user('exFees'), body: {} });
        assert.deepEqual([gone.status, gone.code], [409, 'metric_unavailable']);
        assert.deepEqual((await x.one(await user('exFees'), fees.id)).template.unavailable, ['charged']);
      } finally {
        off.delete('fees');
      }
    });

    await check('stats: a column takes the unit of its measure — fees overdue is a count, not money, and scholarship amounts in satang are shown in baht', async () => {
      await db.createRole({ id: 'stats_sch', name: { en: 'stats_sch', th: 'stats_sch' }, permissions: ['stats.export', 'fees.view', 'scholarships.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
      ids.exMoney = (await db.createUser({
        studentId: `sx${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Stats Money', faculty: '', passwordHash: 'x', role: 'staff',
        orgUnitId: units.top.id, roles: [{ roleId: 'stats_sch', scopeUnitId: units.top.id }],
      })).id;
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await w.access.reload(db);
      const D = require('../../server/lib/metrics/defs');
      assert.deepEqual([D.unitOf(D.get('fees.totals'), 'overdue'), D.unitOf(D.get('fees.totals'), 'paid'), D.unitOf(D.get('scholarships.awards'), 'satang'), D.unitOf(D.get('scholarships.awards'), 'awards')],
        ['cases', 'satang', 'satang', 'people']);
      const t = await make({
        code: 'MONEY_UNITS', name: L('Money units'), rows: { by: 'none' },
        columns: [col('charged', 'fees.totals', { measure: 'charged' }), col('overdue', 'fees.totals', { measure: 'overdue' }), col('awarded', 'scholarships.awards', { measure: 'satang' })],
      });
      const p = await call('POST', `/api/stats/templates/${t.id}/preview`, { user: await user('exMoney'), body: {} });
      assert.equal(p.status, 200, String(p.code));
      assert.deepEqual(p.out.columns.map((c) => c.unit), ['satang', 'cases', 'satang']);
      const cells = p.out.rows[0].cells.map((c) => c.value);
      assert.deepEqual(cells, [1354567, 1, 2000000]);
      const text = fileText(await call('POST', `/api/stats/templates/${t.id}/export`, { user: await user('exMoney'), body: {} }));
      const [head, row] = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
      assert.match(head, /"charged \(THB\)"/);
      assert.match(head, /"overdue"/);
      assert.doesNotMatch(head, /overdue \(THB\)/, 'a count column carries no currency');
      assert.match(head, /"awarded \(THB\)"/);
      assert.ok(row.includes('"13545.67"') && row.includes('"20000.00"'), row);
      assert.ok(!row.includes('0.01') && !row.includes('2000000'), `the overdue count is not money and the award amount is not raw satang: ${row}`);
      const shareOf = (metric, measure) => ({ headerLang: 'en', format: 'csv', code: 'SHARE_CHECK', name: L('Share'), rows: { by: 'none' }, columns: [col('a', metric, { measure }, 'percent')] });
      const err = await refused(x.create(await user('mgr'), { template: shareOf('scholarships.awards', 'satang') }, { prove }), 'invalid_fields', 400);
      assert.equal(err.fields['columns.0.value'], 'not_offered', 'no share of a money amount');
      assert.equal((require('../../server/lib/stats/templates').readTemplate(shareOf('fees.totals', 'overdue')).fields || {})['columns.0.value'], undefined, 'a share of a count is offered');
    });

    await check('stats: "always" metrics stay suppressed with their complementary cell and any total built on them; "people" counts are exact (Q12); small percentage denominators are hidden', async () => {
      const r = await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: await user('exRoot'), body: { unitId: units.campus.id, params: { termId: '2569-1' } } });
      assert.equal(r.status, 200);
      const p = r.out;
      assert.deepEqual(p.rows.map((row) => row.key), [units.dept.id, units.dept2.id]);
      const dept = Object.fromEntries(p.columns.map((c, i) => [c.header.en, p.rows[0].cells[i]]));
      const dept2 = Object.fromEntries(p.columns.map((c, i) => [c.header.en, p.rows[1].cells[i]]));
      assert.deepEqual(dept.a, { value: 6, suppressed: false });
      assert.deepEqual(dept.c, { value: 7, suppressed: false });
      assert.deepEqual(dept.d, { value: null, suppressed: true }, 'D = 1 is under k');
      assert.deepEqual(dept.b, { value: null, suppressed: true }, 'the next smallest cell of the row is hidden too');
      assert.deepEqual(dept.total, { value: null, suppressed: true }, 'a total that holds a hidden cell is hidden, so nothing can be worked back');
      assert.deepEqual(dept.active, { value: 12, suppressed: false });
      assert.deepEqual(dept.leave, { value: 1, suppressed: false }, 'people counts stay exact in exports');
      assert.deepEqual(dept.studying_share, { value: 91.7, suppressed: false });
      assert.deepEqual(dept2.active, { value: 3, suppressed: false });
      assert.deepEqual(dept2.studying_share, { value: null, suppressed: true }, 'a percentage of fewer than k people is hidden');
      assert.deepEqual(dept2.a, { value: 0, suppressed: false });
      const csv = await call('POST', `/api/stats/templates/${byDept.id}/export`, { user: await user('exRoot'), body: { unitId: units.campus.id, params: { termId: '2569-1' } } });
      const lines = fileText(csv).replace(/^﻿/, '').trim().split('\r\n');
      assert.equal(lines[0], '"Code","Unit","a","b","c","d","total","active","leave","studying_share (%)"');
      assert.equal(lines[1], '"ex-dept","ex-dept","6","<5","7","<5","<5","12","1","91.7"');
      const single = await make({ code: 'GRADE_D', name: L('Grade D'), rows: { by: 'unit', unitKind: 'department' }, params: ['term'], columns: [col('d', 'grades.distribution', { letter: 'D' }), col('f', 'grades.distribution', { letter: 'F' })] });
      const s = await call('POST', `/api/stats/templates/${single.id}/preview`, { user: await user('exRoot'), body: { unitId: units.dept.id } });
      assert.deepEqual(s.out.rows[0].cells, [{ value: null, suppressed: true }, { value: 0, suppressed: false }]);
      const scsv = await call('POST', `/api/stats/templates/${single.id}/export`, { user: await user('exRoot'), body: { unitId: units.dept.id } });
      assert.ok(fileText(scsv).includes('"ex-dept","ex-dept","<5","0"'), 'a suppressed "always" cell is written as "<k", never as its count');
    });

    await check('stats: cells hold totals only — no name, student number, GPA or row per person; the export is audited with code, unit and rows only, stored as a run and not cached', async () => {
      audits.length = 0;
      const before = await db.countStatsRuns({});
      const r = await call('POST', `/api/stats/templates/${byDept.id}/export`, { user: await user('exRoot'), body: { unitId: units.campus.id, params: { termId: '2569-1' } } });
      assert.equal(r.status, 200);
      assert.equal(r.sent.head['Cache-Control'], 'no-store');
      assert.match(r.sent.head['Content-Disposition'], /^attachment; filename="GRADES_DEPT-ex-campus-2569-1-\d{4}-\d{2}-\d{2}\.csv"$/);
      const text = fileText(r);
      for (const bad of [NAME_MARK, 'd0001', '3.917', 'dash_s1', w.ids.student]) assert.ok(!text.includes(bad), bad);
      assert.equal(text.trim().split('\r\n').length, 3);
      const a = audits.filter((e) => e.action === 'stats_exported');
      assert.equal(a.length, 1);
      assert.equal(a[0].name, `code=GRADES_DEPT unit=${units.campus.id} rows=2`);
      const run = (await db.listStatsRuns({ limit: 1 }))[0];
      assert.equal(await db.countStatsRuns({}), before + 1);
      assert.deepEqual([run.templateId, run.unitId, run.rows, run.cells, run.params.termId, run.by], [byDept.id, units.campus.id, 2, 16, '2569-1', ids.exRoot]);
      assert.equal(run.sha256, crypto.createHash('sha256').update(r.sent.body).digest('hex'));
      const runs = await call('GET', '/api/stats/runs', { user: await user('exFac') });
      assert.ok(runs.out.runs.every((x2) => x2.unit.id !== units.campus.id), 'runs of units outside the scope are not listed');
      const mine = await call('GET', '/api/stats/runs', { user: await user('exRoot') });
      assert.equal(mine.out.runs[0].mine, true);
      assert.equal(mine.out.runs[0].code, 'GRADES_DEPT');
      assert.ok(!JSON.stringify(mine.out).includes('Stats Root'));
    });

    await check('stats: formula injection is guarded in CSV (leading apostrophe) and XLSX (text cells with a quote prefix, never a formula)', async () => {
      const evil = await make({
        code: 'EVIL', name: L('Evil'), rows: { by: 'none' }, format: 'csv',
        columns: [col('x', 'students.active', {}, 'value', L('=HYPERLINK("http://bad")', '+cmd|calc')), col('y', 'students.active', {}, 'value', L('@SUM(1)'))],
      });
      await db.updateOrgUnit(units.dept.id, { name: { en: '-2+3', th: '=1' } });
      await w.access.reload(db);
      const csv = await call('POST', `/api/stats/templates/${evil.id}/export`, { user: await user('exRoot'), body: { unitId: units.dept.id } });
      const text = fileText(csv);
      assert.ok(text.includes('"\'=HYPERLINK(""http://bad"")"'));
      assert.ok(text.includes('"\'@SUM(1)"'));
      assert.ok(text.includes('"ex-dept","\'-2+3"'), 'unit names are guarded too');
      assert.ok(!/(^|,)"=/m.test(text) && !/(^|,)"@/m.test(text) && !/(^|,)"\+/m.test(text));
      const cur = await db.getStatsTemplate(evil.id);
      await x.update(await user('mgr'), evil.id, { version: cur.version, template: { ...require('../../server/lib/stats/templates').fileOf(cur).template, format: 'xlsx', headerLang: 'th' } }, { prove });
      const xl = await call('POST', `/api/stats/templates/${evil.id}/export`, { user: await user('exRoot'), body: { unitId: units.dept.id } });
      assert.equal(xl.sent.head['Content-Type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const parts = unzip(xl.sent.body);
      const sheet = parts['xl/worksheets/sheet1.xml'];
      assert.ok(sheet && !sheet.includes('<f>') && !sheet.includes('<f '), 'no formula element');
      assert.match(sheet, /<c r="C1" t="inlineStr" s="2"><is><t xml:space="preserve">\+cmd\|calc<\/t><\/is><\/c>/);
      assert.match(sheet, /<c r="D1" t="inlineStr" s="2"><is><t xml:space="preserve">@SUM\(1\)<\/t><\/is><\/c>/);
      const rows = require('../../server/lib/imports/xlsx').readXlsx(xl.sent.body);
      assert.deepEqual(rows[0].cells, ['รหัส', 'หน่วยงาน', '+cmd|calc', '@SUM(1)']);
      assert.match(sheet, /<c r="B2" t="inlineStr" s="1"><is><t xml:space="preserve">=1<\/t>/);
      await db.updateOrgUnit(units.dept.id, { name: { en: 'ex-dept', th: 'ex-dept' } });
      await w.access.reload(db);
    });

    await check('stats: templates are checked — unknown metric, dimension, value, field or column key, a missing fixed filter or row dimension, too many columns and a disabled language are refused before the password', async () => {
      const M = await user('mgr');
      const base = { code: 'BAD_ONE', name: L('Bad'), rows: { by: 'none' }, columns: [col('a', 'students.active')], headerLang: 'en', format: 'csv' };
      const bad = async (template, field, reason) => {
        let proved = false;
        const err = await refused(x.create(M, { template }, { prove: async () => { proved = true; } }), 'invalid_fields', 400);
        assert.equal(err.fields[field], reason, `${field} ${JSON.stringify(err.fields)}`);
        assert.equal(proved, false, 'refused before the password');
      };
      await bad({ ...base, columns: [col('a', 'no.such')] }, 'columns.0.metric', 'unknown_metric');
      await bad({ ...base, columns: [col('a', 'students.active', { letter: 'A' })] }, 'columns.0.filter.letter', 'unknown_dimension');
      await bad({ ...base, columns: [col('a', 'students.active', { unit: 'x' })] }, 'columns.0.filter.unit', 'unknown_dimension');
      await bad({ ...base, columns: [col('a', 'grades.distribution', { letter: '=1+1' })] }, 'columns.0.filter.letter', 'invalid_value');
      await bad({ ...base, columns: [col('a', 'workflow.pending', { age: '99+' })] }, 'columns.0.filter.age', 'invalid_value');
      await bad({ ...base, columns: [col('a', 'fees.totals')] }, 'columns.0.filter.measure', 'required');
      await bad({ ...base, columns: [col('a', 'students.retention', { after: 9 })] }, 'columns.0.filter.after', 'invalid_value');
      await bad({ ...base, columns: [col('a', 'students.active', {}, 'of')] }, 'columns.0.value', 'not_offered');
      await bad({ ...base, columns: [col('a', 'fees.totals', { measure: 'paid' }, 'percent')] }, 'columns.0.value', 'not_offered');
      await bad({ ...base, rows: { by: 'curriculum' }, columns: [col('a', 'students.graduated')] }, 'columns.0.metric', 'row_dimension_missing');
      await bad({ ...base, rows: { by: 'unit' } }, 'rows.unitKind', 'invalid');
      await bad({ ...base, rows: { by: 'program' } }, 'rows.by', 'invalid');
      await bad({ ...base, columns: [{ ...col('a', 'students.active'), formula: '=1' }] }, 'columns.0.formula', 'unknown_field');
      await bad({ ...base, columns: [col('A b', 'students.active')] }, 'columns.0.key', 'invalid');
      await bad({ ...base, columns: [col('a', 'students.active'), col('a', 'students.active')] }, 'columns', 'duplicate_key');
      await bad({ ...base, columns: Array.from({ length: 61 }, (_, i) => col(`c${i}`, 'students.active')) }, 'columns', 'too_many');
      await bad({ ...base, columns: [] }, 'columns', 'required');
      await bad({ ...base, headerLang: 'fr' }, 'headerLang', 'invalid');
      await bad({ ...base, format: 'xls' }, 'format', 'invalid');
      await bad({ ...base, code: 'lower' }, 'code', 'invalid');
      await bad({ ...base, params: ['term', 'term'] }, 'params', 'invalid');
      await bad({ ...base, script: 'x' }, 'script', 'unknown_field');
      await bad({ ...base, name: L('x'.repeat(161)) }, 'name', 'too_long');
      await refused(x.create(M, { template: base, extra: 1 }, { prove }), 'invalid_fields', 400);
      assert.equal(await db.getStatsTemplateByCode('BAD_ONE'), null);
      let proofFailed = false;
      await refused(x.create(M, { template: base }, { prove: async () => { proofFailed = true; const e = new Error('no'); e.status = 401; e.code = 'password_wrong'; throw e; } }), 'password_wrong');
      assert.equal(proofFailed, true);
      assert.equal(await db.getStatsTemplateByCode('BAD_ONE'), null, 'nothing saved without proof');
      audits.length = 0;
      const made = await make(base);
      assert.equal(audits.find((e) => e.action === 'stats_template_saved').name, `code=BAD_ONE version=1 how=create`);
      await refused(x.create(M, { template: base }, { prove }), 'code_taken', 409);
      assert.ok(made.id.startsWith('st_'));
    });

    await check('stats: an edit needs the current version (409 template_changed) and a free code (409 code_taken)', async () => {
      const M = await user('mgr');
      const t = await make({ code: 'VERSIONED', name: L('Versioned'), rows: { by: 'none' }, columns: [col('a', 'students.active')] });
      const T = require('../../server/lib/stats/templates');
      const next = await x.update(M, t.id, { version: 1, template: { ...T.fileOf(t).template, name: L('Versioned 2') } }, { prove });
      assert.equal(next.template.version, 2);
      await refused(x.update(M, t.id, { version: 1, template: { ...T.fileOf(t).template, name: L('Stale') } }, { prove }), 'template_changed', 409);
      await refused(x.update(M, t.id, { version: 2, template: { ...T.fileOf(t).template, code: 'GRADES_DEPT' } }, { prove }), 'code_taken', 409);
      await refused(x.update(M, t.id, { template: T.fileOf(t).template }, { prove }), 'invalid_fields', 400);
      let threw = null;
      try {
        await db.saveStatsTemplate({ ...(await db.getStatsTemplate(t.id)), name: L('Raw') }, { expectedVersion: 1 });
      } catch (err) {
        threw = err;
      }
      assert.equal(threw && threw.field, 'version');
      assert.equal((await db.getStatsTemplate(t.id)).name.en, 'Versioned 2');
    });

    await check('stats: JSON templates round trip; a file that is too large, has an unknown key, an unknown metric or a bad filter value is refused', async () => {
      const M = await user('mgr');
      const r = await call('GET', `/api/stats/templates/${byDept.id}/file`, { user: await user('exRoot') });
      assert.equal(r.sent.head['Cache-Control'], 'no-store');
      assert.match(r.sent.head['Content-Disposition'], /^attachment; filename="GRADES_DEPT\.json"$/);
      const file = JSON.parse(fileText(r));
      assert.deepEqual(Object.keys(file), ['format', 'version', 'template']);
      assert.ok(!('id' in file.template) && !('createdBy' in file.template) && !('status' in file.template));
      file.template.code = 'GRADES_DEPT_COPY';
      const made = (await x.importFile(M, { file }, { prove })).template;
      for (const k of ['name', 'rows', 'columns', 'params', 'headerLang', 'format', 'description', 'agency']) assert.deepEqual(made[k], byDept[k], k);
      const asText = (await x.importFile(M, { file: JSON.stringify({ ...file, template: { ...file.template, code: 'AS_TEXT' } }) }, { prove })).template;
      assert.equal(asText.code, 'AS_TEXT');
      await refused(x.importFile(M, { file: { ...file, template: { ...file.template, code: 'BIG', description: L('x'.repeat(70000)) } } }, { prove }), 'template_too_large', 413);
      await refused(x.importFile(M, { file: 'x'.repeat(66000) }, { prove }), 'template_too_large', 413);
      const fields = async (f) => (await refused(x.importFile(M, { file: f }, { prove }), 'invalid_fields', 400)).fields;
      assert.equal((await fields({ ...file, extra: 1 }))['file.extra'], 'unknown_field');
      assert.equal((await fields({ ...file, template: { ...file.template, code: 'NEW1', run: 'x' } })).run, 'unknown_field');
      assert.equal((await fields({ ...file, template: { ...file.template, code: 'NEW2', status: 'active' } }))['file.template.status'], 'unknown_field');
      assert.equal((await fields({ ...file, format: 'other' }))['file.format'], 'invalid');
      assert.equal((await fields({ ...file, template: { ...file.template, code: 'NEW3', columns: [col('a', 'secret.metric')] } }))['columns.0.metric'], 'unknown_metric');
      assert.equal((await fields({ ...file, template: { ...file.template, code: 'NEW4', columns: [col('a', 'grades.distribution', { letter: 'A1' })] } }))['columns.0.filter.letter'], 'invalid_value');
      assert.equal((await fields('{not json')).file, 'invalid_file');
      await refused(x.importFile(M, { file }, { prove }), 'code_taken', 409);
      await refused(x.importFile(M, { file, colour: 1 }, { prove }), 'invalid_fields', 400);
    });

    await check('stats: an export holds at most 20,000 cells (422 too_many_cells; the preview still shows the first 50 rows and says so)', async () => {
      const added = [];
      for (let i = 0; i < 340; i += 1) {
        const id = `cap_s${i}`;
        data.users.push({ id, studentId: `cap${i}`, name: `Cap ${i}`, role: 'student', orgUnitId: units.dept.id, active: true, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] });
        data.studentRecords.push({ userId: id, open: { curriculumId: `cur_cap_${String(i).padStart(3, '0')}`, 'admission.year': 2024, status: 'studying' } });
        added.push(id);
      }
      try {
        const wide = await make({ code: 'WIDE', name: L('Wide'), rows: { by: 'curriculum' }, columns: Array.from({ length: 60 }, (_, i) => col(`c${i}`, 'students.active')) });
        const r = await call('POST', `/api/stats/templates/${wide.id}/export`, { user: await user('exRoot'), body: {} });
        assert.deepEqual([r.status, r.code], [422, 'too_many_cells']);
        const p = await call('POST', `/api/stats/templates/${wide.id}/preview`, { user: await user('exRoot'), body: {} });
        assert.equal(p.status, 200);
        assert.equal(p.out.rows.length, 50);
        assert.equal(p.out.total, 342);
        assert.deepEqual([p.out.overLimit, p.out.more, p.out.cells, p.out.maxCells], [true, true, 342 * 60, 20000]);
      } finally {
        data.users = data.users.filter((u) => !added.includes(u.id));
        data.studentRecords = data.studentRecords.filter((u) => !added.includes(u.userId));
      }
    });

    await check('stats: exports are limited to 10 an hour per person (429 too_many_exports), each one audited', async () => {
      const t = await make({ code: 'LIMITED', name: L('Limited'), rows: { by: 'none' }, columns: [col('a', 'students.active')] });
      audits.length = 0;
      const u = await user('exFees');
      let ok = 0;
      for (let i = 0; i < 12; i += 1) {
        const r = await call('POST', `/api/stats/templates/${t.id}/export`, { user: u, body: {} });
        if (r.status === 200) ok += 1;
        else assert.deepEqual([r.status, r.code], [429, 'too_many_exports']);
      }
      assert.ok(ok <= 10 && ok >= 8, String(ok));
      assert.equal(audits.filter((e) => e.action === 'stats_exported').length, ok);
      const other = await call('POST', `/api/stats/templates/${t.id}/export`, { user: await user('exFac'), body: { unitId: units.fac.id } });
      assert.equal(other.status, 200, 'the limit is per person');
    });

    await check('stats: Excel cells are real numbers (money in baht with two decimals) and text stays text; CSV keeps a negative number numeric and still guards formula-like text', async () => {
      const R = require('../../server/lib/stats/render');
      const table = {
        k: 5, labelKind: 'unit',
        columns: [{ key: 'n', header: L('n'), unit: 'people' }, { key: 'm', header: L('m'), unit: 'satang' }, { key: 'p', header: L('p'), unit: 'percent' }, { key: 's', header: L('s'), unit: 'cases' }],
        rows: [{ code: '=cmd', name: L('-2+3'), cells: [{ value: -5, suppressed: false }, { value: -125050, suppressed: false }, { value: 12.5, suppressed: false }, { value: null, suppressed: true }] }],
      };
      const csv = R.fileOf(table, { template: { format: 'csv', code: 'T' }, lang: 'en', currency: 'THB' }).body.toString('utf8').replace(/^\uFEFF/, '').trim().split('\r\n');
      assert.equal(csv[0], '"Code","Unit","n","m (THB)","p (%)","s"');
      assert.equal(csv[1], '"\'=cmd","\'-2+3","-5","-1250.50","12.5","<5"');
      const parts = unzip(R.fileOf(table, { template: { format: 'xlsx', code: 'T' }, lang: 'en', currency: 'THB' }).body);
      const sheet = parts['xl/worksheets/sheet1.xml'];
      assert.match(sheet, /<c r="C2" s="3"><v>-5<\/v><\/c>/, 'a number is a number cell');
      assert.match(sheet, /<c r="D2" s="4"><v>-1250\.50<\/v><\/c>/, 'money is a number with two decimals');
      assert.match(sheet, /<c r="E2" s="3"><v>12\.5<\/v><\/c>/);
      assert.match(sheet, /<c r="A2" t="inlineStr" s="1"><is><t xml:space="preserve">=cmd<\/t><\/is><\/c>/, 'text that starts like a formula stays quoted text');
      assert.match(sheet, /<c r="B2" t="inlineStr" s="1"><is><t xml:space="preserve">-2\+3<\/t><\/is><\/c>/);
      assert.match(sheet, /<c r="F2" t="inlineStr" s="0"><is><t xml:space="preserve">&lt;5<\/t><\/is><\/c>/);
      assert.match(sheet, /<c r="C1" t="inlineStr" s="2">/, 'headers stay text');
      assert.match(parts['xl/styles.xml'], /<cellXfs count="5">.*<xf numFmtId="0" [^>]*\/><xf numFmtId="2" [^>]*\/><\/cellXfs>/);
      assert.doesNotMatch(sheet, /<f[ >]/);
      const back = require('../../server/lib/imports/xlsx').readXlsx(R.fileOf(table, { template: { format: 'xlsx', code: 'T' }, lang: 'en', currency: 'THB' }).body);
      assert.deepEqual(back[1].cells, ['=cmd', '-2+3', '-5', '-1250.50', '12.5', '<5']);
      const money = await db.getStatsTemplateByCode('MONEY_UNITS');
      await x.update(await user('mgr'), money.id, { version: money.version, template: { ...require('../../server/lib/stats/templates').fileOf(money).template, format: 'xlsx' } }, { prove });
      const xl = await call('POST', `/api/stats/templates/${money.id}/export`, { user: await user('exMoney'), body: {} });
      assert.equal(xl.status, 200, String(xl.code));
      const real = unzip(xl.sent.body)['xl/worksheets/sheet1.xml'];
      assert.match(real, /<c r="C2" s="4"><v>13545\.67<\/v><\/c><c r="D2" s="3"><v>1<\/v><\/c><c r="E2" s="4"><v>20000\.00<\/v><\/c>/);
    });

    await check('stats: the earlier attack (a faculty total with rows "none" minus department files) gives back no hidden grade count — grade and standing figures use one unit level for every template and hide the same cells in every file; other figures are unchanged', async () => {
      const M = await user('mgr');
      const T = require('../../server/lib/stats/templates');
      const { newUnitId } = require('../../server/lib/org');
      const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: L(code, code), subtype: '', siteCode: '', active: true, sort: 9 });
      const dept3 = await unit('department', units.fac.id, 'ex-dept3');
      const prog = await unit('program', dept3.id, 'ex-prog3');
      await w.access.reload(db);
      const now = new Date().toISOString();
      for (const [letter, n] of [['A', 9], ['D', 6]]) for (let i = 0; i < n; i += 1) data.grades.push({ id: `atk_${letter}${i}`, userId: 'atk', termId: '2569-1', unitId: dept3.id, letter, status: 'current', publishedAt: now });
      const facNone = { code: 'FAC_D', name: L('Faculty D'), rows: { by: 'none' }, params: ['term'], headerLang: 'en', format: 'csv', columns: [col('d', 'grades.distribution', { letter: 'D' })] };
      let proved = false;
      const noProof = { prove: async () => { proved = true; } };
      assert.equal((await refused(x.create(M, { template: facNone }, noProof), 'invalid_fields', 400)).fields['rows.by'], 'always_needs_unit_rows');
      const byFaculty = { ...facNone, rows: { by: 'unit', unitKind: 'faculty' } };
      assert.equal((await refused(x.create(M, { template: byFaculty }, noProof), 'invalid_fields', 400)).fields['rows.unitKind'], 'always_other_level', 'departments are already the level of grade figures');
      assert.equal((await refused(x.importFile(M, { file: { format: 'scholaryx.statsTemplate', version: 1, template: { ...byFaculty, code: 'FAC_D2' } } }, noProof), 'invalid_fields', 400)).fields['rows.unitKind'], 'always_other_level');
      const parked = (await x.create(M, { template: { ...byFaculty, code: 'FAC_PARKED', status: 'retired' } }, { prove })).template;
      assert.equal((await refused(x.update(M, parked.id, { version: parked.version, template: { ...T.fileOf(parked).template, status: 'active' } }, noProof), 'invalid_fields', 400)).fields['rows.unitKind'], 'always_other_level');
      assert.equal(proved, false, 'refused before the password');
      assert.deepEqual((await x.one(M, (await make({ ...facNone, code: 'FAC_NONE_VIEW', columns: [col('a', 'students.active')] })).id)).template.unavailable, []);
      const texts = { en: require('../../public/i18n/en.json'), th: require('../../public/i18n/th.json') };
      for (const lang of ['en', 'th']) for (const k of ['stats.reason.always_needs_unit_rows', 'stats.reason.always_other_level', 'stats.reason.below_row_level', 'error.code.always_level_conflict']) assert.ok(texts[lang][k], `${lang} ${k}`);
      const exRoot = await user('exRoot');
      const seen = [];
      for (const unitId of [units.top.id, units.campus.id, units.fac.id, units.dept.id, dept3.id]) {
        const p = await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: exRoot, body: { unitId, params: { termId: '2569-1' } } });
        assert.equal(p.status, 200, `${unitId} ${p.code}`);
        const at = p.out.columns.findIndex((c) => c.key === 'col_d');
        for (const row of p.out.rows) seen.push({ unitId, row: row.key, cell: row.cells[at] });
      }
      const of = (id) => seen.filter((s) => s.row === id).map((s) => s.cell);
      assert.equal(of(units.dept.id).length, 4);
      assert.equal(of(dept3.id).length, 4);
      for (const c of [...of(units.dept.id), ...of(dept3.id)]) assert.deepEqual(c, { value: null, suppressed: true });
      const facultyTotal = 1 + 6;
      const visible = seen.filter((s) => [units.dept.id, dept3.id].includes(s.row) && !s.cell.suppressed).reduce((n, s) => n + s.cell.value, 0);
      assert.equal(visible, 0, `the faculty total ${facultyTotal} minus every visible department value still holds two hidden cells`);
      const below = await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: exRoot, body: { unitId: prog.id, params: { termId: '2569-1' } } });
      assert.deepEqual([below.status, below.code, below.err.fields], [400, 'invalid_fields', { unitId: 'below_row_level' }]);
      const legacy = await db.saveStatsTemplate({
        id: T.newId(), code: 'LEGACY_FAC', name: L('Legacy'), agency: '', description: L(''), rows: { by: 'unit', unitKind: 'faculty' }, columns: [col('d', 'grades.distribution', { letter: 'D' })],
        params: ['term'], headerLang: 'en', format: 'csv', status: 'active', createdBy: 'check', updatedAt: now,
      }, { expectedVersion: 0 });
      const blocked = await call('POST', `/api/stats/templates/${byDept.id}/preview`, { user: exRoot, body: { unitId: units.fac.id, params: { termId: '2569-1' } } });
      assert.deepEqual([blocked.status, blocked.code], [409, 'always_level_conflict'], 'a template saved at another level before the rule stops grade files until one is retired');
      await db.saveStatsTemplate({ ...(await db.getStatsTemplate(legacy.id)), status: 'retired', updatedAt: now }, { expectedVersion: (await db.getStatsTemplate(legacy.id)).version });
      const legacyNone = await db.saveStatsTemplate({
        id: T.newId(), code: 'LEGACY_NONE', name: L('Legacy none'), agency: '', description: L(''), rows: { by: 'none', unitKind: null }, columns: [col('d', 'grades.distribution', { letter: 'D' })],
        params: ['term'], headerLang: 'en', format: 'csv', status: 'retired', createdBy: 'check', updatedAt: now,
      }, { expectedVersion: 0 });
      assert.deepEqual((await x.one(M, legacyNone.id)).template.unavailable, ['col_d'], 'a grade column with rows "none" cannot be exported');
      const people = await make({ code: 'PEOPLE_FAC', name: L('People'), rows: { by: 'unit', unitKind: 'faculty' }, columns: [col('active', 'students.active'), col('leave', 'students.active', { status: 'leave' })] });
      const pf = await call('POST', `/api/stats/templates/${people.id}/preview`, { user: exRoot, body: { unitId: units.campus.id } });
      assert.deepEqual(pf.out.rows.map((r) => [r.key, r.cells.map((c) => c.value)]), [[units.fac.id, [12, 1]], [units.fac2.id, [3, 0]]], 'other figures keep any level and exact counts');
      const pn = await call('POST', `/api/stats/templates/${(await make({ code: 'PEOPLE_NONE', name: L('People'), rows: { by: 'none' }, columns: [col('active', 'students.active')] })).id}/preview`, { user: exRoot, body: { unitId: units.dept.id } });
      assert.deepEqual(pn.out.rows[0].cells, [{ value: 12, suppressed: false }]);
    });

    await check('stats: grade and standing figures are always for one term, so a file over all terms minus the per-term files gives back no hidden count', async () => {
      const M = await user('mgr');
      const allTerms = { code: 'GRADES_ALL', name: L('All terms'), rows: { by: 'unit', unitKind: 'department' }, params: [], headerLang: 'en', format: 'csv', columns: [col('c', 'grades.distribution', { letter: 'C' })] };
      assert.equal((await refused(x.create(M, { template: allTerms }, { prove }), 'invalid_fields', 400)).fields.params, 'always_needs_term');
      assert.equal((await refused(x.importFile(M, { file: { format: 'scholaryx.statsTemplate', version: 1, template: { ...allTerms, code: 'GRADES_ALL2' } } }, { prove }), 'invalid_fields', 400)).fields.params, 'always_needs_term');
      const perTerm = await make({ ...allTerms, code: 'GRADES_TERM', params: ['term'] });
      assert.deepEqual((await x.one(M, perTerm.id)).template.unavailable, [], 'with the term choice the template is fine');
      const T = require('../../server/lib/stats/templates');
      const legacy = await db.saveStatsTemplate({ id: T.newId(), ...allTerms, code: 'LEGACY_ALL', agency: '', description: L(''), status: 'active', createdBy: 'check', updatedAt: new Date().toISOString() }, { expectedVersion: 0 });
      assert.deepEqual((await x.one(M, legacy.id)).template.unavailable, ['col_c'], 'a grade column over all terms saved before the rule cannot be exported');
      for (const lang of ['en', 'th']) assert.ok(require(`../../public/i18n/${lang}.json`)['stats.reason.always_needs_term'], lang);
    });
  } finally {
    w.cleanup();
  }
}

async function statsScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) {
    const students = Math.max(500, Math.min(20000, Number(process.env.SCX_FIXTURE_STUDENTS) || 2000));
    await check(`stats scale (json): ${students} students, a 20-column template asks each metric once and answers in time`, async () => {
      const w = await statsWorld(root);
      try {
        const { data, units, x, calls, user } = w;
        for (let i = 0; i < students; i += 1) {
          const id = `big${i}`;
          const unitId = i % 2 ? units.dept.id : units.dept2.id;
          data.users.push({ id, studentId: `b${i}`, name: `Big ${i}`, role: 'student', orgUnitId: unitId, active: true, roles: [{ roleId: 'student', scopeUnitId: unitId }] });
          data.studentRecords.push({ userId: id, open: { curriculumId: `cur${i % 40}`, 'admission.year': 2015 + (i % 12), status: i % 9 ? 'studying' : 'leave' } });
          data.grades.push({ id: `bg${i}`, userId: id, termId: '2569-1', unitId, letter: ['A', 'B', 'C', 'D', 'F'][i % 5], status: 'current', publishedAt: new Date().toISOString() });
        }
        const columns = [
          ...['A', 'B', 'C', 'D', 'F'].map((l) => col(`g_${l.toLowerCase()}`, 'grades.distribution', { letter: l })),
          ...['studying', 'leave', 'suspended'].map((s) => col(`s_${s}`, 'students.active', { status: s })),
          ...['studying', 'leave'].map((s) => col(`p_${s}`, 'students.active', { status: s }, 'percent')),
          col('active', 'students.active'), col('new', 'students.new'), col('pending', 'workflow.pending'),
          ...['0-2', '3-6', '7-13', '14+'].map((a, i) => col(`age_${i}`, 'workflow.pending', { age: a })),
          col('ret1', 'students.retention', { after: 1 }), col('ret1_of', 'students.retention', { after: 1 }, 'of'),
        ];
        const t = await w.make({ code: 'SCALE', name: L('Scale'), rows: { by: 'unit', unitKind: 'department' }, params: ['term'], columns });
        calls.length = 0;
        const started = Date.now();
        const r = await w.call('POST', `/api/stats/templates/${t.id}/export`, { user: await user('exRoot'), body: { unitId: units.campus.id } });
        assert.equal(r.status, 200, `${r.code} ${r.detail || ''}`);
        assert.deepEqual([...calls].sort(), ['grades.distribution', 'students.active', 'students.new', 'students.retention', 'workflow.pending']);
        assert.ok(Date.now() - started < 10000);
        const lines = r.sent.body.toString('utf8').trim().split('\r\n');
        assert.equal(lines.length, 3);
        assert.ok(!lines.join('').includes('Big '));
      } finally {
        w.cleanup();
      }
    });
    return;
  }
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const pg = require('pg');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `sx${crypto.randomBytes(4).toString('hex')}`;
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
    await check('stats scale (postgres): templates keep their code unique and version, 200,000 runs list and count by unit in one query each', async () => {
      const t = { id: `st_${crypto.randomUUID()}`, code: `${tag.toUpperCase()}_A`, name: { en: 'Scale', th: '' }, agency: '', description: { en: '', th: '' }, rows: { by: 'none', unitKind: null }, columns: [{ key: 'a', header: { en: 'a', th: '' }, metric: 'students.active', filter: {}, value: 'value' }], params: ['term'], headerLang: 'en', format: 'csv', status: 'active', createdBy: 'check' };
      const saved = await db.saveStatsTemplate(t, { expectedVersion: 0 });
      assert.deepEqual([saved.version, saved.rows.by, saved.columns[0].metric, saved.params[0]], [1, 'none', 'students.active', 'term']);
      let err = null;
      try {
        await db.saveStatsTemplate({ ...t, id: `st_${crypto.randomUUID()}` }, { expectedVersion: 0 });
      } catch (e) {
        err = e;
      }
      assert.equal(err && err.field, 'code');
      err = null;
      try {
        await db.saveStatsTemplate({ ...t, name: { en: 'x', th: '' } }, { expectedVersion: 5 });
      } catch (e) {
        err = e;
      }
      assert.equal(err && err.field, 'version');
      assert.equal((await db.saveStatsTemplate({ ...t, status: 'retired' }, { expectedVersion: 1 })).version, 2);
      assert.equal((await db.getStatsTemplateByCode(t.code)).status, 'retired');
      await client.query(`INSERT INTO scx_stats_runs (id, template_id, template_version, unit_id, params, row_count, cell_count, sha256, by_user, at)
        SELECT $1 || n, $2, 1, $1 || 'u' || (n % 50), '{}'::jsonb, 10, 10, 'x', $1 || 'p' || (n % 300), now() - (n || ' seconds')::interval FROM generate_series(1, 200000) n`, [tag, t.id]);
      await client.query('ANALYZE scx_stats_runs');
      const list = await counted(() => db.listStatsRuns({ unitIds: [`${tag}u3`, `${tag}u4`], limit: 50 }));
      assert.equal(list.n, 1);
      assert.equal(list.out.length, 50);
      assert.ok(list.out.every((r) => r.unitId === `${tag}u3` || r.unitId === `${tag}u4`));
      assert.ok(list.out[0].at >= list.out[49].at);
      const n = await counted(() => db.countStatsRuns({ unitIds: [`${tag}u3`] }));
      assert.equal(n.n, 1);
      assert.equal(n.out, 4000);
    });
  } finally {
    await client.query('DELETE FROM scx_stats_runs WHERE id LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_stats_templates WHERE code LIKE $1', [`${tag.toUpperCase()}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { statsChecks, statsScaleChecks, statsWorld };
