'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const DAY = 864e5;
const isoDay = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

async function gradeWorld(root) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const approvals = require('../../server/lib/approvals');
  const { grantRoles } = require('../../server/lib/grades/migrate');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grades-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, 'gr-campus');
  const fac = await unit('faculty', campus.id, 'gr-faculty');
  const dept = await unit('department', fac.id, 'gr-dept');
  const fac2 = await unit('faculty', campus.id, 'gr-faculty2');
  const dept2 = await unit('department', fac2.id, 'gr-dept2');
  let overrides = {};
  const audits = [];
  const secrets = { SCX_SIGNING_KEY: crypto.randomBytes(32).toString('base64url') };
  const settings = {
    audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; },
    secret: (n) => secrets[n] || '', setSecret: (n, v) => { secrets[n] = v; }, privateDir: path.join(tmp, 'private'),
  };
  fs.mkdirSync(settings.privateDir, { recursive: true });
  const access = createAccess({});
  await access.reload(db);
  let n = 0;
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  async function person(label, roles, home) {
    n += 1;
    const id = `gr${n}${crypto.randomBytes(2).toString('hex')}`;
    return (await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles })).id;
  }
  const ids = {
    student: await person('Grade Student One', [at('student', dept.id)], dept.id),
    student2: await person('Grade Student Two', [at('student', dept.id)], dept.id),
    student3: await person('Grade Student Far', [at('student', dept2.id)], dept2.id),
    teacher: await person('Grade Teacher', [at('teacher', dept.id)], dept.id),
    teacher2: await person('Grade Teacher Two', [at('teacher', dept.id)], dept.id),
    teacherFar: await person('Grade Teacher Far', [at('teacher', dept2.id)], dept2.id),
    head: await person('Grade Head', [at('department_head', dept.id)], dept.id),
    both: await person('Grade Head Registrar', [at('department_head', dept.id), at('registrar', fac.id)], fac.id),
    edHead: await person('Grade Teacher Head', [at('teacher', dept.id), at('department_head', dept.id)], dept.id),
    taHead: await person('Grade Student Head', [at('student', dept.id), at('department_head', dept.id)], dept.id),
    dean: await person('Grade Dean', [at('dean', fac.id)], fac.id),
    registrar: await person('Grade Registrar', [at('registrar', fac.id)], fac.id),
    registrar2: await person('Grade Registrar Two', [at('registrar', fac.id)], fac.id),
    registrarOut: await person('Grade Registrar Far', [at('registrar', fac2.id)], fac2.id),
    admin: await person('Grade Admin', [at('admin', top.id)], top.id),
  };
  await access.reload(db);
  await grantRoles({ db, access, settings });
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const mails = [];
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' ? (...a) => mails.push({ kind, to: a[0] && a[0].id, text: JSON.stringify(a) }) : undefined) });
  const off = new Set();
  const features = { on: (k) => !off.has(k) };
  const engine = createEngine({ db, access, settings, mail, features: () => features });
  approvals.registerTypes();
  const ctx = { db, settings, access, features, workflow: engine, mail };
  const grades = approvals.attach(ctx).grades;
  const user = async (key) => db.findUserById(ids[key] || key);
  await db.saveTerm({ id: '2567-1', year: 2567, code: '1', name: { en: 'Semester 1/2567', th: 'ภาค 1/2567' }, kind: 'regular', startsOn: '2024-06-10', endsOn: '2024-10-20', status: 'closed' });
  await db.saveTerm({ id: '2567-2', year: 2567, code: '2', name: { en: 'Semester 2/2567', th: 'ภาค 2/2567' }, kind: 'regular', startsOn: '2024-11-10', endsOn: '2025-03-20', status: 'closed' });
  await db.saveTerm({ id: '2567-3', year: 2567, code: '3', name: { en: 'Summer 2567', th: 'ภาคฤดูร้อน 2567' }, kind: 'summer', startsOn: '2025-04-01', endsOn: '2025-05-20', status: 'closed' });
  for (const [code, credits] of [['GR101', 3], ['GR102', 3], ['GR103', 1.5], ['GR104', 3], ['GR105', 3], ['GR106', 3], ['GR107', 3], ['GR108', 3], ['GR109', 3], ['GR110', 3], ['GR111', 3], ['GR112', 3], ['GR113', 3], ['GR114', 3]]) {
    await db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits, creditPattern: `${credits}(3-0-6)`, unitId: dept.id, prerequisites: [], description: {}, active: true });
  }
  async function section(code, { termId = '2567-1', teachers = ['teacher'], students = ['student', 'student2'], unitId = dept.id } = {}) {
    const s = { id: `${termId}|${code}|01`, termId, courseCode: code, section: '01', teacherIds: teachers.map((k) => ids[k] || k), seats: 40, schedule: [], unitId };
    await db.saveSection(s);
    for (const k of students) await db.setEnrollment({ sectionId: s.id, userId: ids[k] || k, status: 'enrolled', source: 'staff', by: 'check' });
    return db.getSection(s.id);
  }
  return { tmp, db, access, engine, grades, settings, audits, mails, features, off, ids, user, units: { top, fac, dept, fac2, dept2 }, section, ctx };
}

async function gradeFlowChecks({ check, root }) {
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section, mails, off } = w;
  const L = require('../../server/lib/grades/lock');
  const S = require('../../server/lib/grades/scale');
  const proofs = { n: 0 };
  const prove = async () => { proofs.n += 1; };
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
  const fill = async (s, letters, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    const items = Object.entries(letters).map(([k, letter]) => ({ userId: ids[k] || k, version: (v.entries.find((e) => e.userId === (ids[k] || k)) || { version: 0 }).version, letter }));
    return g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items });
  };
  const submit = async (s, who = 'teacher') => {
    const t = await user(who);
    const v = await g.view(t, s.id);
    return g.submit(t, s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
  };
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const sheet = (s) => db.getGradeSheet(s.id);
  const publish = async (s, letters) => {
    await fill(s, letters);
    const { caseId } = await submit(s);
    await decide('head', caseId);
    await decide('registrar', caseId);
    assert.equal((await sheet(s)).status, 'published', `${s.id} published`);
    return db.listGrades({ sectionId: s.id });
  };

  try {
    await check('grades roles: at first start teacher, department head, dean and registrar get their grade rights once; admin, staff, finance and student get none; a role an admin changed is left as it is', async () => {
      const { grantRoles, GRANTS } = require('../../server/lib/grades/migrate');
      const roles = new Map((await db.listRoles()).map((r) => [r.id, r.permissions]));
      for (const [id, rights] of Object.entries(GRANTS)) for (const k of rights) assert.ok(roles.get(id).includes(k), `${id} ${k}`);
      for (const id of ['admin', 'staff', 'finance', 'student']) assert.ok(!roles.get(id).some((k) => k.startsWith('grades.')), `${id} has none`);
      assert.deepEqual(await grantRoles({ db, access: w.access, settings: w.settings }), [], 'once only');
      const P = require('../../server/lib/permissions');
      const { createDb } = require('../../server/db');
      const other = await createDb({ adapter: 'json', json: { file: path.join(w.tmp, 'roles.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
      if (!(await other.listRoles()).length) for (const r of P.defaultRoles({})) await other.createRole(r);
      const dean = (await other.listRoles()).find((r) => r.id === 'dean');
      await other.updateRole('dean', { permissions: dean.permissions.includes('staff.content') ? dean.permissions.filter((k) => k !== 'staff.content') : [...dean.permissions, 'staff.content'] });
      let saved = {};
      const s2 = { audit() {}, get: () => saved, getOverrides: () => saved, saveOverrides: (o) => { saved = o; } };
      const { createAccess } = require('../../server/lib/access');
      const a2 = createAccess({});
      await a2.reload(other);
      const changed = await grantRoles({ db: other, access: a2, settings: s2 });
      assert.ok(changed.some((x) => x.startsWith('teacher')));
      assert.ok(!changed.some((x) => x.startsWith('dean')), 'the dean role was changed by an admin');
      assert.ok(!(await other.listRoles()).find((r) => r.id === 'dean').permissions.some((k) => k.startsWith('grades.')));
    });

    await check('grades roles: grades.enter is an ordinary right of the teacher role; the first start confirms the protected grade rights of the role members at once but never of an account holding admin rights, which waits for a holder', async () => {
      const { createDb } = require('../../server/db');
      const { createAccess } = require('../../server/lib/access');
      const { createEngine } = require('../../server/lib/workflow/engine');
      const { newUnitId } = require('../../server/lib/org');
      const P = require('../../server/lib/permissions');
      const grants = require('../../server/lib/grants');
      const { grantRoles, upgradeCaseId } = require('../../server/lib/grades/migrate');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grade-roles-'));
      try {
        const odb = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
        let top = (await odb.listOrgUnits()).find((x) => x.kind === 'university' && !x.parentId);
        if (!top) top = await odb.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'U', th: 'U' }, subtype: '', siteCode: '', active: true, sort: 0 });
        if (!(await odb.listRoles()).length) for (const r of P.defaultRoles({})) await odb.createRole(r);
        const fac = await odb.createOrgUnit({ id: newUnitId(), kind: 'faculty', parentId: top.id, code: 'gm-fac', name: { en: 'F', th: 'F' }, subtype: 'faculty', siteCode: '', active: true, sort: 1 });
        const make = (id, roles) => odb.createUser({ studentId: id, email: `${id}@example.org`, name: id, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: fac.id, roles });
        const adminReg = await make('gm-admin-reg', [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'registrar', scopeUnitId: fac.id }]);
        const adminDean = await make('gm-admin-dean', [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'dean', scopeUnitId: fac.id }]);
        const adminTeacher = await make('gm-admin-teacher', [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'teacher', scopeUnitId: fac.id }]);
        const reg = await make('gm-reg', [{ roleId: 'registrar', scopeUnitId: fac.id }]);
        const head = await make('gm-head', [{ roleId: 'department_head', scopeUnitId: fac.id }]);
        const teacher = await make('gm-teacher', [{ roleId: 'teacher', scopeUnitId: fac.id }]);
        let saved = {};
        const audits = [];
        const s2 = { audit: (e) => audits.push(e), get: () => saved, getOverrides: () => JSON.parse(JSON.stringify(saved)), saveOverrides: (o) => { saved = o; } };
        const start = async () => {
          const a = createAccess({});
          await a.reload(odb);
          grants.attach({ db: odb, settings: s2, access: a, workflow: createEngine({ db: odb, access: a, settings: s2, log: { warn() {}, log() {} } }) });
          return a;
        };
        const a1 = await start();
        await grantRoles({ db: odb, access: a1, settings: s2 });
        await grants.ctxOf(odb).latchAtStart();
        const can = async (a, u, k) => a.can(await odb.findUserById(u.id), k, { unitId: fac.id });
        assert.equal(P.PROTECTED.has('grades.enter'), false);
        assert.ok(await can(a1, teacher, 'grades.enter'), 'a teacher enters without a confirmation');
        assert.ok(await can(a1, adminTeacher, 'grades.enter'), 'grades.enter is not protected');
        assert.ok(await can(a1, reg, 'grades.approve'));
        assert.ok(await can(a1, head, 'grades.review'));
        for (const [u, k] of [[adminReg, 'grades.approve'], [adminReg, 'grades.view'], [adminReg, 'grades.manage'], [adminDean, 'grades.review'], [adminDean, 'grades.view']]) {
          assert.equal(await can(a1, u, k), false, `${u.studentId} ${k} is not confirmed by the migration`);
        }
        for (const u of [adminReg, adminDean, adminTeacher]) {
          assert.ok(!a1.confirmedOf(await odb.findUserById(u.id)).some((h) => h.right.startsWith('grades.')), `${u.studentId} has no confirmed grade right`);
        }
        assert.ok(await can(a1, adminReg, 'staff.requests'), 'the other registrar rights stay');
        const cases = await odb.listCases({ type: grants.TYPE, status: 'pending', limit: 50 });
        assert.deepEqual(cases.map((c) => c.id).sort(), [upgradeCaseId(adminReg.id, 'registrar'), upgradeCaseId(adminDean.id, 'dean')].sort());
        assert.ok(audits.some((e) => e.action === 'grade_roles_withheld_from_admins'));
        assert.deepEqual(await grantRoles({ db: odb, access: a1, settings: s2 }), []);
        const a2 = await start();
        assert.equal(await can(a2, adminReg, 'grades.approve'), false, 'still held back after a restart');
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    });

    await check('grades flow: components give totals and proposed letters, a draft is never shown, submit asks for proof and locks the sheet, review then approval publishes at once and every seal verifies', async () => {
      const s = await section('GR101');
      const t = await user('teacher');
      const v0 = await g.view(t, s.id);
      await refused(g.update(t, s.id, { version: v0.sheet.version, components: [{ id: 'mid', name: { en: 'Midterm', th: 'กลางภาค' }, weight: 40, max: 50 }, { id: 'fin', name: { en: 'Final', th: 'ปลายภาค' }, weight: 50, max: 100 }] }), 'invalid_fields');
      const saved = (await g.saveEntries(t, s.id, { sheetVersion: 0, items: [{ userId: ids.student, version: 0, letter: 'A' }] }));
      assert.equal(saved.results[0].ok, true);
      const v1 = await g.view(t, s.id);
      await g.update(t, s.id, { version: v1.sheet.version, components: [{ id: 'mid', name: { en: 'Midterm', th: 'กลางภาค' }, weight: 40, max: 50 }, { id: 'fin', name: { en: 'Final', th: 'ปลายภาค' }, weight: 60, max: 100 }] });
      const v2 = await g.view(t, s.id);
      const ver = (k) => v2.entries.find((e) => e.userId === ids[k]).version;
      const out = await g.saveEntries(t, s.id, { sheetVersion: v2.sheet.version, items: [{ userId: ids.student, version: ver('student'), scores: { mid: 45, fin: 77 } }, { userId: ids.student2, version: ver('student2'), scores: { mid: 30, fin: 60 } }] });
      assert.ok(out.results.every((r) => r.ok), JSON.stringify(out.results));
      const v3 = await g.view(t, s.id);
      const e1 = v3.entries.find((e) => e.userId === ids.student);
      assert.deepEqual([e1.total, e1.proposed, e1.letter], [82.2, 'A', 'A']);
      const e2 = v3.entries.find((e) => e.userId === ids.student2);
      assert.deepEqual([e2.total, e2.proposed], [60, 'C']);
      await refused(g.saveEntries(t, s.id, { sheetVersion: v3.sheet.version, items: [{ userId: ids.student2, version: e2.version, letter: 'B' }] }), 'reason_required');
      await g.saveEntries(t, s.id, { sheetVersion: v3.sheet.version, items: [{ userId: ids.student2, version: e2.version, letter: 'C+', reason: 'Project bonus' }] });
      await refused(g.saveEntries(t, s.id, { sheetVersion: v3.sheet.version, items: [{ userId: ids.student, version: e1.version, letter: 'W' }] }), 'letter_not_allowed');
      const me = await g.me(await user('student'));
      assert.equal(me.terms.flatMap((x) => x.rows).length, 0, 'a draft is not in /me');
      const staff = await g.studentFor(await user('registrar'), ids.student);
      assert.equal(staff.terms.flatMap((x) => x.rows).length, 0, 'a draft is not in the staff view');
      proofs.n = 0;
      const v4 = await g.view(t, s.id);
      await refused(g.submit(t, s.id, { version: v4.sheet.version, digest: 'f'.repeat(64) }, { prove }), 'sheet_changed', 409);
      assert.equal(proofs.n, 0, 'no proof asked before the digest matches');
      const { caseId, sheet: sub } = await submit(s);
      assert.equal(proofs.n, 1, 'submit asks for proof');
      assert.equal(sub.status, 'submitted');
      assert.equal(sub.round, 1);
      const c = await db.getCase(caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'digest', 'round', 'sectionId'], 'the payload carries ids and counts only');
      const caseView = await engine.view(caseId, await user('head'));
      assert.deepEqual(caseView.details.filter((d) => d.key === 'sectionId').map((d) => d.value), [s.id], 'the case view names the section for the staff page');
      assert.doesNotMatch(JSON.stringify([c.payload, c.title]), /"(A|C\+)"|82\.2/);
      const v5 = await g.view(t, s.id);
      await refused(g.saveEntries(t, s.id, { sheetVersion: v5.sheet.version, items: [{ userId: ids.student, version: 9, letter: 'B' }] }), 'sheet_locked', 409);
      await refused(g.update(t, s.id, { version: v5.sheet.version, showScores: true }), 'sheet_locked', 409);
      assert.equal(await g.sheetEligible(c, t), false, 'the section teacher');
      assert.equal(await g.sheetEligible(c, await user('student')), false, 'an enrolled student');
      assert.equal(await g.sheetEligible(c, await user('admin')), false, 'the admin');
      assert.equal(await g.sheetEligible(c, await user('head')), true, 'the head of the unit');
      assert.equal(await g.sheetEligible(c, await user('registrarOut')), false, 'a registrar of another faculty');
      assert.equal((await g.view(await user('head'), s.id)).sheet.status, 'submitted', 'a case assignee reads the sheet');
      await decide('head', caseId);
      assert.equal(proofs.n, 2);
      mails.length = 0;
      await decide('registrar', caseId);
      assert.equal(proofs.n, 3);
      const done = await sheet(s);
      assert.equal(done.status, 'published');
      assert.deepEqual(done.signatures.map((x) => x.step), ['submit', 'review', 'approve']);
      assert.equal((await g.view(t, s.id)).checks.sealsOk, true);
      assert.equal((await g.view(t, s.id)).checks.digestOk, true);
      const list = await db.listGrades({ sectionId: s.id });
      assert.deepEqual(list.map((x) => [x.userId, x.letter, x.points]).sort(), [[ids.student, 'A', 4], [ids.student2, 'C+', 2.5]].sort());
      const sent = mails.filter((m) => m.kind === 'letter' && [ids.student, ids.student2].includes(m.to));
      assert.equal(sent.length, 2, 'each student is told the results are out');
      for (const m of sent) assert.doesNotMatch(m.text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '').replace(/[A-Za-z0-9_-]{12,}/g, ''), /"(A|C\+)"|\bC\+|82\.2|2\.5/, 'no letter, score or point in the mail');
      await refused(fill(s, { student: 'B' }), 'sheet_locked', 409);
      const mine = await g.me(await user('student'));
      const row = mine.terms.flatMap((x) => x.rows).find((r) => r.courseCode === 'GR101');
      assert.equal(row.letter, 'A');
      assert.deepEqual(mine.overall, { register: 3, earn: 3, ca: 3, gp: 12, gpa: 4 });
    });

    await check('grades flow: a return at each step needs a note and opens the sheet with it; withdraw cancels; the section teacher, an editor, an enrolled student and an earlier decider of another step are not eligible; one person never approves two steps', async () => {
      const s = await section('GR102', { teachers: ['teacher', 'edHead'], students: ['student', 'taHead'] });
      await fill(s, { student: 'B', taHead: 'A' }, 'edHead');
      const r1 = await submit(s);
      const c1 = await db.getCase(r1.caseId);
      assert.equal(await g.sheetEligible(c1, await user('edHead')), false, 'an editor who is no longer a teacher');
      assert.equal(await g.sheetEligible(c1, await user('taHead')), false, 'an enrolled student with the review right');
      await refused(decide('head', r1.caseId, 'return', ''), 'invalid_fields');
      mails.length = 0;
      await decide('head', r1.caseId, 'return', 'Check the project marks');
      let now = await sheet(s);
      assert.equal(now.status, 'open');
      assert.equal(now.returned.note, 'Check the project marks');
      assert.equal(now.returned.stepId, 'review');
      const back = mails.filter((m) => m.kind === 'letter' && m.to === ids.teacher);
      assert.equal(back.length, 1, 'the teacher is told');
      assert.doesNotMatch(back[0].text, /project marks/, 'the note stays in the page, not in the mail');
      const r2 = await submit(s);
      assert.equal((await sheet(s)).round, 2);
      await decide('both', r2.caseId);
      const c2 = await db.getCase(r2.caseId);
      assert.equal(await g.sheetEligible(c2, await user('both')), false, 'the reviewer is not the approver');
      await assert.rejects(decide('both', r2.caseId), (e) => [403, 404, 409].includes(e.status));
      await decide('registrar', r2.caseId, 'return', 'Wrong section');
      now = await sheet(s);
      assert.equal(now.status, 'open');
      assert.equal(now.returned.stepId, 'approve');
      assert.equal(now.deciders[ids.both], 'review');
      const r3 = await submit(s);
      const c3 = await db.getCase(r3.caseId);
      assert.equal(await g.sheetEligible(c3, await user('both')), true, 'the earlier reviewer may review again');
      await decide('both', r3.caseId);
      const c3b = await db.getCase(r3.caseId);
      assert.equal(await g.sheetEligible(c3b, await user('both')), false, 'but never approve');
      const t = await user('teacher');
      const out = await g.withdraw(t, s.id);
      assert.equal(out.sheet.status, 'open');
      assert.equal((await db.getCase(r3.caseId)).status, 'cancelled');
      await refused(g.withdraw(t, s.id), 'case_closed', 409);
      const r4 = await submit(s);
      const c4 = await db.getCase(r4.caseId);
      assert.equal(await g.sheetEligible(c4, await user('registrar')), false, 'the earlier approver may not review');
      assert.equal(await g.sheetEligible(c4, await user('head')), true);
      await g.withdraw(t, s.id);
    });

    await check('grades flow: proof is asked at every step even after an admin edits the flow to turn it off', async () => {
      const { DEFS } = require('../../server/lib/approvals/grades');
      const steps = DEFS.find((d) => d[0] === 'grades.sheet')[2].map((x) => ({ ...x, requireProof: false }));
      await db.saveWorkflowFlow({ type: 'grades.sheet', steps, updatedBy: ids.admin });
      try {
        const s = await section('GR103');
        await fill(s, { student: 'A', student2: 'B' });
        proofs.n = 0;
        const { caseId } = await submit(s);
        await decide('head', caseId);
        await decide('registrar', caseId);
        assert.equal(proofs.n, 3);
        assert.ok((await db.getCase(caseId)).steps.every((x) => x.requireProof === true));
      } finally {
        await db.saveWorkflowFlow({ type: 'grades.sheet', steps: null, updatedBy: ids.admin });
      }
    });

    await check('grades flow: with a release date the job publishes on the day; an entry, roster or seal changed after approval is never published and the sheet opens again', async () => {
      await db.saveCalendarEvent({ id: 'gr-release', termId: '2567-1', kind: 'grade_release', name: { en: 'Release', th: 'ประกาศผล' }, startsOn: isoDay(10), endsOn: isoDay(12), unitId: null });
      try {
        const approve = async (code) => {
          const s = await section(code);
          await fill(s, { student: 'B', student2: 'C' });
          const { caseId } = await submit(s);
          await decide('head', caseId);
          await decide('registrar', caseId);
          const now = await sheet(s);
          assert.equal(now.status, 'approved');
          assert.equal(now.releaseOn, isoDay(10));
          return s;
        };
        const due = async (s) => {
          const now = await sheet(s);
          await db.saveGradeSheet({ ...now, releaseOn: isoDay(-1) }, { expectedVersion: now.version });
        };
        const s4 = await approve('GR104');
        const s5 = await approve('GR105');
        const s6 = await approve('GR106');
        const s7 = await approve('GR107');
        assert.deepEqual(await g.releaseDue(), { published: 0, returned: 0 }, 'nothing before the day');
        await due(s4);
        const e5 = (await db.listGradeEntries(s5.id)).find((e) => e.userId === ids.student);
        const sh5 = await sheet(s5);
        await assert.rejects(db.saveGradeEntries(s5.id, { sheetVersion: sh5.version, items: [{ entry: { ...e5, letter: 'A' }, expectedVersion: e5.version }] }), (err) => err.code === 'SCX_CONFLICT');
        const opened = await db.saveGradeSheet({ ...sh5, status: 'open' }, { expectedVersion: sh5.version });
        await db.saveGradeEntries(s5.id, { sheetVersion: opened.version, items: [{ entry: { ...e5, letter: 'A' }, expectedVersion: e5.version }] });
        await db.saveGradeSheet({ ...opened, status: 'approved' }, { expectedVersion: opened.version });
        await due(s5);
        await db.setEnrollment({ sectionId: s6.id, userId: ids.taHead, status: 'enrolled', source: 'staff', by: 'check' });
        await due(s6);
        const sh7 = await sheet(s7);
        await db.saveGradeSheet({ ...sh7, releaseOn: isoDay(-1), signatures: sh7.signatures.map((x) => (x.step === 'approve' ? { ...x, by: ids.registrar2 } : x)) }, { expectedVersion: sh7.version });
        mails.length = 0;
        assert.deepEqual(await g.releaseDue(), { published: 1, returned: 3 });
        assert.equal((await sheet(s4)).status, 'published');
        assert.equal((await db.listGrades({ sectionId: s4.id })).length, 2);
        for (const s of [s5, s6, s7]) {
          const now = await sheet(s);
          assert.equal(now.status, 'open', s.id);
          assert.deepEqual([now.returned.stepId, now.returned.note], ['system', 'sheet_changed']);
          assert.equal((await db.listGrades({ sectionId: s.id })).length, 0, `${s.id} not published`);
        }
        assert.equal(mails.filter((m) => m.kind === 'letter' && m.to === ids.teacher).length, 3, 'the teacher is told of each sheet sent back');
      } finally {
        await db.deleteCalendarEvent('gr-release');
      }
    });

    await check('grades flow: two saves on one entry version: the second gets entry_changed and the first value stays; an entry save racing a submit is refused and the digest stays', async () => {
      const s = await section('GR108');
      const t = await user('teacher');
      await fill(s, { student: 'B', student2: 'B' });
      const v = await g.view(t, s.id);
      const ver = v.entries.find((e) => e.userId === ids.student).version;
      const [a, b] = await Promise.all([
        g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items: [{ userId: ids.student, version: ver, letter: 'A' }] }),
        g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items: [{ userId: ids.student, version: ver, letter: 'D' }] }),
      ]);
      assert.equal(a.results[0].ok, true);
      assert.deepEqual([b.results[0].ok, b.results[0].error], [false, 'entry_changed']);
      assert.equal((await db.listGradeEntries(s.id)).find((e) => e.userId === ids.student).letter, 'A');
      const before = await sheet(s);
      const { caseId } = await submit(s);
      const after = await sheet(s);
      const e = (await db.listGradeEntries(s.id)).find((x) => x.userId === ids.student2);
      await assert.rejects(db.saveGradeEntries(s.id, { sheetVersion: before.version, items: [{ entry: { ...e, letter: 'F' }, expectedVersion: e.version }] }), (err) => err.code === 'SCX_CONFLICT' && err.field === 'sheet');
      assert.equal((await db.listGradeEntries(s.id)).find((x) => x.userId === ids.student2).letter, 'B');
      assert.equal((await g.view(t, s.id)).currentDigest, after.digest);
      await g.withdraw(t, s.id);
      assert.ok(caseId);
    });

    await check('grades rights: a teacher reaches only own sections, a student only own grades, a viewer only own units; the admin, a paused account and an unconfirmed holder get nothing', async () => {
      const s = await section('GR109');
      const far = await section('GR109', { termId: '2567-2', teachers: ['teacherFar'], students: ['student3'], unitId: w.units.dept2.id });
      await refused(g.view(await user('teacher2'), s.id), 'not_found', 404);
      await refused(g.view(await user('teacher'), far.id), 'not_found', 404);
      await refused(g.view(await user('student'), s.id), 'not_found', 404);
      await refused(g.view(await user('admin'), s.id), 'not_found', 404);
      await refused(g.saveEntries(await user('admin'), s.id, { sheetVersion: 0, items: [{ userId: ids.student, version: 0, letter: 'A' }] }), 'not_found', 404);
      await refused(g.view(await user('registrar'), s.id), 'forbidden', 403);
      await refused(g.view(await user('nobody-at-all'), 'no|such|section'), 'not_found', 404);
      await refused(g.studentFor(await user('student'), ids.student2), 'not_found', 404);
      await refused(g.studentFor(await user('registrarOut'), ids.student), 'not_found', 404);
      await refused(g.studentFor(await user('admin'), ids.student), 'not_found', 404);
      await refused(g.studentFor(await user('teacher'), ids.student), 'not_found', 404);
      const seen = await g.studentFor(await user('registrar'), ids.student);
      assert.equal(seen.student.id, ids.student);
      const findIn = async (who, q) => (await g.findStudents(await user(who), new URLSearchParams({ q }))).students.map((x) => x.id);
      assert.ok((await findIn('registrar', 'Grade Student')).includes(ids.student), 'the student finder lists students in the unit');
      assert.ok(!(await findIn('registrar', 'Grade Student')).includes(ids.student3), 'and never one outside it');
      assert.ok(!(await findIn('registrarOut', 'Grade Student')).includes(ids.student));
      assert.deepEqual(await findIn('registrar', 'G'), [], 'two letters at least');
      await refused(g.findStudents(await user('teacher'), new URLSearchParams({ q: 'Grade' })), 'forbidden', 403);
      await refused(g.findStudents(await user('admin'), new URLSearchParams({ q: 'Grade' })), 'forbidden', 403);
      assert.ok((await g.myViews(await user('student'))).items.some((x) => x.viewer.name === 'Grade Registrar'), 'the student sees who looked');
      await refused(g.me(await user('teacher')), 'forbidden', 403);
      await refused(g.distribution(await user('teacher'), new URLSearchParams('termId=2567-1')), 'forbidden', 403);
      await refused(g.distribution(await user('registrarOut'), new URLSearchParams(`termId=2567-1&unitId=${w.units.dept.id}`)), 'not_found', 404);
      const dist = await g.distribution(await user('registrar'), new URLSearchParams('termId=2567-1'));
      assert.ok(dist.sections.some((x) => x.courseCode === 'GR101'));
      assert.ok(!dist.sections.some((x) => ['GR105', 'GR106', 'GR108'].includes(x.courseCode)), 'unpublished sheets are not counted');
      const admin = await user('admin');
      for (const k of ['grades.enter', 'grades.review', 'grades.approve', 'grades.view', 'grades.manage']) assert.equal(w.access.can(admin, k), false, `admin ${k}`);
      assert.equal((await g.session(admin)).office, false);
      const fresh = (await db.createUser({ studentId: 'grnew1', email: 'grnew1@example.org', name: 'New Teacher', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.units.dept.id, roles: [{ roleId: 'teacher', scopeUnitId: w.units.dept.id }] })).id;
      await w.access.reload(db);
      await db.saveSection({ ...s, teacherIds: [ids.teacher, fresh] });
      assert.equal(await g.rights.canEnter(await user(fresh), await db.getSection(s.id)), true, 'grades.enter needs no confirmation');
      const freshHead = (await db.createUser({ studentId: 'grnew2', email: 'grnew2@example.org', name: 'New Head', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: w.units.dept.id, roles: [{ roleId: 'department_head', scopeUnitId: w.units.dept.id }, { roleId: 'registrar', scopeUnitId: w.units.dept.id }] })).id;
      await w.access.reload(db);
      const newHead = await user(freshHead);
      for (const k of ['grades.review', 'grades.approve', 'grades.view', 'grades.manage']) assert.equal(w.access.can(newHead, k, { unitId: w.units.dept.id }), false, `a new holder of ${k} waits for a confirmation`);
      await refused(g.view(newHead, s.id), 'not_found', 404);
      await refused(g.studentFor(newHead, ids.student), 'not_found', 404);
      assert.equal((await g.session(newHead)).office, false);
      await db.saveSection({ ...s, teacherIds: [ids.teacher] });
      const t = await user('teacher');
      assert.equal(await g.rights.canEnter(t, s), true);
      w.access.useHolds((u) => (u && u.id === ids.teacher ? Date.now() + 3600e3 : 0));
      try {
        assert.equal(await g.rights.canEnter(t, s), false, 'a paused teacher');
        await refused(g.view(t, s.id), 'not_found', 404);
        const mine = await g.me(await user('student'));
        assert.ok(mine.terms.length > 0);
      } finally {
        w.access.useHolds(() => 0);
      }
      w.access.useHolds((u) => (u && u.id === ids.student ? Date.now() + 3600e3 : 0));
      try {
        assert.ok((await g.me(await user('student'))).terms.flatMap((x) => x.rows).length > 0, 'a paused student still sees own grades');
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('grades lock hook: a locked row has no letter and leaves every GPA figure; a failing hook locks; a hook whose feature is off unlocks; staff views are not locked', async () => {
      const s = await section('GR110', { students: ['student'] });
      await publish(s, { student: 'D' });
      const student = await user('student');
      const open = await g.me(student);
      const openRow = open.terms.flatMap((x) => x.rows).find((r) => r.courseCode === 'GR110');
      assert.equal(openRow.letter, 'D');
      const link = { href: '/evaluation', label: { en: 'Evaluate your courses', th: 'ประเมินรายวิชา' } };
      L.useLock({ key: 'check.fake', feature: 'evaluationCheck', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === s.id)), link });
      try {
        const locked = await g.me(student);
        const rows = locked.terms.flatMap((x) => x.rows);
        const row = rows.find((r) => r.courseCode === 'GR110');
        assert.deepEqual([row.letter, row.points, row.locked], [null, null, true]);
        assert.doesNotMatch(JSON.stringify(locked.terms), /"D"/, 'the locked letter is nowhere in /me');
        assert.deepEqual(locked.lockLink, link);
        const term = locked.terms.find((x) => x.termId === '2567-1');
        assert.equal(term.state, 'not_calculated');
        assert.equal(locked.overall.register, open.overall.register, 'still registered');
        assert.equal(locked.overall.ca, open.overall.ca - 3);
        assert.equal(locked.overall.earn, open.overall.earn - 3);
        assert.equal(locked.overall.gp, open.overall.gp - 3);
        const self = await g.resultsFor(student, student);
        assert.equal(self.gpax, locked.overall.gpa);
        assert.equal(self.creditsCounted, locked.overall.ca);
        const staff = await g.studentFor(await user('registrar'), ids.student);
        assert.equal(staff.terms.flatMap((x) => x.rows).find((r) => r.courseCode === 'GR110').letter, 'D', 'staff view is not locked');
        assert.equal((await g.resultsFor(await user('registrar'), student)).gpax, open.overall.gpa);
        const grade = (await db.listGrades({ sectionId: s.id }))[0];
        await refused(g.appeal(student, { gradeId: grade.id, reason: 'Please check' }), 'not_found', 404);
        w.off.add('evaluationCheck');
        assert.equal((await g.me(student)).terms.flatMap((x) => x.rows).find((r) => r.courseCode === 'GR110').letter, 'D', 'hook off = unlocked');
        w.off.delete('evaluationCheck');
        L.useLock({ key: 'check.fake', locked: async () => { throw new Error('down'); }, link });
        const warn = console.warn;
        console.warn = () => {};
        try {
          const failing = await g.me(student);
          assert.ok(failing.terms.flatMap((x) => x.rows).every((r) => r.locked), 'a throw locks every section asked');
        } finally {
          console.warn = warn;
        }
        L.useLock({ key: 'check.fake', locked: async () => ['not', 'a', 'set'] });
        console.warn = () => {};
        try {
          assert.ok((await g.me(student)).terms.flatMap((x) => x.rows).every((r) => r.locked), 'a bad answer locks');
        } finally {
          console.warn = warn;
        }
      } finally {
        L.dropLock('check.fake');
      }
      assert.equal((await g.me(student)).terms.flatMap((x) => x.rows).find((r) => r.courseCode === 'GR110').letter, 'D');
    });

    await check('grades change: one open change per grade, approval through review, dean and registrar applies every item; a grade changed meanwhile makes it stale and nothing is applied', async () => {
      const s = await section('GR111');
      const t = await user('teacher');
      await refused(g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'A', reason: 'x' }] }, { prove }), 'not_published', 409);
      const list = await publish(s, { student: 'C', student2: 'D' });
      const byUser = new Map(list.map((x) => [x.userId, x]));
      await refused(g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'W', reason: 'x' }] }, { prove }), 'letter_not_allowed');
      await refused(g.createChange(await user('teacher2'), { sectionId: s.id, items: [{ userId: ids.student, to: 'B', reason: 'x' }] }, { prove }), 'not_found', 404);
      proofs.n = 0;
      const { change } = await g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'B', reason: 'Marking error' }, { userId: ids.student2, to: 'C', reason: 'Marking error' }] }, { prove });
      assert.equal(proofs.n, 1);
      await refused(g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'A', reason: 'again' }] }, { prove }), 'change_open', 409);
      const c = await db.getCase(change.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['changeId', 'count', 'digest']);
      await decide('head', change.caseId);
      await decide('dean', change.caseId);
      await assert.rejects(decide('head', change.caseId), (e) => e.status === 403 || e.status === 409);
      await decide('registrar', change.caseId);
      assert.equal((await db.getGradeChange(change.id)).status, 'applied');
      assert.equal((await db.getGrade(byUser.get(ids.student).id)).letter, 'B');
      assert.equal((await db.getGrade(byUser.get(ids.student2).id)).letter, 'C');
      assert.equal((await db.getGrade(byUser.get(ids.student).id)).points, 3);
      const view = await g.changeView(t, change.id);
      assert.equal(view.change.items[0].from !== undefined, true, 'the teacher sees from and to');
      await refused(g.changeView(await user('student2'), change.id), 'not_found', 404);

      const second = (await g.createChange(t, { sectionId: s.id, items: [{ userId: ids.student, to: 'A', reason: 'Re-marked' }, { userId: ids.student2, to: 'B', reason: 'Re-marked' }] }, { prove })).change;
      await decide('head', second.caseId);
      await decide('dean', second.caseId);
      const g2 = await db.getGrade(byUser.get(ids.student2).id);
      await db.updateGrade(g2.id, { letter: 'C' }, { expectedVersion: g2.version });
      await refused(decide('registrar', second.caseId), 'grade_changed', 409);
      const cs = await db.getCase(second.caseId);
      await g.changeDecided({ ...cs, status: 'approved', steps: cs.steps.map((x) => ({ ...x, status: 'done', decisions: x.decisions.length ? x.decisions : [{ by: ids.registrar, action: 'approve', at: new Date().toISOString() }] })) });
      assert.equal((await db.getGradeChange(second.id)).status, 'stale');
      assert.equal((await db.getGrade(byUser.get(ids.student).id)).letter, 'B', 'nothing applied');
    });

    await check('grades appeal: within the appeal days once per grade; the section teacher decides without proof; a rejection note shows to the student; a late appeal is refused', async () => {
      const s = await section('GR112');
      const [ga, gb] = await publish(s, { student: 'C', student2: 'D' });
      const mine = ga.userId === ids.student ? ga : gb;
      const theirs = ga.userId === ids.student ? gb : ga;
      const student = await user('student');
      await refused(g.appeal(student, { gradeId: theirs.id, reason: 'Not mine' }), 'not_found', 404);
      await refused(g.appeal(student, { gradeId: mine.id, reason: '' }), 'invalid_fields');
      const { appeal } = await g.appeal(student, { gradeId: mine.id, reason: 'Please re-check question 4' });
      await refused(g.appeal(student, { gradeId: mine.id, reason: 'Again' }), 'appeal_open', 409);
      const c = await db.getCase(appeal.caseId);
      assert.deepEqual(c.steps[0].assignees, [ids.teacher]);
      proofs.n = 0;
      await decide('teacher', appeal.caseId, 'reject', 'The marks are right');
      assert.equal(proofs.n, 0);
      const row = (await g.me(student)).terms.flatMap((x) => x.rows).find((r) => r.gradeId === mine.id);
      assert.deepEqual([row.appeal.status, row.appeal.note], ['rejected', 'The marks are right']);
      const other = await user('student2');
      await db.updateGrade(theirs.id, { publishedAt: new Date(Date.now() - 15 * DAY).toISOString() }, { expectedVersion: theirs.version });
      await refused(g.appeal(other, { gradeId: theirs.id, reason: 'Late' }), 'appeal_window_closed', 409);
    });

    await check('grades import: earlier results wait for another grades.approve holder, the importer cannot approve, duplicates are reported and the rest kept', async () => {
      const registrar = await user('registrar');
      const rows = [
        { userId: ids.student, termId: '2567-2', courseCode: 'GR113', credits: 3, letter: 'B+' },
        { userId: ids.student2, termId: '2567-2', courseCode: 'GR113', credits: 3, letter: 'A' },
      ];
      await db.createGrades([{ id: 'gr_dup_seed_0001', userId: ids.student2, termId: '2567-2', sectionId: null, courseCode: 'GR113', courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter: 'C', points: 2, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null }]);
      const change = await g.startImport(registrar, rows, { unitId: w.units.fac.id });
      await assert.rejects(decide('registrar', change.caseId), (e) => e.status === 403);
      assert.equal(await g.changeEligible(await db.getCase(change.caseId), await user('registrarOut')), false);
      proofs.n = 0;
      await decide('registrar2', change.caseId);
      assert.equal(proofs.n, 1);
      const got = await db.listGrades({ termId: '2567-2', courseCode: 'GR113' });
      assert.deepEqual(got.map((x) => [x.userId, x.letter, x.source]).sort(), [[ids.student, 'B+', 'import'], [ids.student2, 'C', 'import']].sort());
      const saved = await db.getGradeChange(change.id);
      assert.equal(saved.status, 'applied');
    });

    await check('grades I to F: the daily job changes I to F after the days or after the next regular term, warns teachers once a week before, and does nothing when turned off', async () => {
      const s = await section('GR101', { termId: '2567-2', students: ['student', 'student2'] });
      const [a, b] = await publish(s, { student: 'I', student2: 'I' });
      const byUser = new Map([a, b].map((x) => [x.userId, x]));
      const cfg = S.settingsOf(w.settings);
      S.saveSettings(w.settings, { ...cfg, incomplete: { toF: false, deadline: 'days', days: 7 } });
      await db.updateGrade(byUser.get(ids.student).id, { publishedAt: new Date(Date.now() - 10 * DAY).toISOString() }, { expectedVersion: 1 });
      assert.deepEqual(await g.incompleteJob(), { skipped: 'off' });
      assert.equal((await db.getGrade(byUser.get(ids.student).id)).letter, 'I');
      S.saveSettings(w.settings, { ...cfg, incomplete: { toF: true, deadline: 'days', days: 14 } });
      mails.length = 0;
      const out = await g.incompleteJob();
      assert.equal(out.changed, 0);
      assert.ok(out.reminded >= 1, 'the teacher is warned a week before');
      assert.equal((await g.incompleteJob()).reminded, 0, 'once');
      S.saveSettings(w.settings, { ...cfg, incomplete: { toF: true, deadline: 'days', days: 7 } });
      const fired = await g.incompleteJob();
      assert.equal(fired.changed, 1);
      const changed = await db.getGrade(byUser.get(ids.student).id);
      assert.deepEqual([changed.letter, changed.points, changed.source, changed.earn], ['F', 0, 'incomplete', false]);
      assert.equal((await db.getGrade(byUser.get(ids.student2).id)).letter, 'I', 'the other still has time');
      assert.ok((await db.listGradeAudit({ userId: ids.student })).some((r) => r.by === 'system' && r.to === 'F'));
      assert.ok(mails.some((m) => m.to === ids.student), 'the student is told');
      const t1 = await section('GR114', { termId: '2567-1', students: ['student2'] });
      const [early] = await publish(t1, { student2: 'I' });
      S.saveSettings(w.settings, { ...cfg, incomplete: { toF: true, deadline: 'next_term_end', days: 120 } });
      await g.incompleteJob();
      assert.equal((await db.getGrade(early.id)).letter, 'F', 'the next regular term (2567-2) ended');
      assert.equal((await db.getGrade(byUser.get(ids.student2).id)).letter, 'I', 'the summer term is not the next regular term');
      S.saveSettings(w.settings, cfg);
    });

    await check('grades off: the service is gone, jobs skip, import types are hidden, the data stays and comes back when on again', async () => {
      const count = (await db.listGrades({ userId: ids.student })).length;
      off.add('grades');
      try {
        assert.equal(g.on(), false);
        const imports = require('../../server/lib/imports');
        require('../../server/lib/grades/imports');
        for (const k of ['grade-scores', 'grade-letters', 'grades-history', 'grades-published']) assert.equal(imports.getType(k).feature, 'grades', k);
        assert.equal(await engine.decide('no-such-case', await user('head'), {}).catch((e) => e.status), 404);
        const records = await g.resultsFor(await user('student'), await user('student'));
        assert.equal(records, null, 'record fields fall back to the stored values');
      } finally {
        off.delete('grades');
      }
      assert.equal(g.on(), true);
      assert.equal((await db.listGrades({ userId: ids.student })).length, count);
    });
  } finally {
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

async function gradeHttpChecks({ check, call, signIn, signOut }) {
  const ROUTES = [
    ['GET', '/api/grades/me'], ['GET', '/api/grades/me/scores?termId=2569-2'], ['GET', '/api/grades/me/plan'], ['GET', '/api/grades/me/views'], ['POST', '/api/grades/me/appeals'],
    ['GET', '/api/grades/sections'], ['GET', '/api/grades/sheets/x'], ['PUT', '/api/grades/sheets/x'], ['PUT', '/api/grades/sheets/x/entries'], ['POST', '/api/grades/sheets/x/submit'],
    ['POST', '/api/grades/sheets/x/withdraw'], ['POST', '/api/grades/changes'], ['GET', '/api/grades/changes'], ['GET', '/api/grades/changes/x'], ['POST', '/api/grades/changes/x/withdraw'],
    ['GET', '/api/grades/tracker'], ['POST', '/api/grades/tracker/remind'], ['GET', '/api/grades/reports/distribution?termId=2569-2'], ['GET', '/api/grades/students?q=ab'], ['GET', '/api/grades/students/x'], ['GET', '/api/grades/audit'],
    ['GET', '/api/admin/grades/settings'], ['POST', '/api/admin/grades/settings'],
  ];
  const turn = async (on) => {
    await signIn('admin', 'scholaryx-admin');
    const r = await call('POST', '/api/admin/features', { body: { changes: { grades: on }, password: 'scholaryx-admin' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };

  await check('grades http: answers are no-store; a student reads own results, the admin gets no grade right, out of scope is 404, the session tells the menus', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const me = await call('GET', '/api/grades/me');
    assert.equal(me.status, 200, JSON.stringify(me.data));
    assert.match(String(me.headers.get('cache-control') || ''), /no-store/);
    assert.ok(Array.isArray(me.data.terms) && me.data.overall && Array.isArray(me.data.scale));
    const session = await call('GET', '/api/me');
    assert.equal(session.data.grades.own, true);
    assert.equal((await call('GET', '/api/grades/students/u-demo-staff')).status, 404);
    assert.equal((await call('GET', '/api/admin/grades/settings')).status, 403);
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('GET', '/api/grades/me')).status, 403);
    assert.equal((await call('GET', '/api/grades/students/u-demo-student')).status, 404);
    assert.equal((await call('GET', '/api/grades/students?q=demo')).status, 403, 'the admin cannot search students for grades');
    assert.equal((await call('GET', '/api/admin/grades/settings')).status, 403, 'the admin holds no grade right');
    const settings = await call('POST', '/api/admin/grades/settings', { body: { appealDays: 1, password: 'scholaryx-admin' } });
    assert.equal(settings.status, 403);
    const s = await call('GET', '/api/me');
    assert.equal(s.data.grades.office, false);
    assert.equal(s.data.grades.own, false);
  });

  await check('grades http: with the system off every grade route is 404 before sign-in checks, the session has no grades block, and all is back when on', async () => {
    await turn(false);
    try {
      signOut();
      for (const [m, p] of ROUTES) {
        const r = await call(m, p, { body: m === 'GET' ? undefined : {} });
        assert.equal(r.status, 404, `${m} ${p} signed out: ${r.status}`);
      }
      await signIn('64000001', 'scholaryx-demo');
      for (const [m, p] of ROUTES) assert.equal((await call(m, p, { body: m === 'GET' ? undefined : {} })).status, 404, `${m} ${p}`);
      assert.equal((await call('GET', '/api/me')).data.grades, undefined);
      const types = await call('GET', '/api/imports/types');
      if (types.status === 200) assert.ok(!JSON.stringify(types.data).includes('grade'), 'no grade import types');
    } finally {
      await turn(true);
    }
    await signIn('64000001', 'scholaryx-demo');
    assert.equal((await call('GET', '/api/grades/me')).status, 200);
  });
}

module.exports = { gradeFlowChecks, gradeHttpChecks, gradeWorld };
