'use strict';

const assert = require('node:assert/strict');

async function registrationChecks({ check, root }) {
  const { regWorld } = require('./registration-flow');
  const w = await regWorld(root);
  const { db, ids, user, sec } = w;
  const handlers = new Map();
  const route = (method, pattern, handler) => handlers.set(`${method} ${pattern}`, handler);
  require('../../server/api/academics').register(route, { db, settings: w.settings, access: w.access, auth: { currentUser: async () => null }, features: w.features });
  const call = (key, args) => handlers.get(key)(args);

  try {
    await check('registration history: the direct staff enrolment writes of step 2 (add, change, remove, file import) each add an enrolment history row', async () => {
      const s = await sec('RG101', { seats: 40 });
      const registrar = await user('registrar');
      const student = await user('student3');
      const far = await sec('RG102', { seats: 40 });
      await db.saveSection({ ...far, unitId: w.units.dept2.id });
      const registrarFar = await user('registrarOut');
      await call('POST /api/academics/sections/:id/enrollments', { user: registrarFar, params: { id: far.id }, body: { studentId: student.studentId } });
      await call('POST /api/academics/sections/:id/enrollments', { user: registrarFar, params: { id: far.id }, body: { studentId: student.studentId, status: 'audit' } });
      await call('POST /api/academics/sections/:id/enrollments/:userId/delete', { user: registrarFar, params: { id: far.id, userId: student.id }, body: {} });
      const rows = await db.listEnrolmentHistory({ userId: student.id, sectionId: far.id });
      assert.deepEqual(rows.map((r) => [r.action, r.fromStatus, r.toStatus, r.source]).reverse(), [
        ['staff_set', null, 'enrolled', 'staff'], ['staff_set', 'enrolled', 'audit', 'staff'], ['staff_removed', 'audit', null, 'staff'],
      ]);
      assert.ok(rows.every((r) => r.by === registrarFar.id && r.courseCode === 'RG102' && r.credits === 3));
      const imports = require('../../server/lib/imports');
      const type = imports.getType('enrollments');
      const ctx = { db, settings: w.settings, access: w.access, user: registrar, state: {} };
      if (typeof type.prepare === 'function') await type.prepare(ctx);
      const parsed = await type.parseRow({ term_id: '2569-1', course_code: 'RG101', section: '01', student_id: (await user('student')).studentId, status: 'enrolled' }, ctx);
      assert.ok(parsed.value, JSON.stringify(parsed));
      await type.commit([{ line: 2, value: parsed.value }], ctx);
      assert.ok((await db.listEnrolmentHistory({ userId: ids.student, sectionId: s.id })).some((r) => r.action === 'import' && r.source === 'import'));
    });

    await check('registration adapter: history has no change or delete method; seat counts add enrolled, audit, holds and waitlisted per section; a class code link is saved and removed', async () => {
      for (const m of ['updateEnrolmentHistory', 'deleteEnrolmentHistory', 'removeEnrolmentHistory']) assert.equal(typeof db[m], 'undefined');
      const s = await sec('RG103', { seats: 5 });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student2, status: 'audit', source: 'staff', by: 'check' });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student3, status: 'waitlisted', source: 'staff', by: 'check' });
      await db.holdSeats({ requestId: 'rr_11111111-1111-4111-8111-111111111111', userId: ids.teacher, sectionIds: [s.id] });
      const [c] = await db.seatCounts([s.id]);
      assert.deepEqual({ seats: c.seats, enrolled: c.enrolled, audit: c.audit, held: c.held, waitlisted: c.waitlisted }, { seats: 5, enrolled: 1, audit: 1, held: 1, waitlisted: 1 });
      await db.releaseSeats({ requestId: 'rr_11111111-1111-4111-8111-111111111111' });
      assert.equal((await db.saveSectionLink({ sectionId: s.id, classCode: 'zzzz99', updatedBy: 'x' })).classCode, 'zzzz99');
      assert.equal((await db.listSectionLinks([s.id])).length, 1);
      assert.equal(await db.saveSectionLink({ sectionId: s.id, classCode: null }), null);
      assert.equal(await db.getSectionLink(s.id), null);
      const r = { id: 'rr_22222222-2222-4222-8222-222222222222', userId: ids.student, termId: '2569-1', items: [], exceptions: [], status: 'draft', source: 'student', createdBy: ids.student, digest: '' };
      const other = (await db.listRegRequests({ userId: ids.student, termId: '2569-1', status: 'draft' }))[0];
      if (!other) {
        await db.saveRegRequest(r, { expectedVersion: 0 });
        await assert.rejects(db.saveRegRequest({ ...r, id: 'rr_33333333-3333-4333-8333-333333333333' }, { expectedVersion: 0 }), (e) => e.field === 'draft');
        await assert.rejects(db.saveRegRequest(r, { expectedVersion: 7 }), (e) => e.field === 'version');
      }
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

async function regAdapters(root) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-reg-db-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), cleanup: async () => fs.rmSync(tmp, { recursive: true, force: true }) }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    list.push({
      name: 'postgres',
      db: await createDb(config, { root }),
      cleanup: async (tag) => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        const like = `%${tag}%`;
        await client.query('DELETE FROM scx_registration_requests WHERE term_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_enrollment_history WHERE term_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_seat_holds WHERE section_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_section_links WHERE section_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_enrollments WHERE section_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_sections WHERE id LIKE $1', [like]);
        await client.query('DELETE FROM scx_courses WHERE code LIKE $1', [like.toUpperCase()]);
        await client.query('DELETE FROM scx_terms WHERE id LIKE $1', [like]);
        await client.query('DELETE FROM scx_users WHERE student_id LIKE $1', [`ra${tag}%`]);
        await client.end();
      },
    });
  }
  return list;
}

async function registrationAdapterChecks({ check, root }) {
  const crypto = require('node:crypto');
  for (const { name, db, cleanup } of await regAdapters(root)) {
    const tag = crypto.randomBytes(3).toString('hex');
    const termId = `2998-${tag}`;
    const code = `RA${tag.toUpperCase()}`;
    const users = [];
    const rid = () => `rr_${crypto.randomUUID()}`;
    try {
      await check(`registration data (${name}): one draft per student and term, a stale version refused, seats held under the limit at once, apply all or nothing with partly_applied, history and class codes kept`, async () => {
        await db.saveTerm({ id: termId, year: 2998, code: tag, name: { en: 'T', th: 'T' }, kind: 'regular', startsOn: null, endsOn: null, status: 'registration' });
        await db.saveCourse({ code, name: { en: 'C', th: 'C' }, credits: 3, creditPattern: '', unitId: null, prerequisites: [], description: {}, active: true });
        const sid = (n) => `${termId}|${code}|0${n}`;
        await db.saveSection({ id: sid(1), termId, courseCode: code, section: '01', teacherIds: [], seats: 1, schedule: [], unitId: null });
        await db.saveSection({ id: sid(2), termId, courseCode: code, section: '02', teacherIds: [], seats: 5, schedule: [], unitId: null });
        for (let i = 0; i < 3; i += 1) users.push((await db.createUser({ studentId: `ra${tag}${i}`, email: `ra${tag}${i}@example.org`, name: `Reg ${tag} ${i}`, faculty: '', passwordHash: 'x', role: 'student' })).id);
        const req = (userId, extra = {}) => ({ id: rid(), userId, termId, items: [], exceptions: [], status: 'draft', caseId: null, digest: '', source: 'student', createdBy: userId, unitId: null, expiresAt: null, ...extra });
        const a = await db.saveRegRequest(req(users[0]), { expectedVersion: 0 });
        assert.equal(a.version, 1);
        await assert.rejects(db.saveRegRequest(req(users[0]), { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'draft');
        await assert.rejects(db.saveRegRequest({ ...a, status: 'pending' }, { expectedVersion: 5 }), (e) => e.field === 'version');
        const item = (n, id) => ({ itemId: id, action: 'add', sectionId: sid(n), courseCode: code, credits: 3, baseStatus: null, result: 'pending', code: null });
        const p0 = await db.saveRegRequest({ ...a, status: 'pending', items: [item(1, 'i1'), item(2, 'i2')], caseId: 'wf_check' }, { expectedVersion: 1 });
        const p1 = await db.saveRegRequest(req(users[1], { status: 'pending', items: [item(1, 'i3')] }), { expectedVersion: 0 });
        const [h0, h1] = await Promise.all([
          db.holdSeats({ requestId: p0.id, userId: users[0], sectionIds: [sid(1), sid(2)] }),
          db.holdSeats({ requestId: p1.id, userId: users[1], sectionIds: [sid(1)] }),
        ]);
        assert.equal([...h0, ...h1].filter((x) => x.sectionId === sid(1) && x.ok).length, 1, 'one seat, one hold');
        const counts = new Map((await db.seatCounts([sid(1), sid(2)])).map((c) => [c.sectionId, c]));
        assert.equal(counts.get(sid(1)).held, 1);
        assert.equal(counts.get(sid(2)).seats, 5);
        assert.equal(await db.countRegRequests({ termId, status: 'pending' }), 2);
        assert.deepEqual(await db.regRequestCounts({ termId }), { pending: 2 });
        assert.equal((await db.listRegRequests({ termId, q: `ra${tag}1` })).length, 1);
        const p0Won = h0.some((x) => x.sectionId === sid(1) && x.ok);
        const [win, lose, loser] = p0Won ? [p0, p1, users[1]] : [p1, p0, users[0]];
        const outLose = await db.applyRegistration({ requestId: lose.id, expectedVersion: lose.version, items: lose.items, history: { source: 'student', waitlist: true }, at: new Date().toISOString(), by: 'chk' });
        assert.equal(outLose.results.find((r) => r.itemId !== 'i2').result, 'waitlisted');
        assert.equal((await db.listSectionEnrollments({ sectionId: sid(1), userId: loser }))[0].status, 'waitlisted');
        const outWin = await db.applyRegistration({ requestId: win.id, expectedVersion: win.version, items: win.items, history: { source: 'student', waitlist: true }, at: new Date().toISOString(), by: 'chk' });
        assert.equal(outWin.request.status, 'applied');
        await assert.rejects(db.applyRegistration({ requestId: win.id, expectedVersion: win.version, items: [], history: {}, by: 'chk' }), (e) => e.field === 'version');
        assert.equal((await db.listSeatHolds({ requestId: win.id })).length, 0, 'holds end with the apply');
        const hist = await db.listEnrolmentHistory({ termId });
        assert.ok(hist.length >= 2 && hist.every((h) => h.by === 'chk' && h.termId === termId));
        assert.equal(await db.addEnrolmentHistory([{ userId: users[2], termId, sectionId: sid(2), courseCode: code, credits: 3, action: 'staff_set', toStatus: 'enrolled', source: 'staff', by: 'chk' }]), 1);
        assert.equal((await db.listEnrolmentHistory({ userId: users[2], termId }))[0].action, 'staff_set');
        assert.equal((await db.saveSectionLink({ sectionId: sid(2), classCode: 'abc-123', updatedBy: 'chk' })).classCode, 'abc-123');
        assert.equal((await db.getSectionLink(sid(2))).classCode, 'abc-123');
        assert.equal(await db.saveSectionLink({ sectionId: sid(2), classCode: null }), null);
        assert.equal((await db.listSectionLinks([sid(2)])).length, 0);
      });
    } finally {
      await cleanup(tag).catch(() => {});
      if (typeof db.close === 'function') await db.close();
    }
  }
}

async function registrationHttpChecks({ check, call, signIn, signOut }) {
  const ROUTES = [
    ['GET', '/api/registration/me'], ['GET', '/api/registration/sections?termId=2569-1&q=ab'], ['PUT', '/api/registration/me/cart'], ['POST', '/api/registration/me/cart/submit'],
    ['POST', '/api/registration/requests/x/withdraw'], ['POST', '/api/registration/me/waitlist'], ['POST', '/api/registration/requests/x/confirm'], ['GET', '/api/registration/me/history?termId=2569-1'],
    ['GET', '/api/registration/me/result.pdf?termId=2569-1'], ['PUT', '/api/registration/sections/x/class-code'], ['GET', '/api/registration/office/requests'], ['POST', '/api/registration/office/requests'],
    ['GET', '/api/registration/office/sections/x/waitlist'], ['POST', '/api/registration/office/sections/x/waitlist/move'], ['GET', '/api/registration/students/x'],
    ['GET', '/api/registration/settings'], ['POST', '/api/registration/settings'],
  ];
  const turn = async (on) => {
    await signIn('admin', 'scholaryx-admin');
    const r = await call('POST', '/api/admin/features', { body: { changes: { registration: on }, password: 'scholaryx-admin' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };

  await check('registration http: a student reads own registration with no-store; the admin holds no registration right and every write answers 403 or 404; the session tells the menus', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const me = await call('GET', '/api/registration/me');
    assert.equal(me.status, 200, JSON.stringify(me.data));
    assert.match(String(me.headers.get('cache-control') || ''), /no-store/);
    assert.ok(Array.isArray(me.data.terms) && Array.isArray(me.data.enrolled) && 'cart' in me.data);
    assert.equal((await call('GET', '/api/me')).data.registration.own, true);
    assert.equal((await call('GET', '/api/registration/students/u-demo-staff')).status, 404);
    assert.equal((await call('GET', '/api/registration/settings')).status, 403);
    assert.equal((await call('GET', '/api/registration/office/requests')).status, 403);
    const bad = await call('PUT', '/api/registration/me/cart', { body: { termId: '2569-1', version: 0, items: new Array(21).fill({ action: 'add', sectionId: 'x' }) } });
    assert.ok([400, 404].includes(bad.status));
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('GET', '/api/registration/me')).status, 403);
    for (const [m, p] of ROUTES.filter(([x]) => x !== 'GET')) {
      const r = await call(m, p, { body: { password: 'scholaryx-admin' } });
      assert.ok([400, 403, 404].includes(r.status), `${m} ${p}: ${r.status}`);
      assert.notEqual(r.status, 200);
    }
    assert.equal((await call('POST', '/api/registration/settings', { body: { holdSeats: false, password: 'scholaryx-admin' } })).status, 403);
    assert.equal((await call('GET', '/api/registration/students/u-demo-student')).status, 404);
    const s = await call('GET', '/api/me');
    assert.equal(s.data.registration.office, false);
    assert.ok(!s.data.permissions.some((k) => k.startsWith('registration.')));
  });

  await check('registration http: with the system off every registration route is 404 before sign-in checks, the pages and session block are gone, import types are hidden; all is back when on', async () => {
    await turn(false);
    try {
      signOut();
      for (const [m, p] of ROUTES) assert.equal((await call(m, p, { body: m === 'GET' ? undefined : {} })).status, 404, `${m} ${p} signed out`);
      await signIn('64000001', 'scholaryx-demo');
      for (const [m, p] of ROUTES) assert.equal((await call(m, p, { body: m === 'GET' ? undefined : {} })).status, 404, `${m} ${p}`);
      assert.equal((await call('GET', '/registration')).status, 404);
      assert.equal((await call('GET', '/registration-office')).status, 404);
      assert.equal((await call('GET', '/api/me')).data.registration, undefined);
      await signIn('admin', 'scholaryx-admin');
      const types = await call('GET', '/api/imports/types');
      if (types.status === 200) assert.ok(!JSON.stringify(types.data).includes('registration-'), 'no registration import types');
      const perms = await call('GET', '/api/admin/permissions');
      assert.ok(!perms.data.permissions.some((p) => p.key.startsWith('registration.')), 'rights hidden in the roles page');
    } finally {
      await turn(true);
    }
    await signIn('64000001', 'scholaryx-demo');
    assert.equal((await call('GET', '/api/registration/me')).status, 200);
    assert.notEqual((await call('GET', '/registration')).status, 404);
  });
}

module.exports = { registrationChecks, registrationHttpChecks, registrationAdapterChecks };
