'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const MIN = 60 * 1000;

async function accessLogWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.createRole({ id: 'privacy_officer', name: { en: 'Privacy officer', th: 'เจ้าหน้าที่คุ้มครองข้อมูล' }, permissions: ['access.audit'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home, role = 'staff') => (await db.createUser({
    studentId: `al${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role, orgUnitId: home, roles,
  })).id;
  ids.auditFac = await person('Audit Faculty', [{ roleId: 'privacy_officer', scopeUnitId: units.fac.id }], units.fac.id);
  ids.auditFar = await person('Audit Far', [{ roleId: 'privacy_officer', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.auditRoot = await person('Audit Root', [{ roleId: 'privacy_officer', scopeUnitId: units.top.id }], units.top.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db, [ids.auditFac, ids.auditFar, ids.auditRoot]);
  await access.reload(db);
  const ctx = { ...w.ctx, auth: {}, jobs: null, noticeSources: [] };
  const AL = require('../../server/lib/access-log');
  const x = AL.forCtx(ctx);
  let offset = 0;
  x.clock = () => Date.now() + offset;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const routes = [];
  const fakeRoute = (method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, re, keys, handler, options });
  };
  const register = (file) => require(`../../server/api/${file}`).register(fakeRoute, ctx);
  register('access-log');
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const sent = { headers: null, body: null };
    const res = { statusCode: 200, writeHead: (s, h) => { res.statusCode = s; sent.headers = h; }, end: (b) => { sent.body = b ? b.toString('utf8') : ''; }, setHeader() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode, sent };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const row = (over = {}) => ({
    id: `da_${crypto.randomUUID()}`, subjectId: ids.student, viewerId: ids.teacher, viewerKind: 'user', viewerRef: null, what: 'fees.student', ref: 'r1', unitId: units.dept.id, at: new Date().toISOString(), ...over,
  });
  return { ...w, ctx, x, AL, clock, routes, register, call, row, person, q };
}

async function accessLogChecks({ check, root }) {
  const w = await accessLogWorld(root);
  const { x, AL, db, ids, user, units, call, row, clock, audits, refused } = w;
  try {
    await check('access log: adapter — append only, newest first, filters by subject, viewer, kind, units and time, 500 rows at most per write', async () => {
      assert.equal(typeof db.updateDataAccess, 'undefined');
      assert.equal(typeof db.deleteDataAccess, 'undefined');
      const base = Date.parse('2031-05-01T00:00:00Z');
      const at = (m) => new Date(base + m * MIN).toISOString();
      const list = [
        row({ subjectId: 'sub_a', viewerId: 'v1', at: at(1), unitId: 'ua' }),
        row({ subjectId: 'sub_a', viewerId: 'v2', at: at(3), unitId: 'ua', what: 'thesis.project' }),
        row({ subjectId: 'sub_b', viewerId: 'v1', at: at(2), unitId: 'ub' }),
        row({ subjectId: 'sub_c', viewerId: null, viewerKind: 'apikey', viewerRef: 'key1', at: at(4), unitId: null }),
      ];
      assert.equal(await db.addDataAccess(list), 4);
      assert.equal(await db.addDataAccess([list[0]]), 0);
      assert.deepEqual((await db.listDataAccess({ from: at(0), to: at(5) })).map((r) => r.subjectId), ['sub_c', 'sub_a', 'sub_b', 'sub_a']);
      assert.deepEqual((await db.listDataAccess({ subjectId: 'sub_a', from: at(0) })).map((r) => r.viewerId), ['v2', 'v1']);
      assert.equal(await db.countDataAccess({ viewerId: 'v1' }), 2);
      assert.equal(await db.countDataAccess({ what: 'thesis.project', from: at(0) }), 1);
      assert.equal(await db.countDataAccess({ unitIds: ['ua', 'ub'], from: at(0), to: at(5) }), 3, 'a row without a unit is left out of a unit filter');
      assert.equal(await db.countDataAccess({ from: at(2), to: at(4) }), 2, 'from inclusive, to exclusive');
      const ak = (await db.listDataAccess({ subjectId: 'sub_c' }))[0];
      assert.deepEqual([ak.viewerId, ak.viewerKind, ak.viewerRef, ak.unitId], [null, 'apikey', 'key1', null]);
      assert.equal((await db.listDataAccess({ from: at(0), limit: 1, offset: 1 }))[0].subjectId, 'sub_a');
      await assert.rejects(db.addDataAccess(Array.from({ length: 501 }, () => row())), /at most 500/);
      await assert.rejects(db.addDataAccess([{ subjectId: 'x' }]), /needs an id/);
    });

    await check('access log: the merged "who viewed my data" list holds grade views, record views and access rows newest first, without the person\'s own reads', async () => {
      const s = (await db.createUser({ studentId: 'mrg001', email: 'mrg001@example.org', name: 'Merge Student', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] })).id;
      const base = Date.parse('2031-06-01T00:00:00Z');
      const at = (m) => new Date(base + m * MIN).toISOString();
      await db.addGradeView({ studentId: s, viewerId: ids.teacher, what: 'grades', at: at(1) });
      await db.addGradeView({ studentId: s, viewerId: s, what: 'transcript', at: at(2) });
      await db.addRecordView({ recordUserId: s, viewerId: ids.officer, what: 'record', at: at(3) });
      await db.addRecordView({ recordUserId: s, viewerId: s, what: 'photo', at: at(4) });
      await db.addDataAccess([row({ subjectId: s, viewerId: ids.head, what: 'thesis.project', at: at(5) }), row({ subjectId: s, viewerId: null, viewerKind: 'system', viewerRef: 'job.x', what: 'fees.student', at: at(6) })]);
      const all = await db.listPersonalViews({ subjectId: s });
      assert.deepEqual(all.map((v) => [v.source, v.what]), [['access', 'fees.student'], ['access', 'thesis.project'], ['records', 'records.record'], ['grades', 'grades.grades']]);
      assert.equal(await db.countPersonalViews({ subjectId: s }), 4);
      assert.deepEqual((await db.listPersonalViews({ subjectId: s, sources: ['grades', 'records'] })).map((v) => v.source), ['records', 'grades']);
      assert.deepEqual((await db.listPersonalViews({ subjectId: s, accessWhats: ['thesis.project'] })).map((v) => v.what), ['thesis.project', 'records.record', 'grades.grades']);
      assert.equal(await db.countPersonalViews({ subjectId: s, from: at(3), to: at(6) }), 2);
      assert.deepEqual((await db.listPersonalViews({ subjectId: s, limit: 2, offset: 1 })).map((v) => v.what), ['thesis.project', 'records.record']);
      assert.deepEqual(Object.keys(all[0]).sort(), ['at', 'source', 'viewerId', 'viewerKind', 'viewerRef', 'what']);
      assert.deepEqual(await db.listPersonalViews({}), []);
    });

    await check('access log: log() writes one row per subject with the subject\'s unit, none for the viewer, none while off, once per 10 minutes for a repeat', async () => {
      const viewer = await user('officer');
      assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L1', subjects: [ids.student, ids.student2, ids.student, viewer.id, '', null] }), 2);
      const rows = await db.listDataAccess({ viewerId: viewer.id, what: 'fees.student' });
      assert.deepEqual(rows.map((r) => r.subjectId).sort(), [ids.student, ids.student2].sort());
      assert.ok(rows.every((r) => r.unitId === units.dept.id && r.ref === 'L1' && r.viewerKind === 'user' && /^da_[0-9a-f-]{36}$/.test(r.id)));
      assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L1', subjects: [ids.student] }), 0, 'repeat within 10 minutes');
      assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L2', subjects: [ids.student] }), 1, 'another ref is another read');
      clock.add(11 * MIN);
      try {
        assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L1', subjects: [ids.student] }), 1, 'after 10 minutes it is logged again');
      } finally {
        clock.reset();
      }
      assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L3', subjects: [viewer.id] }), 0, 'own data is not logged');
      w.off.add('accessLog');
      try {
        assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L4', subjects: [ids.student] }), 0);
      } finally {
        w.off.delete('accessLog');
      }
      w.off.add('fees');
      try {
        assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'L5', subjects: [ids.student] }), 0, 'a kind of a system that is off is not logged');
      } finally {
        w.off.delete('fees');
      }
      assert.equal(await AL.log(w.ctx, { viewerKind: 'apikey', viewerRef: 'key_1', what: 'fees.student', ref: 'L6', subjects: [{ id: ids.student, unitId: 'given-unit' }] }), 1);
      const machine = (await db.listDataAccess({ subjectId: ids.student, what: 'fees.student' })).find((r) => r.ref === 'L6');
      assert.deepEqual([machine.viewerId, machine.viewerKind, machine.viewerRef, machine.unitId], [null, 'apikey', 'key_1', 'given-unit']);
      await assert.rejects(AL.log(w.ctx, { viewer, what: 'no.such.kind', subjects: [ids.student] }), /unknown kind/);
      assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: '../../etc', subjects: [ids.student3] }), 1);
      assert.equal((await db.listDataAccess({ subjectId: ids.student3 }))[0].ref, '', 'a ref that is not an id is not stored');
    });

    await check('access log: a failing write answers 503 access_log_unavailable (fail closed) and the next read tries again', async () => {
      const viewer = await user('teacher2');
      const real = db.addDataAccess;
      const warned = [];
      const oldWarn = console.warn;
      db.addDataAccess = async () => { throw new Error('disk full'); };
      console.warn = (m) => warned.push(String(m));
      try {
        await refused(AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'F1', subjects: [ids.student] }), 'access_log_unavailable', 503);
      } finally {
        db.addDataAccess = real;
        console.warn = oldWarn;
      }
      assert.equal(await AL.log(w.ctx, { viewer, what: 'fees.student', ref: 'F1', subjects: [ids.student] }), 1, 'nothing was remembered from the failed write');
      assert.ok(warned.every((m) => !m.includes(ids.student)), 'the warning names no person');
    });

    await check('access log: "who viewed my data" shows the date, the kind, the viewer\'s name and role only — never email or unit — and machine and job viewers by kind', async () => {
      const s = (await db.createUser({ studentId: 'own001', email: 'own001@example.org', name: 'Own Student', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] })).id;
      await w.access.reload(db);
      const me = await db.findUserById(s);
      await db.addDataAccess([row({ subjectId: s, viewerId: ids.officer, what: 'absences.request' }), row({ subjectId: s, viewerId: null, viewerKind: 'apikey', viewerRef: 'key9', what: 'fees.student' }),
        row({ subjectId: s, viewerId: null, viewerKind: 'system', viewerRef: 'job.y', what: 'fees.student' })]);
      await db.addGradeView({ studentId: s, viewerId: ids.teacher, what: 'scholarship' });
      x.useSystemNames(async (kind, refs) => new Map(kind === 'apikey' ? refs.map((r) => [r, `Library system ${r}`]) : []));
      const out = (await call('GET', '/api/privacy/views', { user: me })).out;
      assert.equal(out.total, 4);
      const text = JSON.stringify(out);
      for (const bad of ['example.org', units.fac.id, units.dept.id, ids.officer, ids.teacher, 'job.y']) assert.ok(!text.includes(bad), `no ${bad}`);
      const officer = out.items.find((i) => i.what === 'absences.request');
      assert.deepEqual(Object.keys(officer.viewer).sort(), ['name', 'role']);
      assert.equal(officer.viewer.name, 'Exam Officer');
      assert.deepEqual(officer.viewer.role.en.length > 0, true);
      assert.deepEqual(officer.label, { en: 'Leave or make-up exam request', th: 'คำขอลาหรือสอบชดเชย' });
      assert.deepEqual(out.items.find((i) => i.viewer.system === 'apikey').viewer, { system: 'apikey', name: 'Library system key9' });
      assert.deepEqual(out.items.find((i) => i.viewer.system === 'job').viewer, { system: 'job' });
      assert.equal(out.items.find((i) => i.what === 'grades.scholarship').label.en, 'GPAX for a scholarship');
      w.off.add('grades');
      try {
        assert.equal((await call('GET', '/api/privacy/views', { user: me })).out.total, 3, 'grade views are gone while grades is off');
      } finally {
        w.off.delete('grades');
      }
      w.off.add('absences');
      try {
        assert.equal((await call('GET', '/api/privacy/views', { user: me })).out.items.some((i) => i.what === 'absences.request'), false, 'kinds of a system that is off are gone');
      } finally {
        w.off.delete('absences');
      }
      assert.equal((await call('GET', '/api/privacy/views', { user: me, query: { limit: 1000 } })).out.limit, 200);
      assert.equal((await call('GET', '/api/privacy/views', { user: me, query: { limit: 1, offset: 1 } })).out.items.length, 1);
      const bad = await call('GET', '/api/privacy/views', { user: me, query: { from: '2031-13-01' } });
      assert.deepEqual([bad.status, bad.code], [400, 'invalid_fields']);
      const order = await call('GET', '/api/privacy/views', { user: me, query: { from: '2031-02-02', to: '2031-02-01' } });
      assert.deepEqual([order.status, order.code], [400, 'invalid_fields']);
      assert.equal((await call('GET', '/api/privacy/views', { user: me, query: { from: '2099-01-01' } })).out.total, 0);
      await db.updateUser(s, { active: false });
      try {
        assert.equal((await call('GET', '/api/privacy/views', { user: await db.findUserById(s) })).status, 404);
      } finally {
        await db.updateUser(s, { active: true });
      }
    });

    await check('access log: office search needs access.audit over the subject\'s unit — admin 403, another unit 404, rows outside the scope never listed, root sees all', async () => {
      const s = await user('student');
      const far = await user('far');
      await db.addDataAccess([row({ subjectId: s.id, viewerId: ids.teacher, unitId: s.orgUnitId, what: 'integrity.case', ref: 'OS1' }), row({ subjectId: far.id, viewerId: ids.teacher, unitId: far.orgUnitId, what: 'integrity.case', ref: 'OS2' })]);
      for (const who of ['admin', 'officer', 'student', 'teacher']) {
        for (const p of ['/api/access-log', '/api/access-log.csv', '/api/access-log/heavy', '/api/access-log/settings']) assert.equal((await call('GET', p, { user: await user(who) })).status, 403, `${who} ${p}`);
      }
      const fac = await user('auditFac');
      const mine = (await call('GET', '/api/access-log', { user: fac, query: { what: 'integrity.case' } })).out;
      assert.ok(mine.items.some((r) => r.ref === 'OS1'));
      assert.ok(!mine.items.some((r) => r.ref === 'OS2'), 'a row of another unit is not listed');
      assert.ok(mine.kinds.some((k) => k.what === 'integrity.case'));
      assert.equal((await call('GET', '/api/access-log', { user: fac, query: { subject: far.studentId } })).status, 404);
      assert.equal((await call('GET', '/api/access-log', { user: fac, query: { subject: 'nobody-here' } })).status, 404);
      assert.equal((await call('GET', '/api/access-log', { user: fac, query: { unitId: units.fac2.id } })).status, 404);
      assert.equal((await call('GET', '/api/access-log', { user: fac, query: { unitId: 'ou_nope' } })).status, 404);
      const bySubject = (await call('GET', '/api/access-log', { user: fac, query: { subject: s.studentId, what: 'integrity.case' } })).out;
      assert.ok(bySubject.items.length >= 1 && bySubject.items.every((r) => r.subject.id === s.id));
      const first = bySubject.items[0];
      assert.equal(first.viewer.name, 'Exam Teacher');
      assert.equal(first.subject.studentId, 's0001');
      const byViewer = (await call('GET', '/api/access-log', { user: fac, query: { viewer: (await user('teacher')).studentId } })).out;
      assert.ok(byViewer.items.every((r) => r.viewer.id === ids.teacher));
      assert.deepEqual([(await call('GET', '/api/access-log', { user: fac, query: { what: 'bad kind' } })).code], ['invalid_fields']);
      const rootSees = (await call('GET', '/api/access-log', { user: await user('auditRoot'), query: { what: 'integrity.case' } })).out;
      assert.ok(rootSees.items.some((r) => r.ref === 'OS1') && rootSees.items.some((r) => r.ref === 'OS2'));
      assert.equal((await call('GET', '/api/access-log', { user: await user('auditFar'), query: { what: 'integrity.case' } })).out.items.some((r) => r.ref === 'OS1'), false);
      assert.equal((await call('GET', '/api/access-log', { user: fac, query: { limit: 5000 } })).out.limit, 200);
    });

    await check('access log: the office CSV holds the filtered rows, guards formulas and leaves one audit line with the filter kinds and the row count only', async () => {
      const s = await user('student2');
      const marker = '=HYPERLINK("x")';
      const sly = (await db.createUser({ studentId: 'csv001', email: 'csv001@example.org', name: marker, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.dept.id, roles: [] })).id;
      await db.addDataAccess([row({ subjectId: s.id, viewerId: sly, unitId: s.orgUnitId, what: 'transfer.request', ref: 'CSV1' })]);
      const before = audits.length;
      const r = await call('GET', '/api/access-log.csv', { user: await user('auditFac'), query: { subject: s.studentId, what: 'transfer.request' } });
      assert.equal(r.status, 200);
      assert.match(r.sent.headers['Content-Type'], /text\/csv/);
      assert.equal(r.sent.headers['Cache-Control'], 'no-store');
      assert.ok(r.sent.body.includes('CSV1') && r.sent.body.includes(`"'${marker.replace(/"/g, '""')}"`));
      const lines = audits.slice(before);
      assert.equal(lines.length, 1);
      assert.equal(lines[0].action, 'access_log_exported');
      assert.equal(lines[0].name, 'filters=subject,what rows=1');
      assert.ok(!JSON.stringify(lines).includes(s.id) && !JSON.stringify(lines).includes(s.studentId));
    });

    await check('access log: heavy viewers — one aggregate per day over the scope, the threshold from the settings, the job leaves a notice for holders only', async () => {
      const day = x.yesterday();
      const { from } = x.dayBounds(day);
      const at = new Date(Date.parse(from) + 3600e3).toISOString();
      const people = [];
      for (let i = 0; i < 12; i += 1) people.push(row({ subjectId: `heavy_${i}`, viewerId: ids.teacher2, unitId: units.dept.id, what: 'fees.student', at, ref: `H${i}` }));
      for (let i = 0; i < 12; i += 1) people.push(row({ subjectId: `heavyfar_${i}`, viewerId: ids.head, unitId: units.dept2.id, what: 'fees.student', at, ref: `HF${i}` }));
      people.push(row({ subjectId: 'heavy_0', viewerId: ids.teacher2, unitId: units.dept.id, what: 'fees.student', at, ref: 'again' }));
      await db.addDataAccess(people);
      w.settings.saveOverrides({ ...w.settings.getOverrides(), accessLog: { heavyMinSubjects: 10 } });
      try {
        const fac = (await call('GET', '/api/access-log/heavy', { user: await user('auditFac') })).out;
        assert.equal(fac.day, day);
        assert.equal(fac.minSubjects, 10);
        assert.deepEqual(fac.items.map((i) => [i.viewer.id, i.subjects, i.reads]), [[ids.teacher2, 12, 13]]);
        const all = (await call('GET', '/api/access-log/heavy', { user: await user('auditRoot'), query: { day } })).out;
        assert.equal(all.items.length, 2);
        assert.equal((await call('GET', '/api/access-log/heavy', { user: await user('auditRoot'), query: { day: '2031-02-30' } })).code, 'invalid_fields');
        assert.deepEqual(await x.noticesFor(await user('auditFac'), 0), [], 'no notice before the job ran');
        assert.deepEqual(await x.runHeavy(), { day, viewers: 2 });
        const n = await x.noticesFor(await user('auditFac'), 0);
        assert.equal(n.length, 1);
        assert.equal(n[0].kind, 'access_log_heavy');
        assert.match(n[0].title.en, /: 1$/);
        assert.equal(n[0].href, `/access-log?day=${day}#heavy`);
        assert.match((await x.noticesFor(await user('auditRoot'), 0))[0].title.en, /: 2$/);
        for (const who of ['admin', 'teacher2', 'student']) assert.deepEqual(await x.noticesFor(await user(who), 0), [], who);
        assert.deepEqual(await x.noticesFor(await user('auditFac'), Date.now() + 3600e3), [], 'an older notice is not repeated');
        w.settings.saveOverrides({ ...w.settings.getOverrides(), accessLog: { heavyMinSubjects: 50 } });
        assert.equal((await call('GET', '/api/access-log/heavy', { user: await user('auditRoot'), query: { day } })).out.items.length, 0);
      } finally {
        w.settings.saveOverrides({ ...w.settings.getOverrides(), accessLog: { heavyMinSubjects: 50 } });
      }
    });

    await check('access log: settings — root holder only, password required, unknown keys and values outside 10–1,000 refused', async () => {
      assert.deepEqual((await call('GET', '/api/access-log/settings', { user: await user('auditRoot') })).out.settings, { heavyMinSubjects: 50 });
      assert.equal((await call('GET', '/api/access-log/settings', { user: await user('auditFac') })).status, 403);
      assert.equal((await call('POST', '/api/access-log/settings', { user: await user('admin'), body: { heavyMinSubjects: 20, password: 'x' } })).status, 403);
      assert.equal((await call('POST', '/api/access-log/settings', { user: await user('auditFac'), body: { heavyMinSubjects: 20, password: 'x' } })).status, 403);
      for (const body of [{ colour: 1, password: 'x' }, { heavyMinSubjects: 9, password: 'x' }, { heavyMinSubjects: 1001, password: 'x' }, { heavyMinSubjects: '20', password: 'x' }]) {
        const r = await call('POST', '/api/access-log/settings', { user: await user('auditRoot'), body });
        assert.deepEqual([r.status, r.code], [400, 'invalid_fields'], JSON.stringify(body));
      }
      const noProof = await call('POST', '/api/access-log/settings', { user: await user('auditRoot'), body: { heavyMinSubjects: 20 } });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      assert.deepEqual(x.config(), { heavyMinSubjects: 50 });
      w.settings.saveOverrides({ ...w.settings.getOverrides(), accessLog: { heavyMinSubjects: 5000 } });
      assert.deepEqual(x.config(), { heavyMinSubjects: 50 }, 'a stored value out of range reads as the default');
      w.settings.saveOverrides({ ...w.settings.getOverrides(), accessLog: { heavyMinSubjects: 50 } });
    });

    await check('access log: off = gone — every route answers 404 before rights, no session key, no notices; access.audit is protected and nobody gets it automatically', async () => {
      const P = require('../../server/lib/permissions');
      const M = require('../../server/lib/registration/migrate');
      assert.ok(P.PROTECTED.has('access.audit'));
      for (const r of P.BUILT_IN_ROLES) assert.ok(!r.permissions.includes('access.audit'), r.id);
      for (const [role, list] of Object.entries(M.GRANTS || {})) assert.ok(!list.includes('access.audit'), role);
      assert.ok(!(P.ADMIN_GRANTS || []).includes('access.audit'));
      assert.equal(w.access.can(await user('admin'), 'access.audit'), false);
      assert.ok(w.routes.length >= 6 && w.routes.every((r) => r.options.feature === 'accessLog'), 'every route is switched by accessLog');
      w.off.add('accessLog');
      try {
        for (const r of w.routes) {
          const url = r.pattern;
          assert.equal((await call(r.method, url, { user: await user('auditRoot'), body: {} })).status, 404, url);
          assert.equal((await call(r.method, url, { user: await user('student'), body: {} })).status, 404, url);
        }
        assert.deepEqual(await x.noticesFor(await user('auditRoot'), 0), []);
        assert.equal(x.on(), false);
      } finally {
        w.off.delete('accessLog');
      }
      assert.deepEqual(x.session(await user('student')), { own: true, audit: false, root: false });
      assert.deepEqual(x.session(await user('auditFac')), { own: true, audit: true, root: false });
      assert.deepEqual(x.session(await user('auditRoot')), { own: true, audit: true, root: true });
      assert.deepEqual(x.session(await user('admin')), { own: true, audit: false, root: false });
      const src = fs.readFileSync(path.join(root, 'server', 'api', 'auth.js'), 'utf8');
      assert.match(src, /features\.on\('accessLog'\) && accessLog\(ctx\)\.on\(\) \? \{ accessLog:/);
      const jobs = [];
      require('../../server/lib/access-log/jobs').registerJobs({ ...w.ctx, jobs: { has: () => false, every: (name, o) => jobs.push([name, o]) } });
      assert.deepEqual(jobs, [['access-log.heavy', { minutes: 1440, feature: 'accessLog' }]]);
    });

    await check('access log: pages — no innerHTML, every part of /privacy names its feature, the menu rows follow the session, the page is listed for the app', async () => {
      const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
      for (const f of ['privacy.js', 'privacy-views.js', 'privacy-parts.js', 'access-log.js']) assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(read('public', 'js', 'pages', f)), f);
      for (const f of ['privacy.css', 'access-log.css']) {
        const css = read('public', 'css', 'pages', f);
        assert.ok(!/\/\*/.test(css), `${f} has no comments`);
        assert.ok(!/prefers-color-scheme/.test(css), `${f} has one theme`);
        assert.ok(!/\b\d+px\b/.test(css.replace(/1px solid|2px solid|outline-offset: 2px/g, '')), `${f} sizes in rem`);
      }
      const parts = read('public', 'js', 'pages', 'privacy-parts.js');
      assert.match(parts, /\{ id: 'views', feature: 'accessLog', label: 'accesslog\.part\.views', module: '\.\/privacy-views\.js' \}/);
      const menus = read('public', 'js', 'core', 'menus.js');
      assert.match(menus, /id: 'privacy', href: '\/privacy', icon: 'shield', label: 'privacy\.nav', group: 'me'/);
      assert.match(menus, /id: 'access-log', href: '\/access-log', icon: 'eye', label: 'accesslog\.nav', group: 'manage'/);
      const shell = read('public', 'js', 'core', 'app-shell.js');
      assert.ok(shell.includes("'/privacy'") && shell.includes("'/access-log'"));
      for (const v of ['privacy.html', 'access-log.html']) assert.ok(!/<!--/.test(read('views', v)), v);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { accessLogChecks, accessLogWorld };
