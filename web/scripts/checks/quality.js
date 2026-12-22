'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const NAME_MARK = 'Marker Person 77104';
const DAY = 864e5;
const isoDay = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

async function qualityWorld(root) {
  const w = await examWorld(root);
  const { db, access, ids, units } = w;
  const role = (id, permissions) => db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await role('qa_fac', ['quality.view', 'academics.view']);
  await role('qa_bare', ['quality.view']);
  await role('qa_root', ['quality.view', 'academics.view', 'academics.manage', 'admin.users', 'admin.org', 'records.manage', 'records.view', 'exams.manage', 'grades.manage', 'fees.manage', 'translate.use']);
  await role('qa_records', ['quality.view', 'records.manage', 'records.view']);
  const person = async (label, roles, home, extra = {}) => (await db.createUser({
    studentId: `qa${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles, ...extra,
  })).id;
  ids.qaFac = await person('QA Faculty', [{ roleId: 'qa_fac', scopeUnitId: units.fac.id }], units.fac.id);
  ids.qaFar = await person('QA Far', [{ roleId: 'qa_fac', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.qaBare = await person('QA Bare', [{ roleId: 'qa_bare', scopeUnitId: units.fac.id }], units.fac.id);
  ids.qaDept = await person('QA Department', [{ roleId: 'qa_fac', scopeUnitId: units.dept.id }], units.dept.id);
  ids.qaRoot = await person('QA Root', [{ roleId: 'qa_root', scopeUnitId: units.top.id }], units.top.id);
  ids.qaRecords = await person('QA Records', [{ roleId: 'qa_records', scopeUnitId: units.fac.id }], units.fac.id);
  ids.marker = await person(NAME_MARK, [{ roleId: 'student', scopeUnitId: units.dept.id }], units.dept.id, { role: 'student' });
  ids.legacy = (await db.createUser({ studentId: 'qa-legacy', email: 'qa-legacy@example.org', name: 'Legacy Account', faculty: '', passwordHash: 'x', role: 'teacher' })).id;
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  await db.saveTerm({ id: '2568-1', year: 2568, code: '1', name: { en: 'Semester 1/2568', th: 'ภาค 1/2568' }, kind: 'regular', startsOn: null, endsOn: null, status: 'closed' });
  await db.saveTerm({ id: '2568-2', year: 2568, code: '2', name: { en: 'Semester 2/2568', th: 'ภาค 2/2568' }, kind: 'regular', startsOn: isoDay(-200), endsOn: isoDay(-100), status: 'grading' });
  await db.saveCalendarEvent({ id: 'ev_qa_reg', termId: '2569-1', kind: 'registration', name: { en: 'Registration', th: 'ลงทะเบียน' }, startsOn: isoDay(-45), endsOn: isoDay(-41), unitId: null });
  await db.saveCourse({ code: 'QA900', name: { en: '', th: 'วิชาไม่มีชื่ออังกฤษ' }, credits: 3, creditPattern: '3(3-0-6)', unitId: units.dept.id, prerequisites: [], description: {}, active: true });
  await db.saveCourse({ code: 'QA901', name: { en: 'Old course', th: 'วิชาเก่า' }, credits: 3, creditPattern: '3(3-0-6)', unitId: units.dept2.id, prerequisites: [], description: {}, active: true });
  await db.saveCurriculum({ id: 'cur_qa_1', code: 'QA-CUR-1', unitId: units.dept.id, name: { en: 'Empty', th: 'ว่าง' }, degree: {}, year: 2024, totalCredits: 120, categories: [], courses: [], active: true });
  await db.saveSection({ id: '2569-1|EX101|01', termId: '2569-1', courseCode: 'EX101', section: '01', teacherIds: [ids.teacher], seats: 40, schedule: [], unitId: units.dept.id });
  await db.saveSection({ id: '2569-1|EX102|01', termId: '2569-1', courseCode: 'EX102', section: '01', teacherIds: [], seats: 40, schedule: [], unitId: units.dept.id });
  await db.saveSection({ id: '2569-2|EX103|01', termId: '2569-2', courseCode: 'EX103', section: '01', teacherIds: [], seats: 40, schedule: [], unitId: units.dept2.id });
  await db.saveSection({ id: '2568-2|EX104|01', termId: '2568-2', courseCode: 'EX104', section: '01', teacherIds: [], seats: 40, schedule: [], unitId: units.dept.id });
  await db.saveSection({ id: '2568-2|EX105|01', termId: '2568-2', courseCode: 'EX105', section: '01', teacherIds: [ids.teacher], seats: 40, schedule: [], unitId: units.dept.id });
  await db.updateUser(ids.student, { advisorRecords: null });
  for (const s of ['2568-2|EX104|01', '2568-2|EX105|01']) await db.setEnrollment({ sectionId: s, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
  await db.saveGradeSheet({ sectionId: '2568-2|EX105|01', termId: '2568-2', courseCode: 'EX105', unitId: units.dept.id, status: 'published' }, { expectedVersion: 0 });
  await db.saveExamSlot({ id: 'xs_qa_1', termId: '2569-1', sectionId: '2569-1|EX101|01', unitId: units.dept.id, kind: 'final', date: isoDay(60), start: '09:00', end: '12:00', rooms: [], status: 'published' }, { expectedVersion: 0 });
  await db.saveExamSlot({ id: 'xs_qa_2', termId: '2569-1', sectionId: '2569-1|EX102|01', unitId: units.dept.id, kind: 'final', date: isoDay(61), start: '09:00', end: '12:00', rooms: [], status: 'draft' }, { expectedVersion: 0 });
  await db.saveFeeItem({ id: `fi_${crypto.randomUUID()}`, unitId: units.fac.id, code: 'QA-FEE', name: { en: 'Fee', th: 'ค่าธรรมเนียม' }, kind: 'other', defaultSatang: 0, active: true }, { expectedVersion: 0 });
  await db.createOrgUnit({ id: `ou_${crypto.randomUUID()}`, kind: 'department', parentId: units.fac.id, code: '', name: { en: 'No code unit', th: 'หน่วยไม่มีรหัส' }, subtype: '', siteCode: '', active: true, sort: 99 });
  await access.reload(db);
  const routes = [];
  const ctx = { ...w.ctx, jobs: null };
  require('../../server/api/quality').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    try {
      return { out: await r.handler({ req: { headers: {} }, res: {}, user, body, params, query: q(query) }), status: 200 };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const x = require('../../server/lib/quality').forCtx(ctx);
  x.log = { warn() {}, error() {}, log() {} };
  return { ...w, x, call, routeCtx: ctx };
}

async function qualityChecks({ check, root }) {
  const w = await qualityWorld(root);
  const { x, db, ids, user, units, refused, audits, call, settings } = w;
  const dbFile = path.join(w.tmp, 'db.json');
  const fileState = () => {
    const d = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    delete d.qualityIgnores;
    return d;
  };
  const counts = async (who, unitId) => Object.fromEntries((await x.overview(await user(who), q(unitId ? { unitId } : {}))).checks.map((c) => [c.key, c.count]));
  try {
    const before = fileState();

    await check('data quality: each built-in check counts the fixture at the root, one adapter call per count', async () => {
      const seen = [];
      const real = { count: db.qualityCount, list: db.qualityList };
      db.qualityCount = async (...a) => { seen.push(a[0]); return real.count(...a); };
      try {
        const c = await counts('qaRoot');
        assert.equal(c.students_no_advisor, 4, JSON.stringify(c));
        assert.ok(c.students_advisor_unconfirmed >= 1);
        assert.equal(c.sections_no_teacher, 2);
        assert.equal(c.terms_no_dates, 1);
        assert.equal(c.terms_no_events, 2);
        assert.equal(c.courses_no_english, 1);
        assert.equal(c.curricula_no_courses, 1);
        assert.ok(c.accounts_no_unit >= 1);
        assert.equal(c.org_units_no_code, 1);
        assert.equal(c.exam_slots_no_room, 1);
        assert.equal(c.grades_missing, 1);
        assert.equal(c.fee_items_unpriced, 1);
        assert.ok(c.accounts_need_two_step >= 1, 'the admin account must use two-step sign-in');
        assert.ok('records_incomplete' in c && 'content_no_english' in c);
        for (const key of new Set(seen)) assert.equal(seen.filter((k) => k === key).length, 1, `${key} counted once`);
      } finally {
        db.qualityCount = real.count;
      }
      const events = await x.items(await user('qaRoot'), 'terms_no_events', q());
      const byTerm = Object.fromEntries(events.items.map((i) => [i.ref, i.detail]));
      assert.deepEqual(byTerm['2569-1'], ['no_exams', 'no_grade_deadline']);
      assert.deepEqual(byTerm['2569-2'], ['no_registration', 'no_exams', 'no_grade_deadline']);
      const grades = await x.items(await user('qaRoot'), 'grades_missing', q());
      assert.deepEqual(grades.items.map((i) => [i.ref, i.detail]), [['2568-2|EX104|01', ['no_sheet']]]);
      const two = await x.items(await user('qaRoot'), 'accounts_need_two_step', q());
      assert.ok(two.items.some((i) => i.ref === ids.admin));
      assert.ok(!two.items.some((i) => i.ref === ids.student));
    });

    await check('data quality: a check needs quality.view and its own right over the unit; root checks only at the root; other units 404', async () => {
      const fac = await counts('qaFac');
      assert.deepEqual(Object.keys(fac).sort(), ['courses_no_english', 'curricula_no_courses', 'sections_no_teacher', 'students_advisor_unconfirmed', 'students_no_advisor']);
      assert.equal(fac.students_no_advisor, 3);
      assert.equal(fac.sections_no_teacher, 1);
      assert.equal((await x.overview(await user('qaFac'), q())).unitId, units.fac.id);
      assert.deepEqual(await counts('qaBare'), {});
      await refused(x.items(await user('qaBare'), 'students_no_advisor', q()), 'not_found', 404);
      await refused(x.items(await user('qaFac'), 'records_incomplete', q()), 'not_found', 404);
      await refused(x.items(await user('qaFac'), 'terms_no_dates', q()), 'not_found', 404);
      await refused(x.overview(await user('qaFac'), q({ unitId: units.fac2.id })), 'not_found', 404);
      await refused(x.items(await user('qaFac'), 'students_no_advisor', q({ unitId: units.top.id })), 'not_found', 404);
      await refused(x.overview(await user('teacher'), q()), 'forbidden', 403);
      await refused(x.items(await user('teacher'), 'students_no_advisor', q()), 'forbidden', 403);
      const dept = await x.overview(await user('qaDept'), q());
      assert.equal(dept.unitId, units.dept.id);
      assert.ok(dept.checks.every((c) => c.live === true));
      assert.deepEqual(dept.units.map((u) => u.id), [units.dept.id]);
      const far = await x.items(await user('qaFar'), 'students_no_advisor', q());
      assert.deepEqual(far.items.map((i) => i.ref), [ids.far]);
      assert.ok(!(await counts('qaRoot', units.fac.id)).terms_no_dates, 'root checks are absent below the root');
      const rec = await counts('qaRecords');
      assert.ok('records_incomplete' in rec && 'students_no_advisor' in rec && !('sections_no_teacher' in rec));
      const listed = await x.items(await user('qaRecords'), 'records_incomplete', q());
      assert.equal(listed.total, rec.records_incomplete);
      assert.ok(listed.items.every((i) => i.detail.length && listed.names[i.detail[0]]));
      w.access.useHolds((u) => (u.id === ids.qaFac ? Date.now() + 3600e3 : 0));
      try {
        await refused(x.overview(await user('qaFac'), q()), 'forbidden', 403);
      } finally {
        w.access.useHolds(() => 0);
      }
      const big = await x.items(await user('qaRoot'), 'students_no_advisor', q({ limit: 900 }));
      assert.equal(big.limit, 200);
    });

    await check('data quality: the scan stores counts only for the root, campuses and faculties; the page then reads them with the scan time', async () => {
      const out = await x.runScan();
      assert.ok(out.rows > 0);
      const snap = settings.get().qualityScan;
      assert.ok(snap.at && Array.isArray(snap.rows));
      for (const r of snap.rows) {
        assert.deepEqual(Object.keys(r).sort(), ['check', 'count', 'unitId']);
        assert.ok(Number.isInteger(r.count));
        assert.ok(['university', 'campus', 'faculty'].includes(w.access.tree().byId.get(r.unitId).kind), r.unitId);
      }
      assert.ok(!snap.rows.some((r) => r.check === 'records_incomplete'), 'records quality is per viewer and counted live');
      assert.ok(snap.rows.filter((r) => r.check === 'terms_no_dates').every((r) => r.unitId === units.top.id));
      const text = JSON.stringify(snap);
      for (const bad of [NAME_MARK, ids.student, ids.far, 'QA900', 'Legacy']) assert.ok(!text.includes(bad), bad);
      const page = await x.overview(await user('qaFac'), q());
      assert.equal(page.scannedAt, snap.at);
      assert.ok(page.checks.every((c) => c.live === false));
      assert.equal(page.checks.find((c) => c.key === 'students_no_advisor').count, 3);
    });

    await check('data quality: ignoring needs the check\'s own right, a reason and an end date ≤ 365 days; the item leaves the list until then and comes back after', async () => {
      const fac = await user('qaFac');
      const bad = async (body, field) => {
        const err = await refused(x.ignore(fac, 'students_no_advisor', body), 'invalid_fields', 400);
        assert.ok(err.fields[field], JSON.stringify(err.fields));
      };
      await bad({ ref: ids.student3, reason: 'intended' }, 'until');
      await bad({ ref: ids.student3, reason: 'nope', until: isoDay(10) }, 'reason');
      await bad({ ref: ids.student3, reason: 'intended', until: isoDay(-1) }, 'until');
      await bad({ ref: ids.student3, reason: 'intended', until: isoDay(400) }, 'until');
      await bad({ ref: ids.student3, reason: 'intended', until: isoDay(10), colour: 'red' }, 'colour');
      await refused(x.ignore(fac, 'students_no_advisor', { ref: ids.far, reason: 'intended', until: isoDay(10) }), 'not_found', 404);
      await refused(x.ignore(fac, 'students_no_advisor', { ref: ids.student, reason: 'intended', until: isoDay(10) }), 'not_found', 404);
      await refused(x.ignore(await user('qaBare'), 'students_no_advisor', { ref: ids.student3, reason: 'intended', until: isoDay(10) }), 'not_found', 404);
      await refused(x.ignore(fac, 'terms_no_dates', { ref: '2568-1', reason: 'intended', until: isoDay(10) }), 'not_found', 404);
      const { ignore } = await x.ignore(fac, 'students_no_advisor', { ref: ids.student3, reason: 'later', until: isoDay(30) });
      assert.match(ignore.id, /^qi_/);
      await refused(x.ignore(fac, 'students_no_advisor', { ref: ids.student3, reason: 'later', until: isoDay(30) }), 'already_ignored', 409);
      const shown = await x.items(fac, 'students_no_advisor', q());
      assert.ok(!shown.items.some((i) => i.ref === ids.student3));
      assert.equal(shown.total, 2);
      const hidden = await x.items(fac, 'students_no_advisor', q({ ignored: '1' }));
      assert.deepEqual(hidden.items.map((i) => [i.ref, i.ignore.reason, i.ignore.until]), [[ids.student3, 'later', isoDay(30)]]);
      await refused(x.removeIgnore(await user('qaFar'), ignore.id, { version: ignore.version }), 'not_found', 404);
      await refused(x.removeIgnore(fac, ignore.id, { version: ignore.version + 5 }), 'ignore_changed', 409);
      await refused(x.removeIgnore(fac, 'qi_bad', { version: 1 }), 'not_found', 404);
      const row = await db.getQualityIgnore(ignore.id);
      await db.saveQualityIgnore({ ...row, until: isoDay(-1) }, { expectedVersion: row.version });
      assert.ok((await x.items(fac, 'students_no_advisor', q())).items.some((i) => i.ref === ids.student3), 'an ignore past its end date no longer hides the item');
      const again = (await x.ignore(fac, 'students_no_advisor', { ref: ids.student3, reason: 'external', until: isoDay(5) })).ignore;
      assert.equal(again.id, ignore.id);
      assert.equal(again.version, row.version + 2);
      assert.deepEqual((await x.removeIgnore(fac, again.id, { version: again.version })), { ok: true });
      assert.ok((await x.items(fac, 'students_no_advisor', q())).items.some((i) => i.ref === ids.student3));
      const recs = await user('qaRecords');
      const first = (await x.items(recs, 'records_incomplete', q())).items[0];
      await x.ignore(recs, 'records_incomplete', { ref: first.ref, reason: 'intended', until: isoDay(3) });
      assert.ok(!(await x.items(recs, 'records_incomplete', q())).items.some((i) => i.ref === first.ref));
      assert.ok((await x.items(recs, 'records_incomplete', q({ ignored: 'true' }))).items.some((i) => i.ref === first.ref));
      const logged = audits.filter((a) => /^quality_/.test(a.action));
      assert.ok(logged.some((a) => a.action === 'quality_item_ignored') && logged.some((a) => a.action === 'quality_ignore_removed'));
      assert.ok(!JSON.stringify(logged).includes(NAME_MARK));
    });

    await check('data quality: a rise in a high count gives one notice a day to the holders over that unit, with counts only', async () => {
      await db.createUser({ studentId: 'qa-new', email: 'qa-new@example.org', name: 'New Student', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }] });
      await w.access.reload(db);
      const since = new Date(Date.now() - 1000).toISOString();
      await x.runScan();
      const notes = await x.noticesFor(await user('qaFac'), since);
      const note = notes.find((n) => n.href.includes('students_no_advisor'));
      assert.ok(note, JSON.stringify(notes));
      assert.equal(note.kind, 'quality_high_found');
      assert.ok(note.href.includes(encodeURIComponent(units.fac.id)));
      assert.equal(note.count, 4);
      assert.ok(!JSON.stringify(notes).includes(NAME_MARK) && !JSON.stringify(notes).includes('New Student'));
      assert.deepEqual(await x.noticesFor(await user('teacher'), since), []);
      assert.ok(!(await x.noticesFor(await user('qaFar'), since)).some((n) => n.href.includes(encodeURIComponent(units.fac.id))));
      const rootNotes = await x.noticesFor(await user('qaRoot'), since);
      assert.ok(rootNotes.filter((n) => n.href.includes('students_no_advisor')).every((n) => n.href.includes(encodeURIComponent(units.top.id))));
      await x.runScan();
      assert.equal(settings.get().qualityScan.rose.filter((r) => r.check === 'students_no_advisor' && r.unitId === units.fac.id).length, 1, 'once a day');
    });

    await check('data quality: routes — 403 without quality.view, scan limited per person, off = 404 before any rights check, data kept', async () => {
      assert.equal((await call('GET', '/api/quality', { user: await user('teacher') })).status, 403);
      assert.equal((await call('GET', '/api/quality', { user: await user('qaFac') })).status, 200);
      assert.equal((await call('GET', '/api/quality/students_no_advisor', { user: await user('qaFac'), query: { limit: 5 } })).out.items.length, 4);
      assert.equal((await call('GET', '/api/quality/nope', { user: await user('qaFac') })).status, 404);
      const s1 = await call('POST', '/api/quality/scan', { user: await user('qaFac'), body: {} });
      assert.deepEqual(s1.out, { ok: true, queued: true });
      while (x.scanning()) await new Promise((r) => setTimeout(r, 10));
      assert.equal((await call('POST', '/api/quality/scan', { user: await user('qaFac'), body: {} })).status, 429);
      assert.equal((await call('POST', '/api/quality/scan', { user: await user('qaRoot'), body: {} })).status, 429, 'one scan every two minutes overall');
      w.off.add('dataQuality');
      try {
        for (const [m, u] of [['GET', '/api/quality'], ['GET', '/api/quality/students_no_advisor'], ['POST', '/api/quality/scan'], ['POST', '/api/quality/students_no_advisor/ignore'], ['POST', `/api/quality/ignores/qi_${crypto.randomUUID()}/remove`]]) {
          const r = await call(m, u, { user: await user('teacher'), body: {} });
          assert.equal(r.status, 404, `${m} ${u}`);
          assert.equal(r.code, 'not_found');
        }
        assert.deepEqual(await x.noticesFor(await user('qaFac'), new Date(0).toISOString()), []);
      } finally {
        w.off.delete('dataQuality');
      }
      w.off.add('grades');
      try {
        assert.ok(!('grades_missing' in (await counts('qaRoot'))));
        await refused(x.items(await user('qaRoot'), 'grades_missing', q()), 'not_found', 404);
      } finally {
        w.off.delete('grades');
      }
      assert.ok((await db.listQualityIgnores({})).length >= 1, 'ignores are kept');
    });

    await check('data quality: A3 changes nothing outside its own rows', async () => {
      const after = fileState();
      const newUsers = after.users.filter((u) => !before.users.some((b) => b.id === u.id)).map((u) => u.studentId);
      assert.deepEqual(newUsers, ['qa-new']);
      after.users = after.users.filter((u) => u.studentId !== 'qa-new');
      assert.deepEqual(after, before);
    });

    await check('data quality: page, menu, words and adapters are in place', async () => {
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      for (const k of Object.keys(en).filter((key) => key.startsWith('quality.'))) assert.ok(th[k], k);
      for (const a of ['quality_item_ignored', 'quality_ignore_removed']) assert.ok(en[`admin.audit.${a}`] && th[`admin.audit.${a}`], a);
      const js = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'data-quality.js'), 'utf8');
      assert.ok(!js.includes('innerHTML'));
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.match(menus, /id: 'data-quality', href: '\/data-quality'.*group: 'manage'.*feature: 'dataQuality'/);
      const pg = require('../../server/db/adapters/quality-postgres')({ rows: async () => [], one: async () => null, ConflictError: Error });
      const js2 = require('../../server/db/adapters/quality-json')({ data: {}, persist: async () => {}, copy: (v) => JSON.parse(JSON.stringify(v)), ConflictError: Error });
      assert.deepEqual(Object.keys(pg).sort(), Object.keys(js2).sort());
      for (const m of require('../../server/lib/quality').DB_METHODS.filter((k) => k !== 'listTerms')) assert.equal(typeof pg[m], 'function', m);
    });
  } finally {
    w.cleanup();
  }
}

async function qualityScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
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
    await check(`data quality scale (postgres): ${students} students, every check counts and lists in one query each, ignores honoured`, async () => {
      const unit = `ou_${tag}`;
      await client.query(`INSERT INTO scx_users (id, student_id, email, name, role, password_hash, org_unit_id, advisor_id, advisor_records)
        SELECT $1 || '_' || n, $1 || 's' || n, $1 || n || '@example.org', 'Student ' || n, 'student', 'x', NULL, CASE WHEN n % 3 = 0 THEN NULL ELSE 'adv' END, CASE WHEN n % 5 = 0 THEN NULL ELSE 'adv' END
        FROM generate_series(1, $2::int) n`, [tag, students]);
      await client.query(`INSERT INTO scx_terms (id, year, code, name, kind, starts_on, ends_on, status) VALUES ($1, 2999, '1', '{}', 'regular', NULL, '2000-01-02', 'grading')`, [tag]);
      await client.query(`INSERT INTO scx_courses (code, name) VALUES ($1, '{"th":"x"}')`, [`C${tag}`]);
      await client.query(`INSERT INTO scx_sections (id, term_id, course_code, section, teacher_ids, unit_id)
        SELECT $1 || '|' || n, $1, $2, lpad(n::text, 3, '0'), '[]'::jsonb, $3 FROM generate_series(1, 600) n`, [tag, `C${tag}`, unit]);
      await client.query(`INSERT INTO scx_enrollments (section_id, user_id, term_id, status)
        SELECT $1 || '|' || ((n % 600) + 1), $1 || '_' || n, $1, 'enrolled' FROM generate_series(1, $2::int) n`, [tag, students]);
      await client.query('ANALYZE scx_users; ANALYZE scx_sections; ANALYZE scx_enrollments');
      const f = { rootId: 'root', today: '2001-01-01', termIds: [tag] };
      const keys = ['students_no_advisor', 'students_advisor_unconfirmed', 'sections_no_teacher', 'terms_no_dates', 'terms_no_events', 'courses_no_english', 'curricula_no_courses',
        'accounts_no_unit', 'org_units_no_code', 'exam_slots_no_room', 'grades_missing', 'fee_items_unpriced'];
      for (const key of keys) {
        const c = await counted(() => db.qualityCount(key, f));
        assert.equal(c.n, 1, `${key} count`);
        const l = await counted(() => db.qualityList(key, { ...f, limit: 50 }));
        assert.equal(l.n, 1, `${key} list`);
        assert.ok(l.out.items.length <= 50);
      }
      const grades = await db.qualityList('grades_missing', { ...f, refs: [`${tag}|1`, `${tag}|2`] });
      assert.deepEqual(grades.items.map((i) => i.ref), [`${tag}|1`, `${tag}|2`]);
      assert.equal(await db.qualityCount('sections_no_teacher', { ...f, unitIds: [unit] }), 600);
      const ref = `${tag}|7`;
      await db.saveQualityIgnore({ id: `qi_${crypto.randomUUID()}`, check: 'sections_no_teacher', ref, reason: 'later', until: '2001-02-01', unitId: unit, by: 'x', at: new Date().toISOString() });
      assert.equal(await db.qualityCount('sections_no_teacher', { ...f, unitIds: [unit] }), 599);
      const hidden = await db.qualityList('sections_no_teacher', { ...f, unitIds: [unit], ignored: true });
      assert.deepEqual(hidden.items.map((i) => i.ref), [ref]);
      assert.equal(hidden.total, 1);
      const past = await db.qualityList('sections_no_teacher', { ...f, unitIds: [unit], limit: 10, offset: 5000 });
      assert.deepEqual([past.items.length, past.total], [0, 599]);
      const two = await counted(() => db.qualityTwoStepUsers({ roleIds: ['admin', 'staff'] }));
      assert.equal(two.n, 1);
    });
  } finally {
    await client.query("DELETE FROM scx_quality_ignores WHERE ref LIKE $1", [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_enrollments WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_sections WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_courses WHERE code = $1', [`C${tag}`]).catch(() => {});
    await client.query('DELETE FROM scx_terms WHERE id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_users WHERE id LIKE $1', [`${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { qualityChecks, qualityScaleChecks, qualityWorld };
