'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const ADMIN_PW = 'scholaryx-admin';
const ENG = 'คณะวิศวกรรมศาสตร์';
const BUS = 'คณะบริหารธุรกิจ';
const pw = (id) => `Calm-${Buffer.from(id).toString('hex').slice(-12)}-harbour-2569`;
const fields = (r) => (r.data && r.data.fields) || {};

function fakeSettings(saved = {}) {
  let data = JSON.parse(JSON.stringify(saved));
  const audits = [];
  return {
    audits,
    get: () => data,
    getOverrides: () => JSON.parse(JSON.stringify(data)),
    saveOverrides: (next) => { data = JSON.parse(JSON.stringify(next)); },
    audit: (e) => audits.push(e),
  };
}

function sampleTree(root) {
  const { createTree } = require(path.join(root, 'server', 'lib', 'org.js'));
  return createTree([
    { id: 'ou_uni', kind: 'university', parentId: null, code: 'uni', name: { en: 'Uni' } },
    { id: 'ou_eng', kind: 'faculty', parentId: 'ou_uni', code: 'eng', name: { en: 'Engineering', th: ENG } },
    { id: 'ou_cpe', kind: 'department', parentId: 'ou_eng', code: 'eng-cpe', name: { en: 'Computer Engineering' } },
    { id: 'ou_bus', kind: 'faculty', parentId: 'ou_uni', code: 'bus', name: { en: 'Business', th: BUS } },
  ]);
}

async function unitChecks({ check, root }) {
  const R = require(path.join(root, 'server', 'lib', 'academics', 'rules.js'));
  const L = require(path.join(root, 'server', 'lib', 'academics', 'legacy.js'));
  const { METHODS } = require(path.join(root, 'server', 'lib', 'academics', 'index.js'));
  const { moveTimetable } = require(path.join(root, 'server', 'lib', 'academics', 'migrate.js'));
  const { createDb } = require(path.join(root, 'server', 'db'));
  const { createAccess } = require(path.join(root, 'server', 'lib', 'access.js'));
  const tree = sampleTree(root);
  const settings = fakeSettings();
  const thaiOnly = fakeSettings({ languages: { enabled: ['th'], default: 'th' } });
  const course = (body, s = settings) => R.readCourse({ code: 'CS101', name: { en: 'Programming' }, credits: 3, ...body }, { settings: s, tree });
  const refused = (fn, field, code) => assert.throws(fn, (e) => e.status === 400 && e.code === 'invalid_fields' && e.fields[field] === code, `${field} ${code}`);

  await check('imports: a problem found only at save time leaves out the whole item, not just the bad line', async () => {
    const imports = require(path.join(root, 'server', 'lib', 'imports', 'index.js'));
    const saved = [];
    const type = {
      key: 'x', checkAll: (items) => items.filter((i) => i.value.bad).map((i) => ({ line: i.line, column: 'a', code: 'invalid' })),
      commit: async (items) => { saved.push(...items.map((i) => i.line)); return { created: items.length, updated: 0 }; },
    };
    const record = { invalid: 0, unchanged: 0, items: [
      { line: 2, group: 'A', value: {} }, { line: 3, group: 'A', value: { bad: true } }, { line: 4, group: 'A', value: {} },
      { line: 5, group: 'B', value: {} }, { line: 6, group: null, value: {} },
    ] };
    const store = { load: () => record, consume() {} };
    const ctx = { user: { id: 'u', name: 'U' }, settings: { audit() {} }, state: {} };
    const out = await imports.commit(type, { token: 't', skipInvalid: true }, ctx, store, { prove: async () => {} });
    assert.deepEqual(saved, [5, 6]);
    assert.equal(out.skipped, 3);
    assert.ok(out.errors.some((e) => e.code === 'group_has_errors'));
  });

  await check('academics: the credit pattern is credits(lecture-practice-self study) and its first number must match the credits', async () => {
    assert.equal(course({ creditPattern: '3(2-2-5)' }).creditPattern, '3(2-2-5)');
    assert.equal(course({ creditPattern: ' 3 (2-2-5) ' }).creditPattern, '3(2-2-5)');
    assert.equal(course({ credits: 1.5, creditPattern: '1.5(1-1-3)' }).credits, 1.5);
    assert.equal(course({ creditPattern: '' }).creditPattern, '', 'the pattern may stay empty');
    refused(() => course({ credits: 4, creditPattern: '3(2-2-5)' }), 'creditPattern', 'credits_differ');
    for (const bad of ['3-2-2-5', '3(2-2)', 'three', '3(2-2-5', '3(a-2-5)']) refused(() => course({ creditPattern: bad }), 'creditPattern', 'invalid');
    for (const bad of [-1, 100, 'x', 3.25]) refused(() => course({ credits: bad }), 'credits', 'invalid');
  });

  await check('academics: course codes are capital letters, digits and hyphens; English is needed while English is on, Thai is optional', async () => {
    assert.equal(course({ code: 'cs-101' }).code, 'CS-101');
    for (const bad of ['-CS', 'C', 'CS 101', 'ก101', 'X'.repeat(21)]) refused(() => course({ code: bad }), 'code', 'invalid');
    refused(() => course({ name: { th: 'การเขียนโปรแกรม' } }), 'name', 'required');
    assert.deepEqual(course({ name: { th: 'การเขียนโปรแกรม' } }, thaiOnly).name, { en: '', th: 'การเขียนโปรแกรม' }, 'with English off, Thai alone is enough');
    refused(() => course({ name: {} }, thaiOnly), 'name', 'required');
    refused(() => course({ prerequisites: ['CS101'] }), 'prerequisites', 'self');
    assert.deepEqual(course({ prerequisites: 'cs100, CS099;cs100' }).prerequisites, ['CS100', 'CS099']);
  });

  await check('academics: prerequisites must name courses that exist, and may not lead back to the course', async () => {
    const known = new Map([['A1', { code: 'A1', prerequisites: [] }], ['B1', { code: 'B1', prerequisites: ['A1'] }], ['C1', { code: 'C1', prerequisites: ['B1'] }]]);
    const db = { getCourse: async (code) => known.get(code) || null };
    assert.equal(await R.prerequisiteProblem(db, { code: 'D1', prerequisites: ['C1', 'A1'] }), '');
    assert.equal(await R.prerequisiteProblem(db, { code: 'D1', prerequisites: ['ZZ9'] }), 'unknown:ZZ9');
    assert.equal(await R.prerequisiteProblem(db, { code: 'A1', prerequisites: ['C1'] }), 'cycle');
  });

  await check('academics: terms, calendar dates, curricula and sections are checked before they are saved', async () => {
    const term = R.readTerm({ year: 2569, code: 'Summer', name: { en: 'Summer 2569' }, kind: 'summer', startsOn: '2027-04-01', endsOn: '2027-05-31' }, { settings });
    assert.equal(term.id, '2569-summer');
    assert.equal(term.status, 'planning');
    refused(() => R.readTerm({ year: 2569, code: '1', name: { en: 'x' }, startsOn: '2026-06-15', endsOn: '2026-06-14' }, { settings }), 'endsOn', 'before_start');
    refused(() => R.readTerm({ year: 2569, code: '1', name: { en: 'x' }, startsOn: '2026-02-30', endsOn: '2026-06-14' }, { settings }), 'startsOn', 'invalid');
    refused(() => R.readTerm({ year: 2569, code: '1/2', name: { en: 'x' }, startsOn: '2026-06-01', endsOn: '2026-06-14' }, { settings }), 'code', 'invalid');
    const termIds = new Set(['2569-1']);
    refused(() => R.readEvent({ termId: '2569-9', kind: 'final', startsOn: '2026-10-01', endsOn: '2026-10-05' }, { settings, tree, termIds }), 'termId', 'unknown');
    refused(() => R.readEvent({ termId: '2569-1', kind: 'other', startsOn: '2026-10-01', endsOn: '2026-10-05' }, { settings, tree, termIds }), 'name', 'required');
    refused(() => R.readEvent({ termId: '2569-1', kind: 'final', startsOn: '2026-10-01', endsOn: '2026-10-05', unitId: 'ou_none' }, { settings, tree, termIds }), 'unitId', 'unknown');
    assert.equal(R.readEvent({ termId: '2569-1', kind: 'final', startsOn: '2026-10-01', endsOn: '2026-10-05', unitId: 'ou_uni' }, { settings, tree, termIds }).unitId, null, 'the university itself is "everywhere"');
    const cur = { code: 'CPE-2565', name: { en: 'CPE' }, year: 2565, totalCredits: 140, categories: [{ key: 'core', name: { en: 'Core' }, minCredits: 30 }], courses: [{ courseCode: 'cs101', categoryKey: 'core', required: true }] };
    assert.equal(R.readCurriculum(cur, { settings, tree }).courses[0].courseCode, 'CS101');
    refused(() => R.readCurriculum({ ...cur, courses: [{ courseCode: 'CS101', categoryKey: 'major' }] }, { settings, tree }), 'courses', 'unknown_category');
    refused(() => R.readCurriculum({ ...cur, totalCredits: 20 }, { settings, tree }), 'totalCredits', 'below_categories');
    const meeting = (day, start, end) => ({ day, start, end, room: 'R1' });
    const section = (schedule) => R.readSection({ termId: '2569-1', courseCode: 'CS101', section: '01', schedule }, { tree });
    assert.equal(section([meeting('mon', '9.00', '12:00'), meeting('พฤ', '09:00', '11:00')]).schedule[0].start, '09:00');
    refused(() => section([meeting(1, '09:00', '12:00'), meeting(1, '11:00', '13:00')]), 'schedule', 'overlap');
    refused(() => section([meeting(1, '12:00', '09:00')]), 'schedule', 'invalid');
    assert.deepEqual(R.parseSchedule('1 09:00-12:00 EN-301; อ 13:00-15:00'), [{ day: 1, start: '09:00', end: '12:00', room: 'EN-301' }, { day: 2, start: '13:00', end: '15:00', room: '' }]);
    assert.equal(R.parseSchedule('Mon 9-12'), null);
    const rich = R.parseSchedule('1 09:00-12:00 EN-301|L||B3|Computer lab');
    assert.deepEqual(rich, [{ day: 1, start: '09:00', end: '12:00', room: 'EN-301', kind: 'L', building: 'B3', roomType: 'Computer lab' }]);
    assert.equal(R.scheduleText(rich), '1 09:00-12:00 EN-301|L||B3|Computer lab');
    assert.deepEqual(R.parseSchedule(R.scheduleText(rich)), rich);
    assert.equal(R.parseSchedule('1 09:00-12:00 EN-301|X'), null, 'unknown kind');
    assert.equal(R.parseSchedule('1 09:00-12:00 EN-301|C|nowhere'), null, 'unknown campus code');
    const campusOf = (code) => (code === 'main' ? 'ou_maincampus' : '');
    const withCampus = R.parseSchedule('2 13:00-15:00 |T|main', { campusOf });
    assert.equal(withCampus[0].campusId, 'ou_maincampus');
    assert.equal(R.scheduleText(withCampus, { codeOf: () => 'main' }), '2 13:00-15:00 |T|main||');
    assert.deepEqual(R.parseSchedule(R.scheduleText(withCampus, { codeOf: () => 'main' }), { campusOf }), withCampus);
    refused(() => section([{ ...meeting(1, '09:00', '12:00'), campusId: 'ou_maincampus' }]), 'schedule', 'invalid');
    refused(() => section([{ ...meeting(1, '09:00', '12:00'), kind: 'Z' }]), 'schedule', 'invalid');
    assert.deepEqual(section([meeting(1, '09:00', '12:00')]).schedule[0], { day: 1, start: '09:00', end: '12:00', room: 'R1' }, 'old entries are unchanged');
  });

  await check('academics: academics.window gives the dates of the nearest unit first, then of the whole university', async () => {
    const events = [
      { kind: 'final', startsOn: '2026-10-10', endsOn: '2026-10-20', unitId: null },
      { kind: 'final', startsOn: '2026-10-12', endsOn: '2026-10-22', unitId: 'ou_eng' },
      { kind: 'holiday', startsOn: '2026-08-12', endsOn: '2026-08-12', unitId: null },
      { kind: 'holiday', startsOn: '2026-07-28', endsOn: '2026-07-28', unitId: null },
    ];
    assert.deepEqual(R.windowOf(events, { kind: 'final', unitId: 'ou_cpe', tree }), { startsOn: '2026-10-12', endsOn: '2026-10-22' }, 'the department follows its faculty');
    assert.deepEqual(R.windowOf(events, { kind: 'final', unitId: 'ou_bus', tree }), { startsOn: '2026-10-10', endsOn: '2026-10-20' });
    assert.deepEqual(R.windowOf(events, { kind: 'final', tree }), { startsOn: '2026-10-10', endsOn: '2026-10-20' });
    assert.deepEqual(R.windowOf(events, { kind: 'holiday', tree }), { startsOn: '2026-07-28', endsOn: '2026-08-12' }, 'several dates of one kind span from the first to the last');
    assert.equal(R.windowOf(events, { kind: 'midterm', unitId: 'ou_eng', tree }), null);
  });

  await check('academics: the current term is the one chosen, else the one running today, else the latest with sections', async () => {
    const terms = [
      { id: '2569-1', status: 'closed', startsOn: '2026-06-15', endsOn: '2026-10-20' },
      { id: '2569-2', status: 'teaching', startsOn: '2026-11-09', endsOn: '2027-03-19' },
      { id: '2569-3', status: 'planning', startsOn: null, endsOn: null },
    ];
    assert.equal(R.currentTermOf(terms, { chosen: '2569-1', today: '2026-12-01' }), '2569-1');
    assert.equal(R.currentTermOf(terms, { chosen: '2570-1', today: '2026-12-01' }), '2569-2', 'a chosen term that is gone is ignored');
    assert.equal(R.currentTermOf(terms, { today: '2027-04-10', withSections: new Set(['2569-1']) }), '2569-1');
    assert.equal(R.currentTermOf([], {}), '');
    assert.equal(L.termIdOf('2569/2'), '2569-2');
    assert.equal(L.legacyTermOf('2569-2'), '2569/2');
    assert.equal(L.normalizeSectionId('2569/2|CPE101|001'), '2569-2|CPE101|001');
  });

  await check('academics (json): every academic method works, and the old timetable moves in once (a second run adds nothing)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-academics-db-'));
    try {
      const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
      for (const m of [...METHODS, 'legacyTimetable', 'markLegacyTimetableMoved']) assert.equal(typeof db[m], 'function', m);
      const access = createAccess({});
      await access.reload(db);
      const audits = fakeSettings();
      const first = await moveTimetable({ db, access, settings: audits, backup: false });
      assert.deepEqual(first, { terms: 1, sections: 5, enrollments: 2 });
      assert.equal(await moveTimetable({ db, access, settings: audits, backup: false }), null, 'nothing left to move');
      assert.equal(audits.audits.filter((a) => a.action === 'timetable_moved').length, 1);
      assert.deepEqual((await db.listTerms()).map((t) => t.id), ['2569-2']);
      assert.equal((await db.listSections({ termId: '2569-2' })).length, 5);
      assert.equal((await db.listSectionEnrollments({ userId: 'u-demo-student' })).length, 2);
      const tt = await db.getTimetable('2569/2');
      assert.equal(tt.term, '2569/2');
      assert.equal(tt.sections.length, 5);
      assert.ok(tt.courses.some((c) => c.code === 'CPE101' && c.name === 'การเขียนโปรแกรมคอมพิวเตอร์'));
      assert.deepEqual((await db.listEnrollments('2569/2', 'u-demo-student')).sort(), ['2569-2|CPE101|001', '2569-2|CPE231|001']);
      assert.deepEqual((await db.listTimetableTerms()).map((t) => t.term), ['2569/2']);
      await db.replaceEnrollments('2569/2', [{ userId: 'u-demo-student', sectionId: '2569/2|CPE101|001' }]);
      assert.deepEqual(await db.listEnrollments('2569/2', 'u-demo-student'), ['2569-2|CPE101|001'], 'the old importer still replaces a term');

      await db.saveTerm({ id: '2569-1', year: 2569, code: '1', name: { en: 'S1' }, kind: 'regular', startsOn: '2026-06-15', endsOn: '2026-10-20', status: 'closed' });
      assert.deepEqual((await db.listTerms()).map((t) => t.id), ['2569-1', '2569-2'], 'terms in order');
      const ev = await db.saveCalendarEvent({ id: 'ev1', termId: '2569-1', kind: 'final', name: {}, startsOn: '2026-10-10', endsOn: '2026-10-20', unitId: null });
      assert.equal(ev.id, 'ev1');
      assert.equal((await db.listCalendarEvents({ termId: '2569-1' })).length, 1);
      assert.equal((await db.listCalendarEvents({ termId: '2569-2' })).length, 0);
      await db.saveCourse({ code: 'CS101', name: { en: 'Programming', th: 'การเขียนโปรแกรม' }, credits: 3, creditPattern: '3(2-2-5)', unitId: 'ou_x', prerequisites: [], description: {}, active: true });
      await db.saveCourse({ code: 'CS102', name: { en: 'Old course' }, credits: 3, creditPattern: '', unitId: 'ou_y', prerequisites: ['CS101'], description: {}, active: false });
      assert.deepEqual((await db.listCourses({ q: 'programming' })).map((c) => c.code), ['CS101']);
      assert.deepEqual((await db.listCourses({ unitIds: ['ou_y'] })).map((c) => c.code), ['CS102']);
      assert.deepEqual((await db.listCourses({ active: false })).map((c) => c.code), ['CS102']);
      assert.equal((await db.listCourses({ limit: 2, offset: 1 })).length, 2);
      assert.equal((await db.getCourse('CS102')).prerequisites[0], 'CS101');
      const cur = { id: 'cur1', code: 'CS-2565', unitId: 'ou_x', name: { en: 'CS' }, degree: {}, year: 2565, totalCredits: 120, categories: [], courses: [], active: true };
      await db.saveCurriculum(cur);
      await assert.rejects(db.saveCurriculum({ ...cur, id: 'cur2' }), (e) => e.code === 'SCX_CONFLICT', 'curriculum codes are unique');
      assert.equal((await db.getCurriculum('cur1')).code, 'CS-2565');
      assert.deepEqual((await db.listCurricula({ unitIds: ['ou_y'] })), []);
      const s = { id: '2569-1|CS101|01', termId: '2569-1', courseCode: 'CS101', section: '01', teacherIds: ['u-demo-teacher-eng'], seats: 30, schedule: [], unitId: 'ou_x' };
      await db.saveSection(s);
      await assert.rejects(db.saveSection({ ...s, id: '2569-9|CS101|01', termId: '2569-9' }), (e) => e.code === 'SCX_CONFLICT');
      assert.equal((await db.getSection(s.id)).seats, 30);
      assert.deepEqual((await db.listSections({ teacherId: 'u-demo-teacher-eng', termId: '2569-1' })).map((x) => x.id), [s.id]);
      assert.deepEqual((await db.listSections({ unitIds: ['ou_x'] })).map((x) => x.id), [s.id]);
      await db.setEnrollment({ sectionId: s.id, userId: 'u-demo-student', status: 'waitlisted', source: 'staff', by: 'x' });
      await db.setEnrollment({ sectionId: s.id, userId: 'u-demo-student', status: 'enrolled', source: 'staff', by: 'x' });
      const mine = await db.listSectionEnrollments({ sectionId: s.id });
      assert.equal(mine.length, 1, 'one enrolment per section and student');
      assert.equal(mine[0].termId, '2569-1');
      assert.equal((await db.listSectionEnrollments({ termId: '2569-1', status: ['waitlisted'] })).length, 0);
      await assert.rejects(db.deleteTerm('2569-1'), (e) => e.code === 'SCX_CONFLICT', 'a term with sections stays');
      assert.equal(await db.removeEnrollment(s.id, 'u-demo-student'), true);
      assert.equal(await db.removeEnrollment(s.id, 'u-demo-student'), false);
      assert.equal(await db.deleteSection(s.id), true);
      assert.equal(await db.deleteCalendarEvent('ev1'), true);
      assert.equal(await db.deleteTerm('2569-1'), true);
      assert.deepEqual((await db.listTerms()).map((t) => t.id), ['2569-2']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('academics: the built-in roles get the academic rights once; a role an admin changed is left as it is', async () => {
    const { grantRoles } = require(path.join(root, 'server', 'lib', 'academics', 'migrate.js'));
    const P = require(path.join(root, 'server', 'lib', 'permissions.js'));
    const without = (id) => P.BUILT_IN_ROLES.find((r) => r.id === id).permissions.filter((p) => !p.startsWith('academics.'));
    const roles = [
      { id: 'registrar', permissions: without('registrar') },
      { id: 'dean', permissions: [...without('dean'), 'staff.content'] },
      { id: 'department_head', permissions: without('department_head') },
    ];
    const updates = [];
    const db = { listRoles: async () => roles, updateRole: async (id, patch) => { updates.push([id, patch.permissions]); } };
    const s = fakeSettings();
    const access = { reload: async () => {} };
    const changed = await grantRoles({ db, access, settings: s });
    assert.deepEqual(changed.sort(), ['department_head +academics.view', 'registrar +academics.manage']);
    assert.ok(updates.find(([id]) => id === 'registrar')[1].includes('academics.manage'));
    assert.ok(!updates.some(([id]) => id === 'dean'), 'the dean role was changed by an admin');
    assert.deepEqual(await grantRoles({ db, access, settings: s }), [], 'only once');
  });

  await check('academics (postgres code): every method is there, and every table and column it writes is in the schema', async () => {
    const code = fs.readFileSync(path.join(root, 'server', 'db', 'adapters', 'postgres.js'), 'utf8');
    const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
    for (const m of [...METHODS, 'legacyTimetable', 'markLegacyTimetableMoved']) assert.match(code, new RegExp(`\\n\\s+async ${m}\\(`), m);
    const TABLES = ['scx_terms', 'scx_calendar_events', 'scx_courses', 'scx_curricula', 'scx_sections', 'scx_enrollments'];
    const columns = {};
    for (const table of TABLES) {
      const m = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`).exec(schema);
      assert.ok(m, `${table} in the schema`);
      columns[table] = new Set(m[1].split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((w) => /^[a-z_]+$/.test(w)));
    }
    let inserts = 0;
    for (const m of code.matchAll(/INSERT INTO (scx_[a-z_]+) \(([^)]*)\)/g)) {
      if (!TABLES.includes(m[1])) continue;
      inserts += 1;
      for (const col of m[2].split(',').map((c) => c.trim())) assert.ok(columns[m[1]].has(col), `${m[1]}.${col}`);
    }
    assert.ok(inserts >= 8, `found the inserts (${inserts})`);
    assert.match(schema, /scx_enrollments \(user_id, term_id\)/, 'enrolments by person and term');
    assert.match(schema, /PRIMARY KEY \(section_id, user_id\)/, 'enrolments by section');
    const contract = fs.readFileSync(path.join(root, 'server', 'db', 'CONTRACT.md'), 'utf8');
    for (const m of METHODS) assert.ok(contract.includes(`${m}(`), `CONTRACT.md: ${m}`);
  });
}

async function serverChecks({ check, root }) {
  const port = await testPort(process.env.SCX_ACADEMICS_PORT, 'SCX_ACADEMICS_PORT');
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-academics-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base, SCX_SMTP_URL: '', SCX_BACKUP_DIR: path.join(tmp, 'backups'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const jars = {};
  async function call(as, method, url, body, { file = null, name = 'list.csv' } = {}) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(file ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(name) } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(jars[as] ? { Cookie: jars[as] } : {}),
      },
      body: file || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=') && as !== 'anon') jars[as] = line.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = file === null && !type.includes('json') ? Buffer.from(await res.arrayBuffer()) : await res.json().catch(() => null);
    return { status: res.status, headers: res.headers, data };
  }
  const get = (as, url) => call(as, 'GET', url);
  const post = (as, url, body = {}) => call(as, 'POST', url, body);
  const signIn = async (as, identifier, password) => {
    jars[as] = '';
    const r = await post(as, '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${identifier}: ${JSON.stringify(r.data)}`);
  };
  const ctx = {};
  async function person(as, id, { role = 'student', faculty = ENG, roles = null } = {}) {
    const made = await post('admin', '/api/admin/users', { studentId: id, email: `${id}@example.org`, name: `Academic ${id}`, faculty, role, password: ADMIN_PW });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    if (roles) {
      const set = await post('admin', `/api/admin/users/${made.data.user.id}/roles`, { orgUnitId: roles[0].scopeUnitId, roles, password: ADMIN_PW });
      assert.equal(set.status, 200, JSON.stringify(set.data));
    }
    await signIn(as, id, made.data.temporaryPassword);
    assert.equal((await post(as, '/api/me/password', { current: made.data.temporaryPassword, next: pw(id) })).status, 200);
    return made.data.user;
  }

  try {
    await waitForServer(server, port, () => log);
    await signIn('admin', 'admin', ADMIN_PW);
    await signIn('student', '64000001', 'scholaryx-demo');
    await signIn('teacher', 'teacher-001', 'scholaryx-teacher');
    await signIn('teacher2', 'teacher-002', 'scholaryx-teacher2');

    await check('academics (server): registrars manage and deans and heads of department see academic records by default; the start-up moved the old timetable in', async () => {
      const roles = (await get('admin', '/api/admin/roles')).data.roles;
      const perms = (id) => roles.find((r) => r.id === id).permissions;
      assert.ok(perms('registrar').includes('academics.manage'));
      for (const id of ['dean', 'department_head']) assert.ok(perms(id).includes('academics.view'), id);
      for (const id of ['student', 'teacher', 'staff']) assert.ok(!perms(id).some((p) => p.startsWith('academics.')), id);
      const org = (await get('admin', '/api/admin/org-units')).data;
      ctx.root = org.rootId;
      ctx.eng = org.units.find((u) => u.kind === 'faculty' && u.name.th === ENG).id;
      ctx.bus = org.units.find((u) => u.kind === 'faculty' && u.name.th === BUS).id;
      for (const [id, permissions] of [['check_academics', ['requests.own', 'academics.manage']], ['check_academic_view', ['requests.own', 'academics.view']]]) {
        const r = await post('admin', '/api/admin/roles', { id, name: { en: id }, permissions, password: ADMIN_PW });
        assert.equal(r.status, 201, JSON.stringify(r.data));
      }
      await person('manager', 'ac-manager', { faculty: '', roles: [{ roleId: 'check_academics', scopeUnitId: ctx.root }] });
      await person('eng', 'ac-eng', { roles: [{ roleId: 'check_academics', scopeUnitId: ctx.eng }] });
      await person('viewer', 'ac-viewer', { roles: [{ roleId: 'check_academic_view', scopeUnitId: ctx.eng }] });
      await person('other', 'ac-student');
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(audit.some((e) => e.action === 'timetable_moved' && /terms 1, sections 5, enrolments 2/.test(e.name)), 'history of the move');
      const overview = await get('manager', '/api/academics/overview');
      assert.equal(overview.status, 200);
      assert.deepEqual(overview.data.terms.map((t) => t.id), ['2569-2']);
      assert.equal(overview.data.currentTermId, '2569-2');
      assert.deepEqual(overview.data.can, { manage: true, manageAll: true, view: true });
      const sections = (await get('manager', '/api/academics/sections?termId=2569-2')).data.sections;
      assert.equal(sections.length, 5);
      assert.equal(sections.find((s) => s.id === '2569-2|CPE101|001').enrolled, 1);
      assert.equal((await get('admin', '/api/admin/timetable')).status, 200, 'the timetable screens still read it');
    });

    await check('s4 credit limit http: academic settings managers change the credit limit, with proof; it is checked and kept', async () => {
      const before = (await get('manager', '/api/academics/overview')).data.settings;
      assert.equal(before.creditLimit, 22);
      const body = { pattern: before.pattern, timezone: before.timezone, yearEra: before.yearEra };
      const proof = { password: pw('ac-manager') };
      for (const bad of [0, 61, 'abc']) assert.equal((await post('manager', '/api/academics/settings', { ...body, creditLimit: bad, ...proof })).status, 400, String(bad));
      assert.notEqual((await post('manager', '/api/academics/settings', { ...body, creditLimit: 30 })).status, 200, 'needs the password again');
      assert.equal((await post('eng', '/api/academics/settings', { ...body, creditLimit: 30, password: pw('ac-eng') })).status, 403, 'one faculty only');
      const ok = await post('manager', '/api/academics/settings', { ...body, creditLimit: 30, ...proof });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(ok.data.settings.creditLimit, 30);
      assert.equal((await post('manager', '/api/academics/settings', { ...body, ...proof })).data.settings.creditLimit, 30, 'left out: kept');
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(audit.some((e) => e.action === 'academics_settings_changed' && /creditLimit 22 → 30/.test(e.name)));
      assert.equal((await post('manager', '/api/academics/settings', { ...body, creditLimit: 22, ...proof })).status, 200);
    });

    await check('academics (server): only people with academic rights reach the staff routes; students and teachers get 403', async () => {
      for (const as of ['student', 'teacher', 'admin']) {
        for (const url of ['/api/academics/overview', '/api/academics/terms', '/api/academics/courses', '/api/academics/curricula', '/api/academics/sections']) {
          assert.equal((await get(as, url)).status, 403, `${as} ${url}`);
        }
        assert.equal((await post(as, '/api/academics/courses', { code: 'X100' })).status, 403, as);
      }
      assert.equal((await get('anon', '/api/academics/mine')).status, 401);
      assert.equal((await get('viewer', '/api/academics/overview')).data.can.manage, false);
      assert.equal((await post('viewer', '/api/academics/courses', { code: 'X100', name: { en: 'x' }, credits: 3 })).status, 403, 'seeing is not changing');
      assert.equal((await post('eng', '/api/academics/terms', { year: 2569, code: '1', name: { en: 'S1' }, startsOn: '2026-06-15', endsOn: '2026-10-20' })).data.error, 'out_of_scope', 'terms are for the whole university');
    });

    await check('academics (server): terms and calendar dates are added, changed and deleted, each in the history; a term with sections stays', async () => {
      const made = await post('manager', '/api/academics/terms', { year: 2569, code: '1', name: { en: 'Semester 1/2569', th: 'ภาคเรียนที่ 1/2569' }, status: 'closed', startsOn: '2026-06-15', endsOn: '2026-10-20' });
      assert.equal(made.status, 200, JSON.stringify(made.data));
      assert.equal((await post('manager', '/api/academics/terms', { year: 2569, code: '1', name: { en: 'Again' }, startsOn: '2026-06-15', endsOn: '2026-10-20' })).data.error, 'term_exists');
      assert.equal(fields(await post('manager', '/api/academics/terms', { year: 2569, code: '3', name: { en: 'x' }, startsOn: '2027-04-10', endsOn: '2027-04-01' })).endsOn, 'before_start');
      const changed = await post('manager', '/api/academics/terms/2569-2', { name: { en: 'Semester 2/2569', th: 'ภาคเรียนที่ 2/2569' }, status: 'teaching', startsOn: '2026-11-09', endsOn: '2027-03-19' });
      assert.equal(changed.data.term.startsOn, '2026-11-09');
      const univ = await post('manager', '/api/academics/events', { termId: '2569-2', kind: 'final', startsOn: '2027-03-08', endsOn: '2027-03-19' });
      assert.equal(univ.status, 200, JSON.stringify(univ.data));
      const eng = await post('eng', '/api/academics/events', { termId: '2569-2', kind: 'final', startsOn: '2027-03-01', endsOn: '2027-03-12', unitId: ctx.eng });
      assert.equal(eng.status, 200, JSON.stringify(eng.data));
      assert.equal((await post('eng', '/api/academics/events', { termId: '2569-2', kind: 'final', startsOn: '2027-03-01', endsOn: '2027-03-12', unitId: ctx.bus })).data.error, 'out_of_scope');
      assert.equal((await post('eng', `/api/academics/events/${univ.data.event.id}/delete`)).data.error, 'out_of_scope', 'a university date is not for one faculty to change');
      assert.equal((await get('manager', '/api/academics/terms/2569-2/events')).data.events.length, 2);
      assert.equal((await post('eng', `/api/academics/events/${eng.data.event.id}/delete`)).data.error, 'proof_needed');
      assert.equal((await post('eng', `/api/academics/events/${eng.data.event.id}/delete`, { password: pw('ac-eng') })).status, 200);
      assert.equal((await post('manager', '/api/academics/terms/2569-2/delete', {})).data.error, 'proof_needed');
      assert.equal((await post('manager', '/api/academics/terms/2569-2/delete', { password: pw('ac-manager') })).data.error, 'term_in_use');
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      for (const action of ['term_created', 'term_updated', 'calendar_event_created', 'calendar_event_deleted']) assert.ok(audit.some((e) => e.action === action), action);
    });

    await check('academics (server): courses check the credit pattern and prerequisites; a faculty manager changes only its own courses', async () => {
      const course = (code, body = {}) => ({ code, name: { en: `Course ${code}` }, credits: 3, creditPattern: '3(2-2-5)', unitId: ctx.eng, ...body });
      assert.equal((await post('eng', '/api/academics/courses', course('ENG101'))).status, 200);
      assert.equal(fields(await post('eng', '/api/academics/courses', course('ENG102', { creditPattern: '4(3-2-6)' }))).creditPattern, 'credits_differ');
      assert.equal(fields(await post('eng', '/api/academics/courses', course('ENG102', { creditPattern: '3-2-2' }))).creditPattern, 'invalid');
      assert.equal(fields(await post('eng', '/api/academics/courses', course('ENG102', { prerequisites: ['NOPE999'] }))).prerequisites, 'unknown:NOPE999');
      assert.equal((await post('eng', '/api/academics/courses', course('ENG102', { prerequisites: ['ENG101'] }))).status, 200);
      assert.equal(fields(await post('eng', '/api/academics/courses/ENG101', course('ENG101', { prerequisites: ['ENG102'] }))).prerequisites, 'cycle');
      assert.equal((await post('eng', '/api/academics/courses', course('ENG101'))).data.error, 'course_exists');
      assert.equal((await post('eng', '/api/academics/courses', course('BUS101', { unitId: ctx.bus }))).data.error, 'out_of_scope');
      assert.equal((await post('manager', '/api/academics/courses', course('BUS101', { unitId: ctx.bus }))).status, 200);
      assert.equal((await get('eng', '/api/academics/courses/BUS101')).status, 404, 'outside the scope is not there');
      assert.equal((await post('eng', '/api/academics/courses/BUS101', course('BUS101', { unitId: ctx.eng }))).status, 404);
      const listed = (await get('eng', '/api/academics/courses?limit=200')).data.courses.map((c) => c.code);
      assert.ok(listed.includes('ENG101') && !listed.includes('BUS101'));
      assert.ok((await get('viewer', '/api/academics/courses?q=eng10')).data.courses.some((c) => c.code === 'ENG102'), 'the viewer sees its faculty');
      const page = await get('manager', '/api/academics/courses?limit=2&offset=0');
      assert.equal(page.data.courses.length, 2);
      assert.equal(page.data.more, true, 'paged on the server');
      assert.deepEqual((await get('manager', '/api/academics/courses?q=bus101')).data.courses.map((c) => c.code), ['BUS101']);
    });

    await check('academics (server): curricula list only existing courses in known groups, with unique codes', async () => {
      const cur = { code: 'ENG-2565', unitId: ctx.eng, name: { en: 'Engineering 2565' }, year: 2565, totalCredits: 140, categories: [{ key: 'core', name: { en: 'Core' }, minCredits: 30 }], courses: [{ courseCode: 'ENG101', categoryKey: 'core', required: true }] };
      const made = await post('eng', '/api/academics/curricula', cur);
      assert.equal(made.status, 200, JSON.stringify(made.data));
      assert.equal((await post('eng', '/api/academics/curricula', cur)).data.error, 'curriculum_exists');
      assert.equal(fields(await post('eng', '/api/academics/curricula', { ...cur, code: 'ENG-X', courses: [{ courseCode: 'NOPE999', categoryKey: 'core' }] })).courses, 'unknown:NOPE999');
      assert.equal((await post('eng', '/api/academics/curricula', { ...cur, code: 'BUS-2565', unitId: ctx.bus })).data.error, 'out_of_scope');
      assert.equal((await get('viewer', `/api/academics/curricula/${made.data.curriculum.id}`)).status, 200);
      assert.equal((await get('manager', '/api/academics/curricula')).data.curricula.length, 1);
    });

    await check('academics (server): sections hold teachers, seats and class times; a full section refuses more students', async () => {
      const s = await post('eng', '/api/academics/sections', { termId: '2569-2', courseCode: 'ENG101', section: '01', teachers: ['teacher-001'], seats: 1, schedule: [{ day: 2, start: '13:00', end: '16:00', room: 'EN-201' }] });
      assert.equal(s.status, 200, JSON.stringify(s.data));
      ctx.section = s.data.section.id;
      assert.equal(s.data.section.unitId, ctx.eng, 'the course unit when none is given');
      assert.equal((await post('eng', '/api/academics/sections', { termId: '2569-2', courseCode: 'ENG101', section: '01' })).data.error, 'section_exists');
      assert.equal(fields(await post('eng', '/api/academics/sections', { termId: '2569-2', courseCode: 'ENG101', section: '02', teachers: ['64000001'] })).teachers, 'not_teacher:64000001', 'only teachers teach');
      assert.equal(fields(await post('eng', '/api/academics/sections', { termId: '2569-9', courseCode: 'ENG101', section: '02' })).termId, 'unknown');
      assert.equal((await post('eng', '/api/academics/sections', { termId: '2569-2', courseCode: 'BUS101', section: '01' })).status, 403);
      const enrol = (as, studentId, status) => post(as, `/api/academics/sections/${encodeURIComponent(ctx.section)}/enrollments`, { studentId, status });
      assert.equal((await enrol('eng', '64000001')).status, 200);
      assert.equal((await enrol('eng', 'ac-student')).data.error, 'section_full');
      assert.equal((await enrol('eng', 'ac-student', 'waitlisted')).status, 200);
      assert.equal(fields(await enrol('eng', 'teacher-002')).studentId, 'not_a_student');
      assert.equal(fields(await enrol('eng', 'nobody-here')).studentId, 'unknown');
      assert.equal((await enrol('viewer', 'ac-student')).status, 403);
      const roster = (await get('eng', `/api/academics/sections/${encodeURIComponent(ctx.section)}`)).data;
      assert.deepEqual(roster.students.map((x) => [x.studentId, x.status]), [['64000001', 'enrolled'], ['ac-student', 'waitlisted']]);
      assert.equal(roster.section.enrolled, 1);
      assert.equal(roster.canManage, true);
      const list = await get('manager', '/api/academics/sections?termId=2569-2&limit=2');
      assert.equal(list.data.sections.length, 2);
      assert.equal(list.data.more, true);
      assert.deepEqual((await get('eng', '/api/academics/sections?courseCode=eng101')).data.sections.map((x) => x.id), [ctx.section]);
      assert.ok(!(await get('eng', '/api/academics/sections?limit=200')).data.sections.some((x) => x.courseCode === 'ACC101'), 'a faculty sees its own sections');
    });

    await check('rights asvs1 8.2.1: a role without the right to send requests cannot send one, and staff who also teach cannot name themselves as the teacher who signs', async () => {
      for (const [id, permissions] of [['check_no_requests', ['academics.view']], ['check_desk', ['requests.own', 'staff.requests', 'sign.requests']]]) {
        const made = await post('admin', '/api/admin/roles', { id, name: { en: id }, permissions, password: ADMIN_PW });
        assert.equal(made.status, 201, JSON.stringify(made.data));
      }
      await person('plain', 'ac-plain', { roles: [{ roleId: 'check_no_requests', scopeUnitId: ctx.eng }] });
      const desk = await person('desk', 'ac-desk', { roles: [{ roleId: 'check_desk', scopeUnitId: ctx.root }] });
      const contact = { phone: '0812345678', email: 'student@example.edu' };
      const items = (await get('student', '/api/items?kind=form&sort=name')).data.items.filter((i) => !i.signing);
      const answers = [];
      for (const item of items) answers.push(await post('plain', '/api/requests', { itemId: item.id, contact }));
      assert.deepEqual([...new Set(answers.map((r) => `${r.status} ${r.data.error}`))], ['403 staff_only'], 'no kind of request, not only those for students');
      for (const [method, url] of [['GET', '/api/requests'], ['GET', '/api/requests/x'], ['POST', '/api/requests/x/resubmit'], ['POST', '/api/requests/x/cancel'], ['POST', '/api/requests/x/messages'], ['GET', '/api/requests/x/contact'], ['GET', '/api/me/request-contact']]) {
        assert.equal((await call('plain', method, url, method === 'POST' ? {} : undefined)).status, 403, `${method} ${url}`);
      }
      let sent = null;
      for (const item of items) if (!sent || sent.status !== 201) sent = await post('student', '/api/requests', { itemId: item.id, contact });
      assert.equal(sent.status, 201, JSON.stringify(sent.data));
      const ask = (userId) => post('desk', `/api/staff/requests/${sent.data.request.id}/signers`, { userId, relation: 'staff', reason: 'knows the project' });
      const own = await ask(desk.id);
      assert.deepEqual([own.status, own.data.error], [403, 'not_allowed']);
      assert.equal((await ask('u-demo-teacher-eng')).status, 200, 'another teacher can be asked');
    });

    await check('academics (server): a teacher sees only the sections they teach, with their students; a student sees only their own courses', async () => {
      const mine = (await get('teacher', '/api/academics/mine')).data;
      assert.equal(mine.termId, '2569-2');
      assert.ok(mine.teaching.some((s) => s.id === ctx.section));
      assert.ok(mine.teaching.every((s) => s.teachers.some((x) => x.id === 'u-demo-teacher-eng')));
      assert.deepEqual([...new Set(mine.teaching.flatMap((s) => s.teachers.flatMap(Object.keys)))].sort(), ['id', 'name'], 'the sign-in names of the other teachers of a class are not sent');
      const roster = await get('teacher', `/api/academics/sections/${encodeURIComponent(ctx.section)}`);
      assert.equal(roster.status, 200);
      assert.equal(roster.data.canManage, false);
      assert.equal(roster.data.students.length, 2);
      assert.equal((await get('teacher2', `/api/academics/sections/${encodeURIComponent(ctx.section)}`)).status, 404, 'not their section');
      assert.equal((await post('teacher', `/api/academics/sections/${encodeURIComponent(ctx.section)}/enrollments`, { studentId: 'ac-student' })).status, 403);
      assert.equal((await get('teacher2', '/api/academics/mine')).data.teaching.some((s) => s.id === ctx.section), false);
      const me = (await get('teacher', '/api/me')).data;
      assert.deepEqual(me.academics, { teaching: true, enrolled: false });

      const own = (await get('student', '/api/academics/mine')).data;
      assert.deepEqual(own.enrolled.map((s) => s.id).sort(), ['2569-2|CPE101|001', '2569-2|CPE231|001', ctx.section].sort());
      assert.deepEqual(own.teaching, []);
      assert.ok(own.enrolled.every((s) => s.enrolled === undefined), 'no head counts for students');
      assert.ok(own.enrolled.some((s) => s.teachers.length), 'the names of the teachers are there');
      assert.ok(own.enrolled.every((s) => s.teachers.every((x) => x.name && x.studentId === undefined)), 'the sign-in names of teachers are not');
      assert.equal((await get('student', `/api/academics/sections/${encodeURIComponent(ctx.section)}`)).status, 404);
      const other = (await get('other', '/api/academics/mine')).data;
      assert.deepEqual(other.enrolled.map((s) => [s.id, s.status]), [[ctx.section, 'waitlisted']]);
      assert.deepEqual((await get('student', '/api/me')).data.academics, { teaching: false, enrolled: true });
      const week = await get('student', '/api/me/class-timetable');
      assert.equal(week.status, 200, JSON.stringify(week.data));
      assert.deepEqual(week.data.sections.map((s) => s.id).sort(), ['2569-2|CPE101|001', '2569-2|CPE231|001', ctx.section].sort());
      assert.ok(week.data.terms.find((x) => x.id === week.data.termId).hasData);
      assert.deepEqual(Object.keys(week.data.sections[0].schedule[0] || { day: 0, start: 0, end: 0, room: 0, kind: 0, building: 0, roomType: 0, campus: 0 }).sort(), ['building', 'campus', 'day', 'end', 'kind', 'room', 'roomType', 'start']);
      const weekText = JSON.stringify(week.data);
      for (const secret of ['@example', 'studentId', 'ac-student', 'password']) assert.ok(!weekText.includes(secret), secret);
      assert.deepEqual((await get('other', '/api/me/class-timetable')).data.sections, [], 'a waitlisted place is not shown');
      assert.deepEqual((await get('teacher', '/api/me/class-timetable')).data.sections, [], 'only the person own enrolments');
      assert.equal((await get('student', '/api/me/class-timetable?termId=9999-9')).data.termId, week.data.termId);
      assert.equal((await get('anon', '/api/me/class-timetable')).status, 401);
      assert.equal((await get('student', '/class-timetable')).status, 200);
      const page = await get('student', '/academics');
      assert.equal(page.status, 200);
    });

    await check('teachers search: * wildcards, at least 2 characters, limits, LIKE characters are plain text, public fields only, for every signed-in role', async () => {
      const q = (as, text, extra = '') => get(as, `/api/teachers/search?q=${encodeURIComponent(text)}${extra}`);
      const ids = (r) => assert.ok(r.data && r.data.teachers, JSON.stringify([r.status, r.data])) ?? r.data.teachers.map((t) => t.id).sort();
      assert.deepEqual(ids(await q('student', 'ประเสริฐ')), ['u-demo-teacher-eng', 'u-demo-teacher-eng2']);
      assert.deepEqual(ids(await q('student', 'อ.*')), ['u-demo-teacher-bus', 'u-demo-teacher-eng']);
      assert.deepEqual(ids(await q('student', '*วิศวกุล')), ['u-demo-teacher-eng']);
      assert.deepEqual(ids(await q('student', 'ประเสริฐ*')), [], 'starts with, not contains');
      assert.deepEqual(ids(await q('student', '*ประเสริฐ')), [], 'ends with, not contains');
      assert.deepEqual(ids(await q('student', 'วิศวกุล*')), []);
      assert.equal((await q('student', 'ส')).data.error, 'query_too_short');
      assert.equal((await q('student', '*ส*')).data.error, 'query_too_short');
      assert.equal((await q('student', '')).status, 400);
      for (const bad of ['%%', '__', '\\\\', 'ป_เสริฐ', 'ประ%']) assert.deepEqual(ids(await q('student', bad)), [], `${bad} matches nothing`);
      assert.equal((await q('student', 'ประเสริฐ')).data.limit, 25);
      assert.equal((await q('student', 'ประเสริฐ', '&limit=10')).data.limit, 10);
      assert.equal((await q('student', 'ประเสริฐ', '&limit=7')).data.limit, 25, 'only 10, 25, 50, 100');
      assert.equal((await q('student', 'ประเสริฐ', '&limit=100')).data.limit, 100);
      for (const as of ['student', 'teacher', 'teacher2', 'viewer', 'eng', 'manager', 'admin']) assert.equal((await q(as, 'ประเสริฐ')).status, 200, as);
      assert.equal((await q('anon', 'ประเสริฐ')).status, 401);
      const r = await q('student', 'ประเสริฐ');
      for (const t of r.data.teachers) assert.deepEqual(Object.keys(t).sort(), ['faculty', 'id', 'name', 'unit']);
      assert.deepEqual(Object.keys(r.data).sort(), ['limit', 'teachers']);
      const text = JSON.stringify(r.data);
      for (const secret of ['@example', 'password', 'studentId', 'teacher-001', 'phone']) assert.ok(!text.includes(secret), secret);
      for (const nonTeacher of ['มณี', 'สมศรี', 'จิรายุ', 'วิชัย', 'Academic']) assert.deepEqual(ids(await q('student', nonTeacher)), [], `${nonTeacher}: students, staff and admins are not found`);
    });

    await check('teachers timetable: a teacher\'s sections in a term with public fields; students, staff and unknown ids are 404; a bad term is 400', async () => {
      const t = await get('student', '/api/teachers/u-demo-teacher-eng/timetable');
      assert.equal(t.status, 200, JSON.stringify(t.data));
      assert.deepEqual(Object.keys(t.data.teacher).sort(), ['faculty', 'id', 'name', 'unit']);
      assert.equal(t.data.termId, '2569-2');
      assert.ok(t.data.sections.some((s) => s.id === ctx.section));
      const s = t.data.sections.find((x) => x.id === ctx.section);
      assert.deepEqual(Object.keys(s).sort(), ['code', 'credits', 'id', 'name', 'schedule', 'section']);
      assert.deepEqual(s.schedule, [{ day: 2, start: '13:00', end: '16:00', room: 'EN-201' }]);
      assert.equal(s.code, 'ENG101');
      const text = JSON.stringify(t.data);
      for (const secret of ['@example', 'studentId', 'enrolled', 'seats', 'ac-student', '64000001']) assert.ok(!text.includes(secret), secret);
      assert.deepEqual((await get('teacher2', '/api/teachers/u-demo-teacher-eng/timetable?term=2569-1')).data.sections, []);
      assert.equal((await get('student', '/api/teachers/u-demo-teacher-eng/timetable?term=9999-9')).data.error, 'bad_term');
      assert.equal((await get('student', '/api/teachers/u-demo-student/timetable')).status, 404);
      assert.equal((await get('student', '/api/teachers/nobody-here/timetable')).status, 404);
      assert.equal((await get('student', '/api/teachers/u-demo-staff/timetable')).status, 404);
      assert.equal((await get('anon', '/api/teachers/u-demo-teacher-eng/timetable')).status, 401);
    });

    await check('academics (server): every import type exports, gives a template, and takes its own export back unchanged', async () => {
      const types = (await get('manager', '/api/imports/types')).data.types.map((t) => t.key);
      for (const type of ['terms', 'calendar-events', 'courses', 'curricula', 'sections', 'enrollments']) {
        assert.ok(types.includes(type), type);
        assert.equal((await get('manager', `/api/imports/${type}/template?format=csv`)).status, 200, `${type} template`);
        const out = await get('manager', `/api/imports/${type}/export?format=csv`);
        assert.equal(out.status, 200, `${type} export`);
        const back = await call('manager', 'POST', `/api/imports/${type}/preview`, undefined, { file: out.data, name: `${type}.csv` });
        assert.equal(back.status, 200, `${type}: ${JSON.stringify(back.data)}`);
        assert.equal(back.data.invalid, 0, `${type}: ${JSON.stringify(back.data.errors)}`);
        assert.ok(back.data.total > 0, `${type} has rows`);
        assert.equal(back.data.unchanged, back.data.total, `${type}: the export comes back unchanged`);
      }
      assert.ok(!(await get('viewer', '/api/imports/types')).data.types.some((t) => t.key === 'courses'), 'viewers do not import');
      const csv = Buffer.from('code,name_en,name_th,credits,credit_pattern,unit_code,prerequisites,description_en,description_th,active\nIMP101,Imported,นำเข้า,3,3(2-2-5),,,,,yes\nIMP102,Bad,,3,4(2-2-5),,,,,yes\n');
      const r = await call('manager', 'POST', '/api/imports/courses/preview', undefined, { file: csv, name: 'c.csv' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.invalid, 1);
      assert.ok(r.data.errors.some((e) => e.code === 'credits_differ'));
      const done = await post('manager', '/api/imports/courses/commit', { token: r.data.token, skipInvalid: true, password: pw('ac-manager') });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.equal((await get('manager', '/api/academics/courses/IMP101')).data.course.creditPattern, '3(2-2-5)');
    });

    await check('academics (server): a curriculum file that changes one row keeps the rows that stayed the same', async () => {
      const id = (await get('manager', '/api/academics/curricula')).data.curricula[0].id;
      const more = await post('manager', `/api/academics/curricula/${id}`, {
        code: 'ENG-2565', unitId: ctx.eng, name: { en: 'Engineering 2565' }, year: 2565, totalCredits: 140,
        categories: [{ key: 'core', name: { en: 'Core' }, minCredits: 30 }, { key: 'major', name: { en: 'Major' }, minCredits: 60 }],
        courses: [{ courseCode: 'ENG101', categoryKey: 'core', required: true }, { courseCode: 'ENG102', categoryKey: 'major', required: true }, { courseCode: 'IMP101', categoryKey: 'major', required: false }],
      });
      assert.equal(more.status, 200, JSON.stringify(more.data));
      const csv = (await get('manager', '/api/imports/curricula/export?format=csv')).data.toString('utf8').replace(/^﻿/, '');
      const lines = csv.split(/\r?\n/).filter(Boolean);
      const edited = lines.map((l) => (l.includes('ENG102') ? l.replace(/,"?true"?$/, ',"false"') : l)).join('\n');
      assert.notEqual(edited, lines.join('\n'));
      const r = await call('manager', 'POST', '/api/imports/curricula/preview', undefined, { file: Buffer.from(edited), name: 'c.csv' });
      assert.equal(r.data.invalid, 0, JSON.stringify(r.data.errors));
      assert.deepEqual([r.data.ready, r.data.unchanged], [1, 2]);
      assert.equal((await post('manager', '/api/imports/curricula/commit', { token: r.data.token })).data.error, 'proof_needed', 'a file that changes rows asks for the password');
      assert.equal((await post('manager', '/api/imports/curricula/commit', { token: r.data.token, password: pw('ac-manager') })).status, 200);
      const cur = (await get('manager', `/api/academics/curricula/${id}`)).data.curriculum;
      assert.deepEqual(cur.courses.map((c) => [c.courseCode, c.required]).sort(), [['ENG101', true], ['ENG102', false], ['IMP101', false]]);
      assert.deepEqual(cur.categories.map((c) => c.key), ['core', 'major']);
    });

    await check('academics (server): a curriculum file with skip invalid never drops courses or categories, whichever row is invalid', async () => {
      const id = (await get('manager', '/api/academics/curricula')).data.curricula[0].id;
      const snapshot = async () => {
        const c = (await get('manager', `/api/academics/curricula/${id}`)).data.curriculum;
        return JSON.stringify([c.courses.map((x) => [x.courseCode, x.categoryKey, x.required]).sort(), c.categories.map((x) => [x.key, x.minCredits])]);
      };
      const before = await snapshot();
      const csv = (await get('manager', '/api/imports/curricula/export?format=csv')).data.toString('utf8').replace(/^﻿/, '');
      const lines = csv.split(/\r?\n/).filter(Boolean);
      const rowOf = (code) => lines.findIndex((l, i) => i > 0 && l.includes(code));
      const spoil = (l, code) => l.replace(code, 'NOPE999');
      const flip = (l) => l.replace(/,"?(true|false)"?$/, (m, v) => `,"${v === 'true' ? 'false' : 'true'}"`);
      const cases = [['ENG101', 'IMP101'], ['ENG102', 'IMP101'], ['IMP101', 'ENG102'], ['ENG102', null]];
      for (const [bad, changed] of cases) {
        const out = lines.map((l, i) => (i === rowOf(bad) ? spoil(l, bad) : changed && i === rowOf(changed) ? flip(l) : l));
        const r = await call('manager', 'POST', '/api/imports/curricula/preview', undefined, { file: Buffer.from(out.join('\n')), name: 'c.csv' });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        assert.ok(r.data.invalid >= 1, bad);
        if (r.data.token) {
          const done = await post('manager', '/api/imports/curricula/commit', { token: r.data.token, skipInvalid: true, password: pw('ac-manager') });
          assert.equal(done.status, 200, JSON.stringify(done.data));
        }
        assert.equal(await snapshot(), before, `invalid ${bad}, changed ${changed}: nothing of the curriculum is lost`);
      }
    });

    await check('academics (server): a term id is never cut: a longer or malformed one is refused', async () => {
      const long = '2569-1234567890';
      assert.equal((await get('manager', `/api/academics/sections?termId=${long}`)).data.error, 'bad_term');
      assert.equal((await get('manager', `/api/imports/sections/export?termId=${long}`)).data.error, 'bad_term');
      assert.equal((await get('manager', '/api/academics/sections?termId=2569-2')).status, 200);
      assert.equal((await post('admin', '/api/admin/timetable/current', { term: long })).data.error, 'bad_term');
      const file = { file: Buffer.from('x'), name: 'a.csv' };
      assert.equal((await call('admin', 'POST', `/api/admin/timetable/import/sections?term=${long}`, undefined, file)).data.error, 'bad_term');
    });

    await check('academics (server): a calendar file saved before the Thai column existed matches the dates already there, so a second import adds nothing', async () => {
      const made = await post('manager', '/api/academics/events', { termId: '2569-2', kind: 'other', name: { en: 'Open day', th: 'วันเปิดบ้าน' }, startsOn: '2027-01-11', endsOn: '2027-01-12' });
      assert.equal(made.status, 200, JSON.stringify(made.data));
      const preview = (text) => call('manager', 'POST', '/api/imports/calendar-events/preview', undefined, { file: Buffer.from(text), name: 'c.csv' });
      const full = await preview('term_id,kind,name_en,name_th,starts_on,ends_on,unit_code\n2569-2,other,Open day,วันเปิดบ้าน,2027-01-11,2027-01-12,\n');
      assert.deepEqual([full.data.ready, full.data.unchanged, full.data.invalid], [0, 1, 0], JSON.stringify(full.data));
      const old = await preview('term_id,kind,name_en,starts_on,ends_on,unit_code\n2569-2,other,Open day,2027-01-11,2027-01-12,\n');
      assert.equal(old.status, 200, JSON.stringify(old.data));
      assert.deepEqual([old.data.ready, old.data.unchanged, old.data.invalid], [0, 1, 0], 'the same date without the Thai column is the date already there');
      const renamed = await preview('term_id,kind,name_en,starts_on,ends_on,unit_code\n2569-2,other,Open house,2027-01-11,2027-01-12,\n');
      assert.deepEqual([renamed.data.ready, renamed.data.unchanged], [1, 0], 'a different English name is still a new date');
    });

    await check('academics (server): a file previewed while the importer had the right unit commits only the rows still in that unit when the file is saved', async () => {
      const unitCode = (id) => ctx.codes.get(id);
      const org = (await get('admin', '/api/admin/org-units')).data;
      ctx.codes = new Map(org.units.map((u) => [u.id, u.code]));
      const course = (code, unitId) => ({ code, name: { en: `Scope ${code}` }, credits: 3, creditPattern: '3(2-2-5)', unitId });
      assert.equal((await post('manager', '/api/academics/courses', course('SCP101', ctx.eng))).status, 200);
      assert.equal((await post('manager', '/api/academics/courses', course('SCP102', ctx.eng))).status, 200);
      const row = (code, name) => `${code},${name},,3,3(2-2-5),${unitCode(ctx.eng)},,,,true`;
      const head = 'code,name_en,name_th,credits,credit_pattern,unit_code,prerequisites,description_en,description_th,active';
      const r = await call('eng', 'POST', '/api/imports/courses/preview', undefined, { file: Buffer.from(`${head}\n${row('SCP101', 'Scope renamed one')}\n${row('SCP102', 'Scope renamed two')}\n`), name: 'c.csv' });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual([r.data.ready, r.data.invalid], [2, 0], JSON.stringify(r.data));
      assert.equal((await post('manager', '/api/academics/courses/SCP101', course('SCP101', ctx.bus))).status, 200, 'the course moved to another faculty after the preview');
      const refused = await post('eng', '/api/imports/courses/commit', { token: r.data.token, password: pw('ac-eng') });
      assert.equal(refused.status, 409, JSON.stringify(refused.data));
      assert.equal(refused.data.error, 'import_has_errors');
      assert.ok(JSON.parse(refused.data.detail).some((e) => e.code === 'out_of_scope'));
      assert.equal((await get('manager', '/api/academics/courses/SCP101')).data.course.name.en, 'Scope SCP101', 'the moved course is untouched');
      assert.equal((await get('manager', '/api/academics/courses/SCP102')).data.course.name.en, 'Scope SCP102', 'nothing of a refused file is saved');
      const done = await call('eng', 'POST', '/api/imports/courses/preview', undefined, { file: Buffer.from(`${head}\n${row('SCP101', 'Scope again')}\n${row('SCP102', 'Scope again two')}\n`), name: 'c.csv' });
      assert.deepEqual([done.data.ready, done.data.invalid], [1, 1], 'a new preview refuses the moved course at once');
      const part = await post('eng', '/api/imports/courses/commit', { token: done.data.token, skipInvalid: true, password: pw('ac-eng') });
      assert.equal(part.status, 200, JSON.stringify(part.data));
      assert.equal((await get('manager', '/api/academics/courses/SCP102')).data.course.name.en, 'Scope again two');
      assert.equal((await get('manager', '/api/academics/courses/SCP101')).data.course.name.en, 'Scope SCP101');
    });

    await check('academics (server): an import file says nothing about another faculty: a right guess, a wrong guess and a record that does not exist get the same answer', async () => {
      const { parseCsv, toCsv } = require(path.join(root, 'server', 'lib', 'csv.js'));
      const busCode = ctx.codes.get(ctx.bus);
      const made = async (url, body) => {
        const r = await post('manager', url, body);
        assert.equal(r.status, 200, `${url}: ${JSON.stringify(r.data)}`);
        return r.data;
      };
      await made('/api/academics/courses', { code: 'LEAK101', name: { en: 'Hidden course', th: 'วิชาที่ซ่อน' }, credits: 3, creditPattern: '3(2-2-5)', unitId: ctx.bus });
      await made('/api/academics/courses', { code: 'LEAK200', name: { en: 'Whole university course' }, credits: 2, unitId: '' });
      await made('/api/academics/curricula', {
        code: 'LEAK-2565', unitId: ctx.bus, name: { en: 'Hidden plan', th: 'หลักสูตรที่ซ่อน' }, year: 2565, totalCredits: 120,
        categories: [{ key: 'core', name: { en: 'Core' }, minCredits: 30 }], courses: [{ courseCode: 'LEAK101', categoryKey: 'core', required: true }],
      });
      const section = (await made('/api/academics/sections', { termId: '2569-2', courseCode: 'LEAK101', section: '01', teachers: ['teacher-001'], seats: 37, schedule: [{ day: 5, start: '17:00', end: '19:00', room: 'BU-901' }] })).section;
      assert.equal(section.unitId, ctx.bus);
      await made(`/api/academics/sections/${encodeURIComponent(section.id)}/enrollments`, { studentId: 'ac-student', status: 'enrolled' });
      await made('/api/academics/events', { termId: '2569-2', kind: 'other', name: { en: 'Hidden date', th: 'วันที่ซ่อน' }, startsOn: '2027-02-01', endsOn: '2027-02-02', unitId: ctx.bus });
      const cases = {
        courses: {
          mine: (r) => r.code === 'LEAK101', column: 'unit_code',
          guesses: [{ name_en: 'Wrong guess' }, { credits: '2', credit_pattern: '' }, { description_en: 'x' }, { code: 'LEAK999' }, { credits: 'many' }, { name_en: '' }],
        },
        'courses of the whole university': { type: 'courses', mine: (r) => r.code === 'LEAK200', column: 'unit_code', guesses: [{ name_en: 'Wrong guess' }, { code: 'LEAK998' }] },
        curricula: {
          mine: (r) => r.code === 'LEAK-2565', column: 'unit_code',
          guesses: [{ course_code: 'ENG101' }, { course_code: 'NOPE999' }, { required: 'false' }, { category_key: 'major' }, { total_credits: '130' }, { code: 'LEAK-9999' }],
        },
        sections: {
          mine: (r) => r.course_code === 'LEAK101', column: 'unit_code',
          guesses: [{ seats: '38' }, { teacher_ids: 'teacher-002' }, { teacher_ids: 'nobody-here' }, { schedule: '5 17:00-19:00 BU-902' }, { schedule: 'soon' }, { section: '77' }, { section: '77', unit_code: '' }, { seats: '38', unit_code: '' }],
        },
        enrollments: {
          mine: (r) => r.course_code === 'LEAK101', column: 'section',
          guesses: [{ student_id: '64000001' }, { student_id: 'nobody-here' }, { student_id: 'teacher-001' }, { status: 'withdrawn' }, { section: '77' }, { term_id: '2569-9' }],
        },
        'calendar-events': {
          mine: (r) => r.unit_code === busCode && r.kind === 'other', column: 'unit_code',
          guesses: [{ id: '' }, { id: 'ev_0000000000000000' }, { id: '', starts_on: '2027-01-31' }, { ends_on: '2027-02-09' }, { id: '', name_en: 'Wrong guess' }],
        },
        'calendar dates of the whole university': { type: 'calendar-events', mine: (r) => r.unit_code === '' && r.kind === 'final', column: 'unit_code', guesses: [{ id: '' }, { id: '', starts_on: '2027-03-07' }] },
      };
      const send = (as, type, keys, rows) => call(as, 'POST', `/api/imports/${type}/preview`, undefined, { file: Buffer.from(toCsv(keys, rows.map((r) => keys.map((k) => r[k])))), name: 'c.csv' });
      const leaks = [];
      for (const [title, { type = title, mine, column, guesses }] of Object.entries(cases)) {
        const [head, ...lines] = parseCsv((await get('manager', `/api/imports/${type}/export?format=csv`)).data.toString('utf8')).rows.map((r) => r.cells);
        const real = lines.map((cells) => Object.fromEntries(head.map((k, i) => [k, cells[i]]))).find(mine);
        assert.ok(real, `${title}: the record is there`);
        const control = await send('manager', type, head, [real]);
        assert.deepEqual([control.data.unchanged, control.data.invalid], [1, 0], `${title}: the first row is the real one`);
        const rows = [real, ...guesses.map((g) => ({ ...real, ...g }))];
        for (const keys of [head, head.filter((k) => k !== 'name_th')]) {
          const r = await send('eng', type, keys, rows);
          assert.equal(r.status, 200, `${title}: ${JSON.stringify(r.data)}`);
          const answers = rows.map((_, i) => r.data.errors.filter((e) => e.line === i + 2).map((e) => `${e.column}:${e.code}`).join() || r.data.sample[i].status);
          if (answers.some((a) => a !== `${column}:out_of_scope`)) {
            leaks.push(`${title}${keys === head ? '' : ' without name_th'}: ${answers.join(' ')}`);
            continue;
          }
          assert.deepEqual([r.data.unchanged, r.data.ready, r.data.invalid, r.data.valid, r.data.token], [0, 0, rows.length, 0, null], title);
          assert.deepEqual(r.data.sample, rows.map((row, i) => ({ line: i + 2, cells: Object.fromEntries(head.map((k) => [k, keys.includes(k) ? row[k] : ''])), status: 'error' })), `${title}: only what was sent comes back`);
          assert.ok(!('warnings' in r.data) && !('changes' in r.data && r.data.changes.length), title);
        }
      }
      assert.deepEqual(leaks, [], leaks.join('\n'));
    });

    await check('academics (server): what a person may export comes back unchanged for one faculty, for a faculty they only see, and with a teacher whose account is off', async () => {
      const gone = await person('gone', 'ac-gone', { role: 'teacher' });
      const own = await post('eng', '/api/academics/sections', { termId: '2569-2', courseCode: 'ENG101', section: '88', teachers: ['ac-gone'], seats: 5 });
      assert.equal(own.status, 200, JSON.stringify(own.data));
      assert.equal((await post('eng', '/api/academics/events', { termId: '2569-2', kind: 'other', name: { en: 'Own date' }, startsOn: '2027-01-20', endsOn: '2027-01-21', unitId: ctx.eng })).status, 200);
      assert.equal((await post('admin', `/api/admin/users/${gone.id}`, { active: false, password: ADMIN_PW })).status, 200);
      await person('both', 'ac-both', { roles: [{ roleId: 'check_academics', scopeUnitId: ctx.eng }, { roleId: 'check_academic_view', scopeUnitId: ctx.bus }] });
      for (const type of ['terms', 'calendar-events', 'courses', 'curricula', 'sections', 'enrollments']) {
        const total = {};
        for (const as of ['eng', 'both']) {
          const out = await get(as, `/api/imports/${type}/export?format=csv`);
          assert.equal(out.status, 200, `${as} ${type}`);
          const back = await call(as, 'POST', `/api/imports/${type}/preview`, undefined, { file: out.data, name: `${type}.csv` });
          assert.deepEqual([back.data.unchanged, back.data.invalid], [back.data.total, 0], `${as} ${type}: ${JSON.stringify(back.data.errors)}`);
          assert.ok(back.data.total > 0, `${as} ${type} has rows`);
          total[as] = back.data.total;
        }
        if (type !== 'terms') assert.ok(total.both > total.eng, `${type}: the faculty that is only seen is in the file`);
      }
      const seen = await call('both', 'POST', '/api/imports/courses/preview', undefined, { file: Buffer.from(`code,name_en,credits,unit_code\nLEAK101,New name,3,${ctx.codes.get(ctx.bus)}\n`), name: 'c.csv' });
      assert.deepEqual(seen.data.errors, [{ line: 2, column: 'unit_code', code: 'out_of_scope' }], 'seeing is not changing');
    });

    await check('academics (server): academics off → its routes and page are 404, the timetable goes off with it, the menu loses it; on again → all back', async () => {
      const switchTo = async (changes) => {
        const r = await post('admin', '/api/admin/features', { changes, password: ADMIN_PW });
        assert.equal(r.status, 200, JSON.stringify(r.data));
        return r.data.features;
      };
      const before = (await get('manager', '/api/academics/courses?limit=200')).data.courses.length;
      const list = await switchTo({ academics: false });
      assert.equal(list.find((f) => f.key === 'timetable').on, false, 'the timetable needs academic records');
      for (const [as, url] of [['manager', '/api/academics/overview'], ['student', '/api/academics/mine'], ['student', '/api/me/class-timetable'], ['manager', '/api/imports/courses/template'], ['admin', '/api/admin/timetable']]) {
        const r = await get(as, url);
        assert.equal(r.status, 404, `${as} ${url}`);
      }
      assert.equal((await get('student', '/academics')).status, 404);
      assert.equal((await get('student', '/api/teachers/search?q=%E0%B8%9B%E0%B8%A3%E0%B8%B0')).status, 404);
      assert.equal((await get('student', '/api/teachers/u-demo-teacher-eng/timetable')).status, 404);
      assert.equal((await get('student', '/teaching-timetables')).status, 404);
      assert.equal((await get('student', '/class-timetable')).status, 404);
      assert.equal((await get('student', '/api/me')).data.academics, undefined);
      assert.ok(!(await get('manager', '/api/me')).data.permissions.some((p) => p.startsWith('academics.')));
      assert.ok(!(await get('manager', '/api/imports/types')).data.types.some((t) => t.key === 'courses'));
      await switchTo({ academics: true });
      assert.equal((await get('student', '/api/academics/mine')).status, 200);
      assert.equal((await get('student', '/api/teachers/u-demo-teacher-eng/timetable')).status, 200);
      assert.equal((await get('student', '/teaching-timetables')).status, 200);
      assert.equal((await get('admin', '/api/admin/timetable')).status, 200, 'the timetable is back');
      assert.equal((await get('manager', '/api/academics/courses?limit=200')).data.courses.length, before, 'nothing was lost');
    });
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function academicsChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { academicsChecks };
