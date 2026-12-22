'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { accessLogWorld } = require('./access-log');

const FILES = ['absences', 'activities', 'advisors', 'assistance', 'feedback', 'fees', 'integrity', 'internships', 'issues', 'scholarships', 'thesis', 'transfer'];

function specs(w) {
  const approvals = require('../../server/lib/approvals');
  const flows = () => approvals.attach(w.ctx);
  const lib = (name) => require(`../../server/lib/${name}`).forCtx(w.ctx);
  const person = (id) => ({ id, name: 'Shown Name', studentId: 'S1' });
  return [
    { what: 'fees.student', url: (r) => `/api/fees/office/students/${r}`, target: () => [flows().fees, 'officeStudent'], answer: (s) => ({ student: person(s), invoices: [] }) },
    { what: 'advisors.advisee', url: (r) => `/api/advisors/advisees/${r}`, target: () => [lib('advisors'), 'advisee'], answer: (s) => ({ student: { userId: s, studentId: 'S1', name: 'x' }, results: null }) },
    { what: 'scholarships.application', url: (r) => `/api/scholarships/office/applications/${r}`, target: () => [flows().scholarships, 'officeApplication'], answer: (s) => ({ application: { id: 'a', student: { userId: s, studentId: 'S1', name: 'x' } } }) },
    { what: 'internships.office', url: (r) => `/api/internships/office/${r}`, target: () => [flows().internships, 'officeOne'], answer: (s) => ({ internship: { id: 'i', student: { userId: s, studentId: 'S1', name: 'x' } }, logs: [] }) },
    { what: 'internships.supervising', url: (r) => `/api/internships/supervising/${r}`, target: () => [flows().internships, 'supervisingOne'], answer: (s) => ({ internship: { id: 'i', student: { userId: s } }, logs: [] }) },
    { what: 'assistance.request', url: (r) => `/api/assistance/requests/${r}`, target: () => [flows().assistance, 'view'], answer: (s) => ({ request: { id: 'r' }, student: person(s) }), own: () => ({ request: { id: 'r' }, student: null }) },
    { what: 'integrity.case', url: (r) => `/api/integrity/cases/${r}`, target: () => [flows().integrity, 'view'], answer: (s) => ({ integrity: { id: 'k', student: person(s) } }) },
    { what: 'absences.request', url: (r) => `/api/absences/requests/${r}`, target: () => [flows().absences, 'view'], answer: (s) => ({ request: { id: 'r' }, student: person(s), role: 'office' }), own: () => ({ request: { id: 'r' }, role: 'own' }) },
    { what: 'transfer.request', url: (r) => `/api/transfer/requests/${r}`, target: () => [flows().transfer, 'view'], answer: (s) => ({ request: { id: 'r' }, level: 'office', student: person(s) }), own: () => ({ request: { id: 'r' }, level: 'own' }) },
    { what: 'thesis.project', url: (r) => `/api/thesis/${r}`, target: () => [flows().thesis, 'view'], answer: (s) => ({ thesis: { id: 't', student: person(s) } }) },
    { what: 'activities.hours', url: (r) => `/api/activities/office/hours/${r}`, target: () => [flows().activities, 'officeHours'], answer: (s) => ({ items: [], total: 0, student: person(s) }) },
    {
      what: 'feedback.sender', url: (r) => `/api/feedback/office/${r}`, target: () => [lib('feedback'), 'officeItem'], answer: () => ({ item: { id: 'f', sender: { name: 'x', studentId: 'S1' } } }),
      own: () => ({ item: { id: 'f', sender: null } }), stub: (s) => ({ getFeedback: async (id) => ({ id, anonymous: false, senderId: s }) }),
    },
    {
      what: 'issues.reporter', url: (r) => `/api/issues/${r}`, target: () => [lib('issues'), 'view'], answer: () => ({ issue: { id: 'i' }, viewer: { reporter: false, staff: true, handler: true, manager: false } }),
      own: () => ({ issue: { id: 'i' }, viewer: { reporter: false, staff: true, handler: false, manager: false } }), stub: (s) => ({ getIssue: async (id) => ({ id, reporterId: s }) }),
    },
  ];
}

async function accessLogViewsChecks({ check, root }) {
  const w = await accessLogWorld(root);
  const { db, ids, units, user, call, routes } = w;
  try {
    for (const f of FILES) w.register(f);
    const list = specs(w);

    await check('access log views: each of the 13 routes of step 10a section 9.1 has exactly one log line with its own kind', async () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const seen = [];
      for (const f of FILES) {
        const src = fs.readFileSync(path.join(root, 'server', 'api', `${f}.js`), 'utf8');
        for (const m of src.matchAll(/await accessLog\.log\(ctx, \{ viewer: user, what: '([a-z.]+)', ref: .+?, answer: out \}\);/g)) seen.push(m[1]);
        assert.equal((src.match(/accessLog\./g) || []).length, (src.match(/await accessLog\.log\(/g) || []).length, `${f}: only log lines`);
      }
      assert.deepEqual(seen.sort(), list.map((s) => s.what).sort());
      const K = require('../../server/lib/access-log/kinds');
      for (const s of list) assert.ok(K.kindOf(s.what), s.what);
    });

    let n = 0;
    for (const s of list) {
      await check(`access log views: ${s.what} — one row per subject with the subject's unit, none for a repeat or for the person's own read, 503 and no data when the row cannot be written`, async () => {
        const [obj, name] = s.target();
        const real = obj[name];
        const subject = await user('student');
        const viewer = await user('officer');
        let answer = s.answer(subject.id);
        obj[name] = async () => JSON.parse(JSON.stringify(answer));
        const stubs = s.stub ? s.stub(subject.id) : {};
        const kept = Object.fromEntries(Object.keys(stubs).map((k) => [k, db[k]]));
        Object.assign(db, stubs);
        try {
          n += 1;
          const ref = `ref_${n}_${crypto.randomBytes(3).toString('hex')}`;
          const first = await call('GET', s.url(ref), { user: viewer });
          assert.equal(first.status, 200, `${s.what}: ${first.code || ''}`);
          assert.deepEqual(first.out, answer);
          const rows = await db.listDataAccess({ what: s.what, viewerId: viewer.id });
          const mine = rows.filter((r) => r.ref === ref);
          assert.equal(mine.length, 1);
          assert.deepEqual([mine[0].subjectId, mine[0].unitId, mine[0].viewerKind], [subject.id, units.dept.id, 'user']);
          assert.equal((await call('GET', s.url(ref), { user: viewer })).status, 200);
          assert.equal((await db.listDataAccess({ what: s.what, viewerId: viewer.id })).filter((r) => r.ref === ref).length, 1, 'a repeat within 10 minutes adds nothing');
          const ownRef = `${ref}_own`;
          answer = s.own ? s.own() : s.answer(subject.id);
          assert.equal((await call('GET', s.url(ownRef), { user: subject })).status, 200);
          if (s.own) assert.equal((await call('GET', s.url(ownRef), { user: viewer })).status, 200);
          assert.equal((await db.listDataAccess({ what: s.what })).filter((r) => r.ref === ownRef).length, 0, 'own reads and answers without another person write nothing');
          answer = s.answer(subject.id);
          const write = db.addDataAccess;
          const warn = console.warn;
          db.addDataAccess = async () => { throw new Error('down'); };
          console.warn = () => {};
          try {
            const failed = await call('GET', s.url(`${ref}_fail`), { user: viewer });
            assert.deepEqual([failed.status, failed.code, failed.out], [503, 'access_log_unavailable', undefined]);
          } finally {
            db.addDataAccess = write;
            console.warn = warn;
          }
        } finally {
          obj[name] = real;
          Object.assign(db, kept);
        }
      });
    }

    await check('access log views: real answers — the fee office and the activity office opening a student write a row with that student', async () => {
      await db.createRole({ id: 'al_fee_view', name: { en: 'Fee viewer', th: 'ดูการเงิน' }, permissions: ['fees.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
      await db.createRole({ id: 'al_act', name: { en: 'Activities office', th: 'งานกิจกรรม' }, permissions: ['activities.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
      const feeId = await w.person('Real Fee Viewer', [{ roleId: 'al_fee_view', scopeUnitId: units.fac.id }], units.fac.id);
      const actId = await w.person('Real Activity Office', [{ roleId: 'al_act', scopeUnitId: units.fac.id }], units.fac.id);
      await w.access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db, [feeId, actId]);
      await w.access.reload(db);
      const student = await user('student2');
      const fee = await call('GET', `/api/fees/office/students/${student.id}`, { user: await db.findUserById(feeId) });
      assert.equal(fee.status, 200, fee.code);
      assert.equal(fee.out.student.id, student.id);
      assert.deepEqual((await db.listDataAccess({ viewerId: feeId })).map((r) => [r.subjectId, r.what, r.ref]), [[student.id, 'fees.student', student.id]]);
      const act = await call('GET', `/api/activities/office/hours/${student.id}`, { user: await db.findUserById(actId) });
      assert.equal(act.status, 200, act.code);
      assert.deepEqual((await db.listDataAccess({ viewerId: actId })).map((r) => [r.subjectId, r.what]), [[student.id, 'activities.hours']]);
      const far = await call('GET', `/api/fees/office/students/${(await user('far')).id}`, { user: await db.findUserById(feeId) });
      assert.equal(far.status, 404);
      assert.equal(await db.countDataAccess({ viewerId: feeId }), 1, 'a refused read writes nothing');
      const seen = (await call('GET', '/api/privacy/views', { user: student })).out;
      assert.ok(seen.items.some((i) => i.what === 'fees.student' && i.viewer.name === 'Real Fee Viewer'));
      assert.ok(seen.items.some((i) => i.what === 'activities.hours' && i.viewer.name === 'Real Activity Office'));
    });

    await check('access log views: 50 reads of the same person at once by one viewer give one row; 50 different people give 50', async () => {
      const AL = require('../../server/lib/access-log');
      const viewer = await user('head');
      const out = await Promise.all(Array.from({ length: 50 }, () => AL.log(w.ctx, { viewer, what: 'thesis.project', ref: 'RACE1', subjects: [ids.student] })));
      assert.equal(out.reduce((a, b) => a + b, 0), 1);
      assert.equal((await db.listDataAccess({ viewerId: viewer.id, what: 'thesis.project' })).filter((r) => r.ref === 'RACE1').length, 1);
      const many = await Promise.all(Array.from({ length: 50 }, (_, i) => AL.log(w.ctx, { viewer, what: 'thesis.project', ref: 'RACE2', subjects: [{ id: `race_${i}`, unitId: null }] })));
      assert.equal(many.reduce((a, b) => a + b, 0), 50);
    });

    assert.ok(routes.length > 50);
  } finally {
    w.cleanup();
    require('../../server/lib/graduation/hooks').dropActivityHours('activities');
  }
}

async function accessLogPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const MIN = 60e3;
  const base = Date.parse('2032-03-01T00:00:00Z');
  const at = (m) => new Date(base + m * MIN).toISOString();
  const row = (over) => ({ id: `da_${tag}_${crypto.randomUUID()}`, subjectId: `${tag}s1`, viewerId: `${tag}v1`, viewerKind: 'user', viewerRef: null, what: 'fees.student', ref: 'r', unitId: `${tag}ua`, at: at(0), ...over });
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    const seen = [];
    pg.Pool.prototype.query = function counting(text, params) {
      seen.push({ text, params });
      return orig.apply(this, [text, params]);
    };
    try {
      return { out: await fn(), n: seen.length, seen };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check('access log (postgres): same answers as json — filters, merged list without own reads, heavy aggregate, repeated ids skipped', async () => {
      const s = `${tag}s1`;
      assert.equal(await db.addDataAccess([
        row({ at: at(1) }), row({ at: at(3), what: 'thesis.project', viewerId: `${tag}v2` }), row({ subjectId: `${tag}s2`, at: at(2), unitId: `${tag}ub` }),
        row({ viewerId: null, viewerKind: 'apikey', viewerRef: 'key1', at: at(4), unitId: null }), row({ viewerId: s, at: at(5) }),
      ]), 5);
      const again = row({ at: at(6) });
      assert.equal(await db.addDataAccess([again]), 1);
      assert.equal(await db.addDataAccess([again]), 0);
      assert.equal(await db.countDataAccess({ unitIds: [`${tag}ua`, `${tag}ub`] }), 5);
      assert.equal(await db.countDataAccess({ subjectId: s, from: at(2), to: at(5) }), 2);
      assert.deepEqual((await db.listDataAccess({ subjectId: s, what: 'fees.student' })).map((r) => r.at), [at(6), at(5), at(4), at(1)]);
      await client.query("INSERT INTO scx_grade_views (id, student_id, viewer_id, at, what) VALUES ($1, $2, $3, $4, 'grades'), ($5, $2, $2, $6, 'transcript')", [`gv_${tag}1`, s, `${tag}v9`, at(7), `gv_${tag}2`, at(8)]);
      await client.query("INSERT INTO scx_record_views (id, record_user_id, viewer_id, at, what) VALUES ($1, $2, $3, $4, 'record')", [`rv_${tag}1`, s, `${tag}v8`, at(9)]);
      const merged = await counted(() => db.listPersonalViews({ subjectId: s, limit: 50 }));
      assert.equal(merged.n, 1);
      assert.deepEqual(merged.out.map((v) => [v.source, v.what]), [['records', 'records.record'], ['grades', 'grades.grades'], ['access', 'fees.student'], ['access', 'fees.student'], ['access', 'thesis.project'], ['access', 'fees.student']]);
      assert.equal(merged.out.find((v) => v.viewerKind === 'apikey').viewerRef, 'key1');
      const total = await counted(() => db.countPersonalViews({ subjectId: s }));
      assert.deepEqual([total.n, total.out], [1, 6]);
      assert.deepEqual((await db.listPersonalViews({ subjectId: s, sources: ['access'], accessWhats: ['thesis.project'] })).map((v) => v.what), ['thesis.project']);
      assert.deepEqual((await db.listPersonalViews({ subjectId: s, limit: 2, offset: 2 })).map((v) => v.what), ['fees.student', 'fees.student']);
      const heavy = await counted(() => db.dataAccessHeavy({ from: at(0), to: at(10), unitIds: [`${tag}ua`, `${tag}ub`], minSubjects: 2, limit: 10 }));
      assert.equal(heavy.n, 1);
      assert.deepEqual(heavy.out, [{ viewerId: `${tag}v1`, viewerKind: 'user', viewerRef: null, subjects: 2, reads: 3 }]);
    });

    await check('access log (postgres): 200,000 rows — the person\'s list, the office list by subject and the heavy aggregate use the indexes, one query each', async () => {
      const students = Math.max(1000, Math.min(20000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000));
      await client.query(`INSERT INTO scx_data_access (id, subject_id, viewer_id, viewer_kind, what, ref, unit_id, at)
        SELECT 'da_' || $1 || '_big_' || n, $1 || 'big' || (n % $2), $1 || 'bv' || (n % 600), 'user', 'fees.student', 'r' || n, $1 || 'u' || (n % 40),
          TIMESTAMPTZ '2032-01-01' + make_interval(secs => n * 13) FROM generate_series(1, 200000) n`, [tag, students]);
      await client.query(`INSERT INTO scx_grade_views (id, student_id, viewer_id, at, what)
        SELECT 'gv_' || $1 || '_big_' || n, $1 || 'big' || (n % $2), $1 || 'bv' || (n % 600), TIMESTAMPTZ '2032-01-01' + make_interval(secs => n * 29), 'grades' FROM generate_series(1, 50000) n`, [tag, students]);
      await client.query('ANALYZE scx_data_access; ANALYZE scx_grade_views; ANALYZE scx_record_views');
      const plan = async (q) => (await client.query(`EXPLAIN ${q.text}`, q.params)).rows.map((r) => r['QUERY PLAN']).join(' ');
      const mine = await counted(() => db.listPersonalViews({ subjectId: `${tag}big7`, limit: 50 }));
      assert.equal(mine.n, 1);
      const p1 = await plan(mine.seen[0]);
      assert.match(p1, /scx_data_access_subject_idx/);
      assert.match(p1, /scx_grade_views_student_idx/);
      assert.doesNotMatch(p1, /Seq Scan on scx_data_access/);
      const office = await counted(() => db.listDataAccess({ subjectId: `${tag}big7`, unitIds: [`${tag}u7`], limit: 50 }));
      assert.equal(office.n, 1);
      assert.match(await plan(office.seen[0]), /scx_data_access_subject_idx/);
      const byViewer = await counted(() => db.listDataAccess({ viewerId: `${tag}bv3`, limit: 50 }));
      assert.match(await plan(byViewer.seen[0]), /scx_data_access_viewer_idx/);
      const heavy = await counted(() => db.dataAccessHeavy({ from: '2032-01-02T00:00:00Z', to: '2032-01-03T00:00:00Z', minSubjects: 5, limit: 200 }));
      assert.equal(heavy.n, 1);
      assert.ok(heavy.out.length > 0);
      assert.match(await plan(heavy.seen[0]), /scx_data_access_at_idx/);
    });
  } finally {
    await client.query('DELETE FROM scx_data_access WHERE id LIKE $1', [`da_${tag}_%`]).catch(() => {});
    await client.query('DELETE FROM scx_grade_views WHERE id LIKE $1', [`gv_${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_record_views WHERE id LIKE $1', [`rv_${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { accessLogViewsChecks, accessLogPostgresChecks };
