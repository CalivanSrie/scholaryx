// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const ADMIN_PW = 'scholaryx-admin';
const pw = (id) => `Calm-${Buffer.from(id).toString('hex').slice(-12)}-harbour-2569`;
const detail = (r) => JSON.parse((r.data && r.data.detail) || 'null');
const fields = (r) => (r.data && r.data.fields) || {};
const conflict = (field) => (e) => e.code === 'SCX_CONFLICT' && (!field || e.field === field);

const TERM = '2598-1';
const LEGACY = '2598/1';
const idOf = (no) => `${TERM}|USE901|${no}`;
const HOUR = 3600 * 1000;
const at = (hours) => new Date(Date.now() + hours * HOUR).toISOString();

async function openAdapters(root) {
  const { createDb } = require(path.join(root, 'server', 'db'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-l-db-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root }), clean: async () => {} }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const config = { ...require(path.join(root, 'server', 'lib', 'config.js')).loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    list.push({
      name: 'postgres',
      db: await createDb(config, { root }),
      clean: async () => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        for (const table of ['scx_exam_slots', 'scx_attendance_sessions', 'scx_assignments', 'scx_submissions', 'scx_grade_sheets', 'scx_grade_entries', 'scx_absence_requests', 'scx_registration_requests', 'scx_evaluation_rounds', 'scx_sections']) {
          await client.query(`DELETE FROM ${table} WHERE ${table === 'scx_submissions' || table === 'scx_grade_entries' ? 'section_id LIKE $1' : 'term_id = $1'}`, [table === 'scx_submissions' || table === 'scx_grade_entries' ? `${TERM}|%` : TERM]);
        }
        await client.query("DELETE FROM scx_integrity_cases WHERE id = 'ic_uiux1_l'");
        await client.query("DELETE FROM scx_cases WHERE id = 'case_uiux1_l'");
        await client.query('DELETE FROM scx_terms WHERE id = $1', [TERM]);
        await client.query("DELETE FROM scx_courses WHERE code = 'USE901'");
        await client.end();
      },
    });
  }
  return list;
}

const section = (no, more = {}) => ({ id: idOf(no), termId: TERM, courseCode: 'USE901', section: no, teacherIds: [], seats: null, schedule: [], unitId: null, ...more });

const TIES = {
  students: (db, id, userId) => db.setEnrollment({ sectionId: id, userId, status: 'withdrawn', source: 'staff', by: '' }),
  waitlist: (db, id, userId) => db.setEnrollment({ sectionId: id, userId, status: 'waitlisted', source: 'staff', by: '' }),
  registrations: (db, id, userId) => db.saveRegRequest({ id: 'rr_uiux1_l', userId, termId: TERM, items: [{ itemId: 'i1', action: 'add', sectionId: id }], status: 'rejected', source: 'student', createdBy: userId }),
  exams: (db, id) => db.saveExamSlot({ termId: TERM, sectionId: id, kind: 'final', date: '2055-03-01', start: '09:00', end: '12:00', rooms: [], status: 'draft' }),
  attendance: (db, id, userId) => db.saveAttendanceSession({ sectionId: id, termId: TERM, date: '2055-01-10', mode: 'manual', startsAt: at(-3), lateAfter: at(-2.5), endsAt: at(-1), status: 'closed', secret: 'x', openedBy: userId }),
  assignments: (db, id, userId) => db.saveAssignment({ sectionId: id, termId: TERM, title: 'งาน', dueAt: at(48), status: 'published', createdBy: userId }),
  gradeSheets: (db, id) => db.saveGradeSheet({ sectionId: id, termId: TERM, courseCode: 'USE901', status: 'open', components: [], editors: [] }),
  integrity: (db, id, userId) => db.saveIntegrityCase({ id: 'ic_uiux1_l', studentId: userId, reportedBy: 'u-demo-teacher-eng', status: 'reported', sectionId: id, termId: TERM, kind: 'copying' }),
  evaluations: (db, id, userId) => db.saveEvaluationRound({ termId: TERM, unitId: 'ou_root', unitIds: [], form: { questions: [] }, opensOn: '2055-03-01', closesOn: '2055-03-09', opensAt: at(1), closesAt: at(99), minResponses: 5, sectionIds: [id], status: 'draft', createdBy: userId }),
  absences: (db, id, userId) => db.saveAbsenceRequest({ userId, kind: 'class', termId: TERM, from: '2055-01-10', to: '2055-01-10', sectionIds: [id], status: 'rejected', reasonCode: 'ill' }),
  approvals: (db, id, userId) => db.createCase({ id: 'case_uiux1_l', reference: 'UIUX1-L-1', type: 'enrolment', subjectUserId: userId, createdBy: userId, unitId: null, title: { en: 'x', th: 'x' }, payload: { sectionId: id }, context: {}, version: 'v', status: 'rejected', round: 1, steps: [], history: [], participants: [] }),
};

async function databaseChecks({ check, root }) {
  for (const { name, db, clean } of await openAdapters(root)) {
    try {
      const student = await db.findUserByLogin('64000001');
      const other = await db.findUserByLogin('staff-001');
      await db.saveTerm({ id: TERM, year: 2598, code: '1', name: { en: 'Far term', th: 'ภาคไกล' }, kind: 'regular', startsOn: '2055-01-01', endsOn: '2055-05-01', status: 'planning' });
      await db.saveCourse({ code: 'USE901', name: { en: 'Used', th: 'ใช้' }, credits: 3, creditPattern: '', unitId: null, prerequisites: [], description: { en: '', th: '' }, active: true });

      let no = 10;
      for (const [kind, tie] of Object.entries(TIES)) {
        no += 1;
        const id = idOf(String(no));
        await check(`uiux1 office-29 (${name}): a section that ${kind} belongs to is not deleted, and the refusal says how many`, async () => {
          await db.saveSection(section(String(no)));
          await tie(db, id, student.id);
          await assert.rejects(db.deleteSection(id, { unused: true }), (e) => conflict('in_use')(e) && e.uses[kind] === 1);
          assert.ok(await db.getSection(id), 'the section is still there');
        });
      }

      await check(`uiux1 office-29 (${name}): a section nothing belongs to is deleted, with its own class code and planned meetings`, async () => {
        const id = idOf('50');
        await db.saveSection(section('50'));
        await db.saveSectionLink({ sectionId: id, classCode: 'abcd123', updatedBy: 'x' });
        await db.saveAttendancePlan({ sectionId: id, plannedSessions: 15, updatedBy: 'x' });
        assert.equal(await db.deleteSection(id, { unused: true }), true);
        assert.equal(await db.getSection(id), null);
        assert.deepEqual([await db.getSectionLink(id), await db.getAttendancePlan(id)], [null, null], 'a new section with the same number starts clean');
        assert.equal(await db.deleteSection(id, { unused: true }), false);
      });

      await check(`uiux1 office-39 (${name}): a term is replaced only while exactly what was confirmed goes away; otherwise nothing is saved`, async () => {
        for (const s of await db.listSections({ termId: TERM, limit: 100 })) for (const e of await db.listSectionEnrollments({ sectionId: s.id })) await db.removeEnrollment(s.id, e.userId);
        const id = idOf('60');
        await db.saveSection(section('60'));
        for (const u of [student, other]) await db.setEnrollment({ sectionId: id, userId: u.id, status: 'enrolled', source: 'staff', by: '' });
        const key = (u) => `${u.id}\n${id}`;
        const people = async () => (await db.listSectionEnrollments({ sectionId: id })).map((e) => `${e.userId} ${e.status}`).sort();
        const both = [`${student.id} enrolled`, `${other.id} enrolled`].sort();
        await assert.rejects(db.replaceEnrollments(LEGACY, [], { confirmed: [key(student)] }), conflict('changed'));
        assert.deepEqual(await people(), both, 'nothing was removed');
        await db.replaceEnrollments(LEGACY, [{ userId: student.id, sectionId: id }], { confirmed: [key(other)] });
        assert.deepEqual(await people(), [`${student.id} enrolled`]);
        await db.setEnrollment({ sectionId: id, userId: other.id, status: 'withdrawn', source: 'staff', by: '' });
        const list = [student, other].map((u) => ({ userId: u.id, sectionId: id }));
        await assert.rejects(db.replaceEnrollments(LEGACY, list, { confirmed: [] }), conflict('changed'), 'a withdrawal is not undone unseen');
        assert.deepEqual(await people(), [`${student.id} enrolled`, `${other.id} withdrawn`].sort());
        await db.replaceEnrollments(LEGACY, list, { confirmed: [key(other)] });
        assert.deepEqual(await people(), both);
      });

      await check(`uiux1 office-29 (${name}): a file of sections cannot drop a section with an exam, nor one that was not confirmed`, async () => {
        const all = await db.listSections({ termId: TERM, limit: 100 });
        const keep = (dropped) => ({ courses: [{ code: 'USE901', name: 'Used' }], sections: all.filter((s) => s.id !== dropped).map((s) => ({ courseCode: s.courseCode, section: s.section, teacherIds: [], schedule: [] })) });
        const exam = idOf(String(11 + Object.keys(TIES).indexOf('exams')));
        await assert.rejects(db.replaceTimetableTerm(LEGACY, keep(exam), { confirmed: { sections: [exam], enrollments: [] } }), conflict('in_use'));
        await assert.rejects(db.replaceTimetableTerm(LEGACY, keep(idOf('60')), { confirmed: { sections: [idOf('60')], enrollments: [] } }), conflict('changed'), 'its students were not confirmed');
        assert.equal((await db.listSections({ termId: TERM, limit: 100 })).length, all.length);
      });

      await check(`uiux1 office-29 (${name}): what a term still holds is counted, also when it has no section`, async () => {
        const uses = await db.termUse(TERM);
        for (const kind of ['sections', 'registrations', 'exams', 'attendance', 'assignments', 'grades', 'evaluations', 'absences']) assert.ok(uses[kind] >= 1, `${kind}: ${JSON.stringify(uses)}`);
        assert.deepEqual(await db.termUse('2597-1'), {});
      });
    } finally {
      await clean();
      if (typeof db.close === 'function') await db.close();
    }
  }
}

async function everyPlaceCheck({ check, root }) {
  await check('uiux1 office-29 (json): every place that keeps a section id counts, whatever put the record there', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-l-raw-')), 'db.json');
    const { createDb } = require(path.join(root, 'server', 'db'));
    const options = { adapter: 'json', json: { file, seed: SAMPLE_SEED } };
    const first = await createDb(options, { root });
    await first.saveTerm({ id: TERM, year: 2598, code: '1', name: { en: 'x', th: 'x' }, kind: 'regular', startsOn: '', endsOn: '', status: 'planning' });
    await first.saveCourse({ code: 'USE901', name: { en: 'x', th: 'x' }, credits: 3, active: true });
    await first.close();
    const rows = {
      attendanceMarks: (id) => ({ sessionId: 's', sectionId: id, userId: 'u' }),
      submissions: (id) => ({ assignmentId: 'a', userId: 'u', sectionId: id, status: 'submitted' }),
      gradeEntries: (id) => ({ sectionId: id, userId: 'u', version: 1 }),
      grades: (id) => ({ id: 'g', userId: 'u', termId: TERM, sectionId: id, courseCode: 'USE901', letter: 'A', status: 'current', version: 1 }),
      gradeChanges: (id) => ({ id: 'gc', kind: 'change', sectionId: id, status: 'pending', items: [], userIds: [] }),
      evaluationTallies: (id) => ({ roundId: 'r', sectionId: id, termId: TERM, n: 0 }),
      evaluationDone: (id) => ({ roundId: 'r', sectionId: id, userId: 'u', counted: true }),
      evaluationRounds: (id) => ({ id: 'r2', termId: TERM, unitIds: [], exemptSectionIds: [id], sectionIds: [], status: 'draft', version: 1 }),
      announcements: (id) => ({ id: 'n', title: { th: 'x' }, body: { th: 'x' }, publishedAt: at(-1), audience: { kind: 'custom', roles: [], unitIds: [], admitYears: [], sectionIds: [id], curriculumIds: [] } }),
      requests: (id) => ({ id: 'q', userId: 'u-demo-student', itemId: 'i', status: 'approved', updatedAt: at(-1), signers: [{ userId: 't', relation: 'course', course: { sectionId: id } }] }),
    };
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    Object.keys(rows).forEach((name, i) => {
      const id = idOf(String(70 + i));
      data.academics.sections.push(section(String(70 + i)));
      (data[name] = data[name] || []).push(rows[name](id));
    });
    data.academics.sections.push(section('90'));
    (data.regRequests = data.regRequests || []).push({ id: 'd', userId: 'u', termId: TERM, status: 'draft', items: [{ action: 'add', sectionId: idOf('90') }], version: 1 });
    fs.writeFileSync(file, JSON.stringify(data));
    const db = await createDb(options, { root });
    const deleted = [];
    for (let i = 0; i < Object.keys(rows).length; i += 1) if (await db.deleteSection(idOf(String(70 + i)), { unused: true }).catch(() => false)) deleted.push(Object.keys(rows)[i]);
    assert.deepEqual(deleted, []);
    assert.equal(await db.deleteSection(idOf('90'), { unused: true }), true, 'a cart nobody has sent does not hold a section');
    await db.close();
  });

  await check('uiux1 office-29: every PostgreSQL table with a section id or a term is counted, or listed as a history, a setting or a by-product that need not be', () => {
    const read = (...parts) => fs.readFileSync(path.join(root, 'server', 'db', ...parts), 'utf8');
    const schema = read('schema.postgres.sql');
    const at3 = path.join(root, 'server', 'db', 'adapters', 'section-use-postgres.js');
    const counted = fs.existsSync(at3) ? read('adapters', 'section-use-postgres.js') : '';
    const NOT_COUNTED = {
      section: ['scx_seat_holds', 'scx_enrollment_history', 'scx_section_links', 'scx_grade_audit', 'scx_attendance_changes', 'scx_attendance_plans', 'scx_attendance_warnings'],
      term: ['scx_calendar_events', 'scx_enrollments', 'scx_enrollment_history', 'scx_attendance_warnings', 'scx_evaluation_tallies', 'scx_advisor_flags', 'scx_metric_snapshots'],
    };
    const tables = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS (scx_\w+) \(([^]*?)\n\);/g)];
    assert.ok(tables.length > 80, `tables read: ${tables.length}`);
    const missing = (part, column) => tables.filter(([, name, body]) => column.test(body) && !NOT_COUNTED[part].includes(name) && !new RegExp(`['\\s]${name}\\b`).test(counted)).map(([, name]) => name);
    const [bySection, byTerm] = [missing('section', /\n\s+(?:exempt_)?section_ids?\s/), missing('term', /\n\s+term_id\s/)];
    assert.deepEqual({ bySection, byTerm }, { bySection: [], byTerm: [] });
    const known = new Set(tables.map(([, name]) => name));
    for (const [name] of counted.matchAll(/scx_\w+/g)) assert.ok(known.has(name), `${name} is in the schema`);
  });
}

async function seededFile(root, tmp) {
  const { createDb } = require(path.join(root, 'server', 'db'));
  const { createAccess } = require(path.join(root, 'server', 'lib', 'access.js'));
  const { moveTimetable } = require(path.join(root, 'server', 'lib', 'academics', 'migrate.js'));
  const file = path.join(tmp, 'db.json');
  const db = await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
  const access = createAccess({});
  await access.reload(db);
  const say = console.log;
  console.log = () => {};
  try {
    await moveTimetable({ db, access, settings: { audit() {} }, backup: false });
  } finally {
    console.log = say;
  }
  await db.saveExamSlot({ termId: '2569-2', sectionId: '2569-2|EE201|001', kind: 'final', date: '2027-03-10', start: '09:00', end: '12:00', rooms: [], status: 'draft' });
  const term = (id, status) => ({ id, year: 2568, code: id.slice(5), name: { en: id, th: id }, kind: 'regular', startsOn: '2025-06-01', endsOn: '2025-10-01', status });
  await db.saveTerm(term('2568-1', 'closed'));
  await db.saveTerm(term('2568-2', 'grading'));
  await db.saveSection({ id: '2568-1|CPE101|001', termId: '2568-1', courseCode: 'CPE101', section: '001', teacherIds: [], seats: null, schedule: [], unitId: null });
  await db.saveRegRequest({ userId: 'u-demo-student', termId: '2568-2', items: [], status: 'applied', source: 'student', createdBy: 'u-demo-student' });
  await db.close();
  return file;
}

async function serverChecks({ check, root }) {
  const port = await testPort(process.env.SCX_UIUX1_L_PORT, 'SCX_UIUX1_L_PORT');
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-l-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const file = await seededFile(root, tmp);
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: file, SCX_SEED_FILE: SAMPLE_SEED,
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'), SCX_SITE_DIR: path.join(tmp, 'site'),
      SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base, SCX_SMTP_URL: '', SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_JOBS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const jars = {};
  async function call(as, method, url, body, { csv = null, headers = {} } = {}) {
    const res = await fetch(base + url, {
      method, redirect: 'manual',
      headers: {
        Origin: base, ...(csv === null ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'list.csv' }),
        ...(jars[as] ? { Cookie: jars[as] } : {}), ...headers,
      },
      body: csv === null ? (body === undefined ? undefined : JSON.stringify(body)) : Buffer.from(csv, 'utf8'),
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars[as] = line.split(';')[0];
    const text = await res.text();
    try {
      return { status: res.status, data: JSON.parse(text) };
    } catch {
      return { status: res.status, data: text };
    }
  }
  const get = (as, url) => call(as, 'GET', url);
  const post = (as, url, body = {}) => call(as, 'POST', url, body);
  const signIn = async (as, identifier, password) => assert.equal((await post(as, '/api/auth/login', { identifier, password })).status, 200, identifier);
  const at2 = (id) => `/api/academics/sections/${encodeURIComponent(id)}`;
  const PROOF = { password: pw('ul-manager') };

  try {
    await waitForServer(server, port, () => log);
    await signIn('admin', 'admin', ADMIN_PW);
    const org = (await get('admin', '/api/admin/org-units')).data;
    assert.equal((await post('admin', '/api/admin/roles', { id: 'check_academics', name: { en: 'check' }, permissions: ['requests.own', 'academics.manage'], password: ADMIN_PW })).status, 201);
    const person = async (id, role, faculty = '') => {
      const made = await post('admin', '/api/admin/users', { studentId: id, email: `${id}@example.org`, name: `Person ${id}`, faculty, role, password: ADMIN_PW });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      return made.data;
    };
    const manager = await person('ul-manager', 'student');
    assert.equal((await post('admin', `/api/admin/users/${manager.user.id}/roles`, { orgUnitId: org.rootId, roles: [{ roleId: 'check_academics', scopeUnitId: org.rootId }], password: ADMIN_PW })).status, 200);
    await signIn('manager', 'ul-manager', manager.temporaryPassword);
    assert.equal((await post('manager', '/api/me/password', { current: manager.temporaryPassword, next: PROOF.password })).status, 200);
    for (const id of ['71000001', '71000002', '71000003']) await person(id, 'student', 'คณะวิศวกรรมศาสตร์');

    await check('uiux1 office-29: deleting a section with an exam or students is refused with what belongs to it, before any password; an empty one is deleted', async () => {
      const exam = await post('manager', `${at2('2569-2|EE201|001')}/delete`, PROOF);
      assert.equal(exam.status, 409, JSON.stringify(exam.data));
      assert.deepEqual([exam.data.error, detail(exam)], ['section_in_use', { uses: { exams: 1 } }]);
      const taught = await post('manager', `${at2('2569-2|CPE101|001')}/delete`);
      assert.deepEqual([taught.data.error, detail(taught)], ['section_in_use', { uses: { students: 1 } }]);
      assert.equal((await get('manager', at2('2569-2|EE201|001'))).status, 200);
      assert.equal((await post('manager', '/api/academics/sections', { termId: '2569-2', courseCode: 'EE201', section: '090', schedule: [] })).status, 200);
      assert.equal((await post('manager', `${at2('2569-2|EE201|090')}/delete`)).data.error, 'proof_needed');
      assert.equal((await post('manager', `${at2('2569-2|EE201|090')}/delete`, PROOF)).status, 200);
      assert.equal((await get('manager', at2('2569-2|EE201|090'))).status, 404);
    });

    await check('uiux1 office-29: a term without sections that registration requests belong to is not deleted', async () => {
      const r = await post('manager', '/api/academics/terms/2568-2/delete', PROOF);
      assert.deepEqual([r.status, r.data.error, detail(r)], [409, 'term_in_use', { uses: { registrations: 1 } }]);
      assert.ok((await get('manager', '/api/academics/terms')).data.terms.some((x) => x.id === '2568-2'));
    });

    const ACC = { termId: '2569-2', courseCode: 'ACC101', section: '003', teachers: ['teacher-002'], schedule: [{ day: 1, start: '13:00', end: '16:00', room: 'BA-101' }] };
    await check('uiux1 office-30: a new section in the same room or with the same teacher at the same time is not saved until exactly those sections are confirmed', async () => {
      const r = await post('manager', '/api/academics/sections', ACC);
      assert.deepEqual([r.status, r.data.error], [409, 'section_clash']);
      const [clash, ...more] = detail(r);
      assert.equal(more.length, 0);
      assert.deepEqual([clash.sectionId, clash.courseCode, clash.section, clash.rooms, clash.teachers.length, clash.times], ['2569-2|ACC101|001', 'ACC101', '001', ['BA-101'], 1, [{ day: 1, start: '13:00', end: '16:00' }]]);
      for (const confirmClash of [true, [], ['2569-2|CPE101|001'], '2569-2|ACC101|001']) assert.equal((await post('manager', '/api/academics/sections', { ...ACC, confirmClash })).data.error, 'section_clash', JSON.stringify(confirmClash));
      assert.equal((await get('manager', at2('2569-2|ACC101|003'))).status, 404, 'nothing saved');
      assert.equal((await post('manager', '/api/academics/sections', { ...ACC, confirmClash: [clash.sectionId] })).status, 200);
      const log2 = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(log2.some((e) => e.action === 'section_created' && e.name.includes('2569-2|ACC101|001')), 'the history names what was confirmed');
    });

    await check('uiux1 office-30: a change that brings a new clash asks too; other changes to a shared class do not ask again; no room and online rooms are never taken', async () => {
      const id = at2('2569-2|ACC101|003');
      const same = { teachers: ACC.teachers, schedule: ACC.schedule };
      assert.equal((await post('manager', id, { ...same, seats: 40 })).status, 200, 'seats only');
      const moved = await post('manager', id, { ...same, schedule: [{ day: 1, start: '10:00', end: '11:00', room: 'en-301' }] });
      assert.equal(moved.data.error, 'section_clash');
      assert.deepEqual(detail(moved).map((c) => [c.sectionId, c.rooms, c.teachers]), [['2569-2|CPE101|001', ['EN-301'], []]]);
      assert.equal((await post('manager', id, { ...same, schedule: [{ day: 1, start: '12:00', end: '13:00', room: 'EN-301' }] })).status, 200, 'back to back is not a clash');
      for (const room of ['', 'Online', 'ออนไลน์']) {
        const day = [{ day: 6, start: '09:00', end: '12:00', room }];
        assert.equal((await post('manager', id, { teachers: [], schedule: day })).status, 200);
        const made = await post('manager', '/api/academics/sections', { termId: '2569-2', courseCode: 'ACC101', section: '004', teachers: [], schedule: day });
        assert.equal(made.status, 200, `${room}: ${JSON.stringify(made.data)}`);
        assert.equal((await post('manager', `${at2('2569-2|ACC101|004')}/delete`, PROOF)).status, 200);
      }
    });

    await check('uiux1 office-31: seats cannot be set below the number already enrolled, and the refusal says the number', async () => {
      const id = at2('2569-2|CPE101|002');
      const body = { teachers: ['teacher-003'], schedule: [{ day: 3, start: '13:00', end: '16:00', room: 'EN-302' }] };
      for (const studentId of ['71000001', '71000002', '71000003']) assert.equal((await post('manager', `${id}/enrollments`, { studentId, status: 'enrolled' })).status, 200);
      const r = await post('manager', id, { ...body, seats: 2 });
      assert.deepEqual([r.status, r.data.error, fields(r)], [400, 'invalid_fields', { seats: 'below_enrolled:3' }]);
      assert.equal((await get('manager', id)).data.section.seats, null);
      for (const seats of [3, null]) assert.equal((await post('manager', id, { ...body, seats })).status, 200);
    });

    await check('uiux1 office-34: a course with open sections stops being used only when that number is confirmed; then no new section opens, and its old ones can still be changed', async () => {
      const course = (await get('manager', '/api/academics/courses/CPE231')).data.course;
      const off = { name: { ...course.name, en: 'Data Structures' }, credits: 3, creditPattern: '', unitId: course.unitId, prerequisites: [], description: course.description, active: false };
      const asked = await post('manager', '/api/academics/courses/CPE231', off);
      assert.deepEqual([asked.status, asked.data.error, detail(asked)], [409, 'course_has_sections', { sections: 1, terms: ['2569-2'] }]);
      assert.equal((await post('manager', '/api/academics/courses/CPE231', { ...off, confirmSections: 2 })).data.error, 'course_has_sections');
      assert.equal((await post('manager', '/api/academics/courses/CPE231', { ...off, confirmSections: 1 })).status, 200);
      const opened = await post('manager', '/api/academics/sections', { termId: '2569-2', courseCode: 'CPE231', section: '077' });
      assert.deepEqual([opened.status, fields(opened)], [400, { courseCode: 'course_inactive' }]);
      const kept = (await get('manager', at2('2569-2|CPE231|001'))).data.section;
      assert.equal((await post('manager', at2('2569-2|CPE231|001'), { seats: 55, schedule: kept.schedule })).status, 200);
    });

    await check('uiux1 office-37: the list of a section in a closed term says the term is closed, and the server still refuses changes', async () => {
      assert.equal((await get('manager', at2('2568-1|CPE101|001'))).data.termClosed, true);
      assert.equal((await get('manager', at2('2569-2|CPE101|001'))).data.termClosed, false);
      assert.equal((await post('manager', `${at2('2568-1|CPE101|001')}/enrollments`, { studentId: '71000001' })).data.error, 'term_closed');
    });

    const importUrl = (kind, extra = '') => `/api/admin/timetable/import/${kind}?term=${encodeURIComponent('2569/2')}${extra}`;
    const send = async (kind, csv, extra = '') => {
      const { token } = (await post('admin', '/api/proof/token', { purpose: 'timetable_import', password: ADMIN_PW })).data;
      return call('admin', 'POST', importUrl(kind, extra), undefined, { csv, headers: { 'X-Scholaryx-Proof-Token': token } });
    };
    const ONE = 'student_id,course_code,section\n71000001,CPE101,002\n';
    const enrolled = async () => (await get('admin', '/api/admin/timetable')).data.terms.find((x) => x.term === '2569/2').enrollments;

    await check('uiux1 office-39: an enrolment file shows what it adds, removes and keeps without saving; removing needs that preview confirmed', async () => {
      const before = await enrolled();
      assert.equal(before, 5);
      const blind = await send('enrollments', ONE);
      assert.deepEqual([blind.status, blind.data.error, await enrolled()], [409, 'import_confirm_needed', before], 'a file sent without a look removes nobody');
      assert.equal(detail(blind).removed, 4);
      const seen = await call('admin', 'POST', importUrl('enrollments', '&preview=1'), undefined, { csv: ONE });
      assert.equal(seen.status, 200, JSON.stringify(seen.data));
      const { stamp, names, ...numbers } = seen.data.plan;
      assert.deepEqual(numbers, { added: 0, removed: 4, changed: 0, kept: 1 });
      assert.equal(names.length, 4);
      assert.ok(names.some((x) => x.studentId === '64000001' && x.courseCode === 'CPE231' && x.section === '001'), JSON.stringify(names));
      assert.equal(await enrolled(), before, 'a preview saves nothing');

      assert.equal((await post('manager', `${at2('2569-2|CPE101|002')}/enrollments`, { studentId: '64000001', status: 'audit' })).status, 200);
      const stale = await send('enrollments', ONE, `&confirm=${stamp}`);
      assert.deepEqual([stale.status, stale.data.error, detail(stale).removed], [409, 'import_confirm_needed', 5], 'someone was added after the preview');
      assert.equal(await enrolled(), before + 1);

      const done = await send('enrollments', ONE, `&confirm=${detail(stale).stamp}`);
      assert.equal(done.status, 200, JSON.stringify(done.data));
      assert.deepEqual(done.data.changes, { added: 0, removed: 5, changed: 0, kept: 1 });
      assert.equal(await enrolled(), 1);
      assert.equal((await send('enrollments', `${ONE}71000002,CPE101,002\n`)).status, 200, 'a file that only adds needs no confirmation');
    });

    await check('uiux1 office-39: a file of sections shows the sections and enrolments that go; sections with an exam stay', async () => {
      const head = 'course_code,course_name,faculty,section,teacher_ids,day,start,end,room\n';
      const line = (code, no, room) => `${code},Name ${code},คณะวิศวกรรมศาสตร์,${no},teacher-001,7,09:00,10:00,${room}\n`;
      const none = await send('sections', head + line('CPE101', '001', 'R1'));
      assert.deepEqual([none.status, none.data.error], [409, 'sections_have_records']);
      assert.equal((await call('admin', 'POST', importUrl('sections', '&preview=1'), undefined, { csv: head + line('CPE101', '001', 'R1') })).data.error, 'sections_have_records', 'the preview says so too');
      assert.deepEqual(detail(none).sections, [{ sectionId: '2569-2|EE201|001', uses: { exams: 1 } }]);
      const csv = head + line('CPE101', '001', 'R1') + line('EE201', '001', 'R2');
      const seen = await call('admin', 'POST', importUrl('sections', '&preview=1'), undefined, { csv });
      const { stamp, names, ...numbers } = seen.data.plan;
      assert.deepEqual(numbers, { added: 0, removed: 4, kept: 2, students: 2 });
      assert.equal(names.length, 4);
      assert.equal((await send('sections', csv)).data.error, 'import_confirm_needed');
      const list = async () => (await get('manager', '/api/academics/sections?termId=2569-2&limit=100')).data.sections.length;
      assert.equal(await list(), 6);
      assert.equal((await send('sections', csv, `&confirm=${stamp}`)).status, 200);
      assert.equal(await list(), 2);
    });

    const preview = (type, csv) => call('manager', 'POST', `/api/imports/${type}/preview`, undefined, { csv });
    await check('uiux1 office-40: the preview of an enrolment file counts new and changed rows apart and shows each change from what to what', async () => {
      const url = `${at2('2569-2|CPE101|001')}/enrollments`;
      for (const studentId of ['71000001', '71000002']) assert.equal((await post('manager', url, { studentId })).status, 200);
      const r = await preview('enrollments', 'term_id,course_code,section,student_id,status\n2569-2,CPE101,001,71000001,withdrawn\n2569-2,CPE101,001,71000002,enrolled\n2569-2,CPE101,001,71000003,\n');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual([r.data.create, r.data.update, r.data.unchanged, r.data.ready], [1, 1, 1, 2]);
      assert.deepEqual(r.data.changes, [{ line: 2, label: '71000001 · CPE101 001', items: [{ column: 'status', from: 'enrolled', to: 'withdrawn' }] }]);
      assert.deepEqual(r.data.sample.map((s) => [s.status, s.mode || '']), [['ok', 'update'], ['same', ''], ['ok', 'create']]);
    });

    await check('uiux1 office-30, 31, 34: a file of sections warns of clashes and refuses too few seats and courses no longer used', async () => {
      const r = await preview('sections', 'term_id,course_code,section,teacher_ids,seats,schedule,unit_code\n2569-2,CPE101,001,teacher-001,1,7 09:00-10:00 R1,\n2569-2,CPE231,009,,,,\n2569-2,ACC101,005,,,7 09:30-10:30 R1,\n');
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data.errors, [{ line: 2, column: 'seats', code: 'below_enrolled' }, { line: 3, column: 'course_code', code: 'course_inactive' }]);
      assert.deepEqual(r.data.warnings, [{ line: 4, code: 'section_clash', value: 'CPE101 001' }]);
    });

    await check('uiux1 office-40: the example row of the templates uses the current term and a section that exists, so a section row left in the file changes nothing', async () => {
      const rows = async (type) => (await get('manager', `/api/imports/${type}/template?format=csv&lang=th`)).data.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
      const enrol = [...(await rows('enrollments'))[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      assert.deepEqual(enrol.slice(0, 4), ['2569-2', 'CPE101', '001', ''], 'the student stays empty, so the row alone never enrols anyone');
      const sections = await rows('sections');
      const back = await preview('sections', `${sections.join('\n')}\n`);
      assert.deepEqual([back.data.total, back.data.unchanged, back.data.invalid], [1, 1, 0], JSON.stringify(back.data));
    });
  } finally {
    server.kill();
  }
}

function stage(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-uiux1-l-page-'));
  fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(__dirname, 'uiux1-a1-dom.mjs'), path.join(dir, 'dom.mjs'));
  fs.copyFileSync(path.join(root, 'public', 'i18n', 'th.json'), path.join(dir, 'th.json'));
  return dir;
}

const PAGE = `import './dom.mjs';
import { readFileSync } from 'node:fs';
const js = (p) => import(new URL('./js/' + p, import.meta.url).href);
replies.push({ url: /^\\/i18n\\//, data: () => JSON.parse(readFileSync(new URL('./th.json', import.meta.url), 'utf8')) });
document.documentElement.dataset.langs = 'th en';
await (await js('core/i18n.js')).initI18n('th', ['th', 'en']);
const { h } = await js('core/dom.js');
const room = h('main', {});
document.body.append(room);
const sent = (url) => calls.filter((c) => c.method === 'POST' && c.url === url).map((c) => c.body);
const named = (text, where = document) => where.querySelectorAll('button').find((b) => b.textContent === text && !b.closest('[hidden]'));
El.prototype.hasChildNodes = function hasChildNodes() { return this.childNodes.length > 0; };
const asked = () => document.querySelector('.sheet--confirm');
const answer = (text) => {
  const box = asked();
  if (!box) return;
  press(named(text, box));
  box.close();
};
const TERMS = [{ id: '2569-1', name: { th: 'ภาค 1' }, status: 'closed' }, { id: '2569-2', name: { th: 'ภาค 2' }, status: 'teaching' }];
const { setOverview } = await js('pages/academics-ui.js');
setOverview({ terms: TERMS, currentTermId: '2569-2', settings: {}, can: { manage: true, manageAll: true }, manageable: null, units: [], rootId: 'r' });
const SECTION = (termId = '2569-2') => ({ id: termId + '|CPE101|001', termId, courseCode: 'CPE101', section: '001', course: { code: 'CPE101', name: { th: 'โปรแกรม' }, credits: 3, creditPattern: '' }, teachers: [], teacherIds: [], seats: 40, enrolled: 1, schedule: [], unitId: null });
const STUDENT = { userId: 'u1', name: 'สมชาย ใจดี', studentId: '64000001', status: 'enrolled' };
const at = (termId) => '/api/academics/sections/' + encodeURIComponent(termId + '|CPE101|001');
replies.push({ url: at('2569-2'), data: { section: SECTION(), students: [STUDENT], canManage: true, termClosed: false } });
replies.push({ url: at('2569-1'), data: { section: SECTION('2569-1'), students: [STUDENT], canManage: true, termClosed: true } });
replies.push({ url: /^\\/api\\/academics\\/sections\\?/, data: { sections: [SECTION()], more: false } });
`;

function run(dir, body) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `${PAGE}const out = await (async () => {\n${body}\n})();\nconsole.log(JSON.stringify(out));\nprocess.exit(0);\n`);
  const r = spawnSync(process.execPath, [file], { env: { ...process.env, TZ: 'Asia/Bangkok' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`page script run failed: ${r.stderr || r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

async function pageChecks({ check, root }) {
  const dir = stage(root);
  try {
    await check('uiux1 office-29: a section with data says in plain words what belongs to it, in the open list, and stays', () => {
      const out = run(dir, `const { openRoster } = await js('pages/academics-sections.js');
        replies.push({ method: 'POST', url: at('2569-2') + '/delete', status: 409, data: { error: 'section_in_use', detail: JSON.stringify({ uses: { students: 16, exams: 2, attendance: 6 } }) } });
        await openRoster('2569-2|CPE101|001');
        const roster = document.querySelector('.ac-sheet--wide');
        press(named('ลบ', roster));
        await until(asked);
        answer('ลบ');
        const said = () => roster.querySelectorAll('.form-error').filter((x) => !x.hidden && x.textContent).map((x) => x.textContent);
        await until(() => said().length || document.querySelector('.toast'));
        return { said: said(), open: roster.isConnected };`);
      assert.deepEqual(out, { said: ['ลบกลุ่มเรียนนี้ไม่ได้ เพราะมีข้อมูลผูกอยู่: นักศึกษา 16 คน · ตารางสอบ 2 รายการ · คาบเช็กชื่อ 6 คาบ'], open: true });
    });

    const SECTION_FORM = `const { setUpSections, openRoster } = await js('pages/academics-sections.js');
      const url = '/api/academics/sections';
      const clash = { sectionId: '2569-2|ACC101|001', courseCode: 'ACC101', section: '001', times: [{ day: 1, start: '13:00', end: '16:00' }], rooms: ['BA-101'], teachers: ['วิภา'] };
      replies.push({ method: 'POST', url, get status() { return calls.at(-1).body.confirmClash ? 200 : 409; }, data: (c) => (c.body.confirmClash ? { section: {} } : { error: 'section_clash', detail: JSON.stringify([clash]) }) });
      setUpSections(room);
      await until(() => named('เพิ่มกลุ่มเรียน'));
      press(named('เพิ่มกลุ่มเรียน'));
      await until(() => document.querySelector('.ac-sheet form'));
      const form = document.querySelector('.ac-sheet form');
      submit(form);
      await until(() => asked() || !form.isConnected);`;

    await check('uiux1 office-30: a clash names the other section, its time, room and teacher; only a yes sends it again with the confirmation, a no keeps the form', () => {
      const yes = run(dir, `${SECTION_FORM}
        const text = asked() ? asked().querySelector('.confirm__text').textContent : '';
        answer('ยืนยันว่าสอนรวมกัน');
        await until(() => !form.isConnected);
        return { text, sent: sent(url).map((b) => b.confirmClash || null), open: form.isConnected };`);
      assert.match(yes.text, /ACC101 กลุ่ม 001 จันทร์ 13:00–16:00 \(ห้อง BA-101 · ผู้สอน วิภา\)/);
      assert.deepEqual([yes.sent, yes.open], [[null, ['2569-2|ACC101|001']], false]);
      const no = run(dir, `${SECTION_FORM}
        answer('ยกเลิก');
        await until(() => !asked());
        await tick(30);
        return { sent: sent(url).length, open: form.isConnected };`);
      assert.deepEqual(no, { sent: 1, open: true });
    });

    await check('uiux1 office-31: choosing "withdrawn" asks first; a no puts the list back and sends nothing, a yes sends it', () => {
      const pick = (word) => run(dir, `const { openRoster } = await js('pages/academics-sections.js');
        const url = at('2569-2') + '/enrollments';
        replies.push({ method: 'POST', url, data: { enrollment: {} } });
        await openRoster('2569-2|CPE101|001');
        const list = document.querySelector('.ac-status');
        list.value = 'withdrawn';
        list.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => asked() || sent(url).length);
        const question = Boolean(asked());
        answer('${word}');
        await until(() => !asked() && ('${word}' === 'ยกเลิก' || sent(url).length));
        await tick(30);
        return { question, value: list.value, sent: sent(url).map((b) => b.status) };`);
      assert.deepEqual(pick('ยกเลิก'), { question: true, value: 'enrolled', sent: [] });
      assert.deepEqual(pick('ถอนรายวิชา'), { question: true, value: 'withdrawn', sent: ['withdrawn'] });
    });

    await check('uiux1 office-34: turning off a course with open sections asks with the number, and sends that number', () => {
      const out = run(dir, `const { setUpCourses } = await js('pages/academics-courses.js');
        const url = '/api/academics/courses/CPE231';
        replies.push({ url: /^\\/api\\/academics\\/courses\\?/, data: { courses: [{ code: 'CPE231', name: { th: 'โครงสร้างข้อมูล', en: 'Data' }, credits: 3, creditPattern: '', unitId: null, prerequisites: [], active: true }], more: false } });
        replies.push({ method: 'POST', url, get status() { return calls.at(-1).body.confirmSections ? 200 : 409; }, data: (c) => (c.body.confirmSections ? { course: {} } : { error: 'course_has_sections', detail: JSON.stringify({ sections: 2, terms: ['2569-2'] }) }) });
        setUpCourses(room);
        await until(() => named('แก้ไข'));
        press(named('แก้ไข'));
        document.getElementById('ac-course-on').checked = false;
        const form = document.querySelector('.ac-sheet form');
        submit(form);
        await until(() => asked() || !form.isConnected || form.querySelector('.form-error:not([hidden])'));
        const text = asked() ? asked().querySelector('.confirm__text').textContent : '';
        answer('เลิกใช้รายวิชา');
        await until(() => !form.isConnected || form.querySelector('.form-error:not([hidden])'));
        return { text, sent: sent(url).map((b) => b.confirmSections || null) };`);
      assert.match(out.text, /CPE231 ยังมีกลุ่มเรียนเปิดอยู่ 2 กลุ่ม \(ภาค 2569-2\)/);
      assert.deepEqual(out.sent, [null, 2]);
    });

    await check('uiux1 office-37: in a closed term the list opens without buttons to change, add or remove and says the term is closed; the open term keeps them', () => {
      const look = (termId) => run(dir, `const { openRoster } = await js('pages/academics-sections.js');
        await openRoster('${termId}|CPE101|001');
        const box = document.querySelector('.ac-roster');
        return { buttons: box.querySelectorAll('button').length, lists: box.querySelectorAll('select').length, name: box.textContent.includes('สมชาย ใจดี'), note: box.textContent.includes('ภาคเรียนนี้ปิดแล้ว') };`);
      assert.deepEqual(look('2569-1'), { buttons: 0, lists: 0, name: true, note: true });
      const open = look('2569-2');
      assert.ok(open.buttons >= 4 && open.lists >= 2 && !open.note, JSON.stringify(open));
    });

    await check('uiux1 office-37: choosing a closed term takes away "add a section" and "add a date" and says why; no new section is offered in a closed term', () => {
      const out = run(dir, `const { setUpSections } = await js('pages/academics-sections.js');
        const { setUpTerms } = await js('pages/academics-terms.js');
        replies.push({ url: /^\\/api\\/academics\\/terms\\/.*\\/events$/, data: { events: [{ id: 'e', termId: 'x', kind: 'final', name: { th: 'สอบ' }, startsOn: '2026-10-01', endsOn: '2026-10-02', unitId: null }] } });
        const a = h('div', {});
        const b = h('div', {});
        room.append(a, b);
        setUpSections(a);
        setUpTerms(b, { onTerms() {} });
        await tick(40);
        const events = () => b.querySelectorAll('.ac-list')[1];
        const look = () => ({ section: Boolean(named('เพิ่มกลุ่มเรียน', a)), date: Boolean(named('เพิ่มวัน', b)), change: events().querySelectorAll('button').length, notes: room.querySelectorAll('[role="note"]').filter((x) => !x.hidden).length });
        const open = look();
        press(named('เพิ่มกลุ่มเรียน', a));
        const offered = document.getElementById('ac-sf-term').options.map((o) => o.value);
        for (const id of ['ac-sec-term', 'ac-event-term']) {
          const pick = document.getElementById(id);
          pick.value = '2569-1';
          pick.dispatchEvent(new Event('change', { bubbles: true }));
        }
        await tick(40);
        return { open, offered, closed: look() };`);
      assert.deepEqual(out, { open: { section: true, date: true, change: 2, notes: 0 }, offered: ['2569-2'], closed: { section: false, date: false, change: 0, notes: 2 } });
    });

    const TIMETABLE = `for (const [tag, id] of [['section', 'timetable'], ['input', 'tt-term'], ['select', 'tt-current'], ['input', 'tt-file-sections'], ['input', 'tt-file-enrollments'], ['input', 'tt-file-advisors'], ['div', 'tt-result'], ['ul', 'tt-terms']]) room.append(h(tag, { id }));
      replies.push({ url: '/api/admin/timetable', data: { terms: [], currentTerm: '', chosenTerm: '' } });
      replies.push({ method: 'POST', url: '/api/proof/token', data: { token: 'T' } });
      const plan = { added: 0, removed: 188, changed: 0, kept: 1, stamp: 'S1', names: [{ studentId: '64000001', name: 'สมชาย', courseCode: 'CPE101', section: '001' }] };
      const posts = () => calls.filter((c) => c.method === 'POST' && c.url.startsWith('/api/admin/timetable/import/')).map((c) => new URL(c.url, 'http://x').searchParams).map((q) => [q.get('preview'), q.get('confirm')]);
      const { setUpTimetable } = await js('pages/admin-timetable.js');
      await setUpTimetable({});
      document.getElementById('tt-term').value = '2569/2';
      const input = document.getElementById('tt-file-enrollments');
      const box = document.getElementById('tt-result');
      input.files = [new File(['x'], 'e.csv')];`;

    await check('uiux1 office-39: choosing an enrolment file shows how many go and who before anything is saved; cancel saves nothing', () => {
      const out = run(dir, `${TIMETABLE}
        replies.push({ method: 'POST', url: /import\\/enrollments/, data: { preview: true, plan, counts: { enrollments: 1, duplicates: 0 }, warnings: [] } });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => box.querySelector('button') || box.querySelector('.tt-ok'));
        const text = box.textContent;
        const yes = Boolean(named('ยืนยันนำเข้าและลบ 188 รายการ', box));
        if (named('ยกเลิก', box)) press(named('ยกเลิก', box));
        await tick(30);
        return { text, yes, posts: posts(), left: box.textContent };`);
      assert.match(out.text, /แทนที่การลงทะเบียนทั้งหมดของภาคเรียน 2569\/2/);
      assert.match(out.text, /188รายการที่จะลบ/);
      assert.match(out.text, /64000001 สมชาย · CPE101 กลุ่ม 001/);
      assert.deepEqual([out.yes, out.posts, out.left], [true, [['1', null]], '']);
    });

    await check('uiux1 office-39: confirming sends the preview that was seen; when the data moved meanwhile the new numbers are shown and asked again; the result says how many were removed', () => {
      const out = run(dir, `${TIMETABLE}
        const moved = { ...plan, removed: 189, stamp: 'S2' };
        const stampOf = () => new URL(calls.at(-1).url, 'http://x').searchParams.get('confirm');
        replies.push({ method: 'POST', url: /import\\/enrollments\\?.*preview=1/, data: { preview: true, plan, counts: {}, warnings: [] } });
        replies.push({ method: 'POST', url: /import\\/enrollments/, get status() { return stampOf() === 'S2' ? 200 : 409; }, data: () => (stampOf() === 'S2' ? { ok: true, counts: { enrollments: 1, duplicates: 0 }, changes: { added: 0, removed: 189, changed: 0, kept: 1 }, warnings: [] } : { error: 'import_confirm_needed', detail: JSON.stringify(moved) }) });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => named('ยืนยันนำเข้าและลบ 188 รายการ', box) || box.querySelector('.tt-ok'));
        if (!named('ยืนยันนำเข้าและลบ 188 รายการ', box)) return { posts: posts(), done: box.textContent };
        press(named('ยืนยันนำเข้าและลบ 188 รายการ', box));
        await until(() => named('ยืนยันนำเข้าและลบ 189 รายการ', box));
        const again = box.querySelector('[role="alert"]').textContent;
        press(named('ยืนยันนำเข้าและลบ 189 รายการ', box));
        await until(() => box.querySelector('.tt-ok'));
        return { again, posts: posts(), done: box.textContent };`);
      assert.match(out.again || '', /ข้อมูลในระบบเปลี่ยนไปหลังแสดงตัวอย่าง/);
      assert.deepEqual(out.posts, [['1', null], [null, 'S1'], [null, 'S2']]);
      assert.match(out.done, /ลบ 189 · /);
    });

    await check('uiux1 office-40: the import box counts new, changed and unchanged rows apart and lists each change from what to what', () => {
      const out = run(dir, `const { openImportPanel } = await js('components/import-panel.js');
        const def = { key: 'enrollments', name: { th: 'รายชื่อในกลุ่มเรียน' }, maxRows: 10, columns: [{ key: 'student_id', name: { th: 'รหัสนักศึกษา' } }, { key: 'status', name: { th: 'สถานะ' } }] };
        replies.push({ method: 'POST', url: '/api/imports/enrollments/preview', data: { token: 'T', total: 3, ready: 2, valid: 3, create: 1, update: 1, unchanged: 1, invalid: 0, errors: [], columns: ['student_id', 'status'],
          changes: [{ line: 2, label: '71000001 · CPE101 001', items: [{ column: 'status', from: 'enrolled', to: 'withdrawn' }] }],
          warnings: [{ line: 3, code: 'section_clash', value: 'ACC101 001' }], warningCount: 1,
          sample: [{ line: 2, status: 'ok', mode: 'update', cells: { student_id: '71000001', status: 'withdrawn' } }, { line: 3, status: 'ok', mode: 'create', cells: { student_id: '71000003', status: '' } }, { line: 4, status: 'same', cells: {} }] } });
        const box = openImportPanel(def);
        const input = box.querySelector('#imp-file');
        input.files = [new File(['x'], 'e.csv')];
        input.dispatchEvent(new Event('change', { bubbles: true }));
        press(named('ตรวจไฟล์', box));
        await until(() => box.querySelector('.imp-counts'));
        return {
          counts: box.querySelectorAll('.imp-counts__item').map((x) => x.textContent),
          marks: box.querySelectorAll('.imp-status').map((x) => x.textContent),
          text: box.querySelector('.imp-result').textContent,
        };`);
      assert.deepEqual(out.counts, ['3แถวในไฟล์', '1แถวใหม่ที่จะเพิ่ม', '1แถวที่จะแก้ข้อมูลเดิม', '1แถวที่ข้อมูลตรงกันอยู่แล้ว', '0แถวที่ต้องแก้ไข']);
      assert.deepEqual(out.marks, ['แก้ข้อมูลเดิม', 'เพิ่มใหม่', 'ตรงกันแล้ว']);
      assert.match(out.text, /บรรทัด 2 · 71000001 · CPE101 001สถานะ \(status\): enrolled → withdrawn/);
      assert.match(out.text, /ชนเวลากับ ACC101 001/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function uiux1LChecks({ check, root }) {
  await databaseChecks({ check, root });
  await everyPlaceCheck({ check, root });
  await serverChecks({ check, root });
  await pageChecks({ check, root });
}

module.exports = { uiux1LChecks };
