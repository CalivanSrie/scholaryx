'use strict';

const crypto = require('node:crypto');
const { HttpError, str } = require('../lib/http');
const { createProof } = require('../lib/proof');
const R = require('../lib/academics/rules');
const { createAcademics, supportedBy } = require('../lib/academics');
const { dutiesOutside, unitNameOf } = require('../lib/academics/outside');
const { ANY, rejectUnknown } = require('../lib/admin-guard');

require('../lib/academics/imports');
const enrolmentHistory = require('../lib/registration/history');
const guards = require('../lib/academics/section-guards');

const PAGE = 50;
const MAX_PAGE = 200;
const MAX_ROSTER = 5000;
const MAX_CHOICES = 20;
const PROVEN_STATUSES = new Set(['grading', 'closed']);
const TERM_READERS = ['registration.manage', 'registration.approve', 'grades.review', 'grades.approve', 'grades.manage', 'grades.view', 'exams.manage', 'exams.approve', 'internships.manage'];
const opt = { feature: 'academics' };

function register(route, ctx) {
  const { db, settings, access, auth, mail = null } = ctx;
  const academics = createAcademics({ db, settings, access });
  ctx.academics = academics;
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const log = (user, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  const historyInOneStep = () => typeof db.closeRegRequest === 'function';
  const need = () => {
    if (!supportedBy(db)) throw new HttpError(404, 'not_found');
  };
  const rootId = () => access.tree().rootId;
  const at = (unitId) => ({ unitId: unitId || rootId() });
  const canManage = (user, unitId) => access.can(user, 'academics.manage', at(unitId));
  const canSee = (user, unitId) => canManage(user, unitId) || access.can(user, 'academics.view', at(unitId));
  const isStaff = (user) => access.can(user, 'academics.manage') || access.can(user, 'academics.view');
  const managesAll = (user) => canManage(user, null);
  function scopeOf(user) {
    const lists = ['academics.manage', 'academics.view'].filter((p) => access.can(user, p)).map((p) => access.scopeUnits(user, p));
    if (lists.some((l) => l === null)) return null;
    return [...new Set(lists.flat())];
  }
  function requireStaff(user) {
    need();
    if (!isStaff(user)) throw new HttpError(403, 'staff_only');
  }
  function requireManage(user, unitId) {
    if (!access.can(user, 'academics.manage')) throw new HttpError(403, 'staff_only');
    if (!canManage(user, unitId)) throw new HttpError(403, 'out_of_scope');
  }
  const pageOf = (query) => {
    const limit = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(query.get('limit'), 10) || PAGE));
    const offset = Math.min(1000000, Math.max(0, Number.parseInt(query.get('offset'), 10) || 0));
    return { limit, offset };
  };
  const conflict = (code, detail) => {
    const err = new HttpError(409, code);
    if (detail) err.detail = JSON.stringify(detail);
    return err;
  };

  function unitView(u) {
    return { id: u.id, code: u.code, kind: u.kind, name: u.name, parentId: u.parentId || null };
  }

  async function people(ids) {
    const out = new Map();
    const wanted = [...new Set(ids)].slice(0, MAX_ROSTER);
    if (wanted.length && typeof db.listUsers === 'function') {
      const asked = new Set(wanted);
      for (const u of await db.listUsers({ ids: wanted, limit: wanted.length })) if (u && asked.has(u.id)) out.set(u.id, { id: u.id, name: u.name, studentId: u.studentId });
    }
    for (const id of wanted.filter((x) => !out.has(x))) {
      const u = await db.findUserById(id);
      if (u) out.set(id, { id: u.id, name: u.name, studentId: u.studentId });
    }
    return out;
  }

  async function teachersFrom(value) {
    const list = Array.isArray(value) ? value : (typeof value === 'string' ? value : '').split(/[\s,;|]+/);
    const ids = [];
    for (const raw of list.map((x) => (typeof x === 'string' ? str(x, 80) : '')).filter(Boolean).slice(0, R.LIMITS.teachers + 1)) {
      if (ids.length >= R.LIMITS.teachers) throw R.invalid({ teachers: 'too_many' });
      const u = await db.findUserByLogin(raw);
      if (!u || u.active === false) throw R.invalid({ teachers: `unknown:${raw.slice(0, 40)}` });
      if (!access.is.teacher(u)) throw R.invalid({ teachers: `not_teacher:${raw.slice(0, 40)}` });
      if (!ids.includes(u.id)) ids.push(u.id);
    }
    return ids;
  }

  async function teacherChoices(q) {
    if (q.length < 2) return [];
    const signing = (typeof db.listRoles === 'function' ? await db.listRoles() : []).filter((r) => (r.permissions || []).includes('sign.requests')).map((r) => r.id);
    const found = new Map();
    for (const by of [{ role: 'teacher' }, ...signing.map((roleId) => ({ roleId }))]) {
      for (const u of await db.listUsers({ ...by, q, nameOrNumber: true, active: true, limit: MAX_CHOICES })) if (u.studentId && access.is.teacher(u)) found.set(u.id, u);
    }
    return [...found.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'th')).slice(0, MAX_CHOICES).map((u) => ({ login: u.studentId, name: u.name }));
  }

  async function termOr404(id) {
    const term = (await db.listTerms()).find((t) => t.id === id);
    if (!term) throw new HttpError(404, 'not_found');
    return term;
  }

  async function refuseClosed(...termIds) {
    const closed = new Set((await db.listTerms()).filter((t) => t.status === 'closed').map((t) => t.id));
    if (termIds.some((id) => closed.has(id))) throw conflict('term_closed');
  }

  route('GET', '/api/academics/overview', async ({ user }) => {
    requireStaff(user);
    const scope = access.scopeUnits(user, 'academics.manage');
    const tree = access.tree();
    return {
      settings: academics.settings(),
      terms: await db.listTerms(),
      currentTermId: await academics.currentTermId(),
      can: { manage: access.can(user, 'academics.manage'), manageAll: managesAll(user), view: true },
      units: access.loaded() ? tree.list.filter((u) => u.active !== false).map(unitView) : [],
      manageable: access.can(user, 'academics.manage') ? scope : [],
      rootId: tree.rootId,
    };
  }, opt);

  route('POST', '/api/academics/settings', async ({ user, req, body }) => {
    requireStaff(user);
    if (!managesAll(user)) throw new HttpError(403, access.can(user, 'academics.manage') ? 'out_of_scope' : 'staff_only');
    rejectUnknown(body, { pattern: ANY, timezone: ANY, yearEra: ANY, creditLimit: ANY }, { code: 'invalid_fields' });
    const next = R.readSettings(body, academics.settings());
    await proof.prove(req, user, body);
    const before = academics.settings();
    settings.saveOverrides({ ...settings.getOverrides(), academics: next });
    log(user, { action: 'academics_settings_changed', name: Object.keys(next).filter((k) => before[k] !== next[k]).map((k) => `${k} ${before[k]} → ${next[k]}`).join('; ') || 'no change' });
    return { settings: academics.settings() };
  }, opt);

  route('GET', '/api/academics/terms', async ({ user }) => {
    need();
    const staff = isStaff(user);
    if (!staff && !TERM_READERS.some((p) => access.can(user, p))) throw new HttpError(403, 'staff_only');
    const terms = await db.listTerms();
    return { terms: staff ? terms : terms.map(({ id, name, startsOn, endsOn }) => ({ id, name, startsOn, endsOn })), currentTermId: await academics.currentTermId(), staff };
  }, opt);

  route('POST', '/api/academics/terms', async ({ user, body }) => {
    requireStaff(user);
    requireManage(user, null);
    const term = R.readTerm(body, { settings });
    if ((await db.listTerms()).some((t) => t.id === term.id)) throw conflict('term_exists');
    const saved = await db.saveTerm(term);
    log(user, { action: 'term_created', name: `${saved.id} (${saved.status})` });
    return { term: saved };
  }, opt);

  route('POST', '/api/academics/terms/:id', async ({ user, req, params, body }) => {
    requireStaff(user);
    requireManage(user, null);
    const current = await termOr404(params.id);
    const term = R.readTerm({ ...body, year: current.year, code: current.code }, { settings });
    const fields = ['name', 'kind', 'startsOn', 'endsOn', 'status'];
    if (current.status === 'closed' && term.status === 'closed') {
      if (fields.some((k) => JSON.stringify(current[k]) !== JSON.stringify(term[k]))) throw conflict('term_closed');
      return { term: current };
    }
    if (term.status !== current.status && (PROVEN_STATUSES.has(term.status) || current.status === 'closed')) await proof.prove(req, user, body);
    const saved = await db.saveTerm({ ...term, importedAt: current.importedAt || null });
    const changed = fields.filter((k) => JSON.stringify(current[k]) !== JSON.stringify(saved[k]));
    log(user, { action: 'term_updated', name: `${saved.id}: ${changed.join(', ') || 'no change'}${changed.includes('status') ? ` (${current.status} → ${saved.status})` : ''}` });
    return { term: saved };
  }, opt);

  route('POST', '/api/academics/terms/:id/delete', async ({ user, req, params, body }) => {
    requireStaff(user);
    requireManage(user, null);
    await termOr404(params.id);
    await refuseClosed(params.id);
    await proof.prove(req, user, body);
    const uses = typeof db.termUse === 'function' ? await db.termUse(params.id) : {};
    if (Object.keys(uses).length) throw conflict('term_in_use', { uses });
    try {
      await db.deleteTerm(params.id);
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw conflict('term_in_use');
      throw err;
    }
    log(user, { action: 'term_deleted', name: params.id });
    return { ok: true };
  }, opt);

  route('GET', '/api/academics/terms/:id/events', async ({ user, params }) => {
    requireStaff(user);
    await termOr404(params.id);
    return { events: await db.listCalendarEvents({ termId: params.id }) };
  }, opt);

  route('POST', '/api/academics/events', async ({ user, body }) => {
    requireStaff(user);
    const termIds = new Set((await db.listTerms()).map((t) => t.id));
    const event = R.readEvent(body, { settings, tree: access.tree(), termIds });
    requireManage(user, event.unitId);
    const id = str(body.id, 40);
    let current = null;
    if (id) {
      current = (await db.listCalendarEvents({})).find((e) => e.id === id) || null;
      if (!current) throw new HttpError(404, 'not_found');
      requireManage(user, current.unitId);
    }
    await refuseClosed(event.termId, ...(current ? [current.termId] : []));
    const saved = await db.saveCalendarEvent({ ...event, id: current ? current.id : `ev_${crypto.randomBytes(8).toString('hex')}` });
    log(user, { action: current ? 'calendar_event_updated' : 'calendar_event_created', name: `${saved.termId} ${saved.kind} ${saved.startsOn}–${saved.endsOn}` });
    return { event: saved };
  }, opt);

  route('POST', '/api/academics/events/:id/delete', async ({ user, req, params, body }) => {
    requireStaff(user);
    const current = (await db.listCalendarEvents({})).find((e) => e.id === params.id);
    if (!current) throw new HttpError(404, 'not_found');
    requireManage(user, current.unitId);
    await refuseClosed(current.termId);
    await proof.prove(req, user, body);
    await db.deleteCalendarEvent(current.id);
    log(user, { action: 'calendar_event_deleted', name: `${current.termId} ${current.kind} ${current.startsOn}–${current.endsOn}` });
    return { ok: true };
  }, opt);

  route('GET', '/api/academics/courses', async ({ user, query }) => {
    requireStaff(user);
    const { limit, offset } = pageOf(query);
    const active = query.get('active') === 'true' ? true : query.get('active') === 'false' ? false : undefined;
    const list = await db.listCourses({ q: str(query.get('q'), 80), unitIds: scopeOf(user), active, limit: limit + 1, offset });
    return { courses: list.slice(0, limit), more: list.length > limit };
  }, opt);

  async function courseOr404(user, code) {
    const course = await db.getCourse(String(code || '').toUpperCase());
    if (!course || !canSee(user, course.unitId)) throw new HttpError(404, 'not_found');
    return course;
  }

  async function checkPrerequisites(course) {
    const problem = await R.prerequisiteProblem(db, course);
    if (problem) throw R.invalid({ prerequisites: problem });
  }

  route('GET', '/api/academics/courses/:code', async ({ user, params }) => {
    requireStaff(user);
    return { course: await courseOr404(user, params.code) };
  }, opt);

  route('POST', '/api/academics/courses', async ({ user, body }) => {
    requireStaff(user);
    const course = R.readCourse(body, { settings, tree: access.tree() });
    requireManage(user, course.unitId);
    if (await db.getCourse(course.code)) throw conflict('course_exists');
    await checkPrerequisites(course);
    const saved = await db.saveCourse(course);
    log(user, { action: 'course_created', name: `${saved.code} (${saved.credits})` });
    return { course: saved };
  }, opt);

  route('POST', '/api/academics/courses/:code', async ({ user, params, body }) => {
    requireStaff(user);
    const current = await courseOr404(user, params.code);
    requireManage(user, current.unitId);
    const course = R.readCourse(body, { settings, tree: access.tree(), code: current.code });
    requireManage(user, course.unitId);
    await checkPrerequisites(course);
    if (current.active !== false && course.active === false) {
      const open = await guards.openSectionsOf(db, current.code);
      if (open.length && body.confirmSections !== open.length) throw conflict('course_has_sections', { sections: open.length, terms: [...new Set(open.map((s) => s.termId))] });
    }
    const saved = await db.saveCourse({ ...course, faculty: current.faculty || '' });
    const changed = ['name', 'credits', 'creditPattern', 'unitId', 'prerequisites', 'description', 'active'].filter((k) => JSON.stringify(current[k]) !== JSON.stringify(saved[k]));
    log(user, { action: 'course_updated', name: `${saved.code}: ${changed.join(', ') || 'no change'}` });
    return { course: saved };
  }, opt);

  async function checkCurriculumCourses(c) {
    for (const x of c.courses) if (!(await db.getCourse(x.courseCode))) throw R.invalid({ courses: `unknown:${x.courseCode}` });
  }

  async function curriculumOr404(user, id) {
    const c = await db.getCurriculum(id);
    if (!c || !canSee(user, c.unitId)) throw new HttpError(404, 'not_found');
    return c;
  }

  route('GET', '/api/academics/curricula', async ({ user }) => {
    requireStaff(user);
    return { curricula: await db.listCurricula({ unitIds: scopeOf(user) }) };
  }, opt);

  route('GET', '/api/academics/curricula/:id', async ({ user, params }) => {
    requireStaff(user);
    return { curriculum: await curriculumOr404(user, params.id) };
  }, opt);

  async function saveCurriculum(c) {
    try {
      return await db.saveCurriculum(c);
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw conflict('curriculum_exists');
      throw err;
    }
  }

  route('POST', '/api/academics/curricula', async ({ user, body }) => {
    requireStaff(user);
    const c = R.readCurriculum(body, { settings, tree: access.tree() });
    requireManage(user, c.unitId);
    await checkCurriculumCourses(c);
    const saved = await saveCurriculum({ ...c, id: `cur_${crypto.randomBytes(8).toString('hex')}` });
    log(user, { action: 'curriculum_created', name: `${saved.code} (${saved.courses.length} courses)` });
    return { curriculum: saved };
  }, opt);

  route('POST', '/api/academics/curricula/:id', async ({ user, params, body }) => {
    requireStaff(user);
    const current = await curriculumOr404(user, params.id);
    requireManage(user, current.unitId);
    const c = R.readCurriculum(body, { settings, tree: access.tree() });
    requireManage(user, c.unitId);
    await checkCurriculumCourses(c);
    const saved = await saveCurriculum({ ...c, id: current.id });
    log(user, { action: 'curriculum_updated', name: `${saved.code} (${saved.courses.length} courses)` });
    return { curriculum: saved };
  }, opt);

  async function counts(sectionIds) {
    const out = new Map();
    if (sectionIds.length && typeof db.seatCounts === 'function') {
      for (const c of await db.seatCounts(sectionIds)) out.set(c.sectionId, c.enrolled + c.audit);
    }
    for (const id of sectionIds.filter((x) => !out.has(x))) {
      const list = await db.listSectionEnrollments({ sectionId: id, status: R.COUNTED });
      out.set(id, list.length);
    }
    return out;
  }

  async function sectionRows(list) {
    const codes = [...new Set(list.map((s) => s.courseCode))];
    const courses = new Map();
    for (const code of codes) courses.set(code, await db.getCourse(code));
    const names = await people(list.flatMap((s) => s.teacherIds));
    const enrolled = await counts(list.map((s) => s.id));
    return list.map((s) => {
      const c = courses.get(s.courseCode);
      return {
        ...s,
        course: c ? { code: c.code, name: c.name, credits: c.credits, creditPattern: c.creditPattern } : { code: s.courseCode, name: {}, credits: 0, creditPattern: '' },
        teachers: s.teacherIds.map((id) => names.get(id) || { id, name: '–', studentId: '' }),
        enrolled: enrolled.get(s.id) || 0,
      };
    });
  }

  route('GET', '/api/academics/teachers', async ({ user, query }) => {
    requireStaff(user);
    if (!access.can(user, 'academics.manage')) throw new HttpError(403, 'staff_only');
    return { teachers: await teacherChoices(str(query.get('q'), 40)) };
  }, opt);

  route('GET', '/api/academics/sections', async ({ user, query }) => {
    requireStaff(user);
    const { limit, offset } = pageOf(query);
    const termId = R.termParam(query.get('termId'));
    const courseCode = str(query.get('courseCode'), 20).toUpperCase();
    const list = await db.listSections({ termId: termId || undefined, courseCode: courseCode || undefined, unitIds: scopeOf(user), limit: limit + 1, offset });
    return { sections: await sectionRows(list.slice(0, limit)), more: list.length > limit };
  }, opt);

  async function sectionFor(user, id, { teacherToo = true } = {}) {
    need();
    const s = await db.getSection(id);
    if (!s) throw new HttpError(404, 'not_found');
    if (canSee(user, s.unitId) || (teacherToo && s.teacherIds.includes(user.id))) return s;
    throw new HttpError(404, 'not_found');
  }

  route('GET', '/api/academics/sections/:id', async ({ user, params }) => {
    const s = await sectionFor(user, params.id);
    const [row] = await sectionRows([s]);
    const list = await db.listSectionEnrollments({ sectionId: s.id });
    const names = await people(list.map((e) => e.userId));
    const students = list.map((e) => {
      const p = names.get(e.userId) || { id: e.userId, name: '–', studentId: '' };
      return { userId: e.userId, name: p.name, studentId: p.studentId, status: e.status, source: e.source, at: e.at };
    }).sort((a, b) => String(a.studentId).localeCompare(String(b.studentId)));
    const termClosed = (await db.listTerms()).some((t) => t.id === s.termId && t.status === 'closed');
    return { section: row, students, canManage: canManage(user, s.unitId), termClosed };
  }, opt);

  async function readSectionBody(user, body, current) {
    const fixed = current ? { termId: current.termId, courseCode: current.courseCode, section: current.section } : null;
    const base = R.readSection(body, { tree: access.tree(), fixed });
    const fields = {};
    if (!(await db.listTerms()).some((t) => t.id === base.termId)) fields.termId = 'unknown';
    const course = await db.getCourse(base.courseCode);
    if (!course) fields.courseCode = 'unknown';
    else if (!current && course.active === false) fields.courseCode = 'course_inactive';
    if (Object.keys(fields).length) throw R.invalid(fields);
    const unitGiven = body.unitId !== undefined && body.unitId !== null && body.unitId !== '';
    const unitId = unitGiven ? base.unitId : current ? current.unitId : course.unitId || null;
    const teacherIds = body.teachers === undefined && current ? current.teacherIds : await teachersFrom(body.teachers);
    requireManage(user, unitId);
    return { ...base, unitId, teacherIds };
  }

  async function refuseClash(section, before, body) {
    const clashes = await guards.clashesOf(db, section, before);
    const seen = new Set(Array.isArray(body.confirmClash) ? body.confirmClash : []);
    if (clashes.every((c) => seen.has(c.sectionId))) return clashes;
    const names = await people(clashes.flatMap((c) => c.teacherIds));
    throw conflict('section_clash', clashes.map(({ teacherIds, ...c }) => ({ ...c, teachers: teacherIds.map((id) => (names.get(id) || { name: '–' }).name) })));
  }

  const clashNote = (clashes) => (clashes.length ? ` (time clash confirmed with ${clashes.map((c) => c.sectionId).join(', ')})` : '');

  route('POST', '/api/academics/sections', async ({ user, body }) => {
    requireStaff(user);
    const s = await readSectionBody(user, body, null);
    await refuseClosed(s.termId);
    if (await db.getSection(s.id)) throw conflict('section_exists');
    const clashes = await refuseClash(s, null, body);
    const saved = await db.saveSection(s);
    log(user, { action: 'section_created', name: `${saved.id}${clashNote(clashes)}` });
    return { section: saved };
  }, opt);

  route('POST', '/api/academics/sections/:id', async ({ user, params, body }) => {
    requireStaff(user);
    const current = await sectionFor(user, params.id, { teacherToo: false });
    requireManage(user, current.unitId);
    const s = await readSectionBody(user, body, current);
    await refuseClosed(current.termId, s.termId);
    if (Number.isInteger(s.seats) && s.seats !== current.seats) {
      const n = await guards.enrolledIn(db, current.id);
      if (s.seats < n) throw R.invalid({ seats: `below_enrolled:${n}` });
    }
    const clashes = await refuseClash(s, current, body);
    const saved = await db.saveSection(s);
    const changed = ['teacherIds', 'seats', 'schedule', 'unitId'].filter((k) => JSON.stringify(current[k]) !== JSON.stringify(saved[k]));
    log(user, { action: 'section_updated', name: `${saved.id}: ${changed.join(', ') || 'no change'}${clashNote(clashes)}` });
    return { section: saved };
  }, opt);

  route('POST', '/api/academics/sections/:id/delete', async ({ user, req, params, body }) => {
    requireStaff(user);
    const current = await sectionFor(user, params.id, { teacherToo: false });
    requireManage(user, current.unitId);
    await refuseClosed(current.termId);
    const uses = await guards.usesOf(db, current.id);
    if (uses) throw conflict('section_in_use', { uses });
    await proof.prove(req, user, body);
    try {
      await db.deleteSection(current.id, { unused: true });
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw conflict('section_in_use', { uses: err.uses || {} });
      throw err;
    }
    log(user, { action: 'section_deleted', name: current.id });
    return { ok: true };
  }, opt);

  route('POST', '/api/academics/sections/:id/enrollments', async ({ user, params, body }) => {
    requireStaff(user);
    const s = await sectionFor(user, params.id, { teacherToo: false });
    requireManage(user, s.unitId);
    const studentId = str(body.studentId, 80);
    const status = body.status === undefined || body.status === '' ? 'enrolled' : str(body.status, 20);
    if (!R.ENROLLMENT_STATUSES.includes(status)) throw R.invalid({ status: 'invalid' });
    if (!studentId) throw R.invalid({ studentId: 'required' });
    const student = await db.findUserByLogin(studentId);
    if (!student) throw R.invalid({ studentId: 'unknown' });
    if (!access.is.student(student)) throw R.invalid({ studentId: 'not_a_student' });
    if (student.id === user.id) throw new HttpError(403, 'own_request');
    await refuseClosed(s.termId);
    const existing = (await db.listSectionEnrollments({ sectionId: s.id })).find((e) => e.userId === student.id) || null;
    const past = { userId: student.id, section: s, change: 'staff_set', fromStatus: existing ? existing.status : null, toStatus: status, source: 'staff', by: user.id };
    const history = historyInOneStep() ? await enrolmentHistory.rowFor(db, past) : null;
    let saved;
    try {
      saved = await db.setEnrollment({ sectionId: s.id, userId: student.id, status, source: existing ? existing.source : 'staff', by: user.id }, { seats: true, history });
    } catch (err) {
      if (err && err.code === 'SCX_CONFLICT' && err.field === 'seats') throw conflict('section_full');
      throw err;
    }
    if (!history) await enrolmentHistory.record(db, past);
    log(user, { action: 'enrollment_changed', name: `${s.id}: ${student.studentId} ${existing ? `${existing.status} → ` : ''}${status}` });
    return { enrollment: saved };
  }, opt);

  route('POST', '/api/academics/sections/:id/enrollments/:userId/delete', async ({ user, params }) => {
    requireStaff(user);
    const s = await sectionFor(user, params.id, { teacherToo: false });
    requireManage(user, s.unitId);
    if (params.userId === user.id) throw new HttpError(403, 'own_request');
    await refuseClosed(s.termId);
    const student = await db.findUserById(params.userId);
    const before = (await db.listSectionEnrollments({ sectionId: s.id, userId: params.userId }))[0] || null;
    const past = { userId: params.userId, section: s, change: 'staff_removed', fromStatus: before ? before.status : null, toStatus: null, source: 'staff', by: user.id };
    const history = historyInOneStep() ? await enrolmentHistory.rowFor(db, past) : null;
    if (!(await db.removeEnrollment(s.id, params.userId, { history }))) throw new HttpError(404, 'not_found');
    if (!history) await enrolmentHistory.record(db, past);
    log(user, { action: 'enrollment_removed', name: `${s.id}: ${student ? student.studentId : params.userId}` });
    return { ok: true };
  }, opt);

  route('GET', '/api/academics/mine', async ({ user, query }) => {
    need();
    const terms = await db.listTerms();
    const teaching = await db.listSections({ teacherId: user.id, limit: 2000 });
    const mine = await db.listSectionEnrollments({ userId: user.id });
    const termIds = new Set([...teaching.map((s) => s.termId), ...mine.map((e) => e.termId)]);
    const own = terms.filter((t) => termIds.has(t.id));
    const current = await academics.currentTermId();
    const asked = R.termParam(query.get('termId'));
    const termId = own.some((t) => t.id === asked) ? asked : termIds.has(current) ? current : own.length ? own[own.length - 1].id : '';
    const enrolledHere = mine.filter((e) => e.termId === termId);
    const sections = [];
    for (const e of enrolledHere) {
      const s = await db.getSection(e.sectionId);
      if (s) sections.push({ s, status: e.status });
    }
    const namesOnly = (list) => list.map((r) => ({ ...r, teachers: r.teachers.map(({ id, name }) => ({ id, name })) }));
    const rows = namesOnly(await sectionRows(sections.map((x) => x.s)));
    return {
      terms: own,
      termId,
      currentTermId: current,
      teaching: termId ? namesOnly(await sectionRows(teaching.filter((s) => s.termId === termId))) : [],
      enrolled: rows.map((r, i) => ({ ...r, status: sections[i].status, enrolled: undefined })),
      outside: teaching.filter((s) => termId && s.termId === termId).map((s) => ({ sectionId: s.id, unit: unitNameOf(access, s), duties: dutiesOutside({ access, features: ctx.features }, user, s) })).filter((x) => x.duties.length),
      staff: isStaff(user),
    };
  }, opt);
}

module.exports = { register };
