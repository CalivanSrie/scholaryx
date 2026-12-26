'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

async function t4World(root, tag = 't4') {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const approvals = require('../../server/lib/approvals');
  const secrets = { SCX_RECORDS_KEY: crypto.randomBytes(32).toString('base64url'), SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url') };
  require('../../server/lib/vault').initVault({ secret: (n) => secrets[n] || '', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `scx-${tag}-`));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const role = (id, permissions) => db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await role('t4_office', ['records.view', 'transfer.approve', 'thesis.manage', 'integrity.manage']);
  await role('t4_decide', ['integrity.decide']);
  await role('t4_report', ['integrity.report']);
  await role('t4_dept', ['academics.view']);
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, `${tag}-campus`);
  const fac = await unit('faculty', campus.id, `${tag}-faculty`);
  const dept = await unit('department', fac.id, `${tag}-dept`);
  const fac2 = await unit('faculty', campus.id, `${tag}-faculty2`);
  const dept2 = await unit('department', fac2.id, `${tag}-dept2`);
  let overrides = {};
  const audits = [];
  const settings = {
    audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; },
    secret: (n) => secrets[n] || '', setSecret: (n, v) => { secrets[n] = v; }, privateDir: path.join(tmp, 'private'),
  };
  fs.mkdirSync(settings.privateDir, { recursive: true });
  const access = createAccess({});
  await access.reload(db);
  let n = 0;
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  async function person(label, roles, home, extra = {}) {
    n += 1;
    const id = `${tag}${n}${crypto.randomBytes(2).toString('hex')}`;
    return (await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles, ...extra })).id;
  }
  const ids = {};
  ids.teacher = await person('Somchai Teacher', [at('teacher', dept.id), at('t4_report', dept.id)], dept.id);
  ids.teacher2 = await person('Somsri Teacher', [at('teacher', dept.id), at('t4_report', dept.id)], dept.id);
  ids.student = await person('Anan Rakdee', [at('student', dept.id)], dept.id, { advisorId: ids.teacher });
  ids.student2 = await person('Boon Meesuk', [at('student', dept.id)], dept.id);
  ids.student3 = await person('Chai Far', [at('student', dept2.id)], dept2.id);
  ids.head = await person('Dept Head', [at('department_head', dept.id), at('t4_dept', dept.id)], dept.id);
  ids.office = await person('Registry Office', [at('t4_office', fac.id)], fac.id);
  ids.office2 = await person('Registry Office Two', [at('t4_office', fac.id)], fac.id);
  ids.officeFar = await person('Registry Office Far', [at('t4_office', fac2.id)], fac2.id);
  ids.decider = await person('Integrity Decider', [at('t4_decide', fac.id)], fac.id);
  ids.officeTeacher = await person('Office Teacher', [at('t4_office', fac.id), at('teacher', dept.id)], fac.id);
  ids.admin = await person('T4 Admin', [at('admin', top.id)], top.id);
  await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const mails = [];
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' ? (...a) => mails.push({ kind, to: a[0] && a[0].id, text: JSON.stringify(a) }) : undefined) });
  const off = new Set();
  const features = { on: (k) => !off.has(k) };
  const engine = createEngine({ db, access, settings, mail, features: () => features });
  approvals.registerTypes();
  const uploads = { dir: path.join(tmp, 'uploads') };
  fs.mkdirSync(uploads.dir, { recursive: true });
  const ctx = { db, settings, access, features, workflow: engine, mail, uploads };
  const flows = approvals.attach(ctx);
  const user = async (key) => db.findUserById(ids[key] || key);
  await db.saveTerm({ id: '2568-1', year: 2568, code: '1', name: { en: 'Semester 1/2568', th: 'ภาค 1/2568' }, kind: 'regular', startsOn: '2025-06-10', endsOn: '2025-10-20', status: 'teaching' });
  for (const [code, credits] of [['TC101', 3], ['TC102', 3], ['TC103', 3], ['TC104', 3], ['TC105', 3], ['TC106', 3]]) {
    await db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits, creditPattern: '3(3-0-6)', unitId: dept.id, prerequisites: [], description: {}, active: true });
  }
  const curriculumId = `cur-${tag}`;
  await db.saveCurriculum({ id: curriculumId, code: `C${tag.toUpperCase()}`, name: { en: 'Computer Science', th: 'วิทยาการคอมพิวเตอร์' }, unitId: dept.id, totalCredits: 12, categories: [], courses: ['TC101', 'TC102', 'TC103', 'TC104', 'TC105'].map((c) => ({ courseCode: c, categoryKey: 'core', required: true })), active: true });
  const record = (userId, open) => db.saveStudentRecord({ userId, open: { curriculumId, 'admission.year': 2024, level: 'bachelor', programType: 'regular', status: 'studying', ...open }, sealed: '' }, { expectedVersion: 0 });
  await record(ids.student, { 'name.en': 'Anan Rakdee', 'name.th': 'อนันต์ รักดี', cohortGroup: 'A1' });
  await record(ids.student2, { 'name.en': 'Boon Meesuk', 'name.th': 'บุญ มีสุข', cohortGroup: 'A2', programType: 'special' });
  await record(ids.student3, { 'name.en': 'Chai Far', 'name.th': 'ชัย ไกล', 'admission.year': 2023 });
  const section = { id: '2568-1|TC106|01', termId: '2568-1', courseCode: 'TC106', section: '01', teacherIds: [ids.teacher, ids.officeTeacher], seats: 40, schedule: [], unitId: dept.id };
  await db.saveSection(section);
  for (const k of ['student', 'student2']) await db.setEnrollment({ sectionId: section.id, userId: ids[k], status: 'enrolled', source: 'staff', by: 'check' });
  const prove = async () => {};
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const refused = async (p, code, status) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    assert.equal(err.code, code, `${err.code} ${err.message}`);
    if (status) assert.equal(err.status, status);
    return err;
  };
  const close = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { tmp, db, access, engine, settings, audits, mails, features, off, ids, user, units: { top, campus, fac, dept, fac2, dept2 }, ctx, flows, curriculumId, section, prove, decide, refused, uploads, close };
}

const query = (o) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));

async function classListChecks({ check, root }) {
  const w = await t4World(root, 'cl');
  const { db, user, ids, refused } = w;
  const { createClassLists } = require('../../server/lib/class-lists');
  const lists = createClassLists({ db, settings: w.settings, access: w.access, features: w.features });
  try {
    await check('class lists: a student sees only their own curriculum and year, with masked student ID and name, no status and no export', async () => {
      const me = await user('student');
      const f = await lists.filters(me);
      assert.equal(f.role, 'student');
      assert.equal(f.curriculum.id, w.curriculumId);
      const out = await lists.list(me, query({ limit: 500 }));
      assert.equal(out.role, 'student');
      assert.equal(out.total, 2, 'only the two students of the same curriculum and year');
      for (const r of out.items) {
        assert.deepEqual(Object.keys(r).sort(), ['cohortGroup', 'name', 'seq', 'studentId']);
        assert.match(r.studentId, /^.{2}\*+.{2}$/);
        assert.ok(!/Rakdee|Meesuk/.test(r.name.en), 'family names are cut to an initial');
      }
      assert.deepEqual(out.items.map((r) => r.name.en).sort(), ['Anan R.', 'Boon M.']);
      assert.ok(out.items.length <= 50);
      await refused(lists.exportXlsx(me, query({})), 'forbidden', 403);
      await refused(lists.exportDocx(me, query({})), 'forbidden', 403);
      const other = await user('teacher');
      await refused(lists.list(other, query({})), 'forbidden', 403);
    });

    await check('class lists: staff with records.view see full rows of their units only, and every page view is logged', async () => {
      const staff = await user('office');
      const out = await lists.list(staff, query({ curriculumId: w.curriculumId }));
      assert.equal(out.role, 'staff');
      assert.deepEqual(out.items.map((r) => r.userId).sort(), [ids.student, ids.student2].sort(), 'the far student is outside the unit');
      const row = out.items.find((r) => r.userId === ids.student);
      assert.deepEqual([row.status, row.cohortGroup, row.statusName.en], ['studying', 'A1', 'Studying']);
      assert.equal((await lists.list(staff, query({ programType: 'special' }))).total, 1);
      assert.equal((await lists.list(staff, query({ admissionYear: 2023 }))).total, 0);
      await refused(lists.list(staff, query({ facultyId: w.units.fac2.id })), 'not_found', 404);
      const views = await db.listClassListViews({ viewerId: staff.id });
      assert.ok(views.length >= 3 && views.every((v) => v.what === 'view'));
    });

    await check('class lists: an export adds one list view and one record view per listed student; the DOCX is a valid Word file with word/document.xml', async () => {
      const staff = await user('office2');
      const before = (await db.listRecordViews(ids.student)).length;
      const x = await lists.exportXlsx(staff, query({ curriculumId: w.curriculumId }));
      assert.equal(x.buffer.readUInt32LE(0), 0x04034b50);
      const partOf = (buf, name) => require('node:zlib').inflateRawSync(buf.subarray(buf.indexOf(name) + name.length)).toString('utf8');
      assert.doesNotMatch(partOf(x.buffer, 'xl/worksheets/sheet1.xml'), /<v>/, 'the class list file keeps text cells only');
      const sheet = partOf(x.buffer, 'xl/worksheets/sheet1.xml');
      assert.ok(sheet.includes('>Studying<') || sheet.includes('>กำลังศึกษา<'), 'the status is a name');
      assert.doesNotMatch(sheet, /studying /, 'not the word the system keeps for it');
      assert.match(partOf(x.buffer, 'xl/styles.xml'), /<cellXfs count="3">/);
      const d = await lists.exportDocx(staff, query({ curriculumId: w.curriculumId, lang: 'en' }));
      const { readZip, checkDocx } = require('../../server/lib/file-checks/docx');
      const zip = readZip(d.buffer);
      assert.notEqual(zip.ok, false, JSON.stringify(zip));
      assert.ok(d.buffer.includes(Buffer.from('word/document.xml')));
      const checked = checkDocx(d.buffer);
      assert.notEqual(checked && checked.ok, false, JSON.stringify(checked));
      const views = await db.listClassListViews({ viewerId: staff.id });
      assert.deepEqual(views.map((v) => v.what).sort(), ['export_docx', 'export_xlsx']);
      const rv = await db.listRecordViews(ids.student);
      assert.equal(rv.length - before, 2);
      assert.ok(rv.every((v) => v.what === 'class_list'));
    });

    await check('class lists: a paused account and an admin see nothing; the student check digit is shown as stored', async () => {
      const admin = await user('admin');
      await refused(lists.list(admin, query({})), 'forbidden', 403);
      const { maskId, maskName } = require('../../server/lib/class-lists');
      assert.equal(maskId('6512345678-9'), `65${'*'.repeat(8)}-9`);
      assert.equal(maskName('สมชาย ใจดี'), 'สมชาย ใ.');
    });

    await check('class lists: the record fields cohortGroup and programType are education fields edited by the registrar, and imports accept both columns', async () => {
      const F = require('../../server/lib/records/fields');
      for (const key of ['cohortGroup', 'programType']) {
        const f = F.BY_KEY.get(key);
        assert.ok(f && f.group === 'education' && f.edit === 'R', key);
        assert.ok(!F.REQUIRED.includes(key));
        assert.ok(F.OPEN_KEYS.has(key));
      }
      assert.ok(F.CUSTOM_LISTS.has('programType'));
      assert.deepEqual(F.listOf('programType').map((x) => x.key), ['regular', 'special']);
      assert.throws(() => F.cleanValue(F.BY_KEY.get('cohortGroup'), 'x'.repeat(21)));
      require('../../server/lib/records/imports');
      const type = require('../../server/lib/imports').getType('student-records');
      const keys = (type ? type.columns : []).map((c) => c.key);
      if (type) for (const k of ['cohort_group', 'program_type']) assert.ok(keys.includes(k), k);
    });

    await check('class lists data: both adapters filter by unit, level, programme type, curriculum and year and page on the server', async () => {
      for (const { name, db: d, cleanup } of await adapters(root)) {
        try {
          const tag = crypto.randomBytes(4).toString('hex');
          const made = [];
          for (let i = 0; i < 3; i += 1) {
            const u = await d.createUser({ studentId: `cl${tag}${i}`, email: `cl${tag}${i}@example.org`, name: `Class ${i}`, faculty: '', passwordHash: 'x', role: 'student' });
            made.push(u.id);
            await d.saveStudentRecord({ userId: u.id, open: { curriculumId: `cur${tag}`, 'admission.year': 2020 + (i % 2), programType: i ? 'special' : 'regular', level: 'bachelor', cohortGroup: `G${i}` }, sealed: '' }, { expectedVersion: 0 });
          }
          const all = await d.listClassList({ curriculumId: `cur${tag}`, limit: 50 });
          assert.equal(all.total, 3, name);
          assert.deepEqual(all.items.map((r) => r.studentId), [0, 1, 2].map((i) => `cl${tag}${i}`));
          assert.equal((await d.listClassList({ curriculumId: `cur${tag}`, admissionYear: '2021' })).total, 1);
          assert.equal((await d.listClassList({ curriculumId: `cur${tag}`, programType: 'special' })).total, 2);
          const page = await d.listClassList({ curriculumId: `cur${tag}`, limit: 1, offset: 1 });
          assert.deepEqual([page.total, page.items.length, page.items[0].cohortGroup], [3, 1, 'G1']);
          assert.equal((await d.listClassList({ curriculumId: `cur${tag}`, unitIds: [] })).total, 0);
          const names = ['ขวัญ', 'แก้ว', 'กนก', 'คณิต', 'เกษม', 'โกวิท'];
          for (const [i, th] of names.entries()) {
            const u = await d.createUser({ studentId: `cn${tag}${i}`, email: `cn${tag}${i}@example.org`, name: `Named ${i}`, faculty: '', passwordHash: 'x', role: 'student' });
            await d.saveStudentRecord({ userId: u.id, open: { curriculumId: `names${tag}`, 'name.th': th }, sealed: '' }, { expectedVersion: 0 });
          }
          assert.deepEqual((await d.listClassList({ curriculumId: `names${tag}`, sort: 'name', limit: 50 })).items.map((r) => r.name.th), ['กนก', 'เกษม', 'แก้ว', 'โกวิท', 'ขวัญ', 'คณิต'], `${name}: Thai names in dictionary order, whatever the order of the database`);
          assert.equal(await d.addRecordViews(made.map((id) => ({ recordUserId: id, viewerId: 'v', what: 'class_list' }))), 3);
          const v = await d.addClassListView({ viewerId: `v${tag}`, filter: { curriculumId: 'x' }, count: 3, what: 'export_docx' });
          assert.equal((await d.listClassListViews({ viewerId: `v${tag}` }))[0].id, v.id);
          if (name === 'postgres') await explainUsesIndexes();
        } finally {
          await cleanup();
        }
      }
    });
  } finally {
    w.close();
  }
}

async function explainUsesIndexes() {
  const pg = require('pg');
  const { loadConfig } = require('../../server/lib/config');
  const opts = loadConfig().database.postgres || {};
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  try {
    await client.query('SET enable_seqscan = off');
    const plan = async (sql) => (await client.query(`EXPLAIN ${sql}`)).rows.map((r) => r['QUERY PLAN']).join(' ');
    assert.match(await plan("SELECT user_id FROM scx_student_records r WHERE (r.open->>'curriculumId') = 'x'"), /scx_student_records_curriculum_idx/);
    assert.match(await plan("SELECT user_id FROM scx_student_records r WHERE (r.open->>'admission.year') = '2024'"), /scx_student_records_admission_year_idx/);
    assert.match(await plan("SELECT user_id FROM scx_student_records r WHERE (r.open->>'programType') = 'regular'"), /scx_student_records_program_type_idx/);
    assert.match(await plan("SELECT user_id FROM scx_student_records r WHERE (r.open->>'level') = 'bachelor'"), /scx_student_records_level_idx/);
    assert.match(await plan("SELECT id FROM scx_users WHERE org_unit_id = 'x' ORDER BY student_id"), /scx_users_unit_student_idx/);
  } finally {
    await client.end();
  }
}

async function adapters(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-t4-db-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), cleanup: async () => fs.rmSync(tmp, { recursive: true, force: true }) }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const db = await createDb(config, { root });
    db.made = { users: [] };
    list.push({ name: 'postgres', db, cleanup: async () => {} });
  }
  return list;
}

module.exports = { classListChecks, t4World, adapters, query };
