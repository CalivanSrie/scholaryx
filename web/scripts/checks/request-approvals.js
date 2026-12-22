'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

async function refused(promise, status, code) {
  let err = null;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `expected ${status} ${code || ''}, but it went through`);
  assert.equal(err.status, status, `${err.status} ${err.code} (${err.message})`);
  if (code) assert.equal(err.code, code);
  return err;
}

const step = (id, approvers, extra = {}) => ({
  id, name: { en: `Step ${id}`, th: `ขั้น ${id}` }, approvers, mode: 'any', parallel: false, slaHours: 0, escalateTo: null, requireProof: false, ...extra,
});
const ctxOf = (key) => ({ kind: 'context', key });
const CASE_METHODS = ['createCase', 'getCase', 'updateCase', 'listCases', 'getWorkflowFlow', 'saveWorkflowFlow', 'listDelegations', 'createDelegation', 'deleteDelegation'];

async function world(root) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  require('../../server/lib/vault').initVault({ secret: () => 'request-approvals-check-key', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s1-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, 'sc-campus');
  const fac = await unit('faculty', campus.id, 'sc-faculty');
  const dept = await unit('department', fac.id, 'sc-dept');
  const access = createAccess({});
  let n = 0;
  async function person(label, roles = [], home = dept.id) {
    n += 1;
    const id = `s1${n}${crypto.randomBytes(2).toString('hex')}`;
    const u = await db.createUser({ studentId: id, email: `${id}@example.org`, name: `${label}`, faculty: '', passwordHash: 'x', role: roles.length ? 'teacher' : 'student', orgUnitId: home, roles: roles.length ? roles : [{ roleId: 'student', scopeUnitId: home }] });
    return db.findUserById(u.id);
  }
  const people = {
    student: await person('Student One'),
    other: await person('Student Two'),
    teacher: await person('Teacher A', [{ roleId: 'teacher', scopeUnitId: dept.id }]),
    staff: await person('Staff S', [{ roleId: 'staff', scopeUnitId: fac.id }], fac.id),
    head: await person('Head H', [{ roleId: 'department_head', scopeUnitId: dept.id }]),
    registrar: await person('Registrar R', [{ roleId: 'registrar', scopeUnitId: campus.id }], campus.id),
    admin: await person('Admin M', [{ roleId: 'admin', scopeUnitId: top.id }], top.id),
  };
  await access.reload(db);
  const audits = [];
  const mails = [];
  const settingsData = { academics: {} };
  const settings = { audit: (e) => audits.push(e), get: () => settingsData, privateDir: tmp };
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' && kind.startsWith('case') ? (...a) => mails.push({ kind, to: a[0] && a[0].id }) : undefined) });
  const engine = createEngine({ db, access, settings, mail, features: () => null });
  const ctx = { db, settings, access, mail: null, uploads: null, features: { on: (key) => key !== 'registration' }, workflow: engine };
  return { root, tmp, db, access, settings, settingsData, audits, mails, engine, people, units: { top, campus, fac, dept }, createEngine, ctx };
}

async function engineChecks({ check, w }) {
  const { HttpError } = require('../../server/lib/http');
  const { cleanSteps } = require('../../server/lib/workflow/flows');
  const { ConflictError } = require('../../server/db');
  const { db, access, people: p } = w;
  const clock = { at: Date.now() };
  const mails = [];
  const audits = [];
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' && kind.startsWith('case') ? (...a) => mails.push({ kind, to: a[0] && a[0].id }) : undefined) });
  const engine = w.createEngine({ db, access, settings: { audit: (e) => audits.push(e) }, mail, now: () => clock.at, types: new Map() });
  const tag = crypto.randomBytes(3).toString('hex');
  const T = (s) => `s${tag}.${s}`;
  const open = (type, context, extra = {}) => engine.start({ type, subjectUserId: p.student.id, createdBy: p.student.id, unitId: w.units.dept.id, title: { en: 'x', th: 'x' }, payload: { v: 1 }, context, ...extra });
  const approve = (c, user, extra = {}) => engine.decide(c.id, user, { action: 'approve', version: c.version, note: '', ...extra }, { prove: async () => {} });

  await check('approvals connect: a step only for named people is skipped when nobody is named; a flow of only such steps is refused', async () => {
    assert.throws(() => cleanSteps([step('a', [ctxOf('x')], { onlyIf: 'x' })]), (e) => e.fields && e.fields.steps === 'all_optional');
    assert.throws(() => cleanSteps([step('a', [ctxOf('x')], { onlyIf: 'not ok' }), step('b', [ctxOf('y')])]), (e) => e.fields && e.fields['steps.0.onlyIf'] === 'invalid');
    const type = T('only');
    engine.registerType(type, { name: { en: 'Only', th: 'เฉพาะ' }, defaultSteps: [step('s1', [ctxOf('x')], { onlyIf: 'x' }), step('s2', [ctxOf('y')])] });
    const none = await open(type, { y: [p.staff.id] });
    assert.deepEqual(none.steps.map((s) => s.status), ['skipped', 'active']);
    const some = await open(type, { x: [p.teacher.id], y: [p.staff.id] });
    assert.deepEqual(some.steps.map((s) => s.status), ['active', 'waiting']);
    const done = await approve(await approve(some, p.teacher), p.staff);
    assert.equal(done.status, 'approved');
  });

  await check('approvals connect: a kind of case limits the decisions it offers and checks each one first; a refused check changes nothing', async () => {
    const type = T('guard');
    let seen = 0;
    engine.registerType(type, {
      name: { en: 'Guard', th: 'ตรวจ' }, defaultSteps: [step('s1', [ctxOf('x')])], actions: ['approve', 'return'],
      guard: async (c, { action, note }) => {
        seen += 1;
        if (action === 'approve' && note === 'stop') throw new HttpError(409, 'held');
      },
    });
    const c = await open(type, { x: [p.teacher.id] });
    await refused(engine.decide(c.id, p.teacher, { action: 'reject', version: c.version, note: 'no' }, { prove: async () => {} }), 400, 'invalid_fields');
    await refused(approve(c, p.teacher, { note: 'stop' }), 409, 'held');
    assert.equal((await db.getCase(c.id)).steps[0].decisions.length, 0);
    const view = await engine.view(c.id, p.teacher);
    assert.deepEqual(view.can.actions, ['approve', 'return']);
    assert.equal((await approve(c, p.teacher)).status, 'approved');
    assert.ok(seen >= 2);
  });

  await check('approvals connect: one record starts one case: the same case id cannot start twice', async () => {
    const type = T('once');
    engine.registerType(type, { name: { en: 'Once', th: 'ครั้งเดียว' }, defaultSteps: [step('s1', [ctxOf('x')])] });
    const id = `wf_check${tag}once`;
    await open(type, { x: [p.teacher.id] }, { id });
    await assert.rejects(open(type, { x: [p.teacher.id] }, { id }), (e) => e instanceof ConflictError);
    assert.equal((await db.listCases({ type, limit: 10 })).length, 1);
  });

  await check('approvals connect: what a decision changes is retried when it fails, shown as stuck after several tries, and done once', async () => {
    const type = T('effect');
    let fail = true;
    let calls = 0;
    engine.registerType(type, {
      name: { en: 'Effect', th: 'ผล' }, defaultSteps: [step('s1', [ctxOf('x')])],
      onDecided: async () => {
        calls += 1;
        if (fail) {
          const err = new Error('boom');
          err.code = 'boom';
          throw err;
        }
      },
    });
    const c = await approve(await open(type, { x: [p.teacher.id] }), p.teacher);
    assert.equal(c.status, 'approved');
    let now = await db.getCase(c.id);
    assert.equal(engine.effectOf(now).state, 'failed');
    const shown = await engine.view(c.id, p.admin);
    assert.equal(shown.effect.state, 'failed');
    assert.equal(shown.can.retry, true);
    assert.equal((await engine.view(c.id, p.student)).can.retry, false);
    assert.ok(!shown.history.some((h) => h.action === 'effect'), 'bookkeeping stays out of the history shown');
    for (let i = 0; i < 10; i += 1) await engine.runEffects();
    now = await db.getCase(c.id);
    assert.equal(engine.effectOf(now).state, 'stuck');
    const tried = calls;
    assert.equal(tried, 8, 'eight tries, then it waits for a person');
    assert.ok(audits.some((e) => e.action === 'workflow_effect_stuck'));
    assert.ok(mails.some((m) => m.kind === 'caseEffectStuck' && m.to === p.admin.id), 'the administrators are told');
    assert.ok((await engine.notificationsFor(p.admin, Date.now() - 3600e3)).some((x) => x.kind === 'case_effect_stuck' && x.caseId === c.id));
    await engine.runEffects();
    assert.equal(calls, tried, 'a stuck one is not retried by itself');
    await refused(engine.retryEffect(c.id, p.student), 403);
    fail = false;
    assert.equal((await engine.retryEffect(c.id, p.admin)).state, 'done');
    await engine.runEffects();
    await engine.runEffects();
    assert.equal(calls, tried + 1, 'done once, never again');
    await refused(engine.retryEffect(c.id, p.admin), 409, 'nothing_to_retry');
    assert.ok(JSON.stringify(now.history).includes('"code":"boom"'));
  });

  await check('approvals connect: a change starts the steps again; sending back needs a reason and is no approval', async () => {
    const type = T('revise');
    engine.registerType(type, { name: { en: 'Revise', th: 'แก้' }, defaultSteps: [step('s1', [ctxOf('x')]), step('s2', [ctxOf('y')])] });
    let c = await open(type, { x: [p.teacher.id], y: [p.staff.id] });
    c = await approve(c, p.teacher);
    const same = await engine.revise(c.id, { payload: { v: 1 }, context: { x: [p.teacher.id], y: [p.staff.id] } }, p.student.id);
    assert.equal(same.round, 1, 'nothing changed: the same round');
    c = await engine.revise(c.id, { payload: { v: 2 } }, p.student.id);
    assert.equal(c.round, 2);
    assert.deepEqual(c.steps.map((s) => s.status), ['active', 'waiting']);
    assert.equal(c.steps[0].decisions.length, 0);
    await refused(engine.sendBack(c.id, p.student.id, { note: 'x' }), 403, 'own_case');
    await refused(engine.sendBack(c.id, p.staff.id, { note: ' ' }), 400, 'invalid_fields');
    await refused(engine.sendBack(c.id, p.staff.id, { note: 'fix', version: 'old' }), 409, 'case_changed');
    c = await engine.sendBack(c.id, p.staff.id, { note: 'Attach the letter' });
    assert.equal(c.status, 'returned');
    assert.ok(c.steps.every((s) => !s.decisions.length));
    c = await engine.revise(c.id, { payload: { v: 3 } }, p.student.id);
    assert.equal(c.status, 'pending');
    assert.equal(c.round, 3);
  });
}

async function requestFlowChecks({ check, w }) {
  const approvals = require('../../server/lib/approvals');
  const R = approvals.requests;
  const { db, people: p } = w;
  const flows = approvals.attach(w.ctx);

  await check('approvals connect: open requests move into the approval steps once at start; closed ones and their records stay as they were', async () => {
    const all = await db.listAllRequests({ limit: 1000 });
    const open = all.filter((r) => ['submitted', 'processing', 'attention'].includes(r.status));
    const closed = all.filter((r) => !open.includes(r));
    assert.ok(open.length >= 2 && closed.length >= 1, 'the sample has both');
    const before = JSON.stringify(all);
    const out = await flows.requests.migrate();
    assert.equal(out.moved, open.length);
    for (const r of open) {
      const c = await db.getCase(R.caseIdOf(r.id));
      assert.ok(c, r.reference);
      assert.equal(c.status, r.status === 'attention' ? 'returned' : 'pending');
      assert.equal(c.history[0].action, 'migrated');
      assert.deepEqual(Object.keys(c.payload).sort(), ['content', 'itemId', 'reference', 'requestId'], 'ids only');
    }
    for (const r of closed) assert.equal(await db.getCase(R.caseIdOf(r.id)), null);
    assert.equal(JSON.stringify(await db.listAllRequests({ limit: 1000 })), before, 'requests, signatures and history untouched');
    assert.equal((await flows.requests.migrate()).moved, 0, 'a second start moves nothing');
    assert.ok(w.audits.some((e) => e.action === 'requests_moved_to_approvals'));
  });

  await check('approvals connect: without the approval steps, requests keep working the old way and nothing is approved by itself', async () => {
    const { createEngine } = require('../../server/lib/workflow/engine');
    const bare = new Proxy(db, { get: (t, k) => (CASE_METHODS.includes(k) ? undefined : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    const off = createEngine({ db: bare, access: w.access, settings: w.settings });
    assert.equal(off.ready(), false);
    const routes = {};
    const route = (m, pattern, handler) => { routes[`${m} ${pattern}`] = handler; };
    const ctx2 = {
      db: bare, settings: w.settings, access: w.access, mail: null, uploads: null, features: { on: () => true }, workflow: off, auth: {},
      config: { app: { staff: {}, server: {} }, root: w.root }, formsDir: w.tmp,
    };
    require('../../server/api/requests').register(route, ctx2);
    require('../../server/api/staff').register(route, ctx2);
    assert.equal(approvals.attach(ctx2).requests.on(), false);
    const item = (await db.listItems({ limit: 100 })).find((i) => !i.fields && !i.signing);
    const res = {};
    const made = await routes['POST /api/requests']({ user: p.other, body: { itemId: item.id, contact: { phone: '0812345678', email: 'two@example.edu' } }, res });
    const id = made.request.id;
    assert.equal(made.request.status, 'submitted');
    assert.equal(await db.getCase(R.caseIdOf(id)), null, 'no case without the approval steps');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await db.getRequestById(id)).status, 'submitted', 'not approved by itself');
    const seen = (await routes['GET /api/staff/requests/:id']({ user: p.staff, params: { id } })).request;
    const done = await routes['POST /api/staff/requests/:id/status']({ req: { headers: {} }, user: p.staff, params: { id }, body: { status: 'approved', version: seen.version } });
    assert.equal(done.request.status, 'approved', 'staff still approve, with the same checks');
  });
}

async function enrolmentChecks({ check, w }) {
  const approvals = require('../../server/lib/approvals');
  const E = approvals.enrolment;
  const { db, people: p, units } = w;
  const flow = approvals.attach(w.ctx).enrolment;
  const ok = async () => {};
  const approve = async (c, user) => w.engine.decide(c.id, user, { action: 'approve', version: c.version, note: '' }, { prove: ok });

  await db.setAdvisors([{ userId: p.student.id, advisorId: p.teacher.id, confirmed: true }]);
  await db.saveTerm({ id: '2568-2', year: 2568, code: '2', name: { en: 'Term 2/2568', th: 'ภาค 2/2568' }, kind: 'regular', startsOn: null, endsOn: null, status: 'closed' });
  await db.saveTerm({ id: '2569-1', year: 2569, code: '1', name: { en: 'Term 1/2569', th: 'ภาค 1/2569' }, kind: 'regular', startsOn: null, endsOn: null, status: 'registration' });
  const course = (code, credits, prerequisites = []) => db.saveCourse({ code, name: { en: code, th: code }, credits, creditPattern: '', unitId: units.dept.id, prerequisites, description: { en: '', th: '' }, active: true });
  await course('SCA100', 3);
  await course('SCA101', 3);
  await course('SCA201', 3, ['SCA100']);
  const section = (termId, code, seats = null) => db.saveSection({ id: `${termId}|${code}|01`, termId, courseCode: code, section: '01', teacherIds: [p.teacher.id], seats, schedule: [], unitId: units.dept.id });
  await section('2568-2', 'SCA100');
  await section('2569-1', 'SCA101', 1);
  await section('2569-1', 'SCA201');

  await check('approvals connect: course registration goes advisor → registrar, and the head of department only for an exception', async () => {
    const c = await flow.start({ userId: p.student.id, sectionId: '2569-1|SCA101|01' });
    assert.deepEqual(c.steps.map((s) => [s.stepId, s.status]), [['advisor', 'active'], ['head', 'waiting'], ['registrar', 'waiting']]);
    assert.deepEqual(c.context.exceptions, []);
    assert.deepEqual(c.steps[0].assignees, [p.teacher.id], 'the advisor of this student');
    await refused(flow.start({ userId: p.student.id, sectionId: '2569-1|SCA101|01' }), 409, 'already_requested');
    const odd = await flow.start({ userId: p.student.id, sectionId: '2569-1|SCA201|01' });
    assert.deepEqual(odd.context.exceptions, ['missing_prerequisite']);
    assert.equal(odd.steps.find((s) => s.stepId === 'head').status, 'waiting', 'the head decides too');
    w.settingsData.academics = { creditLimit: 2 };
    const over = await flow.check({ userId: p.other.id, sectionId: '2569-1|SCA101|01' });
    assert.ok(over.exceptions.includes('over_credit_limit'));
    w.settingsData.academics = {};
    await refused(w.engine.decide(c.id, p.student, { action: 'approve', version: c.version }, { prove: ok }), 403, 'own_case');
  });

  await check('approvals connect: the final approval writes the enrolment once; checks refuse full sections, closed terms and repeats', async () => {
    const [c] = await db.listCases({ type: E.TYPE, subjectUserId: p.student.id, limit: 10 }).then((l) => l.filter((x) => x.payload.sectionId === '2569-1|SCA101|01'));
    let cs = await approve(c, p.teacher);
    assert.deepEqual(cs.steps.map((s) => s.status), ['done', 'skipped', 'active'], 'no exception: the head is skipped');
    await refused(approve(cs, p.teacher), 403);
    cs = await approve(cs, p.registrar);
    assert.equal(cs.status, 'approved');
    const rows = await db.listSectionEnrollments({ sectionId: '2569-1|SCA101|01', userId: p.student.id });
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].status, rows[0].source, rows[0].by], ['enrolled', 'registration', p.registrar.id]);
    await w.engine.runEffects();
    await w.engine.runEffect(await db.getCase(cs.id), { force: true });
    assert.equal((await db.listSectionEnrollments({ sectionId: '2569-1|SCA101|01' })).length, 1, 'never twice');
    await refused(flow.start({ userId: p.student.id, sectionId: '2569-1|SCA101|01' }), 409, 'already_enrolled');
    await refused(flow.start({ userId: p.other.id, sectionId: '2569-1|SCA101|01' }), 409, 'section_full');
    await refused(flow.start({ userId: p.other.id, sectionId: '2568-2|SCA100|01' }), 409, 'term_not_open');
    await refused(flow.start({ userId: p.other.id, sectionId: 'nope' }), 404);
  });
}

async function certificateChecks({ check, w }) {
  const approvals = require('../../server/lib/approvals');
  const C = approvals.certificates;
  const docgen = require('../../server/lib/docgen');
  const T = require('../../server/lib/docgen/templates');
  const { db, people: p } = w;
  const maker = docgen.createDocgen({ db, access: w.access, settings: { get: () => ({}) }, branding: { institution: { name: 'Example University' } } });
  w.ctx.docgen = maker;
  const flow = approvals.attach(w.ctx).certificates;
  const ctxOf = approvals.flowFor(db);
  assert.ok(ctxOf.certificates === flow);

  await check('approvals connect: a template needs the registrar unless it says so; the built-in one keeps issuing at once', async () => {
    const base = T.DEFAULT_TEMPLATES[0];
    assert.equal(C.needsApproval(base), false);
    const { approval, ...rest } = base;
    assert.equal(approval, 'none');
    assert.equal(T.cleanTemplate({ ...rest, key: 'x_noflag' }, { key: 'x_noflag' }).approval, 'registrar', 'no choice made: the safe one');
    assert.equal(C.needsApproval({ ...rest }), true);
  });

  await check('approvals connect: a certificate that needs approval gets its number and becomes valid only after the registrar approves', async () => {
    const { approval, ...rest } = T.DEFAULT_TEMPLATES[0];
    await maker.saveTemplate('x_needs_ok', { ...rest, key: 'x_needs_ok' }, { name: 'Check' });
    const template = await maker.getTemplate('x_needs_ok');
    assert.equal(C.needsApproval(template), true);
    const before = (await db.listIssuedDocuments({ subjectUserId: p.student.id, limit: 100 })).length;
    const secret = 'Scholarship 2569 for the hospital';
    const c = await flow.request({ template, subject: p.student, lang: 'en', fields: { purpose: secret }, by: p.staff, origin: 'https://docs.example.edu' });
    assert.equal(c.status, 'pending');
    assert.ok(!JSON.stringify(c).includes(secret), 'the values typed in are sealed in the case');
    assert.equal((await db.listIssuedDocuments({ subjectUserId: p.student.id, limit: 100 })).length, before, 'no document, no number yet');
    assert.deepEqual(c.steps[0].assignees, [p.registrar.id]);
    const shown = await w.engine.view(c.id, p.registrar);
    assert.ok(shown.details.some((d) => d.value === secret), 'the registrar sees what is asked');
    await refused(w.engine.decide(c.id, p.staff, { action: 'approve', version: c.version }, { prove: async () => {} }), 403, 'own_case');
    let proved = 0;
    const done = await w.engine.decide(c.id, p.registrar, { action: 'approve', version: c.version }, { prove: async () => { proved += 1; } });
    assert.equal(proved, 1, 'the registrar confirms with the password');
    assert.equal(done.status, 'approved');
    const doc = await db.getIssuedDocument(C.documentIdOf(c.id));
    assert.ok(doc && docgen.CODE.test(doc.code));
    assert.equal(doc.issuedBy, p.staff.id);
    assert.equal((await db.getIssuedDocumentByCode(doc.code)).id, doc.id, 'valid on /verify');
    await w.engine.runEffect(await db.getCase(c.id), { force: true });
    assert.equal((await db.listIssuedDocuments({ subjectUserId: p.student.id, limit: 100 })).length, before + 1, 'one document');
    const no = await flow.request({ template, subject: p.student, lang: 'en', fields: {}, by: p.staff });
    const closed = await w.engine.decide(no.id, p.registrar, { action: 'reject', version: no.version, note: 'Not now' }, { prove: async () => {} });
    assert.equal(closed.status, 'rejected');
    assert.equal(await db.getIssuedDocument(C.documentIdOf(no.id)), null, 'a refused one never gets a document');
  });
}

async function httpChecks({ check, call, signIn }) {
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const asTeacher = () => signIn('teacher-001', 'scholaryx-teacher');
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const PHONE = '0861234570';
  const EMAIL = 'flow.contact@example.edu';
  const state = {};

  async function newItem() {
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `ขั้นอนุมัติ ${Date.now()}-${Math.random()}`, titleEn: 'Approval check' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.item;
  }

  await check('approvals connect http: a request is a case in the approvals inbox; staff see it waiting, the student sees it as theirs, without contact details', async () => {
    const item = await newItem();
    await asStudent();
    const made = await call('POST', '/api/requests', { body: { itemId: item.id, contact: { phone: PHONE, email: EMAIL } } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    state.id = made.data.request.id;
    const mine = (await call('GET', '/api/workflow/mine?limit=50')).data.items.filter((x) => x.type === 'requests.document');
    assert.ok(mine.length >= 1);
    await asStaff();
    state.caseId = require('../../server/lib/approvals/requests').caseIdOf(state.id);
    let box = null;
    let row = null;
    for (let offset = 0; !row; offset += 50) {
      box = await call('GET', `/api/workflow/inbox?type=requests.document&limit=50&offset=${offset}`);
      row = box.data.items.find((x) => x.id === state.caseId);
      if (offset + 50 >= box.data.total) break;
    }
    assert.ok(row, 'in the staff inbox');
    const view = await call('GET', `/api/workflow/cases/${state.caseId}`);
    assert.equal(view.status, 200);
    assert.deepEqual(view.data.case.can.actions, ['approve', 'reject', 'return'], 'staff approve, turn it down or send back');
    assert.equal(view.data.case.href, `/staff?open=${encodeURIComponent(state.id)}`);
    const text = JSON.stringify(box.data) + JSON.stringify(view.data);
    assert.ok(!text.includes(PHONE) && !text.includes(EMAIL), 'the contact stays behind its own routes');
  });

  await check('approvals connect http: a teacher asked to sign signs from the approvals inbox; the signature is sealed on the request', async () => {
    await asStudent();
    assert.equal((await call('POST', `/api/requests/${state.id}/signers`, { body: { userId: 'u-demo-teacher-eng', relation: 'advisor' } })).status, 200);
    await asTeacher();
    const view = (await call('GET', `/api/workflow/cases/${state.caseId}`)).data.case;
    assert.equal(view.can.decide, true);
    assert.deepEqual(view.can.actions, ['approve']);
    assert.equal((await call('POST', `/api/workflow/cases/${state.caseId}/decide`, { body: { action: 'return', version: view.version, note: 'x' } })).status, 400);
    const done = await call('POST', `/api/workflow/cases/${state.caseId}/decide`, { body: { action: 'approve', version: view.version, note: '' } });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    await asStaff();
    const r = (await call('GET', `/api/staff/requests/${state.id}`)).data.request;
    const signed = r.signers[r.signers.length - 1];
    assert.deepEqual([signed.status, signed.sealOk, signed.filesChanged], ['signed', true, false]);
    assert.equal(r.status, 'submitted', 'a signature alone approves nothing');
  });

  await check('approvals connect http: staff send it back from the inbox; the request waits for the student; sending it again starts the steps again', async () => {
    await asStaff();
    const view = (await call('GET', `/api/workflow/cases/${state.caseId}`)).data.case;
    assert.equal(view.can.decide, true);
    assert.equal((await call('POST', `/api/workflow/cases/${state.caseId}/decide`, { body: { action: 'reject', version: view.version, note: '' } })).status, 400, 'turning it down needs a reason');
    const back = await call('POST', `/api/workflow/cases/${state.caseId}/decide`, { body: { action: 'return', version: view.version, note: 'Please attach the letter' } });
    assert.equal(back.status, 200, JSON.stringify(back.data));
    assert.equal(back.data.case.status, 'returned');
    const r = (await call('GET', `/api/staff/requests/${state.id}`)).data.request;
    assert.equal(r.status, 'attention', 'the decision set the request status');
    assert.equal(r.note, 'Please attach the letter');
    await asStudent();
    assert.equal((await call('POST', `/api/workflow/cases/${state.caseId}/decide`, { body: { action: 'approve', version: view.version } })).data.error, 'case_closed');
    assert.equal((await call('POST', `/api/requests/${state.id}/resubmit`, { body: { message: 'attached' } })).status, 200);
    const again = (await call('GET', `/api/workflow/cases/${state.caseId}`)).data.case;
    assert.equal(again.status, 'pending');
    assert.ok(again.round > view.round);
  });

  await check('approvals connect http: staff approve on the staff page through the engine; the case and the request agree', async () => {
    await asStaff();
    const r = (await call('GET', `/api/staff/requests/${state.id}`)).data.request;
    const ok = await call('POST', `/api/staff/requests/${state.id}/status`, { body: { status: 'approved', version: r.version } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.request.status, 'approved');
    const c = (await call('GET', `/api/workflow/cases/${state.caseId}`)).data.case;
    assert.equal(c.status, 'approved');
    assert.equal(c.effect.state, 'done');
    assert.ok(c.steps.some((s) => s.decisions.some((d) => d.action === 'approve' && d.by && d.by.name)));
    await asStudent();
    assert.equal((await call('POST', `/api/workflow/cases/${state.caseId}/cancel`, { body: {} })).data.error, 'case_closed');
  });

  await check('approvals connect http: a certificate whose template needs approval is sent for approval, with no document until then', async () => {
    await asAdmin();
    const full = (await call('GET', '/api/admin/docgen/templates/student_status')).data.template;
    const saved = await call('POST', '/api/admin/docgen/templates/x_approval', { body: { template: { ...full, key: 'x_approval', approval: 'registrar' }, password: 'scholaryx-admin' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.template.approval, 'registrar');
    await asStaff();
    const listed = (await call('GET', '/api/docgen/templates')).data.templates;
    assert.equal(listed.find((t) => t.key === 'x_approval').approval, 'registrar');
    assert.equal(listed.find((t) => t.key === 'student_status').approval, 'none');
    const before = (await call('GET', '/api/docgen/documents?subjectUserId=u-demo-student&limit=100')).data.documents.length;
    const sent = await call('POST', '/api/docgen/issue', { body: { templateKey: 'x_approval', subjectUserId: 'u-demo-student', lang: 'en', fields: { purpose: 'approval check' }, password: 'scholaryx-staff' } });
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    assert.ok(sent.data.pending && sent.data.pending.caseId && !sent.data.document);
    assert.equal((await call('GET', '/api/docgen/documents?subjectUserId=u-demo-student&limit=100')).data.documents.length, before);
    assert.ok((await call('GET', '/api/workflow/mine?limit=50')).data.items.some((x) => x.id === sent.data.pending.caseId && x.type === 'docgen.certificate'));
  });

}

async function requestApprovalChecks({ check, root, call, signIn }) {
  const w = await world(root);
  try {
    await engineChecks({ check, w });
    await requestFlowChecks({ check, w });
    await enrolmentChecks({ check, w });
    await certificateChecks({ check, w });
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
  if (call) await httpChecks({ check, call, signIn });
}

module.exports = { requestApprovalChecks, world, refused };
