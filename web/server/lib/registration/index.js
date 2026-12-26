'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { createAcademics } = require('../academics');
const AR = require('../academics/rules');
const { createResolver } = require('../workflow/resolve');
const { canonical } = require('../workflow/engine');
const { settingsOf } = require('./settings');
const { createRights } = require('./rights');
const { createRegistrationMail } = require('./mail');
const { blocksFor, linkFor } = require('./blocks');
const { batchesOf } = require('./history');
const { createRequests, TYPES, reviewersOf } = require('./requests');
const { createWaitlist } = require('./waitlist');
const { COUNTED, OPEN_TERMS, evaluate } = require('./rules');

const DB_METHODS = [
  'getRegRequest', 'listRegRequests', 'countRegRequests', 'regRequestCounts', 'saveRegRequest', 'holdSeats', 'releaseSeats', 'listSeatHolds', 'seatCounts', 'applyRegistration',
  'addEnrolmentHistory', 'listEnrolmentHistory', 'getSectionLink', 'listSectionLinks', 'saveSectionLink', 'listTerms', 'getSection', 'listSections', 'listCourses', 'getCourse',
  'listSectionEnrollments', 'setEnrollment', 'removeEnrollment', 'listCalendarEvents', 'findUserById',
];
const TERM = /^[0-9]{4}-[a-z0-9]{1,8}$/;
const ID = /^[A-Za-z0-9|_.:-]{1,120}$/;
const CLASS_CODE = /^[A-Za-z0-9-]{4,20}$/;
const PAGE_MAX = 200;
const SEARCH_MAX = 2000;
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function createRegistrationService({ db, settings, access, features = null, engine = () => null, mail = null, log = console }) {
  const svc = { db, settings, access, features, log };
  const locks = new Map();
  svc.on = () => supported(db) && (!features || typeof features.on !== 'function' || features.on('registration'));
  const gradesOn = () => !features || typeof features.on !== 'function' || features.on('grades') !== false;
  svc.rights = createRights({ db, access });
  svc.mails = createRegistrationMail(mail, log);
  svc.academics = createAcademics({ db, settings, access });
  svc.resolver = createResolver({ db, access });
  svc.config = () => settingsOf(settings);
  svc.creditLimit = () => AR.settingsOf(settings).creditLimit;
  svc.nowIso = () => new Date().toISOString();
  svc.today = () => AR.today(AR.settingsOf(settings).timezone);
  svc.newId = (prefix) => `${prefix}${crypto.randomUUID()}`;
  svc.newCaseId = () => `wf_${crypto.randomBytes(12).toString('base64url')}`;
  svc.conflict = (err) => Boolean(err) && err.code === 'SCX_CONFLICT';
  svc.fail = (status, code, extra = null) => {
    const err = new HttpError(status, code);
    if (extra) {
      err.detail = JSON.stringify(extra);
      Object.assign(err, extra);
    }
    return err;
  };
  svc.invalid = (fields) => {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    return err;
  };
  svc.audit = (entry, by = null) => settings.audit({ ...entry, ...(by && by.id ? { by: by.id, byName: by.name || '' } : { by: 'system', byName: 'system' }) });
  svc.flow = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  svc.requireEngine = () => {
    const e = svc.flow();
    if (!e) throw svc.fail(409, 'approval_unavailable');
    return e;
  };
  svc.serial = async (key, fn) => {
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
  svc.digestOf = (r) => crypto.createHash('sha256').update(JSON.stringify(canonical({
    userId: r.userId, termId: r.termId, items: (r.items || []).map((x) => [x.itemId, x.action, x.sectionId, x.userId || null, x.baseStatus === undefined ? null : x.baseStatus]),
  }))).digest('hex');
  svc.get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
  svc.pageOf = (query, max = PAGE_MAX) => ({
    limit: Math.max(1, Math.min(max, Math.floor(Number(svc.get(query, 'limit')) || 50))),
    offset: Math.max(0, Math.min(1000000, Math.floor(Number(svc.get(query, 'offset')) || 0))),
  });
  svc.termOf = (value, required = true) => {
    const t = typeof value === 'string' ? value : '';
    if (!t && !required) return '';
    if (!TERM.test(t)) throw svc.invalid({ termId: t ? 'invalid' : 'required' });
    return t;
  };
  svc.sectionOr404 = async (id) => {
    const section = typeof id === 'string' && ID.test(id) ? await db.getSection(id) : null;
    if (!section) throw svc.fail(404, 'not_found');
    return section;
  };
  svc.userOr404 = async (id) => {
    const u = typeof id === 'string' && id && id.length <= 80 ? await db.findUserById(id) : null;
    if (!u) throw svc.fail(404, 'not_found');
    return u;
  };
  svc.requireStudent = (user) => {
    if (!svc.rights.isStudent(user)) throw svc.fail(403, 'forbidden');
  };
  svc.namesOf = async (ids) => {
    const out = new Map();
    const wanted = [...new Set(ids.filter(Boolean))];
    if (wanted.length && typeof db.listUsers === 'function') {
      const asked = new Set(wanted);
      for (const u of await db.listUsers({ ids: wanted, limit: wanted.length })) if (u && asked.has(u.id)) out.set(u.id, u);
    }
    for (const id of wanted.filter((x) => !out.has(x))) {
      const u = await db.findUserById(id);
      if (u) out.set(id, u);
    }
    return out;
  };
  svc.courseCache = () => {
    const map = new Map();
    return async (code) => {
      if (!map.has(code)) map.set(code, await db.getCourse(code));
      return map.get(code);
    };
  };
  svc.requestOut = (r) => r && {
    id: r.id, termId: r.termId, status: r.status, caseId: r.caseId, source: r.source, version: r.version, digest: r.digest, exceptions: r.exceptions,
    expiresAt: r.expiresAt || null, createdAt: r.createdAt, updatedAt: r.updatedAt,
    items: (r.items || []).map((x) => ({ itemId: x.itemId, action: x.action, sectionId: x.sectionId, courseCode: x.courseCode, credits: x.credits, baseStatus: x.baseStatus === undefined ? null : x.baseStatus, result: x.result || 'pending', code: x.code || null, ...(x.userId ? { userId: x.userId } : {}) })),
  };

  Object.assign(svc, createRequests(svc));
  Object.assign(svc, createWaitlist(svc));

  svc.ctxOf = () => ({ db, features, log });

  svc.termsFor = async (student) => {
    const terms = await db.listTerms();
    const mine = new Set((await db.listSectionEnrollments({ userId: student.id })).map((e) => e.termId));
    return terms.filter((t) => mine.has(t.id) || t.status === 'registration' || t.status === 'teaching');
  };

  svc.windowsFor = async (termId, unitId) => {
    const today = svc.today();
    const one = async (kinds) => {
      const list = [];
      for (const kind of kinds) {
        const w = await svc.academics.window(termId, kind, unitId || null).catch(() => null);
        if (w) list.push({ startsOn: w.startsOn, endsOn: w.endsOn, open: w.startsOn <= today && today <= w.endsOn });
      }
      const coming = list.filter((w) => String(w.startsOn) > today).sort((a, b) => String(a.startsOn).localeCompare(String(b.startsOn)));
      const past = [...list].sort((a, b) => String(b.endsOn).localeCompare(String(a.endsOn)));
      return list.find((w) => w.open) || coming[0] || past[0] || null;
    };
    return { add: await one(['registration', 'add_drop']), drop: await one(['add_drop']), withdraw: await one(['withdraw']) };
  };

  svc.enrolledRows = async (student, termId, { viewer }) => {
    const list = await db.listSectionEnrollments({ userId: student.id, termId });
    const courseOf = svc.courseCache();
    const sections = [];
    for (const e of list) {
      const s = await db.getSection(e.sectionId);
      if (s) sections.push([e, s]);
    }
    const links = new Map((await db.listSectionLinks(sections.map(([, s]) => s.id))).map((l) => [l.sectionId, l.classCode]));
    const rows = [];
    let total = 0;
    for (const [e, s] of sections) {
      const course = await courseOf(s.courseCode);
      const credits = course ? Number(course.credits) || 0 : 0;
      let studyType = e.status === 'audit' ? 'AU' : 'GD';
      if (studyType === 'GD' && gradesOn() && typeof db.getGradeSheet === 'function') {
        const sheet = await db.getGradeSheet(s.id).catch(() => null);
        if (sheet && sheet.mode === 'su') studyType = 'SU';
      }
      let waitlistPosition = null;
      if (e.status === 'waitlisted') {
        const queue = (await db.listSectionEnrollments({ sectionId: s.id, status: 'waitlisted' })).sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.userId.localeCompare(b.userId));
        waitlistPosition = queue.findIndex((x) => x.userId === student.id) + 1 || null;
      }
      const member = COUNTED.includes(e.status) && (viewer.id === student.id || await svc.rights.memberOf(viewer, s));
      if (e.status === 'enrolled') total += credits;
      rows.push({
        sectionId: s.id, courseCode: s.courseCode, courseName: course ? course.name : { en: s.courseCode, th: s.courseCode }, credits, creditPattern: course ? course.creditPattern || '' : '',
        section: s.section, studyType, status: e.status, classCode: member ? links.get(s.id) || null : null, waitlistPosition,
      });
    }
    rows.sort((a, b) => a.courseCode.localeCompare(b.courseCode) || String(a.section).localeCompare(String(b.section)));
    return { rows, total };
  };

  svc.takingRegistrations = async (terms, unitId, current) => {
    const today = svc.today();
    const open = [];
    for (const t of terms.filter((x) => OPEN_TERMS.includes(x.status))) {
      const w = await svc.academics.window(t.id, 'registration', unitId || null).catch(() => null);
      if (w && w.startsOn <= today && today <= w.endsOn) open.push(t.id);
    }
    return open.includes(current) ? current : open[0] || '';
  };

  svc.pickTerm = async (student, asked) => {
    const terms = await svc.termsFor(student);
    const current = await svc.academics.currentTermId();
    const want = TERM.test(asked || '') ? asked : '';
    const termId = terms.some((t) => t.id === want) ? want : (await svc.takingRegistrations(terms, student.orgUnitId, current)) || (terms.some((t) => t.id === current) ? current : terms.length ? terms[terms.length - 1].id : '');
    return { terms: terms.map((t) => ({ id: t.id, year: t.year, code: t.code, name: t.name, kind: t.kind, status: t.status })), termId, pattern: AR.settingsOf(settings).pattern };
  };

  svc.reasonFor = async (user, r) => {
    const flow = svc.flow();
    if (!flow || !r.caseId || !['returned', 'rejected'].includes(r.status)) return '';
    try {
      const seen = await flow.view(r.caseId, user);
      const last = [...seen.history].reverse().find((x) => x.note && (x.action === 'return' || x.action === 'reject'));
      return last ? last.note : '';
    } catch (err) {
      svc.log.warn(`[registration] the reason of a request could not be read (${err && (err.code || err.message)})`);
      return '';
    }
  };

  svc.reviewers = async () => {
    const flow = svc.flow();
    if (!flow) return [];
    const type = (await flow.typeList()).find((x) => x.type === TYPES.request);
    return type ? reviewersOf(type.steps) : [];
  };

  svc.reviewersFor = async (r) => {
    if (r.status !== 'pending' || !r.caseId || !r.exceptions.length || typeof db.getCase !== 'function') return [];
    const c = await db.getCase(r.caseId);
    return c ? reviewersOf(c.steps) : [];
  };

  svc.viewFor = async (viewer, student, query, { own }) => {
    const { terms, termId, pattern } = await svc.pickTerm(student, svc.get(query, 'termId'));
    const ctx = svc.ctxOf();
    const empty = { terms, termId, pattern, windows: { add: null, drop: null, withdraw: null }, enrolled: [], totalCredits: 0, requests: [], blocks: [], invoiceLink: null, classroomGuide: false };
    if (!termId) return own ? { ...empty, cart: null } : empty;
    const { rows, total } = await svc.enrolledRows(student, termId, { viewer });
    const list = await db.listRegRequests({ userId: student.id, termId, limit: 50 });
    const requests = await Promise.all(list.filter((r) => r.status !== 'draft').map(async (r) => {
      const note = own ? await svc.reasonFor(viewer, r) : '';
      const reviewers = await svc.reviewersFor(r);
      return { ...svc.requestOut(r), ...(note ? { note } : {}), ...(reviewers.length ? { reviewers } : {}) };
    }));
    const out = {
      terms, termId, pattern, windows: await svc.windowsFor(termId, student.orgUnitId || null), enrolled: rows, totalCredits: total, requests,
      blocks: (await blocksFor(ctx, { studentId: student.id, termId })).map((b) => ({ code: b.code, link: b.link })),
      invoiceLink: await linkFor(ctx, { studentId: student.id, termId }),
      classroomGuide: rows.some((r) => r.classCode),
    };
    if (own) {
      const draft = list.find((r) => r.status === 'draft') || (await db.listRegRequests({ userId: student.id, termId, status: 'draft', limit: 1 }))[0] || null;
      out.cart = svc.requestOut(draft);
      out.reviewers = await svc.reviewers();
      out.checks = draft &&draft.items.length ? await evaluate(svc, { student, termId, items: draft.items }).then((ev) => ev.checks, (err) => {
        svc.log.warn(`[registration] the cart could not be checked (${err && (err.code || err.message)})`);
        return [];
      }) : [];
    }
    return out;
  };

  svc.me = async (user, query) => {
    svc.requireStudent(user);
    return svc.viewFor(user, user, query, { own: true });
  };

  svc.studentView = async (user, userId, query) => {
    const student = await svc.userOr404(userId);
    if (!svc.rights.isStudent(student) || student.id === user.id) throw svc.fail(404, 'not_found');
    const allowed = svc.rights.seesStudent(user, student) || (svc.rights.live(user) && svc.rights.advises(user, student));
    if (!allowed) throw svc.fail(404, 'not_found');
    const out = await svc.viewFor(user, student, query, { own: false });
    return { student: { id: student.id, studentId: student.studentId, name: student.name, orgUnitId: student.orgUnitId || null }, ...out };
  };

  svc.searchSections = async (user, query) => {
    const termId = svc.termOf(svc.get(query, 'termId'));
    const q = svc.get(query, 'q').normalize('NFC').trim();
    if (q.length < 2 || q.length > 40) throw svc.invalid({ q: 'invalid' });
    const { limit, offset } = svc.pageOf(query, 50);
    const courses = new Map((await db.listCourses({ q, active: true, limit: 200 })).map((c) => [c.code, c]));
    const found = courses.size ? await db.listSections({ termId, courseCodes: [...courses.keys()], limit: SEARCH_MAX }) : [];
    const sections = found.filter((s) => courses.has(s.courseCode)).map((s) => [s, courses.get(s.courseCode)]);
    const page = sections.slice(offset, offset + limit);
    const counts = new Map((await db.seatCounts(page.map(([s]) => s.id))).map((c) => [c.sectionId, c]));
    const names = await svc.namesOf(page.flatMap(([s]) => s.teacherIds || []));
    return {
      items: page.map(([s, c]) => {
        const n = counts.get(s.id) || { seats: s.seats, enrolled: 0, audit: 0, held: 0, waitlisted: 0 };
        return {
          sectionId: s.id, courseCode: s.courseCode, name: c.name, credits: Number(c.credits) || 0, section: s.section, schedule: (s.schedule || []).map((m) => ({ day: m.day, start: m.start, end: m.end, room: m.room || '' })),
          teachers: (s.teacherIds || []).map((id) => (names.get(id) || {}).name).filter(Boolean), seats: n.seats, taken: n.enrolled + n.audit + n.held, waitlisted: n.waitlisted,
        };
      }),
      total: sections.length,
    };
  };

  svc.myHistory = async (user, query) => {
    svc.requireStudent(user);
    const termId = svc.termOf(svc.get(query, 'termId'));
    const rows = await db.listEnrolmentHistory({ userId: user.id, termId, limit: PAGE_MAX });
    const courseOf = svc.courseCache();
    const names = new Map();
    const sectionsOf = new Map();
    for (const r of rows) {
      if (!names.has(r.courseCode)) {
        const c = await courseOf(r.courseCode);
        names.set(r.courseCode, c ? c.name : { en: r.courseCode, th: r.courseCode });
      }
      if (!sectionsOf.has(r.sectionId)) {
        const s = await db.getSection(r.sectionId);
        sectionsOf.set(r.sectionId, s ? s.section : '');
      }
    }
    return { batches: batchesOf(rows, { courseName: (code) => names.get(code), sectionOf: (id) => sectionsOf.get(id) }) };
  };

  svc.setClassCode = async (user, sectionId, body) => {
    const section = await svc.sectionOr404(sectionId);
    if (!svc.rights.editsClassCode(user, section)) {
      if (svc.rights.office(user) || svc.rights.live(user) && access.can(user, 'academics.view', svc.rights.sectionUnit(section))) throw svc.fail(403, 'forbidden');
      throw svc.fail(404, 'not_found');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'classCode')) throw svc.invalid({ body: 'invalid' });
    const code = body.classCode === null || body.classCode === '' ? null : body.classCode;
    if (code !== null && (typeof code !== 'string' || !CLASS_CODE.test(code))) throw svc.invalid({ classCode: 'invalid' });
    const saved = await db.saveSectionLink({ sectionId: section.id, classCode: code, updatedAt: svc.nowIso(), updatedBy: user.id });
    svc.audit({ action: 'class_code_changed', name: `${section.id}${code ? '' : ' (removed)'}` }, user);
    return { classCode: saved ? saved.classCode : null };
  };

  svc.session = async (user) => ({ own: svc.rights.isStudent(user), office: svc.rights.office(user), settings: svc.rights.root(user) });

  return svc;
}

module.exports = { createRegistrationService, DB_METHODS, supported, CLASS_CODE };
