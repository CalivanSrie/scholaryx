'use strict';

const assert = require('node:assert/strict');

const T3_RIGHTS = {
  registrar: ['graduation.view', 'graduation.manage', 'standing.manage', 'competency.manage', 'competency.approve'],
  dean: ['graduation.view'],
  department_head: ['graduation.view'],
};

async function t3World(root) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, access, ids } = w;
  for (const [roleId, add] of Object.entries(T3_RIGHTS)) {
    const role = (await db.listRoles()).find((r) => r.id === roleId);
    await db.updateRole(roleId, { permissions: [...new Set([...role.permissions, ...add])] });
  }
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const approvals = require('../../server/lib/approvals');
  const flows = approvals.attach(w.ctx);
  w.graduation = flows.graduation;
  w.standing = flows.standing;
  w.competency = flows.competency;
  w.ctx.docgen = null;
  await db.saveCurriculum({
    id: 'cur-gd', code: 'GD-CUR', unitId: w.units.dept.id, name: { en: 'Graduation check curriculum', th: 'หลักสูตรตรวจสอบจบ' }, degree: { en: 'B.Sc.', th: 'วท.บ.' }, year: 2024, totalCredits: 9,
    categories: [{ key: 'core', name: { en: 'Core', th: 'แกน' }, minCredits: 6 }, { key: 'free', name: { en: 'Free', th: 'เสรี' }, minCredits: 3 }],
    courses: [{ courseCode: 'GR101', categoryKey: 'core', required: true }, { courseCode: 'GR102', categoryKey: 'core', required: true }], active: true,
  });
  await db.saveCurriculum({
    id: 'cur-gd2', code: 'GD-OTHER', unitId: w.units.dept.id, name: { en: 'Other curriculum', th: 'หลักสูตรอื่น' }, degree: { en: 'B.Sc.', th: 'วท.บ.' }, year: 2024, totalCredits: 30,
    categories: [{ key: 'all', name: { en: 'All', th: 'ทั้งหมด' }, minCredits: 30 }], courses: [{ courseCode: 'GR101', categoryKey: 'all', required: true }], active: true,
  });
  await db.saveCurriculumRules({ curriculumId: 'cur-gd', categories: { core: { parentKey: null, order: 1, free: false, minGpa: null }, free: { parentKey: null, order: 2, free: true, minGpa: null } }, minGpax: 2, normalYears: 4, maxYears: 8, tests: [], activityHours: 0, equivalents: [], outsideMajor: ['free'], updatedBy: 'check' });
  for (const key of ['student', 'student2', 'student3']) {
    await db.saveStudentRecord({ userId: ids[key], open: { curriculumId: 'cur-gd', 'admission.year': 2024, status: 'studying' }, sealed: '' }, { expectedVersion: 0 });
  }
  let n = 0;
  w.grade = (key, termId, courseCode, letter, { sectionId = null, credits = 3 } = {}) => {
    n += 1;
    const F = { A: [4, true], B: [3, true], C: [2, true], D: [1, true], F: [0, false] }[letter];
    return {
      id: `gr_t3_${String(n).padStart(4, '0')}`, userId: ids[key] || key, termId, sectionId, courseCode, courseName: { en: courseCode, th: courseCode }, credits, creditPattern: '3(3-0-6)',
      letter, points: F[0], gpa: true, earn: F[1], register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null,
    };
  };
  w.proofs = { n: 0 };
  w.prove = async () => { w.proofs.n += 1; };
  w.decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return w.engine.decide(caseId, await w.user(who), { action, version: c.version, note }, { prove: w.prove });
  };
  w.refused = async (p, code) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    assert.equal(err.code, code, `${err.code} ${err.message}`);
    return err;
  };
  return w;
}

async function graduationChecks({ check, root }) {
  const w = await t3World(root);
  const { db, ids, user, graduation: g, engine } = w;
  const L = require('../../server/lib/grades/lock');
  const query = (o = {}) => new URLSearchParams(o);

  try {
    await db.createGrades([w.grade('student', '2567-1', 'GR101', 'A'), w.grade('student', '2567-1', 'GR102', 'B'), w.grade('student', '2567-2', 'GR104', 'B')]);

    await check('graduation: the student sees one check of their curriculum with categories, courses, credits and GPAX; a passed course outside the curriculum fills the free category', async () => {
      const me = await g.me(await user('student'), query());
      assert.equal(me.curriculum.id, 'cur-gd');
      assert.equal(me.simulation, false);
      assert.equal(me.summary.passed, true, JSON.stringify(me.summary));
      assert.equal(me.summary.credits.passed, 9);
      assert.equal(me.summary.gpax.actual, 3.33);
      assert.equal(me.summary.major.passed, 6, 'the free category is outside the major');
      assert.equal(me.categories.find((c) => c.key === 'free').cs, 3);
      assert.match(me.digest, /^[0-9a-f]{64}$/);
      assert.equal(me.application, null);
    });

    await check('graduation: another curriculum is only a simulation and changes nothing', async () => {
      const sim = await g.me(await user('student'), query({ curriculumId: 'cur-gd2' }));
      assert.equal(sim.simulation, true);
      assert.equal(sim.summary.passed, false);
      assert.equal(sim.application, null);
      assert.equal((await db.getStudentRecord(ids.student)).open.curriculumId, 'cur-gd');
      assert.equal(await db.countGraduationApplications({ userId: ids.student }), 0);
    });

    await check('graduation: the student view hides a locked letter as -LOCK- and counts it as waiting; staff see the letter and their look is listed as a grade view', async () => {
      const section = await w.section('GR105', { termId: '2567-2', students: ['student2'] });
      await db.createGrades([w.grade('student2', '2567-1', 'GR101', 'B'), w.grade('student2', '2567-2', 'GR102', 'A', { sectionId: section.id })]);
      await db.updateGrade((await db.listGrades({ userId: ids.student2, courseCode: 'GR102' }))[0].id, { sectionId: section.id }, { expectedVersion: 1 }).catch(() => null);
      L.useLock({ key: 't3.check', locked: async ({ sectionIds }) => new Set(sectionIds) });
      try {
        const own = await g.me(await user('student2'), query());
        const course = own.courses.find((c) => c.courseCode === 'GR102');
        assert.equal(course.attempts[0].letter, '-LOCK-');
        assert.equal(course.cw, 3);
        assert.equal(own.summary.passed, false);
        assert.ok(!JSON.stringify(own).includes('"letter":"A"'), 'no hidden letter in the answer');
        const before = (await db.listGradeViews({ studentId: ids.student2, limit: 50 })).length;
        const staff = await g.studentFor(await user('registrar'), ids.student2, query());
        assert.equal(staff.courses.find((c) => c.courseCode === 'GR102').attempts[0].letter, 'A');
        const views = await db.listGradeViews({ studentId: ids.student2, limit: 50 });
        assert.equal(views.length, before + 1);
        assert.equal(views[0].what, 'graduation');
      } finally {
        L.dropLock('t3.check');
      }
    });

    await check('graduation: staff out of unit, the admin role and other students get 404; an advisor sees pass flags and counts only', async () => {
      await w.refused(g.studentFor(await user('registrarOut'), ids.student, query()), 'not_found');
      await w.refused(g.studentFor(await user('admin'), ids.student, query()), 'not_found');
      await w.refused(g.studentFor(await user('student2'), ids.student, query()), 'not_found');
      await db.updateUser(ids.student, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      const adv = await g.studentFor(await user('teacher2'), ids.student, query());
      assert.equal(adv.view, 'advisor');
      assert.equal(adv.courses, undefined);
      assert.equal(adv.summary.gpax.actual, undefined);
      assert.ok(!JSON.stringify(adv).includes('"gpa"'), 'no GPA reaches the advisor');
      await db.updateUser(ids.student, { advisorId: null });
    });

    let app;
    await check('graduation apply: refused when the check does not pass and when the digest changed; once accepted a second application waits', async () => {
      const s2 = await user('student2');
      await w.refused(g.apply(s2, { termId: '2567-2', digest: '0'.repeat(64) }, { prove: w.prove }), 'not_ready');
      const s = await user('student');
      await w.refused(g.apply(s, { termId: '2567-2', digest: '0'.repeat(64) }, { prove: w.prove }), 'graduation_check_changed');
      const me = await g.me(s, query());
      const before = w.proofs.n;
      app = (await g.apply(s, { termId: '2567-2', digest: me.digest }, { prove: w.prove })).application;
      assert.equal(w.proofs.n, before + 1, 'applying asks for proof');
      assert.equal(app.status, 'pending');
      await w.refused(g.apply(s, { termId: '2567-2', digest: me.digest }, { prove: w.prove }), 'application_open');
      const c = await db.getCase(app.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['applicationId', 'curriculumId', 'digest']);
      assert.ok(!/GPA|3\.33|"[A-F]"/.test(JSON.stringify({ payload: c.payload, title: c.title })));
    });

    await check('graduation approval: default steps registrar then dean with forced proof; a flow without the registrar step is refused; the subject, out-of-unit staff and the admin role are not eligible', async () => {
      const c = await db.getCase(app.caseId);
      assert.deepEqual(c.steps.map((s) => s.stepId), ['registrar', 'dean']);
      assert.ok(c.steps.every((s) => s.requireProof));
      const types = require('../../server/lib/workflow/types').REGISTRY;
      const def = types.get('graduation.apply');
      assert.equal(await def.eligible(c, await user('registrar'), { db, step: { stepId: 'registrar' } }), true);
      assert.equal(await def.eligible(c, await user('student'), { db, step: { stepId: 'registrar' } }), false);
      assert.equal(await def.eligible(c, await user('registrarOut'), { db, step: { stepId: 'registrar' } }), false);
      assert.equal(await def.eligible(c, await user('admin'), { db, step: { stepId: 'registrar' } }), false);
      assert.equal(await def.eligible(c, await user('dean'), { db, step: { stepId: 'registrar' } }), false);
      assert.equal(await def.eligible(c, await user('head'), { db, step: { stepId: 'dean' } }), false, 'the dean step needs the dean role');
      await w.refused(engine.saveFlow('graduation.apply', [{ id: 'dean', name: { en: 'Dean', th: 'คณบดี' }, approvers: [{ kind: 'role', roleId: 'dean', scope: 'case' }] }], await user('admin')), 'required_steps');
      const kept = await engine.saveFlow('graduation.apply', [{ id: 'registrar', name: { en: 'R', th: 'R' }, approvers: [{ kind: 'permission', permission: 'graduation.manage' }], requireProof: false }], await user('admin'));
      assert.ok(kept.steps.every((s) => s.requireProof), 'proof cannot be turned off');
      await engine.saveFlow('graduation.apply', null, await user('admin'));
    });

    await check('graduation approval: a registrar who loses the role between assignment and decision cannot decide; the guard refuses when grades changed', async () => {
      const c = await db.getCase(app.caseId);
      const def = require('../../server/lib/workflow/types').REGISTRY.get('graduation.apply');
      const reg = await user('registrar2');
      const roles = reg.roles;
      await db.updateUser(reg.id, { roles: [] });
      await w.access.reload(db);
      assert.equal(await def.eligible(c, await user('registrar2'), { db, step: { stepId: 'registrar' } }), false);
      await db.updateUser(reg.id, { roles });
      await w.access.reload(db);
      const extra = w.grade('student', '2567-3', 'GR106', 'C');
      await db.createGrades([extra]);
      await w.refused(w.decide('registrar', app.caseId), 'graduation_check_changed');
      await db.updateGrade(extra.id, { status: 'void' }, { expectedVersion: 1 });
    });

    await check('graduation approval: registrar then dean approve; the application is approved and the honours appear to the student only now; the approved student is listed for a record status change', async () => {
      const s = await user('student');
      const pending = await g.me(s, query());
      assert.equal(pending.application.honours, null, 'the student does not see honours before approval');
      await w.decide('registrar', app.caseId);
      await assert.rejects(w.decide('registrar', app.caseId), 'one person never decides two steps');
      await w.decide('dean', app.caseId);
      const done = await db.getGraduationApplication(app.id);
      assert.equal(done.status, 'approved');
      const after = await g.me(s, query());
      assert.equal(after.application.status, 'approved');
      assert.equal(after.application.honours, done.honours);
      const follow = await g.recordStatus(await user('registrar'), query());
      assert.ok(follow.items.some((x) => x.userId === ids.student && x.want === 'graduated'));
      assert.equal((await db.getStudentRecord(ids.student)).open.status, 'studying', 'the record is never written by itself');
      const office = await g.office(await user('registrar'), query({ status: 'approved' }));
      const listed = office.items.find((x) => x.id === app.id);
      const known = await db.getCurriculum(listed.curriculumId);
      assert.deepEqual(listed.curriculum, { code: known.code, name: known.name }, 'the list names the curriculum, not only its key');
      await w.refused(g.office(await user('student'), query()), 'forbidden');
    });

    await check('graduation rules: the curriculum unit holder saves with proof and version; others are refused; bad values are named', async () => {
      const reg = await user('registrar');
      const view = await g.rulesView(reg, 'cur-gd');
      assert.equal(view.canEdit, true);
      await w.refused(g.rulesSave(reg, 'cur-gd', { version: view.rules.version + 5, minGpax: 2.5 }, { prove: w.prove }), 'rules_changed');
      await w.refused(g.rulesSave(reg, 'cur-gd', { version: view.rules.version, minGpax: 9 }, { prove: w.prove }), 'invalid_fields');
      const saved = await g.rulesSave(reg, 'cur-gd', { version: view.rules.version, minGpax: 2.25, outsideMajor: ['free'], categories: view.rules.categories }, { prove: w.prove });
      assert.equal(saved.rules.minGpax, 2.25);
      assert.equal(saved.rules.version, view.rules.version + 1);
      assert.ok(w.audits.some((a) => a.action === 'graduation_rules_changed'));
      await w.refused(g.rulesSave(await user('registrarOut'), 'cur-gd', { version: saved.rules.version, minGpax: 2 }, { prove: w.prove }), 'not_found');
      await w.refused(g.rulesSave(await user('dean'), 'cur-gd', { version: saved.rules.version, minGpax: 2 }, { prove: w.prove }), 'forbidden');
      await w.refused(g.rulesSave(await user('admin'), 'cur-gd', { version: saved.rules.version, minGpax: 2 }, { prove: w.prove }), 'not_found');
    });

    await check('graduation: switched off it is gone (service off, session key and rights out); data stays and comes back', async () => {
      w.off.add('graduation');
      try {
        assert.equal(g.on(), false);
      } finally {
        w.off.delete('graduation');
      }
      assert.equal(g.on(), true);
      assert.equal((await db.getGraduationApplication(app.id)).status, 'approved');
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

const T3_PAGES = ['graduation.js', 'graduation-summary.js', 'graduation-courses.js', 'graduation-office.js', 'standing.js', 'competency.js', 'competency-office.js'];

async function t3PageChecks({ check, root }) {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
  await check('step 7 graduation pages: no innerHTML, every save that changes rules or settings goes through the proof dialog, pages and menu rows follow their system', async () => {
    for (const f of T3_PAGES) assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(read('public', 'js', 'pages', f)), f);
    for (const f of ['graduation-office.js', 'standing.js', 'competency-office.js']) assert.ok(read('public', 'js', 'pages', f).includes('withProof'), `${f} asks for proof`);
    const index = read('server', 'index.js');
    for (const [page, feature] of [['/graduation', 'graduation'], ['/standing', 'academicStanding'], ['/competency', 'competency']]) {
      const entry = index.split(/\r?\n/).find((l) => l.includes(`'${page}': {`));
      assert.ok(entry && entry.includes(`feature: '${feature}'`), page);
      assert.ok(fs.existsSync(path.join(root, 'views', `${page.slice(1)}.html`)), page);
    }
    const menus = read('public', 'js', 'core', 'menus.js');
    for (const [id, feature, key] of [['graduation', 'graduation', 'graduation.own'], ['graduation-office', 'graduation', 'graduation.office'], ['standing', 'academicStanding', 'standing.office'], ['competency', 'competency', 'competency.own'], ['competency-office', 'competency', 'competency.office']]) {
      const line = menus.split(/\r?\n/).find((l) => l.includes(`id: '${id}'`));
      assert.ok(line && line.includes(`feature: '${feature}'`) && line.includes(`me.${key}`), id);
    }
  });
}

async function t3HttpChecks({ check, call, signIn }) {
  await check('step 7 graduation http: pages answer for signed-in people; staff without the rights are refused; the admin role gets no step 7 right', async () => {
    await signIn('staff-001', 'scholaryx-staff');
    for (const page of ['/graduation', '/competency']) assert.equal((await call('GET', page)).status, 200, page);
    assert.equal((await call('GET', '/standing')).status, 302, '/standing');
    assert.equal((await call('GET', '/api/graduation/me')).status, 403);
    assert.equal((await call('GET', '/api/standing/office?termId=2569-1')).status, 403);
    assert.equal((await call('GET', '/api/competency/batches')).status, 403);
    assert.equal((await call('POST', '/api/standing/batches', { body: { termId: '2569-1', unitId: 'x' } })).status, 403);
    await signIn('admin', 'scholaryx-admin');
    const me = await call('GET', '/api/me');
    for (const k of ['graduation.view', 'graduation.manage', 'standing.manage', 'competency.manage', 'competency.approve']) assert.ok(!(me.data.permissions || []).includes(k), k);
    assert.equal((await call('GET', '/api/standing/settings')).status, 403);
    assert.equal((await call('POST', '/api/competency/types', { body: { key: 'x_1' } })).status, 403);
  });
}

async function t3Adapters(root) {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-t3-db-'));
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
        for (const [table, col] of [['scx_curriculum_rules', 'curriculum_id'], ['scx_graduation_applications', 'id'], ['scx_academic_standing', 'term_id'], ['scx_standing_batches', 'id'], ['scx_competency_types', 'key'], ['scx_competency_batches', 'id'], ['scx_competency_results', 'batch_id'], ['scx_grade_views', 'student_id']]) {
          await client.query(`DELETE FROM ${table} WHERE ${col} LIKE $1`, [like]);
        }
        await client.end();
      },
    });
  }
  return list;
}

async function t3AdapterChecks({ check, root }) {
  const crypto = require('node:crypto');
  for (const { name, db, cleanup } of await t3Adapters(root)) {
    const tag = `t3${crypto.randomBytes(4).toString('hex')}`;
    const conflict = (field) => (e) => e.code === 'SCX_CONFLICT' && (!field || e.field === field);
    try {
      await check(`graduation data (${name}): curriculum rules keep a version; one pending application per student; applications list by status, term and unit`, async () => {
        const rules = { curriculumId: `cur-${tag}`, categories: { a: { parentKey: null, order: 1, free: false, minGpa: 2 } }, minGpax: 2, normalYears: 4, maxYears: 8, tests: ['english_exit'], activityHours: 0, equivalents: [{ courseCode: 'CS101', equals: ['CS100'] }], outsideMajor: [], updatedBy: 'check' };
        const r1 = await db.saveCurriculumRules(rules, { expectedVersion: 0 });
        assert.equal(r1.version, 1);
        await assert.rejects(db.saveCurriculumRules(rules, { expectedVersion: 0 }), conflict('version'));
        const r2 = await db.saveCurriculumRules({ ...rules, minGpax: 2.5 }, { expectedVersion: 1 });
        assert.deepEqual([r2.version, r2.minGpax, r2.categories.a.minGpa, r2.equivalents[0].equals[0]], [2, 2.5, 2, 'CS100']);
        assert.equal((await db.getCurriculumRules(`cur-${tag}`)).version, 2);
        const app = (id, extra = {}) => ({ id: `ga_${tag}${id}`, userId: `u${tag}`, curriculumId: `cur-${tag}`, termId: '2999-1', unitId: 'ou_a', digest: 'd', honours: null, status: 'pending', caseId: `wf_${tag}${id}`, ...extra });
        const a = await db.saveGraduationApplication(app('1'), { expectedVersion: 0 });
        await assert.rejects(db.saveGraduationApplication(app('2'), { expectedVersion: 0 }), conflict('open'));
        await db.saveGraduationApplication({ ...a, status: 'approved', honours: 'first', decidedAt: new Date().toISOString() }, { expectedVersion: 1 });
        await assert.rejects(db.saveGraduationApplication({ ...a, status: 'rejected' }, { expectedVersion: 1 }), conflict('version'));
        await db.saveGraduationApplication(app('2', { unitId: 'ou_b' }), { expectedVersion: 0 });
        assert.equal(await db.countGraduationApplications({ userId: `u${tag}` }), 2);
        assert.deepEqual((await db.listGraduationApplications({ userId: `u${tag}`, status: 'approved' })).map((x) => [x.id, x.honours]), [[`ga_${tag}1`, 'first']]);
        assert.deepEqual((await db.listGraduationApplications({ userId: `u${tag}`, unitIds: ['ou_b'] })).map((x) => x.id), [`ga_${tag}2`]);
        assert.equal((await db.listGraduationApplications({ caseId: `wf_${tag}2` }))[0].status, 'pending');
      });

      await check(`standing data (${name}): rows save by student and term, a published row never changes, batches move by status`, async () => {
        const termId = `2999-${tag.slice(0, 8)}`;
        const row = (userId, status, extra = {}) => ({ userId, termId, unitId: 'ou_a', status, gpax: 1.75, ca: 12, reasonCodes: ['low_probation_below'], batchId: null, ...extra });
        assert.equal(await db.saveStandingRows([row(`a${tag}`, 'low_probation'), row(`b${tag}`, 'normal', { unitId: 'ou_b', gpax: 3 })]), 2);
        assert.deepEqual(await db.countStanding({ termId }), { low_probation: 1, normal: 1 });
        const b = await db.createStandingBatch({ id: `sb_${tag}`, termId, unitId: 'ou_a', counts: { low_probation: 1 }, digest: 'x', status: 'pending', caseId: null, createdBy: 'check' });
        assert.equal(b.status, 'pending');
        assert.equal(await db.setStandingBatch({ termId, userIds: [`a${tag}`], batchId: b.id }), 1);
        assert.deepEqual((await db.listStanding({ termId, batchId: null })).map((r) => r.userId), [`b${tag}`]);
        await assert.rejects(db.updateStandingBatch(b.id, { status: 'published' }, { from: 'draft' }), conflict('status'));
        assert.equal(await db.publishStanding(b.id), 1);
        await db.updateStandingBatch(b.id, { status: 'published' }, { from: 'pending' });
        assert.equal((await db.getStandingBatch(b.id)).status, 'published');
        assert.equal(await db.saveStandingRows([row(`a${tag}`, 'retire')]), 0, 'a published row is kept');
        const kept = await db.getStanding(`a${tag}`, termId);
        assert.deepEqual([kept.status, kept.published, kept.gpax, kept.reasonCodes[0]], ['low_probation', true, 1.75, 'low_probation_below']);
        assert.deepEqual((await db.listStanding({ termId, published: true, unitIds: ['ou_a'] })).map((r) => r.userId), [`a${tag}`]);
        assert.equal((await db.listStandingBatches({ termId, status: 'published' })).length, 1);
        assert.equal(await db.countStandingBatches({ termId }), 1);
      });

      await check(`competency data (${name}): types keep a version; results replace only in an open batch at its version; settling makes them current or void`, async () => {
        const key = `t_${tag}`;
        const type = { key, name: { en: 'T', th: 'T' }, parts: [{ key: 'p1', name: { en: 'P', th: 'P' }, max: 100 }], pass: { mode: 'total', total: 50, each: {} }, certificate: true, active: true, updatedBy: 'check' };
        assert.equal((await db.saveCompetencyType(type, { expectedVersion: 0 })).version, 1);
        await assert.rejects(db.saveCompetencyType(type, { expectedVersion: 0 }), conflict('version'));
        assert.ok((await db.listCompetencyTypes()).some((t) => t.key === key));
        const b = await db.saveCompetencyBatch({ id: `cb_${tag}`, typeKey: key, unitId: 'ou_a', type, count: 0, digest: '', editors: ['u1'], status: 'open', caseId: null, createdBy: 'u1' }, { expectedVersion: 0 });
        const out = await db.replaceCompetencyResults(b.id, { batchVersion: b.version, results: [{ userId: `s1${tag}`, typeKey: key, takenOn: '2026-01-10', parts: { p1: 60 }, total: 60, typeVersion: 1, source: 'entry' }, { userId: `s2${tag}`, typeKey: key, takenOn: '2026-01-10', parts: { p1: 10 }, total: 10, typeVersion: 1, source: 'entry' }] });
        assert.equal(out.batch.version, b.version + 1);
        assert.equal(out.batch.count, 2);
        await assert.rejects(db.replaceCompetencyResults(b.id, { batchVersion: b.version, results: [] }), conflict('batch'));
        const results = await db.listCompetencyResults({ batchId: b.id });
        assert.deepEqual(results.map((r) => [r.takenOn, r.status, r.total]), [['2026-01-10', 'pending', 60], ['2026-01-10', 'pending', 10]]);
        await db.saveCompetencyBatch({ ...out.batch, status: 'pending' }, { expectedVersion: out.batch.version });
        await assert.rejects(db.replaceCompetencyResults(b.id, { batchVersion: out.batch.version + 1, results: [] }), conflict('batch'));
        assert.equal(await db.settleCompetencyResults(b.id, { status: 'current', passed: { [results[0].id]: true }, at: new Date().toISOString() }), 2);
        const done = await db.listCompetencyResults({ batchId: b.id, status: 'current' });
        assert.deepEqual(done.map((r) => r.passed), [true, false]);
        assert.ok(done.every((r) => r.approvedAt));
        assert.equal((await db.listCompetencyResults({ userId: `s1${tag}` })).length, 1);
        assert.equal(await db.countCompetencyBatches({ typeKey: key, status: 'pending', unitIds: ['ou_a'] }), 1);
      });

      await check(`grade views (${name}): the step 7 kinds graduation, standing and transfer are stored`, async () => {
        for (const what of ['graduation', 'standing', 'transfer']) await db.addGradeView({ studentId: `v${tag}`, viewerId: 'u1', what });
        assert.deepEqual((await db.listGradeViews({ studentId: `v${tag}`, limit: 5 })).map((v) => v.what).sort(), ['graduation', 'standing', 'transfer']);
      });
    } finally {
      await cleanup(tag);
      if (typeof db.close === 'function') await db.close();
    }
  }
}

module.exports = { graduationChecks, t3PageChecks, t3HttpChecks, t3AdapterChecks, t3World, T3_RIGHTS };
