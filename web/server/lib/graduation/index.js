'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const crypto = require('node:crypto');
const { HttpError } = require('../http');
const AR = require('../academics/rules');
const { createAcademics } = require('../academics');
const S = require('../grades/scale');
const { rowsFor } = require('../grades/summary');
const SR = require('../standing/rules');
const { createAdviseeCheck } = require('../records/advisees');
const { createApprover } = require('./approver');
const { compute, honoursOf } = require('./check');
const hooks = require('./hooks');
const R = require('./rules');

const TYPE = 'graduation.apply';
const STEPS = ['registrar', 'dean'];
const VIEW = 'graduation.view';
const MANAGE = 'graduation.manage';
const STAFF = [VIEW, MANAGE];
const APP_ID = /^ga_[A-Za-z0-9_-]{8,40}$/;
const CURRICULUM_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const USER_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const STATUSES = ['pending', 'approved', 'returned', 'rejected', 'withdrawn'];
const PAGE_MAX = 200;
const FEATURE = 'graduation';

const newId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;
const termYear = (term) => (term && Number(term.year) > 2300 ? Number(term.year) - 543 : term ? Number(term.year) : null);

function yearOfStudy(admissionYear, term) {
  const y = termYear(term);
  const a = Number(admissionYear);
  if (!y || !Number.isInteger(a) || a < 1900) return null;
  return Math.max(1, y - a + 1);
}

async function curriculaOf(db, list) {
  const out = new Map();
  for (const id of new Set(list.map((a) => a.curriculumId).filter(Boolean))) {
    const c = await db.getCurriculum(id);
    if (c) out.set(id, { code: c.code, name: c.name });
  }
  return out;
}

function createGraduationService({ db, settings, access, features = null, engine = () => null, log = console }) {
  const approver = createApprover({ db, access });
  const hasAdvisees = createAdviseeCheck();
  const academics = createAcademics({ db, settings, access });
  const featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  const svc = {};
  const ctxOf = () => ({ db, settings, features, log });
  const fail = (status, code, extra = null) => {
    const err = new HttpError(status, code);
    if (extra) Object.assign(err, extra);
    return err;
  };
  const get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
  const pageOf = (query) => ({
    limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get(query, 'limit')) || 50))),
    offset: Math.max(0, Math.floor(Number(get(query, 'offset')) || 0)),
  });
  const audit = (entry, by) => settings.audit({ ...entry, by: by ? by.id : 'system', byName: by ? by.name || '' : 'system' });
  const flow = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  const requireEngine = () => {
    const e = flow();
    if (!e) throw fail(409, 'approval_unavailable');
    return e;
  };
  const locks = new Map();
  const serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };

  svc.supported = () => ['getCurriculumRules', 'saveCurriculumRules', 'getGraduationApplication', 'listGraduationApplications', 'countGraduationApplications', 'saveGraduationApplication', 'listGrades', 'getCurriculum']
    .every((m) => typeof db[m] === 'function');
  svc.on = () => svc.supported() && featureOn(FEATURE);
  svc.can = (user, right, target) => approver.can(user, right, target);
  svc.staffOn = (user, student) => STAFF.some((k) => svc.can(user, k, student));
  svc.anyStaff = (user) => STAFF.some((k) => svc.can(user, k));

  function scopeOf(user, rights = STAFF) {
    const sets = rights.filter((k) => svc.can(user, k)).map((k) => access.scopeUnits(user, k));
    if (!sets.length) return [];
    if (sets.some((s) => s === null)) return null;
    return [...new Set(sets.flat())];
  }

  function unitScope(user, rights, unitId) {
    const scope = scopeOf(user, rights);
    if (!unitId) return scope;
    const tree = access.tree();
    if (!tree.byId.has(unitId)) throw fail(404, 'not_found');
    const below = [...tree.descendants(unitId)];
    if (scope === null) return below;
    if (!scope.includes(unitId)) throw fail(404, 'not_found');
    return below.filter((u) => scope.includes(u));
  }

  async function namesOf(ids) {
    const list = ids.length ? await db.listUsers({ ids, limit: ids.length }) : [];
    return new Map(list.map((u) => [u.id, u]));
  }

  async function recordOf(student) {
    const rec = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(student.id) : null;
    return rec && rec.open && typeof rec.open === 'object' ? rec.open : {};
  }

  async function currentTerm() {
    const id = await academics.currentTermId().catch(() => '');
    const terms = await db.listTerms();
    return terms.find((t) => t.id === id) || terms[terms.length - 1] || null;
  }

  async function testsFor(student, rules) {
    if (!featureOn('competency') || typeof db.listCompetencyResults !== 'function' || typeof db.listCompetencyTypes !== 'function') return null;
    if (!rules.tests.length) return [];
    const types = new Map((await db.listCompetencyTypes()).map((t) => [t.key, t]));
    const passed = new Set((await db.listCompetencyResults({ userId: student.id, status: 'current', limit: 5000 })).filter((r) => r.passed === true).map((r) => r.typeKey));
    return rules.tests.map((k) => ({ typeKey: k, name: (types.get(k) || {}).name || { en: k, th: k }, passed: passed.has(k) }));
  }

  async function transfersFor(student, curriculumId) {
    if (!featureOn('creditTransfer') || typeof db.listTransferCredits !== 'function') return [];
    const list = await db.listTransferCredits({ userId: student.id, status: 'current' });
    return (Array.isArray(list) ? list : []).filter((t) => t && (!t.curriculumId || t.curriculumId === curriculumId))
      .map((t) => ({ courseCode: String(t.courseCode || ''), credits: Number(t.credits) || 0 }));
  }

  async function courseInfoFor(codes) {
    const out = new Map();
    for (const code of codes) {
      const c = await db.getCourse(code);
      if (c) out.set(code, { name: c.name, credits: Number(c.credits) || 0, creditPattern: c.creditPattern || '' });
    }
    return out;
  }

  svc.build = async (viewer, student, { curriculumId = '' } = {}) => {
    const open = await recordOf(student);
    const homeId = typeof open.curriculumId === 'string' && open.curriculumId ? open.curriculumId : null;
    const wanted = curriculumId || homeId;
    if (!wanted) throw fail(409, 'no_curriculum');
    const curriculum = await db.getCurriculum(wanted);
    if (!curriculum) throw curriculumId ? fail(404, 'not_found') : fail(409, 'no_curriculum');
    const rules = R.rulesFor(curriculum, await db.getCurriculumRules(curriculum.id));
    const { rows, per, cfg } = await rowsFor(ctxOf(), viewer, student);
    const math = await S.loadMath();
    const termOrder = new Map(per.map((p, i) => [p.termId, i]));
    const graded = new Set(rows.map((r) => `${r.termId}|${r.courseCode}`));
    const inProgress = [];
    for (const e of await db.listSectionEnrollments({ userId: student.id, status: 'enrolled' })) {
      const s = await db.getSection(e.sectionId);
      if (!s || graded.has(`${s.termId}|${s.courseCode}`)) continue;
      const course = await db.getCourse(s.courseCode);
      inProgress.push({ courseCode: s.courseCode, termId: s.termId, credits: course ? Number(course.credits) || 0 : 0 });
    }
    const transfers = await transfersFor(student, curriculum.id);
    const tests = await testsFor(student, rules);
    const term = await currentTerm();
    const year = yearOfStudy(open['admission.year'], term);
    const gpax = per.length ? per[per.length - 1].cumulative.gpa : null;
    const codes = new Set([...(curriculum.courses || []).map((c) => c.courseCode), ...rows.map((r) => r.courseCode), ...inProgress.map((r) => r.courseCode)]);
    const activities = await hooks.activitiesFor(ctxOf(), { studentId: student.id, required: rules.activityHours });
    const result = compute({
      curriculum, courseInfo: await courseInfoFor([...codes]), rules, rows, inProgress, transfers, tests, activities, gpax, decimals: cfg.decimals, repeat: cfg.repeat, math, termOrder, yearOfStudy: year,
    });
    return { result, curriculum, rules, rows, transfers, yearOfStudy: year, gpax, homeId, simulation: curriculum.id !== homeId, recordStatus: open.status || null };
  };

  const curriculumOut = (c) => ({ id: c.id, code: c.code, name: c.name });

  async function applicationOf(student, { staff }) {
    const list = await db.listGraduationApplications({ userId: student.id, limit: 1 });
    const a = list[0];
    if (!a) return null;
    return { id: a.id, status: a.status, termId: a.termId, curriculumId: a.curriculumId, caseId: a.caseId, createdAt: a.createdAt, decidedAt: a.decidedAt, honours: staff || a.status === 'approved' ? a.honours : null };
  }

  async function standingOf(viewer, student) {
    if (!featureOn('academicStanding')) return null;
    try {
      const st = require('../approvals').flowFor(db).standing;
      return st && st.on() ? await st.latestFor(viewer, student) : null;
    } catch {
      return null;
    }
  }

  function full(built, extra = {}) {
    const { result } = built;
    return {
      curriculum: curriculumOut(built.curriculum), summary: result.summary, categories: result.categories, courses: result.courses, notCounted: result.notCounted,
      simulation: built.simulation, digest: result.digest, ...extra,
    };
  }

  const strip = (n) => ({ key: n.key, number: n.number, name: n.name, credits: n.credits, cs: n.cs, cw: n.cw, passed: n.passed, children: n.children.map(strip) });

  svc.isStudent = (user) => access.is.student(user);

  svc.me = async (user, query) => {
    if (!svc.isStudent(user)) throw fail(403, 'forbidden');
    const curriculumId = get(query, 'curriculumId');
    if (curriculumId && !CURRICULUM_ID.test(curriculumId)) throw fail(404, 'not_found');
    const built = await svc.build(user, user, { curriculumId });
    const term = await currentTerm();
    const application = await applicationOf(user, { staff: false });
    return full(built, {
      application: built.simulation ? null : application, standing: await standingOf(user, user), links: await hooks.linksFor(ctxOf(), { studentId: user.id, application }),
      terms: (await db.listTerms()).map((t) => ({ id: t.id, name: t.name })), currentTermId: term ? term.id : null, homeCurriculumId: built.homeId,
    });
  };

  async function studentOr404(userId) {
    const student = typeof userId === 'string' && USER_ID.test(userId) ? await db.findUserById(userId) : null;
    if (!student || !access.is.student(student)) throw fail(404, 'not_found');
    return student;
  }

  svc.studentFor = async (user, userId, query) => {
    const student = await studentOr404(userId);
    if (student.id === user.id) throw fail(404, 'not_found');
    const staff = svc.staffOn(user, student);
    const advisor = !staff && approver.usable(user) && isConfirmedAdvisor(user, student);
    if (!staff && !advisor) throw fail(404, 'not_found');
    const curriculumId = staff ? get(query, 'curriculumId') : '';
    if (curriculumId && !CURRICULUM_ID.test(curriculumId)) throw fail(404, 'not_found');
    const built = await svc.build(user, student, { curriculumId });
    await db.addGradeView({ studentId: student.id, viewerId: user.id, what: 'graduation' });
    const who = { id: student.id, name: student.name, studentId: student.studentId };
    if (!staff) {
      const s = built.result.summary;
      return {
        student: who, view: 'advisor', curriculum: curriculumOut(built.curriculum),
        summary: { passed: s.passed, credits: s.credits, tests: s.tests, years: s.years, gpax: { min: s.gpax.min, passed: s.gpax.passed }, categoriesPassed: s.categoriesPassed },
        categories: built.result.categories.map(strip),
      };
    }
    const honours = honoursOf({ gpax: built.gpax, rows: built.rows, transfers: built.transfers, yearOfStudy: built.yearOfStudy, normalYears: built.rules.normalYears, settings: SR.settingsOf(settings).honours });
    return full(built, { student: who, view: 'staff', honours, recordStatus: built.recordStatus, application: await applicationOf(student, { staff: true }), standing: await standingOf(user, student) });
  };

  svc.findStudents = async (user, query) => {
    const staff = svc.anyStaff(user);
    const advisor = !staff && approver.usable(user) && await hasAdvisees(db, user, access);
    if (!staff && !advisor) throw fail(403, 'forbidden');
    const q = get(query, 'q').trim().slice(0, 80);
    if (q.length < 2) return { students: [] };
    const scope = staff ? scopeOf(user) : null;
    const found = await db.listUsers({ q, active: true, roleId: 'student', limit: 50, ...(advisor ? { advisorId: user.id, advisorRecords: user.id } : scope ? { orgUnitIds: scope } : {}) });
    if (staff && !scope) found.push(...await db.listUsers({ q, active: true, role: 'student', orgUnitId: null, limit: 50 }));
    const allowed = (u) => (advisor ? isConfirmedAdvisor(user, u) : svc.staffOn(user, u));
    const seen = new Set();
    return {
      students: found.filter((u) => u && !seen.has(u.id) && seen.add(u.id) && u.id !== user.id && access.is.student(u) && allowed(u)).slice(0, 20).map((u) => ({ id: u.id, name: u.name, studentId: u.studentId })),
    };
  };

  svc.apply = async (user, body, { prove }) => {
    if (!svc.isStudent(user)) throw fail(403, 'forbidden');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'invalid_fields', { fields: { body: 'invalid' } });
    for (const k of Object.keys(body)) if (!['termId', 'digest', 'password', 'code'].includes(k)) throw fail(400, 'invalid_fields', { fields: { [k]: 'unknown_setting' } });
    const termId = typeof body.termId === 'string' ? body.termId : '';
    if (!AR.TERM_ID.test(termId) || !(await db.listTerms()).some((t) => t.id === termId)) throw fail(400, 'invalid_fields', { fields: { termId: 'invalid' } });
    if (typeof body.digest !== 'string' || !DIGEST.test(body.digest)) throw fail(400, 'invalid_fields', { fields: { digest: 'invalid' } });
    return serial(`apply:${user.id}`, async () => {
      if (await db.countGraduationApplications({ userId: user.id, status: 'pending' })) throw fail(409, 'application_open');
      const built = await svc.build(user, user);
      if (!built.result.summary.passed) throw fail(409, 'not_ready');
      if (built.result.digest !== body.digest) throw fail(409, 'graduation_check_changed');
      const e = requireEngine();
      await prove();
      const honours = honoursOf({ gpax: built.gpax, rows: built.rows, transfers: built.transfers, yearOfStudy: built.yearOfStudy, normalYears: built.rules.normalYears, settings: SR.settingsOf(settings).honours });
      const app = {
        id: newId('ga'), userId: user.id, curriculumId: built.curriculum.id, termId, unitId: user.orgUnitId || access.tree().rootId, digest: built.result.digest, honours, status: 'pending',
        caseId: newId('wf'), createdAt: new Date().toISOString(), decidedAt: null,
      };
      let saved;
      try {
        saved = await db.saveGraduationApplication(app, { expectedVersion: 0 });
      } catch (err) {
        if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'application_open');
        throw err;
      }
      try {
        await e.start({
          id: app.caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: user.orgUnitId || access.tree().rootId,
          title: { en: `Graduation application ${built.curriculum.code} ${termId}`, th: `คำขอสำเร็จการศึกษา ${built.curriculum.code} ${termId}` },
          payload: { applicationId: app.id, curriculumId: app.curriculumId, digest: app.digest },
        });
      } catch (err) {
        await db.saveGraduationApplication({ ...saved, status: 'withdrawn', decidedAt: new Date().toISOString() }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      audit({ action: 'graduation_applied', name: `${app.id} ${built.curriculum.code} ${termId}` }, user);
      return { application: { id: app.id, status: app.status, termId, caseId: app.caseId } };
    });
  };

  async function close(app, status) {
    const cur = await db.getGraduationApplication(app.id);
    if (!cur || cur.status !== 'pending') return cur;
    return db.saveGraduationApplication({ ...cur, status, decidedAt: new Date().toISOString() }, { expectedVersion: cur.version });
  }

  svc.withdraw = async (user, id) => {
    const app = typeof id === 'string' && APP_ID.test(id) ? await db.getGraduationApplication(id) : null;
    if (!app || app.userId !== user.id) throw fail(404, 'not_found');
    if (app.status !== 'pending') throw fail(409, 'case_closed');
    const e = requireEngine();
    const c = app.caseId && typeof db.getCase === 'function' ? await db.getCase(app.caseId) : null;
    if (c && c.status === 'pending') await e.cancel(c.id, user);
    const saved = await close(app, 'withdrawn');
    return { application: { id: saved.id, status: saved.status } };
  };

  svc.office = async (user, query) => {
    if (!svc.anyStaff(user)) throw fail(403, 'forbidden');
    const status = get(query, 'status');
    const termId = get(query, 'termId');
    if (status && !STATUSES.includes(status)) throw fail(400, 'invalid_fields', { fields: { status: 'invalid' } });
    if (termId && !AR.TERM_ID.test(termId)) throw fail(400, 'invalid_fields', { fields: { termId: 'invalid' } });
    const unitIds = unitScope(user, STAFF, get(query, 'unitId'));
    const { limit, offset } = pageOf(query);
    const filter = { ...(status ? { status } : {}), ...(termId ? { termId } : {}), ...(unitIds ? { unitIds } : {}) };
    const list = await db.listGraduationApplications({ ...filter, limit, offset });
    const users = await namesOf([...new Set(list.map((a) => a.userId))]);
    const curricula = await curriculaOf(db, list);
    const counts = {};
    for (const s of STATUSES) counts[s] = await db.countGraduationApplications({ ...filter, status: s });
    return {
      items: list.map((a) => {
        const u = users.get(a.userId);
        return { id: a.id, student: u ? { id: u.id, name: u.name, studentId: u.studentId } : { id: a.userId, name: '', studentId: '' }, curriculumId: a.curriculumId, curriculum: curricula.get(a.curriculumId) || null, termId: a.termId, status: a.status, honours: a.honours, caseId: a.caseId, createdAt: a.createdAt, decidedAt: a.decidedAt };
      }),
      total: await db.countGraduationApplications(filter),
      counts,
    };
  };

  svc.recordStatus = async (user, query) => {
    if (!svc.anyStaff(user)) throw fail(403, 'forbidden');
    if (!featureOn('studentRecords') || typeof db.getStudentRecord !== 'function') return { items: [], total: 0 };
    const unitIds = scopeOf(user);
    const { limit, offset } = pageOf(query);
    const out = [];
    for (let from = 0; ; from += 500) {
      const list = await db.listGraduationApplications({ status: 'approved', ...(unitIds ? { unitIds } : {}), limit: 500, offset: from });
      const records = new Map((list.length ? await db.listStudentRecords({ userIds: [...new Set(list.map((a) => a.userId))], limit: list.length }) : []).map((x) => [x.userId, x]));
      for (const a of list) {
        const open = (records.get(a.userId) || {}).open || {};
        if (open.status !== 'graduated') out.push({ a, status: open.status || null });
      }
      if (list.length < 500) break;
    }
    const pageRows = out.slice(offset, offset + limit);
    const users = await namesOf([...new Set(pageRows.map((x) => x.a.userId))]);
    return {
      items: pageRows.map(({ a, status }) => {
        const u = users.get(a.userId);
        return { userId: a.userId, studentId: u ? u.studentId : '', name: u ? u.name : '', current: status, want: 'graduated', applicationId: a.id };
      }),
      total: out.length,
    };
  };

  async function curriculumOr404(id) {
    const c = typeof id === 'string' && CURRICULUM_ID.test(id) ? await db.getCurriculum(id) : null;
    if (!c) throw fail(404, 'not_found');
    return c;
  }

  async function testKeysFor(current) {
    if (featureOn('competency') && typeof db.listCompetencyTypes === 'function') return new Set((await db.listCompetencyTypes()).filter((t) => t.active !== false).map((t) => t.key));
    return new Set(current.tests);
  }

  svc.rulesView = async (user, id) => {
    const c = await curriculumOr404(id);
    const at = { unitId: c.unitId || null };
    if (![VIEW, MANAGE].some((k) => svc.can(user, k, at)) && !access.can(user, 'academics.view', at)) throw fail(404, 'not_found');
    const rules = R.rulesFor(c, await db.getCurriculumRules(c.id));
    const types = featureOn('competency') && typeof db.listCompetencyTypes === 'function' ? (await db.listCompetencyTypes()).filter((t) => t.active !== false).map((t) => ({ key: t.key, name: t.name })) : [];
    return {
      curriculum: { id: c.id, code: c.code, name: c.name, totalCredits: c.totalCredits, categories: c.categories || [] }, rules, tests: types, canEdit: svc.can(user, MANAGE, at),
      maxPoints: (await S.loadMath()).maxPointsOf(S.settingsOf(settings).scale),
    };
  };

  svc.rulesSave = async (user, id, body, { prove }) => {
    const c = await curriculumOr404(id);
    const at = { unitId: c.unitId || null };
    if (!svc.can(user, MANAGE, at)) throw [VIEW].some((k) => svc.can(user, k, at)) ? fail(403, 'forbidden') : fail(404, 'not_found');
    const { password, code, version, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    return serial(`rules:${c.id}`, async () => {
      const saved = await db.getCurriculumRules(c.id);
      const current = R.rulesFor(c, saved);
      if (!Number.isInteger(version) || version !== current.version) throw fail(409, 'rules_changed');
      const maxPoints = (await S.loadMath()).maxPointsOf(S.settingsOf(settings).scale);
      const next = R.readRules(given, { curriculum: c, maxPoints, testKeys: await testKeysFor(current) });
      if (!featureOn('competency') && given.tests === undefined) next.tests = current.tests;
      await prove();
      let out;
      try {
        out = await db.saveCurriculumRules({ curriculumId: c.id, ...next, updatedBy: user.id }, { expectedVersion: current.version });
      } catch (err) {
        if (err && err.code === 'SCX_CONFLICT') throw fail(409, 'rules_changed');
        throw err;
      }
      audit({ action: 'graduation_rules_changed', name: `${c.code} v${out.version}` }, user);
      return { rules: R.rulesFor(c, out) };
    });
  };

  async function appFor(c) {
    const p = c.payload || {};
    const app = typeof p.applicationId === 'string' && APP_ID.test(p.applicationId) ? await db.getGraduationApplication(p.applicationId) : null;
    return app && app.caseId === c.id ? app : null;
  }

  svc.eligible = async (c, user, step) => {
    if (!(await appFor(c))) return false;
    return approver.eligible(c, user, step, { extraOf: (stepId, spec) => (spec.kind === 'permission' && String(spec.permission).startsWith('graduation.') ? [] : [VIEW]) });
  };

  svc.guard = async (c, { action }) => {
    const app = await appFor(c);
    if (!app) throw fail(409, 'graduation_check_changed');
    if (action === 'cancel') return;
    if (app.status !== 'pending') throw fail(409, 'graduation_check_changed');
    const student = await db.findUserById(app.userId);
    if (!student) throw fail(409, 'graduation_check_changed');
    const built = await svc.build(student, student, { curriculumId: app.curriculumId });
    if (built.result.digest !== (c.payload || {}).digest || !built.result.summary.passed) throw fail(409, 'graduation_check_changed');
  };

  svc.onDecided = async (c) => {
    const app = await appFor(c);
    if (!app || app.status !== 'pending') return;
    const map = { approved: 'approved', rejected: 'rejected', returned: 'returned', cancelled: 'withdrawn' };
    if (!map[c.status]) return;
    await close(app, map[c.status]);
    if (c.status === 'approved') audit({ action: 'graduation_approved', name: `${app.id} ${app.curriculumId} ${app.termId}` }, null);
  };

  svc.hiddenFrom = (c, user) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && approver.held(user);

  svc.session = async (user) => {
    const office = svc.anyStaff(user);
    return { own: access.is.student(user), office, advisor: !office && approver.usable(user) && await hasAdvisees(db, user, access) };
  };

  svc.exportRows = async (user) => {
    const unitIds = scopeOf(user, [MANAGE]);
    if (unitIds && !unitIds.length) return [];
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
      const list = await db.listGraduationApplications({ ...(unitIds ? { unitIds } : {}), status: ['pending', 'approved'], limit: 1000, offset });
      const users = await namesOf([...new Set(list.map((a) => a.userId))]);
      for (const a of list) {
        const u = users.get(a.userId);
        if (!u || u.id === user.id || !svc.can(user, MANAGE, u)) continue;
        rows.push({ student_id: u.studentId || '', curriculum_id: a.curriculumId, term_id: a.termId, status: a.status, honours: a.honours || '' });
      }
      if (list.length < 1000 || offset >= 20000) break;
    }
    return rows;
  };

  svc.scopeOf = scopeOf;
  svc.unitScope = unitScope;
  svc.namesOf = namesOf;
  return svc;
}

function describe(c) {
  const p = c.payload || {};
  return [
    { key: 'applicationId', label: { en: 'Application', th: 'คำขอ' }, value: String(p.applicationId || '') },
    { label: { en: 'Curriculum', th: 'หลักสูตร' }, value: String(p.curriculumId || '') },
  ];
}

const href = (c) => `/graduation?case=${encodeURIComponent(c.id)}`;

module.exports = { createGraduationService, curriculaOf, describe, href, TYPE, STEPS, VIEW, MANAGE, yearOfStudy, termYear, FEATURE };
