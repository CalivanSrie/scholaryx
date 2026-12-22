'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const HOUR = 3600e3;
const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const idem = () => crypto.randomUUID();

async function internshipWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.createRole({ id: 'intern_office', name: { en: 'Internship office', th: 'งานฝึกงาน' }, permissions: ['internships.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'intern_sup', name: { en: 'Supervisor', th: 'อาจารย์นิเทศ' }, permissions: ['internships.supervise'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'adviser', name: { en: 'Adviser', th: 'อาจารย์ที่ปรึกษา' }, permissions: ['advisors.advise'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home, role = 'staff') => (await db.createUser({
    studentId: `in${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role, orgUnitId: home, roles,
  })).id;
  ids.mgr = await person('Intern Manager', [{ roleId: 'intern_office', scopeUnitId: units.fac.id }], units.fac.id);
  ids.mgrFar = await person('Intern Manager Far', [{ roleId: 'intern_office', scopeUnitId: units.fac2.id }], units.fac2.id);
  ids.mgrRoot = await person('Intern Manager Root', [{ roleId: 'intern_office', scopeUnitId: units.top.id }], units.top.id);
  ids.sup = await person('Intern Supervisor', [{ roleId: 'teacher', scopeUnitId: units.dept.id }, { roleId: 'intern_sup', scopeUnitId: units.dept.id }], units.dept.id);
  ids.sup2 = await person('Intern Supervisor Two', [{ roleId: 'teacher', scopeUnitId: units.dept.id }, { roleId: 'intern_sup', scopeUnitId: units.dept.id }], units.dept.id);
  ids.adv = await person('Intern Adviser', [{ roleId: 'teacher', scopeUnitId: units.dept.id }, { roleId: 'adviser', scopeUnitId: units.dept.id }], units.dept.id);
  await db.updateUser(ids.student, { advisorId: ids.adv, advisorRecords: ids.adv });
  await db.updateUser(ids.student2, { advisorId: null, advisorRecords: null });
  await db.updateUser(ids.student3, { advisorId: null, advisorRecords: null });
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const x = w.flows.internships;
  let offset = 0;
  x.clock = () => Date.now() + offset;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const day = (n) => require('../../server/lib/internships/rules').addDays(x.today(), n);
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null, config: { app: { server: {} } } };
  require('../../server/api/internships').register((method, pattern, handler, o = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler, public: o.public === true });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { statusCode: 200 };
    try {
      const out = await r.handler({ req: { headers: { host: 'localhost:3954' }, socket: { remoteAddress: '127.0.0.9' } }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const company = async (who = 'mgr', over = {}) => (await x.createCompany(await w.user(who), {
    idemKey: idem(), name: { en: `Example Works ${crypto.randomBytes(2).toString('hex')}`, th: 'บริษัทตัวอย่าง' }, registrationNo: '', country: 'TH',
    address: { region: 'Bangkok', city: 'Bangkok', postalCode: '10110', line1: '1 Example Road', line2: '' }, website: 'https://example.org',
    contact: { name: 'Contact Person', email: 'hr@example.org', phone: '+6621234567' }, ...over,
  })).company;
  const placement = async (who = 'mgr', over = {}) => {
    const c = over.companyId ? null : await company(who);
    return (await x.createPlacement(await w.user(who), {
      idemKey: idem(), unitId: units.fac.id, companyId: c ? c.id : over.companyId, termId: '2569-1', kind: 'internship', title: { en: 'Software intern', th: 'นักศึกษาฝึกงานซอฟต์แวร์' },
      description: { en: 'Build things', th: 'สร้างระบบ' }, seats: 3, fromDate: day(30), toDate: day(120), applyFrom: day(-1), applyTo: day(10), unitIds: [], status: 'open', ...over,
    })).placement;
  };
  const ownApply = async (who, over = {}) => (await x.createApplication(await w.user(who), {
    idemKey: idem(), termId: '2569-1', kind: 'internship', company: { name: { en: 'Student Found Ltd', th: 'บริษัทที่นักศึกษาหาเอง' }, country: 'TH', address: { city: 'Chiang Mai' }, contact: {} },
    fromDate: day(-60), toDate: day(5), role: 'Data intern', mentor: { name: 'Mentor Person', title: 'Lead', email: 'mentor@example.org', phone: '+66812345678' }, ...over,
  })).internship;
  const submit = async (who, i) => x.submitApplication(await w.user(who), i.id, { version: i.version });
  const approveAll = async (caseId) => {
    for (let k = 0; k < 4; k += 1) {
      const c = await db.getCase(caseId);
      if (c.status !== 'pending') return c;
      const step = (c.steps || []).find((s) => s.status === 'active');
      await w.decide(step && step.stepId === 'advisor' ? 'adv' : 'mgr', caseId, 'approve');
    }
    return db.getCase(caseId);
  };
  return { ...w, x, clock, day, call, company, placement, ownApply, submit, approveAll, routeCtx: ctx, routes };
}

async function internshipsChecks({ check, root }) {
  const R = require('../../server/lib/internships/rules');
  const w = await internshipWorld(root);
  const { x, db, ids, user, refused, units, decide, eligible, audits, clock, day, call, company, placement, ownApply, submit, approveAll, settings } = w;
  const LOG_MARK = 'LOGTEXT-MARKER-5521 secret client work';
  const COMMENT_MARK = 'COMMENT-MARKER-6612 private remark';
  const MENTOR_MARK = 'MENTOR-MARKER-8823 confidential opinion';
  const caught = [];
  const realWarn = console.warn;
  const realLog = console.log;
  console.warn = (...a) => caught.push(a.join(' '));
  console.log = (...a) => {
    caught.push(a.join(' '));
    realLog(...a);
  };
  try {
    await check('internships: settings — criteria seeded once, unknown keys refused, only an internships.manage holder at the root reads or saves them, admin 403', async () => {
      assert.ok(settings.getOverrides().internshipsSetup && settings.getOverrides().internships);
      assert.equal(x.seed(), false);
      assert.deepEqual(x.config().criteria.map((c) => c.key), ['quality', 'responsibility', 'teamwork', 'communication', 'learning', 'conduct']);
      assert.ok(x.config().criteria.every((c) => c.max === 5));
      assert.throws(() => x.readSettings({ colour: 'red' }), (e) => e.code === 'invalid_fields' && e.fields.colour === 'unknown_setting');
      assert.throws(() => x.readSettings({ criteria: [{ key: 'Bad Key', name: { en: 'x' }, max: 5 }] }), (e) => e.code === 'invalid_fields');
      assert.throws(() => x.readSettings({ passPercent: 101 }), (e) => e.code === 'invalid_fields');
      assert.equal((await call('GET', '/api/internships/settings', { user: await user('admin') })).status, 403);
      assert.equal((await call('GET', '/api/internships/settings', { user: await user('mgr') })).status, 403);
      assert.equal((await call('GET', '/api/internships/settings', { user: await user('mgrRoot') })).status, 200);
      assert.equal((await call('POST', '/api/internships/settings', { user: await user('mgrRoot'), body: { colour: 'red', password: 'x' } })).code, 'invalid_fields');
    });

    await check('internships: companies — any manager creates; admin 403; registration number unique per country; same idemKey → one row, other body → 409; students see active ones without contacts', async () => {
      const key = idem();
      const body = { idemKey: key, name: { en: 'Repeat Co', th: 'บริษัทซ้ำ' }, registrationNo: 'REG-001', country: 'TH', address: { city: 'Bangkok' }, contact: { name: 'Person', email: 'p@example.org', phone: '+6621111111' } };
      const a = await call('POST', '/api/internships/office/companies', { user: await user('mgr'), body });
      const b = await call('POST', '/api/internships/office/companies', { user: await user('mgr'), body });
      assert.equal(a.status, 201);
      assert.equal(b.status, 201);
      assert.equal(a.out.company.id, b.out.company.id);
      assert.equal((await db.listInternCompanies({ q: 'Repeat Co' })).length, 1);
      assert.equal((await call('POST', '/api/internships/office/companies', { user: await user('mgr'), body: { ...body, registrationNo: 'REG-002' } })).code, 'idempotency_mismatch');
      assert.equal((await call('POST', '/api/internships/office/companies', { user: await user('mgrFar'), body })).code, 'idempotency_mismatch');
      await refused(company('mgrFar', { registrationNo: 'reg-001' }), 'registration_taken', 409);
      assert.ok(await company('mgrFar', { registrationNo: 'reg-001', country: 'LA' }));
      await refused(x.createCompany(await user('admin'), { ...body, idemKey: idem() }), 'forbidden', 403);
      await refused(company('mgr', { website: 'http://insecure.example.org' }), 'invalid_fields', 400);
      await refused(company('mgr', { contact: { phone: '021234567' } }), 'invalid_fields', 400);
      await refused(company('mgr', { country: 'Thailand' }), 'invalid_fields', 400);
      const seen = await x.studentCompanies(await user('student'), q({ q: 'Repeat' }));
      assert.equal(seen.total, 1);
      assert.ok(!JSON.stringify(seen).includes('p@example.org') && !JSON.stringify(seen).includes('+6621111111'));
      await refused(x.studentCompanies(await user('teacher'), q()), 'not_found', 404);
      const c = a.out.company;
      const off = await x.updateCompany(await user('mgrFar'), c.id, { ...c, status: 'inactive' });
      assert.equal(off.company.status, 'inactive');
      await refused(x.updateCompany(await user('mgr'), c.id, { ...c, status: 'active' }), 'company_changed', 409);
      assert.equal((await x.studentCompanies(await user('student'), q({ q: 'Repeat' }))).total, 0);
      assert.ok(audits.some((e) => e.action === 'intern_company_saved' && e.name === c.id));
    });

    await check('internships: placements — managers over the offering unit only; admin 403; another unit 404; eligible units limit who sees and applies; lists cap limit at 200 with total', async () => {
      const p = await placement('mgr');
      assert.equal(p.status, 'open');
      await refused(placement('mgrFar'), 'not_found', 404);
      await refused(x.createPlacement(await user('admin'), { idemKey: idem() }), 'forbidden', 403);
      await refused(x.updatePlacement(await user('mgrFar'), p.id, { version: p.version, seats: 9 }), 'not_found', 404);
      await refused(x.updatePlacement(await user('mgr'), p.id, { version: p.version, status: 'draft' }), 'invalid_fields', 400);
      const only = await placement('mgr', { unitIds: [units.dept2.id] });
      const mine = await x.studentPlacements(await user('student'), q({ limit: 999 }));
      assert.ok(mine.items.some((i) => i.id === p.id) && !mine.items.some((i) => i.id === only.id));
      assert.ok((await x.studentPlacements(await user('far'), q())).items.some((i) => i.id === only.id));
      await refused(x.createApplication(await user('student'), { idemKey: idem(), placementId: only.id }), 'not_eligible', 409);
      const office = await x.officePlacements(await user('mgr'), q({ limit: 999 }));
      assert.ok(office.total >= 2 && office.items.length <= 200);
      assert.equal((await x.officePlacements(await user('mgrFar'), q())).items.some((i) => i.id === p.id), false);
      await refused(x.officePlacements(await user('mgrFar'), q({ unitId: units.fac.id })), 'not_found', 404);
      const closed = await placement('mgr', { applyFrom: day(-20), applyTo: day(-2) });
      assert.deepEqual(await x.closeDue(), { closed: 1 });
      assert.equal((await db.getInternPlacement(closed.id)).status, 'closed');
    });

    let approved = null;
    await check('internships: applying — draft, one internship per term, a proposed company stays hidden; submit opens a case with the advisor step for a confirmed advisor; held or inactive → 404', async () => {
      const student = await user('student');
      const d = await ownApply('student');
      assert.equal(d.status, 'draft');
      const prop = await db.getInternCompany((await db.getInternship(d.id)).companyId);
      assert.equal(prop.status, 'proposed');
      assert.equal(prop.proposedBy, ids.student);
      assert.equal((await x.studentCompanies(await user('student2'), q({ q: 'Student Found' }))).total, 0);
      assert.equal((await x.officeCompanies(await user('mgrRoot'), q({ q: 'Student Found' }))).total, 0);
      await refused(x.updateCompany(await user('mgrRoot'), prop.id, { ...prop }), 'not_found', 404);
      await refused(x.createApplication(student, { idemKey: idem(), termId: '2569-1' }), 'invalid_fields', 400);
      await refused(ownApply('student', { toDate: day(400), fromDate: day(-1) }), 'invalid_fields', 400);
      const key = idem();
      const body = { idemKey: key, termId: '2569-1', kind: 'coop', company: { name: { en: 'Twice Ltd' }, country: 'TH', address: { city: 'Khon Kaen' } }, fromDate: day(1), toDate: day(20), role: 'Ops', mentor: { name: 'M' } };
      const one = await x.createApplication(student, body);
      const two = await x.createApplication(student, body);
      assert.equal(one.internship.id, two.internship.id);
      await refused(x.createApplication(student, { ...body, role: 'Other' }), 'idempotency_mismatch', 409);
      await refused(x.createApplication(await user('student2'), body), 'idempotency_mismatch', 409);
      const s = await submit('student', d);
      assert.equal(s.internship.status, 'pending');
      const c = await db.getCase(s.caseId);
      assert.deepEqual(c.context.advisor, [ids.adv]);
      assert.equal(c.unitId, units.dept.id);
      assert.deepEqual(Object.keys(c.payload).sort(), ['fromDate', 'internshipId', 'kind', 'termId', 'version']);
      await refused(x.submitApplication(student, one.internship.id, { version: one.internship.version }), 'already_placed', 409);
      await refused(ownApply('student'), 'already_placed', 409);
      assert.equal(await eligible('adv', s.caseId), true);
      assert.equal(await eligible('mgr', s.caseId), false);
      assert.equal(await eligible('admin', s.caseId), false);
      assert.equal(await eligible('student', s.caseId), false);
      await decide('adv', s.caseId, 'approve');
      assert.equal(await eligible('mgr', s.caseId), true);
      assert.equal(await eligible('mgrRoot', s.caseId), true);
      assert.equal(await eligible('mgrFar', s.caseId), false);
      assert.equal(await eligible('admin', s.caseId), false);
      w.access.useHolds((u) => (u && u.id === ids.mgr ? Date.now() + HOUR : 0));
      try {
        assert.equal(await eligible('mgr', s.caseId), false);
      } finally {
        w.access.useHolds(() => 0);
      }
      await decide('mgr', s.caseId, 'approve');
      approved = await db.getInternship(d.id);
      assert.equal(approved.status, 'approved');
      assert.equal(approved.criteria.length, 6);
      assert.equal((await db.getInternCompany(prop.id)).status, 'active');
      const s2 = await ownApply('student2', { fromDate: day(-10), toDate: day(40) });
      const sub2 = await submit('student2', s2);
      assert.deepEqual((await db.getCase(sub2.caseId)).context.advisor, []);
      assert.equal(await eligible('mgr', sub2.caseId), true);
      w.access.useHolds((u) => (u && u.id === ids.student3 ? Date.now() + HOUR : 0));
      try {
        await refused(ownApply('student3'), 'not_found', 404);
        await refused(x.me(await user('student3'), q()), 'not_found', 404);
      } finally {
        w.access.useHolds(() => 0);
      }
      await db.updateUser(ids.student3, { active: false });
      await refused(ownApply('student3'), 'not_found', 404);
      await db.updateUser(ids.student3, { active: true });
      await refused(x.createApplication(await user('admin'), { idemKey: idem() }), 'not_found', 404);
      await refused(x.mine(await user('student2'), d.id), 'not_found', 404);
    });

    await check('internships: return, edit and resubmit keep the same case; reject retires an unused proposed company; withdraw cancels the case', async () => {
      const i = (await x.me(await user('student2'), q())).items.find((y) => y.status === 'pending');
      await decide('mgr', i.caseId, 'return', 'please fix the dates');
      let cur = await db.getInternship(i.id);
      assert.equal(cur.status, 'returned');
      const mine = await x.mine(await user('student2'), i.id);
      assert.equal(mine.internship.note, 'please fix the dates');
      const edited = await x.updateApplication(await user('student2'), i.id, { version: cur.version, termId: '2569-1', kind: 'internship', company: { name: { en: 'Fixed Ltd' }, country: 'TH', address: { city: 'Phuket' } }, fromDate: day(-10), toDate: day(30), role: 'Ops', mentor: { name: 'Mentor' } });
      const again = await x.submitApplication(await user('student2'), i.id, { version: edited.internship.version });
      assert.equal(again.caseId, i.caseId);
      assert.equal((await db.getCase(i.caseId)).status, 'pending');
      await decide('mgr', i.caseId, 'reject', 'no');
      cur = await db.getInternship(i.id);
      assert.equal(cur.status, 'rejected');
      assert.equal((await db.getInternCompany(cur.companyId)).status, 'inactive');
      const p = await placement('mgr', { seats: 2 });
      const a = await x.createApplication(await user('student2'), { idemKey: idem(), placementId: p.id, mentor: {} });
      const sa = await submit('student2', a.internship);
      const w1 = await x.withdrawApplication(await user('student2'), a.internship.id, { version: sa.internship.version });
      assert.equal(w1.internship.status, 'withdrawn');
      assert.equal((await db.getCase(sa.caseId)).status, 'cancelled');
    });

    await check('internships: seats — approval counts again; the last seat goes once, the next approve is refused with seats_full; seats never drop below those taken', async () => {
      const p = await placement('mgr', { seats: 1 });
      const a = await x.createApplication(await user('student3'), { idemKey: idem(), placementId: p.id, mentor: {} });
      const b = await x.createApplication(await user('far'), { idemKey: idem(), placementId: p.id, mentor: {} });
      const sa = await submit('student3', a.internship);
      const sb = await submit('far', b.internship);
      await approveAll(sa.caseId);
      assert.equal((await db.getInternship(a.internship.id)).status, 'approved');
      const err = await decide('mgrRoot', sb.caseId, 'approve').catch((e) => e);
      assert.equal(err.code, 'seats_full');
      const p2 = await db.getInternPlacement(p.id);
      assert.equal(p2.taken, 1);
      await refused(x.updatePlacement(await user('mgr'), p.id, { version: p2.version, seats: 2 }).then(async () => {
        const p3 = await db.getInternPlacement(p.id);
        return x.updatePlacement(await user('mgr'), p.id, { version: p3.version, seats: 1 });
      }), 'invalid_fields', 400);
    });

    await check('internships: weekly logs — not for future weeks, draft then submitted, edited within logEditDays, reviewed by the named supervisor only; log text reaches the student, supervisor and managers only', async () => {
      const i = approved;
      await refused(x.setSupervisor(await user('mgr'), i.id, { version: i.version, supervisorId: ids.teacher }), 'not_a_supervisor', 400);
      await refused(x.setSupervisor(await user('mgrFar'), i.id, { version: i.version, supervisorId: ids.sup }), 'not_found', 404);
      await refused(x.setSupervisor(await user('admin'), i.id, { version: i.version, supervisorId: ids.sup }), 'not_found', 404);
      const set = await x.setSupervisor(await user('mgr'), i.id, { version: i.version, supervisorId: ids.sup });
      assert.equal(set.internship.supervisorId, ids.sup);
      const student = await user('student');
      const weeks = R.weeksOf(i.fromDate, i.toDate);
      const future = weeks.find((y) => y.from > x.today());
      if (future) await refused(x.putLog(student, i.id, String(future.week), { version: 0, text: 'x', hours: 1 }), 'future_week', 409);
      await refused(x.putLog(student, i.id, '99', { version: 0, text: 'x' }), 'not_found', 404);
      await refused(x.putLog(student, i.id, '1', { version: 0, text: 'x', hours: 999 }), 'invalid_fields', 400);
      const l1 = (await x.putLog(student, i.id, '1', { version: 0, text: LOG_MARK, hours: 30 })).log;
      await refused(x.putLog(student, i.id, '1', { version: 0, text: 'again', hours: 30 }), 'log_changed', 409);
      const sent = (await x.submitLog(student, i.id, '1', { version: l1.version })).log;
      assert.equal(sent.status, 'submitted');
      const edited = (await x.putLog(student, i.id, '1', { version: sent.version, text: `${LOG_MARK} edited`, hours: 32 })).log;
      assert.equal(edited.status, 'submitted');
      clock.add(8 * DAY);
      try {
        await refused(x.putLog(student, i.id, '1', { version: edited.version, text: 'late', hours: 1 }), 'log_closed', 409);
      } finally {
        clock.reset();
      }
      await refused(x.reviewLog(await user('sup2'), i.id, '1', { version: edited.version, comment: 'x' }), 'not_found', 404);
      await refused(x.reviewLog(await user('mgr'), i.id, '1', { version: edited.version, comment: 'x' }), 'not_found', 404);
      const rev = (await x.reviewLog(await user('sup'), i.id, '1', { version: edited.version, comment: COMMENT_MARK })).log;
      assert.equal(rev.status, 'reviewed');
      await refused(x.putLog(student, i.id, '1', { version: rev.version, text: 'after', hours: 1 }), 'log_closed', 409);
      assert.ok(JSON.stringify(await x.logsOf(student, i.id)).includes(COMMENT_MARK));
      assert.ok(JSON.stringify(await x.logsOf(await user('sup'), i.id)).includes(LOG_MARK));
      assert.ok(JSON.stringify(await x.logsOf(await user('mgrRoot'), i.id)).includes(LOG_MARK));
      await refused(x.logsOf(await user('sup2'), i.id), 'not_found', 404);
      await refused(x.logsOf(await user('mgrFar'), i.id), 'not_found', 404);
      await refused(x.logsOf(await user('student2'), i.id), 'not_found', 404);
      await refused(x.logsOf(await user('admin'), i.id), 'not_found', 404);
      const sv = await x.supervising(await user('sup'), q());
      assert.equal(sv.items.find((y) => y.id === i.id).logs.reviewed, 1);
      await refused(x.supervising(await user('admin'), q()), 'forbidden', 403);
      approved = await db.getInternship(i.id);
    });

    let token = '';
    await check('internships: one-time evaluator link — too early before the window, shown once, works once, then the same 404 for used, replaced, expired and wrong tokens; token and hash never stored in audit or answers', async () => {
      const late = await ownApply('student3', { fromDate: day(1), toDate: day(60), termId: '2569-2' });
      const ls = await submit('student3', late);
      await approveAll(ls.caseId);
      const lateNow = await db.getInternship(late.id);
      await refused(x.createLink(await user('mgr'), lateNow.id, { version: lateNow.version }, 'https://scx.example'), 'too_early', 409);
      let i = approved;
      await refused(x.createLink(await user('sup2'), i.id, { version: i.version }, ''), 'not_found', 404);
      await refused(x.createLink(await user('admin'), i.id, { version: i.version }, ''), 'not_found', 404);
      const first = await x.createLink(await user('sup'), i.id, { version: i.version }, 'https://scx.example');
      assert.ok(first.url.startsWith('https://scx.example/intern-evaluate#'));
      const oldToken = first.url.split('#')[1];
      i = await db.getInternship(i.id);
      const second = await x.createLink(await user('mgr'), i.id, { version: i.version }, 'https://scx.example');
      token = second.url.split('#')[1];
      const hash = R.hashOf(token);
      const stored = await db.getInternship(i.id);
      assert.equal(stored.linkHash, hash);
      const view = await x.officeOne(await user('mgr'), i.id);
      const viewText = JSON.stringify(view);
      assert.ok(!viewText.includes(token) && !viewText.includes(hash) && !viewText.includes(oldToken));
      assert.equal(view.internship.link.active, true);
      for (const bad of [oldToken, 'x'.repeat(43), `${token.slice(0, 42)}${token.endsWith('A') ? 'B' : 'A'}`, '', 'short']) {
        const r = await call('POST', '/api/internships/evaluate/open', { body: { token: bad } });
        assert.equal(r.code, 'not_found', `${bad} ${r.status} ${r.err && r.err.message}`);
        assert.equal(r.status, 404);
      }
      const opened = await call('POST', '/api/internships/evaluate/open', { body: { token } });
      assert.equal(opened.status, 200);
      const form = opened.out.form;
      assert.equal(form.criteria.length, 6);
      assert.equal(form.student.name, 'Exam Student One');
      assert.ok(!JSON.stringify(form).includes('@') && !JSON.stringify(form).includes('s0001') && !JSON.stringify(form).includes('+66'));
      const scores = Object.fromEntries(form.criteria.map((c) => [c.key, 4]));
      assert.equal((await call('POST', '/api/internships/evaluate', { body: { token, name: '', scores } })).code, 'invalid_fields');
      assert.equal((await call('POST', '/api/internships/evaluate', { body: { token, name: 'Mentor Person', scores: { ...scores, quality: 6 } } })).code, 'invalid_fields');
      assert.equal((await call('POST', '/api/internships/evaluate', { body: { token, name: 'Mentor Person', scores: { ...scores, extra: 1 } } })).code, 'invalid_fields');
      const done = await call('POST', '/api/internships/evaluate', { body: { token, name: 'Mentor Person', scores, comment: MENTOR_MARK } });
      assert.deepEqual(done.out, { done: true });
      assert.equal((await call('POST', '/api/internships/evaluate', { body: { token, name: 'Mentor Person', scores } })).code, 'not_found');
      assert.equal((await call('POST', '/api/internships/evaluate/open', { body: { token } })).code, 'not_found');
      const after = await db.getInternship(i.id);
      assert.equal(after.linkHash, null);
      assert.equal(after.mentorEval.total, 24);
      await refused(x.createLink(await user('sup'), i.id, { version: after.version }, ''), 'already_evaluated', 409);
      const s3 = await db.getInternship(late.id);
      await x.setSupervisor(await user('mgr'), s3.id, { version: s3.version, supervisorId: ids.sup });
      clock.add(70 * DAY);
      try {
        const s4 = await db.getInternship(late.id);
        const link = await x.createLink(await user('sup'), s4.id, { version: s4.version }, '');
        const t = link.url.split('#')[1];
        clock.add(31 * DAY);
        assert.equal((await call('POST', '/api/internships/evaluate/open', { body: { token: t } })).code, 'not_found');
      } finally {
        clock.reset();
      }
      const text = JSON.stringify(audits);
      assert.ok(!text.includes(token) && !text.includes(hash) && !text.includes(oldToken));
      assert.ok(audits.some((e) => e.action === 'internship_link_created' && e.name === i.id));
      assert.ok(audits.some((e) => e.action === 'internship_mentor_evaluated' && e.name === i.id));
      approved = after;
    });

    await check('internships: supervisor evaluation and result — the integer pass suggestion at the boundary, result needs both evaluations or a waiver, students see shares without the mentor comment, managers correct within 30 days', async () => {
      assert.equal(R.suggestion({ mentorEval: { total: 3, max: 5 }, supervisorEval: { total: 3, max: 5 } }, 60), 'pass');
      assert.equal(R.suggestion({ mentorEval: { total: 3, max: 5 }, supervisorEval: { total: 2, max: 5 } }, 60), 'fail');
      assert.equal(R.suggestion({ mentorEval: { total: 29, max: 50 }, supervisorEval: { total: 31, max: 50 } }, 60), 'pass');
      assert.equal(R.suggestion({ mentorEval: { total: 29, max: 50 }, supervisorEval: { total: 30, max: 50 } }, 60), 'fail');
      assert.equal(R.suggestion({ mentorWaived: { reason: 'other' }, supervisorEval: { total: 18, max: 30 } }, 60), 'pass');
      assert.equal(R.suggestion({ mentorWaived: { reason: 'other' }, supervisorEval: { total: 17, max: 30 } }, 60), 'fail');
      assert.equal(R.suggestion({ supervisorEval: { total: 30, max: 30 } }, 60), null);
      let i = approved;
      await refused(x.superviseResult(await user('sup'), i.id, { version: i.version, result: 'pass' }), 'evaluation_missing', 409);
      const scores = Object.fromEntries(i.criteria.map((c) => [c.key, 3]));
      await refused(x.superviseEvaluate(await user('mgr'), i.id, { version: i.version, scores }), 'not_found', 404);
      const ev = await x.superviseEvaluate(await user('sup'), i.id, { version: i.version, scores });
      assert.equal(ev.internship.evaluations.suggestion, 'pass');
      i = await db.getInternship(i.id);
      await refused(x.superviseResult(await user('sup'), i.id, { version: i.version, result: 'maybe' }), 'invalid_fields', 400);
      const res = await x.superviseResult(await user('sup'), i.id, { version: i.version, result: 'pass' });
      assert.equal(res.internship.status, 'done');
      const own = await x.mine(await user('student'), i.id);
      assert.equal(own.evaluations.mentor.total, 24);
      assert.ok(!JSON.stringify(own).includes(MENTOR_MARK));
      assert.ok(!JSON.stringify(own).includes('Mentor Person') || own.internship.mentor.name === 'Mentor Person');
      i = await db.getInternship(i.id);
      await refused(x.correctResult(await user('mgr'), i.id, { version: i.version, result: 'fail' }), 'invalid_fields', 400);
      const fixed = await x.correctResult(await user('mgr'), i.id, { version: i.version, result: 'fail', reason: 'wrong entry' });
      assert.equal(fixed.internship.result, 'fail');
      assert.ok(audits.some((e) => e.action === 'internship_result_changed' && e.name.startsWith(i.id)));
      clock.add(31 * DAY);
      try {
        const cur = await db.getInternship(i.id);
        await refused(x.correctResult(await user('mgr'), i.id, { version: cur.version, result: 'pass', reason: 'again' }), 'result_closed', 409);
      } finally {
        clock.reset();
      }
      const other = await ownApply('student2', { termId: '2569-2', fromDate: day(-40), toDate: day(2) });
      const so = await submit('student2', other);
      await approveAll(so.caseId);
      let o = await db.getInternship(other.id);
      o = (await x.setSupervisor(await user('mgr'), o.id, { version: o.version, supervisorId: ids.sup2 })).internship;
      await refused(x.waiveMentor(await user('mgr'), o.id, { version: o.version, reason: 'bored' }), 'invalid_fields', 400);
      await refused(x.waiveMentor(await user('sup2'), o.id, { version: o.version, reason: 'other' }), 'not_found', 404);
      o = (await x.waiveMentor(await user('mgr'), o.id, { version: o.version, reason: 'no_response' })).internship;
      o = (await x.superviseEvaluate(await user('sup2'), o.id, { version: o.version, scores: Object.fromEntries((await db.getInternship(o.id)).criteria.map((c) => [c.key, 2])) })).internship;
      assert.equal(o.evaluations.suggestion, 'fail');
      o = (await x.superviseResult(await user('sup2'), o.id, { version: o.version, result: 'fail' })).internship;
      assert.equal(o.result, 'fail');
    });

    await check('internships: office — cancel before fromDate + 30 days only, report and counts in scope, admin and another unit refused', async () => {
      const list = await x.office(await user('mgr'), q({ limit: 500 }));
      assert.ok(list.total >= 3 && Array.isArray(list.counts));
      assert.equal((await x.office(await user('mgrFar'), q())).items.some((y) => y.student.userId === ids.student), false);
      await refused(x.office(await user('admin'), q()), 'forbidden', 403);
      await refused(x.officeOne(await user('mgrFar'), approved.id), 'not_found', 404);
      const caseOnly = await x.office(await user('mgr'), q({ case: approved.caseId }));
      assert.deepEqual(caseOnly.items.map((y) => y.id), [approved.id]);
      const rep = await x.report(await user('mgr'), q());
      assert.ok(rep.rows.every((r) => typeof r.count === 'number'));
      const far = (await x.me(await user('far'), q())).items.find((y) => y.status === 'pending');
      if (far) await approveAll(far.caseId).catch(() => null);
      const s3 = (await x.me(await user('student3'), q())).items.find((y) => y.status === 'approved' && y.placementId);
      const cur = await db.getInternship(s3.id);
      await refused(x.cancelInternship(await user('mgr'), cur.id, { version: cur.version }), 'invalid_fields', 400);
      const cancelled = await x.cancelInternship(await user('mgr'), cur.id, { version: cur.version, reason: 'company closed' });
      assert.equal(cancelled.internship.status, 'cancelled');
      assert.equal((await db.getInternPlacement(cur.placementId)).taken, 0);
      const old = await db.getInternship(approved.id);
      await refused(x.cancelInternship(await user('mgr'), old.id, { version: old.version, reason: 'x' }), 'internship_changed', 409);
    });

    await check('internships: notices and privacy — log text, comments, mentor comments and tokens never reach notices, audit, case payloads, describe rows or log lines', async () => {
      const since = Date.now() - DAY;
      const all = [];
      for (const k of ['student', 'student2', 'student3', 'sup', 'sup2', 'mgr', 'mgrRoot']) all.push(...(await x.noticesFor(await user(k), since)));
      const kinds = new Set(all.map((n) => n.kind));
      for (const k of ['internship_decided', 'internship_supervisor_set', 'intern_log_reviewed', 'internship_result_set', 'internship_mentor_done']) assert.ok(kinds.has(k), k);
      const cases = [];
      for (const i of await db.listInternships({ limit: 500 })) if (i.caseId) cases.push(await db.getCase(i.caseId));
      const def = require('../../server/lib/workflow').types.get('internships.application');
      const describe = cases.map((c) => def.describe(c));
      const blob = JSON.stringify({ all, audits, payloads: cases.map((c) => [c.payload, c.title, c.context]), describe, caught });
      for (const mark of [LOG_MARK, COMMENT_MARK, MENTOR_MARK, 'Mentor Person', 'mentor@example.org', '+66812345678']) assert.ok(!blob.includes(mark), mark);
      if (token) assert.ok(!blob.includes(token) && !blob.includes(R.hashOf(token)));
    });

    await check('internships: feature off — routes 404 before rights, no session, no notices; on again the data is intact', async () => {
      const before = await db.countInternships({});
      w.off.add('internships');
      try {
        for (const [method, url, who] of [['GET', '/api/internships/me', 'student'], ['GET', '/api/internships/settings', 'admin'], ['GET', '/api/internships/office', 'mgr'], ['POST', '/api/internships/evaluate/open', null]]) {
          const r = await call(method, url, { user: who ? await user(who) : null, body: {} });
          assert.equal(r.status, 404, url);
        }
        assert.deepEqual(await x.noticesFor(await user('student'), Date.now() - DAY), []);
      } finally {
        w.off.delete('internships');
      }
      assert.equal(await db.countInternships({}), before);
      const s = await x.session(await user('student'));
      assert.equal(s.own, true);
      assert.equal((await x.session(await user('admin'))).office, false);
      assert.equal((await x.session(await user('sup'))).supervising, true);
    });

    await check('internships: the student page asks for student data only from students and sends staff to the office page', async () => {
      assert.equal((await x.session(await user('student'))).student, true);
      for (const who of ['sup', 'mgr', 'admin']) assert.equal((await x.session(await user(who))).student, false, who);
      const page = require('node:fs').readFileSync(require('node:path').join(root, 'public/js/pages/internships.js'), 'utf8');
      const startAt = page.indexOf('start(async');
      const gate = page.indexOf('if (!s.student)', startAt);
      assert.ok(startAt > 0 && gate > startAt, 'the page checks the student flag');
      assert.ok(gate < page.indexOf('loadMine(0)', startAt) && gate < page.indexOf('findPlacements(0)', startAt), 'the check comes before the student lists load');
      assert.match(page.slice(gate), /location\.replace\(`\/internships-office/);
    });

    await check('internships: rate limits — 10 applications a day per student, then 429', async () => {
      const student = await user('student2');
      let last = null;
      for (let k = 0; k < 12; k += 1) last = await call('POST', '/api/internships', { user: student, body: { idemKey: idem() } });
      assert.equal(last.status, 429);
    });
  } finally {
    console.warn = realWarn;
    console.log = realLog;
    settings.saveOverrides({ ...settings.getOverrides() });
    w.cleanup();
  }
}

module.exports = { internshipsChecks, internshipWorld };
