// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ENG_TH = 'คณะวิศวกรรมศาสตร์';
const ENG_EN = 'Faculty of Engineering';

function treeOf(root, units) {
  const { createTree } = require(path.join(root, 'server', 'lib', 'org'));
  return createTree([
    { id: 'ou_root', kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, active: true },
    { id: 'ou_campus', kind: 'campus', parentId: 'ou_root', code: 'main', name: { en: 'Main campus', th: 'วิทยาเขตหลัก' }, active: true },
    ...units,
  ]);
}

async function unitChecks({ check, root }) {
  await check('faculty names (server): an account\'s faculty comes in Thai and English from its unit, the English name typed on the account fills a unit that has none, and an account with no English name keeps its Thai name', async () => {
    const { facultyNames } = require(path.join(root, 'server', 'lib', 'org'));
    assert.equal(typeof facultyNames, 'function');
    const tree = treeOf(root, [
      { id: 'ou_eng', kind: 'faculty', parentId: 'ou_campus', code: 'eng', name: { en: ENG_EN, th: ENG_TH }, active: true },
      { id: 'ou_cpe', kind: 'department', parentId: 'ou_eng', code: 'cpe', name: { en: 'Computer Engineering', th: 'ภาควิชาวิศวกรรมคอมพิวเตอร์' }, active: true },
      { id: 'ou_sci', kind: 'faculty', parentId: 'ou_campus', code: 'faculty-1', name: { en: 'คณะวิทยาศาสตร์', th: 'คณะวิทยาศาสตร์' }, active: true },
      { id: 'ou_it', kind: 'faculty', parentId: 'ou_campus', code: 'faculty-2', name: { en: 'IT Office', th: 'IT Office' }, active: true },
    ]);
    assert.deepEqual(facultyNames({ faculty: ENG_TH, orgUnitId: 'ou_eng' }, tree), { th: ENG_TH, en: ENG_EN });
    assert.deepEqual(facultyNames({ faculty: ENG_TH, orgUnitId: 'ou_cpe' }, tree), { th: ENG_TH, en: ENG_EN }, 'a department account shows its faculty');
    assert.deepEqual(facultyNames({ faculty: ENG_TH, orgUnitId: null }, tree), { th: ENG_TH, en: ENG_EN }, 'found by the faculty text');
    assert.deepEqual(facultyNames({ faculty: 'คณะวิทยาศาสตร์', orgUnitId: 'ou_sci' }, tree), { th: 'คณะวิทยาศาสตร์', en: '' }, 'a unit made from Thai text has no English name');
    assert.deepEqual(facultyNames({ faculty: 'คณะวิทยาศาสตร์', facultyEn: 'Faculty of Science', orgUnitId: 'ou_sci' }, tree), { th: 'คณะวิทยาศาสตร์', en: 'Faculty of Science' });
    assert.deepEqual(facultyNames({ faculty: 'IT Office', orgUnitId: 'ou_it' }, tree), { th: '', en: 'IT Office' }, 'a unit made from English text has no Thai name');
    assert.deepEqual(facultyNames({ faculty: 'คณะเก่า' }, null), { th: 'คณะเก่า', en: '' }, 'an older account without units or an English name');
    assert.deepEqual(facultyNames({ faculty: 'คณะเก่า', facultyEn: '  Old  Faculty ' }, null), { th: 'คณะเก่า', en: 'Old Faculty' });
    assert.deepEqual(facultyNames({ faculty: '' }, tree), { th: '', en: '' });
  });

  await check('faculty names (server): units made at start from the accounts\' faculty text take the English name typed on the accounts', async () => {
    const { planOrgMigration } = require(path.join(root, 'server', 'lib', 'org-migrate'));
    const users = [
      { id: 'a', studentId: 'a', role: 'student', faculty: ENG_TH, facultyEn: ENG_EN, orgUnitId: null },
      { id: 'b', studentId: 'b', role: 'student', faculty: ` ${ENG_TH} `, orgUnitId: null },
      { id: 'c', studentId: 'c', role: 'student', faculty: 'คณะเก่า', orgUnitId: null },
    ];
    const db = { listOrgUnits: async () => [], listRoles: async () => [], listUsers: async () => users };
    const plan = await planOrgMigration({ db });
    const faculties = plan.createUnits.filter((u) => u.kind === 'faculty');
    assert.deepEqual(faculties.find((u) => u.name.th === ENG_TH).name, { en: ENG_EN, th: ENG_TH });
    assert.deepEqual(faculties.find((u) => u.name.th === 'คณะเก่า').name, { en: 'คณะเก่า', th: 'คณะเก่า' }, 'no English name: as before');
  });

  await check('faculty names (data): every sample account has an English faculty name next to its Thai one', async () => {
    const seed = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'seed.json'), 'utf8'));
    assert.ok(seed.users.length >= 7);
    for (const u of seed.users) {
      assert.ok(/[\u0E00-\u0E7F]/.test(u.faculty), `${u.studentId} faculty`);
      assert.ok(typeof u.facultyEn === 'string' && /^[A-Za-z][A-Za-z ]+$/.test(u.facultyEn), `${u.studentId} facultyEn`);
    }
    assert.equal(seed.users.find((u) => u.studentId === '64000001').facultyEn, ENG_EN);
  });
}

async function loadHelper(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-faculty-js-'));
  fs.mkdirSync(path.join(dir, 'core'));
  fs.copyFileSync(path.join(root, 'public', 'js', 'core', 'faculty.js'), path.join(dir, 'core', 'faculty.js'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'core', 'i18n.js'), 'export const getLang = () => globalThis.__scxFacultyLang || "en";\n');
  fs.writeFileSync(path.join(dir, 'core', 'dom.js'), [
    'export function h(tag, props = {}, ...kids) {',
    '  const attrs = {};',
    '  for (const [k, v] of Object.entries(props || {})) if (v != null && v !== false) attrs[k] = String(v);',
    '  return { tag, attrs, kids: kids.flat(Infinity).filter((k) => k != null && k !== false) };',
    '}',
    '',
  ].join('\n'));
  try {
    return await import(`${pathToFileURL(path.join(dir, 'core', 'faculty.js')).href}?t=${Date.now()}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const element = () => ({
  textContent: '',
  attrs: {},
  setAttribute(k, v) { this.attrs[k] = String(v); },
  removeAttribute(k) { delete this.attrs[k]; },
});

async function pageChecks({ check, root }) {
  await check('faculty names (pages): an English page shows the English faculty name, a Thai page the Thai one, and a faculty with no English name shows in Thai marked lang="th"', async () => {
    const helper = await loadHelper(root);
    const both = { faculty: ENG_TH, facultyName: { th: ENG_TH, en: ENG_EN }, role: 'student' };
    const thaiOnly = { faculty: 'คณะเก่า', facultyName: { th: 'คณะเก่า', en: '' }, role: 'student' };
    const older = { faculty: 'คณะเก่า', role: 'student' };
    try {
      globalThis.__scxFacultyLang = 'en';
      const el = element();
      assert.equal(helper.showFaculty(el, both, 'Student'), true);
      assert.equal(el.textContent, ENG_EN);
      assert.equal(el.attrs.lang, undefined, 'the page language needs no mark');
      helper.showFaculty(el, thaiOnly, 'Student');
      assert.equal(el.textContent, 'คณะเก่า');
      assert.equal(el.attrs.lang, 'th');
      helper.showFaculty(el, { faculty: 'คณะเก่า', facultyName: { th: 'คณะเก่า', en: 'คณะเก่า' } }, 'Student');
      assert.equal(el.textContent, 'คณะเก่า');
      assert.equal(el.attrs.lang, 'th', 'a unit made from Thai text carries the Thai name in both slots');
      helper.showFaculty(el, older, 'Student');
      assert.equal(el.textContent, 'คณะเก่า');
      assert.equal(el.attrs.lang, 'th', 'an answer from an older server without facultyName');
      helper.showFaculty(el, { faculty: '', facultyName: { th: '', en: '' } }, 'Student');
      assert.equal(el.textContent, 'Student');
      assert.equal(el.attrs.lang, undefined);
      const node = helper.facultyNode(thaiOnly);
      assert.equal(node.attrs.lang, 'th');
      assert.deepEqual(node.kids, ['คณะเก่า']);
      const line = helper.facultyLine(['64000001', ''], both);
      assert.equal(line.length, 3);
      assert.equal(line[0], '64000001');
      assert.equal(line[1], ' · ');
      assert.deepEqual(line[2].kids, [ENG_EN]);
      assert.deepEqual(helper.facultyLine(['64000001'], { faculty: '' }), ['64000001']);

      globalThis.__scxFacultyLang = 'th';
      helper.showFaculty(el, both, 'นักศึกษา');
      assert.equal(el.textContent, ENG_TH);
      assert.equal(el.attrs.lang, undefined);
      helper.showFaculty(el, { faculty: 'IT Office', facultyName: { th: '', en: 'IT Office' } }, 'นักศึกษา');
      assert.equal(el.textContent, 'IT Office');
      assert.equal(el.attrs.lang, 'en');
    } finally {
      delete globalThis.__scxFacultyLang;
    }
  });

  await check('faculty names (pages): home, teacher home, profile, console users, staff requests, record search, certificates, signers and verify show the faculty through the one helper', async () => {
    const js = (rel) => fs.readFileSync(path.join(root, 'public', 'js', rel), 'utf8');
    for (const [rel, call] of [
      ['pages/home.js', 'showFaculty('], ['pages/teacher.js', 'showFaculty('], ['pages/profile.js', 'showFaculty('],
      ['pages/admin-users.js', 'facultyLine('], ['pages/staff.js', 'facultyLine('], ['components/record/search.js', 'facultyLine('],
      ['pages/certificates.js', 'facultyLine('], ['components/signers.js', 'facultyLine('], ['pages/verify.js', 'facultyNode('],
    ]) {
      const src = js(rel);
      assert.ok(src.includes('core/faculty.js'), `${rel} imports the helper`);
      assert.ok(src.includes(call), `${rel} calls ${call}`);
    }
    for (const [rel, old] of [
      ['pages/home.js', 'user.faculty ||'], ['pages/teacher.js', 'home.user.faculty ||'], ['pages/profile.js', "user.faculty || '–'"],
      ['pages/admin-users.js', '${u.faculty}'], ['pages/staff.js', '${s.faculty}'], ['components/record/search.js', '[s.studentId, s.faculty]'],
      ['pages/certificates.js', '[s.studentId, s.faculty]'], ['components/signers.js', '[teacher.department, teacher.faculty]'], ['pages/verify.js', 'doc.student.faculty)'],
    ]) assert.ok(!js(rel).includes(old), `${rel} no longer shows the raw faculty text`);
    const users = js('pages/admin-users.js');
    assert.ok(users.includes("input('u-faculty-en'"), 'the console account form has the English faculty field');
    assert.ok(users.includes("langLabel(t('admin.users.faculty'), 'en'"), 'labelled like other two-language fields');
    assert.ok(/facultyEn: facultyEn\.value\.trim\(\)/.test(users), 'the English name is sent');
  });
}

async function serverChecks({ check, root }) {
  const { openWorld } = require('./e2e-roles');
  let world = null;
  try {
    world = await openWorld(root);
    const w = world;
    await check('faculty names (server): the sample student\'s /api/home and /api/me carry the faculty in Thai and English, from its unit', async () => {
      await w.signIn(w.names.student);
      const home = w.need(await w.request(w.names.student, 'GET', '/api/home'));
      assert.deepEqual(home.user.facultyName, { th: ENG_TH, en: ENG_EN });
      assert.equal(home.user.faculty, ENG_TH, 'the old field stays');
      const me = await w.me(w.names.student);
      assert.deepEqual(me.user.facultyName, { th: ENG_TH, en: ENG_EN });
    });

    await check('faculty names (server): the sample units have English names, and the console account list and form carry and save the English faculty name', async () => {
      await w.signIn(w.names.admin);
      const { units } = await w.units();
      const faculties = units.filter((u) => u.kind === 'faculty');
      const eng = faculties.find((u) => u.name.th === ENG_TH);
      assert.equal(eng.name.en, ENG_EN);
      for (const th of ['คณะบริหารธุรกิจ', 'สำนักทะเบียนและประมวลผล', 'สำนักเทคโนโลยีสารสนเทศ']) {
        const unit = faculties.find((u) => u.name.th === th);
        assert.ok(unit && unit.name.en && unit.name.en !== th, `${th} has an English name`);
      }
      const list = w.need(await w.request(w.names.admin, 'GET', `/api/admin/users?q=${encodeURIComponent('staff-002')}`)).users;
      const staff = list.find((u) => u.studentId === 'staff-002');
      assert.equal(staff.facultyEn, ENG_EN);
      assert.deepEqual(staff.facultyName, { th: ENG_TH, en: ENG_EN });
      const saved = w.need(await w.request(w.names.admin, 'POST', `/api/admin/users/${encodeURIComponent(staff.id)}`, { facultyEn: '  School of Engineering  ' }));
      assert.equal(saved.user.facultyEn, 'School of Engineering');
      assert.deepEqual(saved.user.facultyName, { th: ENG_TH, en: ENG_EN }, 'the unit\'s own name still wins');
      const again = w.need(await w.request(w.names.admin, 'GET', `/api/admin/users?q=${encodeURIComponent('staff-002')}`)).users.find((u) => u.studentId === 'staff-002');
      assert.equal(again.facultyEn, 'School of Engineering');
      w.need(await w.request(w.names.admin, 'POST', `/api/admin/users/${encodeURIComponent(staff.id)}`, { facultyEn: ENG_EN }));
    });
  } finally {
    if (world) await world.stop();
  }
}

async function postgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require(path.join(root, 'server', 'db'));
  const name = 'scx_faculty_test';
  const target = new URL(process.env.SCX_DB_URL);
  target.pathname = `/${name}`;
  const maintenance = new URL(process.env.SCX_DB_URL);
  maintenance.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: maintenance.href });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.query(`CREATE DATABASE ${name}`);
    await check('faculty names (postgres): starting on an older database adds the English faculty column and keeps every account as it was', async () => {
      const options = { adapter: 'postgres', postgres: { url: target.href, poolSize: 2 } };
      let db = await createDb(options, { root });
      const raw = new pg.Client({ connectionString: target.href });
      await raw.connect();
      try {
        await raw.query('ALTER TABLE scx_users DROP COLUMN IF EXISTS faculty_en');
        await raw.query(`INSERT INTO scx_users (id, student_id, email, name, faculty, role, password_hash)
                         VALUES ('fx-old', 'fx-old', 'fx-old@example.org', 'บัญชีเก่า', $1, 'student', 'x')`, [ENG_TH]);
        await db.close();
        db = await createDb(options, { root });
        const cols = (await raw.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'scx_users' AND column_name = 'faculty_en'")).rows;
        assert.equal(cols.length, 1, 'the column is added on start');
        const old = await db.findUserById('fx-old');
        assert.equal(old.name, 'บัญชีเก่า');
        assert.equal(old.faculty, ENG_TH);
        assert.equal(old.facultyEn, undefined, 'no English name yet');
        const { facultyNames } = require(path.join(root, 'server', 'lib', 'org'));
        assert.deepEqual(facultyNames(old, null), { th: ENG_TH, en: '' });
        const changed = await db.updateUser('fx-old', { facultyEn: ENG_EN });
        assert.equal(changed.facultyEn, ENG_EN);
        assert.equal(changed.faculty, ENG_TH);
        const made = await db.createUser({ studentId: 'fx-new', email: 'fx-new@example.org', name: 'บัญชีใหม่', faculty: ENG_TH, facultyEn: ENG_EN, passwordHash: 'x' });
        assert.equal((await db.findUserById(made.id)).facultyEn, ENG_EN);
        assert.equal((await db.updateUser(made.id, { facultyEn: '' })).facultyEn, undefined);
      } finally {
        await raw.end();
        await db.close();
      }
    });
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${name}`).catch(() => {});
    await admin.end();
  }
}

async function s13cFacultyChecks({ check, root }) {
  await unitChecks({ check, root });
  await pageChecks({ check, root });
  await serverChecks({ check, root });
  await postgresChecks({ check, root });
}

module.exports = { s13cFacultyChecks };
