'use strict';

const { HttpError } = require('../http');
const { createAcademics } = require('../academics');
const { dutiesOutside, unitNameOf } = require('../academics/outside');
const AR = require('../academics/rules');
const S = require('./scale');
const { createRights } = require('./rights');
const { createGradeMail } = require('./mail');
const { createEntries } = require('./entries');
const { createSheets } = require('./sheets');
const { createPublish } = require('./publish');
const { createChanges } = require('./changes');
const { createAppeals } = require('./appeals');
const { createReminders } = require('./jobs');
const { createNotices } = require('./notices');
const { studentView, resultsFor, rowsFor } = require('./summary');
const { lockedSections } = require('./lock');

const DB_METHODS = [
  'getGradeSheet', 'listGradeSheets', 'saveGradeSheet', 'listGradeEntries', 'saveGradeEntries', 'publishGrades', 'createGrades', 'getGrade', 'listGrades', 'updateGrade',
  'updateGrades', 'countGrades', 'createGradeChange', 'getGradeChange', 'listGradeChanges', 'countGradeChanges', 'updateGradeChange', 'addGradeAudit', 'listGradeAudit',
  'countGradeAudit', 'addGradeView', 'addGradeViews', 'listGradeViews', 'gradeTracker', 'getSection', 'listSections', 'listSectionEnrollments', 'getCourse', 'listTerms',
];
const SECTION_ID = /^[A-Za-z0-9|_.:-]{1,80}$/;
const TERM = /^[0-9]{4}-[a-z0-9]{1,8}$/;
const PAGE_MAX = 200;
const OTHER_TERMS = 6;
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function createGradeService({ db, settings, access, features = null, engine = () => null, mail = null, privateDir = '', log = console }) {
  const svc = { db, settings, access, features, log };
  const locks = new Map();
  svc.on = () => supported(db) && (!features || typeof features.on !== 'function' || features.on('grades'));
  svc.rights = createRights({ db, access });
  svc.mails = createGradeMail(mail, log);
  svc.academics = createAcademics({ db, settings, access });
  svc.config = () => S.settingsOf(settings);
  svc.nowIso = () => new Date().toISOString();
  svc.today = () => AR.today(AR.settingsOf(settings).timezone);
  svc.text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').trim()).slice(0, max).join('') : '');
  svc.conflict = (err) => Boolean(err) && err.code === 'SCX_CONFLICT';
  svc.fail = (status, code, extra = null) => {
    const err = new HttpError(status, code);
    if (extra) {
      err.detail = JSON.stringify(extra);
      Object.assign(err, { extra });
    }
    return err;
  };
  svc.invalid = (fields) => {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    return err;
  };
  svc.audit = (entry, by = null) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : { by: 'system', byName: 'system' }) });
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
  svc.sectionOr404 = async (id) => {
    const section = typeof id === 'string' && SECTION_ID.test(id) ? await db.getSection(id) : null;
    if (!section) throw svc.fail(404, 'not_found');
    return section;
  };
  svc.deny = (user, section) => (section && svc.rights.staffOn(user, section) ? svc.fail(403, 'forbidden') : svc.fail(404, 'not_found'));
  svc.assertEnter = async (user, section) => {
    if (!(await svc.rights.canEnter(user, section))) throw svc.deny(user, section);
  };
  svc.infoOf = async (section) => ({ courseCode: section.courseCode, section: section.section, termId: section.termId });
  svc.teachersOf = async (section) => {
    const out = [];
    for (const id of section.teacherIds || []) {
      const u = await db.findUserById(id);
      if (u && u.active !== false) out.push(u);
    }
    return out;
  };
  svc.titleOf = (kind, info) => {
    const where = [info.courseCode, info.section ? `sec ${info.section}` : '', info.termId].filter(Boolean).join(' ');
    const whereTh = [info.courseCode, info.section ? `กลุ่ม ${info.section}` : '', info.termId].filter(Boolean).join(' ');
    if (kind === 'sheet') return { en: `Grade sheet ${where}`, th: `ใบส่งเกรด ${whereTh}` };
    if (kind === 'change') return { en: `Grade change ${where} (${info.count})`, th: `แก้ไขเกรด ${whereTh} (${info.count})` };
    if (kind === 'appeal') return { en: `Grade appeal ${where}`, th: `คำขอตรวจสอบเกรด ${whereTh}` };
    return { en: `Earlier results import (${info.count})`, th: `นำเข้าผลการเรียนเดิม (${info.count})` };
  };

  Object.assign(svc, createEntries(svc));
  Object.assign(svc, createSheets(svc));
  Object.assign(svc, createPublish(svc));
  Object.assign(svc, createChanges(svc));
  Object.assign(svc, createAppeals(svc));
  Object.assign(svc, createReminders(svc, { privateDir }));
  Object.assign(svc, createNotices(svc));

  const ctxOf = () => ({ db, settings, features, log });
  const get = (query, k) => (query && typeof query.get === 'function' ? query.get(k) || '' : '');
  const pageOf = (query) => ({
    limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(get(query, 'limit')) || 50))),
    offset: Math.max(0, Math.floor(Number(get(query, 'offset')) || 0)),
  });
  const termOf = (query, required = false) => {
    const t = get(query, 'termId');
    if (!t && !required) return '';
    if (!TERM.test(t)) throw svc.invalid({ termId: 'invalid' });
    return t;
  };

  svc.studentView = (viewer, student) => studentView(ctxOf(), viewer, student);
  svc.resultsFor = (viewer, student) => resultsFor(ctxOf(), viewer, student);

  svc.isStudent = (user) => access.is.student(user);

  svc.me = async (user) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    return svc.studentView(user, user);
  };

  svc.myScores = async (user, query) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const termId = termOf(query, true);
    const mine = (await db.listSectionEnrollments({ userId: user.id, termId })).filter((e) => e.status === 'enrolled');
    const ids = mine.map((e) => e.sectionId);
    const { locked } = await lockedSections({ db, features, log }, user.id, ids);
    const sheets = ids.length ? await db.listGradeSheets({ sectionIds: ids, status: 'open', limit: 500 }) : [];
    const out = [];
    for (const sheet of sheets) {
      if (!sheet.showScores || locked.has(sheet.sectionId)) continue;
      const entry = (await db.listGradeEntries(sheet.sectionId)).find((e) => e.userId === user.id);
      out.push({
        sectionId: sheet.sectionId, courseCode: sheet.courseCode,
        components: sheet.components.map((c) => ({ id: c.id, name: c.name, weight: c.weight, max: c.max, score: entry && entry.scores && entry.scores[c.id] !== undefined ? entry.scores[c.id] : null })),
      });
    }
    return { sections: out };
  };

  svc.myPlan = async (user) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const rec = typeof db.getStudentRecord === 'function' ? await db.getStudentRecord(user.id) : null;
    const curriculumId = rec && rec.open && typeof rec.open.curriculumId === 'string' ? rec.open.curriculumId : null;
    const curriculum = curriculumId && typeof db.getCurriculum === 'function' ? await db.getCurriculum(curriculumId) : null;
    const { rows } = await rowsFor(ctxOf(), user, user);
    const passed = new Set();
    const graded = new Set();
    for (const r of rows) {
      graded.add(`${r.termId}|${r.courseCode}`);
      if (!r.locked && r.earn && r.repeat !== 'superseded') passed.add(r.courseCode);
    }
    const remaining = [];
    for (const c of curriculum ? curriculum.courses || [] : []) {
      if (passed.has(c.courseCode)) continue;
      const course = await db.getCourse(c.courseCode);
      remaining.push({ courseCode: c.courseCode, name: course ? course.name : { en: c.courseCode, th: c.courseCode }, credits: course ? Number(course.credits) : 0, categoryKey: c.categoryKey || '', required: c.required === true });
    }
    const ungraded = [];
    const enrolled = (await db.listSectionEnrollments({ userId: user.id })).filter((x) => x.status === 'enrolled');
    const sectionIds = [...new Set(enrolled.map((e) => e.sectionId))];
    const found = sectionIds.length && typeof db.listSections === 'function' ? await db.listSections({ ids: sectionIds, limit: sectionIds.length }) : null;
    const sectionOf = found ? new Map(found.map((s) => [s.id, s])) : null;
    for (const e of enrolled) {
      const s = (sectionOf && sectionOf.get(e.sectionId)) || await db.getSection(e.sectionId);
      if (!s || graded.has(`${s.termId}|${s.courseCode}`)) continue;
      const course = await db.getCourse(s.courseCode);
      ungraded.push({ sectionId: s.id, termId: s.termId, courseCode: s.courseCode, name: course ? course.name : { en: s.courseCode, th: s.courseCode }, credits: course ? Number(course.credits) : 0 });
    }
    return { curriculumId: curriculum ? curriculum.id : null, totalCredits: curriculum ? Number(curriculum.totalCredits) || 0 : null, remaining, ungraded };
  };

  svc.myViews = async (user) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const list = (await db.listGradeViews({ studentId: user.id, limit: 1000 })).filter((v) => v.viewerId !== user.id).slice(0, 200);
    const users = await svc.namesOf([...new Set(list.map((v) => v.viewerId))]);
    const roleOf = (u) => {
      const role = u ? access.role(access.is.student(u) ? 'student' : access.roleIdsOf(u)[0] || '') : null;
      return role ? role.name : null;
    };
    return {
      items: list.map((v) => {
        const u = users.get(v.viewerId);
        return { viewer: { name: u ? u.name : '', role: roleOf(u) }, at: v.at, what: v.what };
      }),
    };
  };

  svc.studentFor = async (user, userId) => {
    const student = typeof userId === 'string' && userId.length <= 80 ? await db.findUserById(userId) : null;
    if (!student || !access.is.student(student) || student.id === user.id || !access.can(user, 'grades.view', student)) throw svc.fail(404, 'not_found');
    const out = await svc.studentView(user, student);
    await db.addGradeView({ studentId: student.id, viewerId: user.id, what: 'grades' });
    return { student: { id: student.id, name: student.name, studentId: student.studentId }, ...out };
  };

  svc.findStudents = async (user, query) => {
    if (!svc.rights.can(user, 'grades.view')) throw svc.fail(403, 'forbidden');
    const raw = query && typeof query.get === 'function' ? query.get('q') : '';
    const q = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
    if (q.length < 2) return { students: [] };
    const scope = svc.rights.scopeOf(user, ['grades.view']);
    const found = await db.listUsers({ q, active: true, roleId: 'student', ...(scope ? { orgUnitIds: scope } : {}), limit: 50 });
    if (!scope) found.push(...await db.listUsers({ q, active: true, role: 'student', orgUnitId: null, limit: 50 }));
    const seen = new Set();
    const students = found.filter((u) => u && !seen.has(u.id) && seen.add(u.id) && u.id !== user.id && access.is.student(u) && svc.rights.can(user, 'grades.view', u))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'th')).slice(0, 20)
      .map((u) => ({ id: u.id, name: u.name, studentId: u.studentId }));
    return { students };
  };

  svc.mySections = async (user, query) => {
    const status = get(query, 'status');
    if (status && status !== 'published') throw svc.invalid({ status: 'invalid' });
    const termId = termOf(query) || (status ? '' : await svc.academics.currentTermId());
    if (!svc.rights.can(user, 'grades.enter')) return { items: [] };
    const list = (await db.listSections({ teacherId: user.id, ...(termId ? { termId } : {}), limit: 1000 }));
    const sheets = new Map((list.length ? await db.listGradeSheets({ sectionIds: list.map((s) => s.id), ...(status ? { status } : {}), limit: 1000 }) : []).map((s) => [s.sectionId, s]));
    const mine = [];
    for (const s of list) if ((!status || sheets.has(s.id)) && await svc.rights.canEnter(user, s)) mine.push(s);
    const items = [];
    for (const s of mine) {
      const course = await db.getCourse(s.courseCode);
      const sheet = sheets.get(s.id);
      const roster = await svc.rosterOf(s);
      const win = await svc.academics.window(s.termId, 'grade_submission', s.unitId || null).catch(() => null);
      items.push({
        sectionId: s.id, courseCode: s.courseCode, courseName: course ? course.name : null, section: s.section, termId: s.termId, status: sheet ? sheet.status : 'open',
        students: [...roster.values()].filter((e) => e.status === 'enrolled').length, due: win ? win.endsOn : null, returned: sheet ? sheet.returned : null,
        releaseOn: sheet && sheet.status === 'approved' ? sheet.releaseOn || null : null,
      });
    }
    const outside = [];
    for (const s of status ? [] : list) {
      if (!dutiesOutside(svc, user, s).includes('grades')) continue;
      const course = await db.getCourse(s.courseCode);
      outside.push({ sectionId: s.id, courseCode: s.courseCode, courseName: course ? course.name : null, section: s.section, unit: unitNameOf(access, s) });
    }
    return { items, outside };
  };

  svc.distribution = async (user, query) => {
    if (!svc.rights.can(user, 'grades.view')) throw svc.fail(403, 'forbidden');
    const termId = termOf(query) || await svc.academics.currentTermId();
    const courseCode = get(query, 'courseCode');
    if (courseCode && !AR.COURSE_CODE.test(courseCode)) throw svc.invalid({ courseCode: 'invalid' });
    const unitIds = svc.unitScope(user, ['grades.view'], get(query, 'unitId'));
    const names = new Map((await db.listTerms()).map((x) => [x.id, x.name]));
    const elsewhere = async () => {
      const seen = new Set();
      for (let offset = 0; ; offset += 1000) {
        const list = await db.listGradeSheets({ status: 'published', ...(unitIds ? { unitIds } : {}), limit: 1000, offset });
        for (const s of list) if (s.termId !== termId && (!courseCode || s.courseCode === courseCode)) seen.add(s.termId);
        if (list.length < 1000) break;
      }
      return [...seen].sort().reverse().slice(0, OTHER_TERMS).map((id) => ({ id, name: names.get(id) || null }));
    };
    if (!termId) return { termId: null, sections: [], overall: { counts: {}, total: 0, mean: null }, otherTerms: await elsewhere() };
    const rows = await db.countGrades({ termId, unitIds: unitIds || undefined, courseCode: courseCode || undefined });
    const scale = svc.config();
    const bySection = new Map();
    const sums = new Map();
    const all = { n: 0, pc: 0 };
    for (const r of rows) {
      if (!r.sectionId) continue;
      if (!bySection.has(r.sectionId)) {
        bySection.set(r.sectionId, {});
        sums.set(r.sectionId, { n: 0, pc: 0 });
      }
      bySection.get(r.sectionId)[r.letter] = r.count;
      for (const sum of [sums.get(r.sectionId), all]) {
        sum.n += Number(r.gpaCount) || 0;
        sum.pc += Number(r.gpaPoints) || 0;
      }
    }
    const meanOf = ({ n, pc }) => (n ? Math.floor((pc * 10 ** scale.decimals) / (n * 100)) / 10 ** scale.decimals : null);
    const known = new Map();
    for (let offset = 0; bySection.size; offset += 1000) {
      const list = await db.listSections({ termId, ...(courseCode ? { courseCode } : {}), limit: 1000, offset });
      for (const s of list) known.set(s.id, s);
      if (list.length < 1000) break;
    }
    const sections = [];
    const overall = {};
    for (const [sectionId, counts] of bySection) {
      const s = known.get(sectionId);
      for (const [k, v] of Object.entries(counts)) overall[k] = (overall[k] || 0) + v;
      sections.push({ sectionId, courseCode: s ? s.courseCode : '', section: s ? s.section : '', counts, total: Object.values(counts).reduce((a, b) => a + b, 0), mean: meanOf(sums.get(sectionId)) });
    }
    sections.sort((a, b) => a.courseCode.localeCompare(b.courseCode) || a.section.localeCompare(b.section));
    return {
      termId, termName: names.get(termId) || null, sections, overall: { counts: overall, total: Object.values(overall).reduce((a, b) => a + b, 0), mean: meanOf(all) },
      otherTerms: sections.length ? [] : await elsewhere(),
    };
  };

  svc.unitScope = (user, rights, unitId = '') => {
    const scope = svc.rights.scopeOf(user, rights);
    if (!unitId) return scope;
    const tree = access.tree();
    if (!tree.byId.has(unitId)) throw svc.fail(404, 'not_found');
    if (scope !== null && !scope.includes(unitId)) throw svc.fail(404, 'not_found');
    return [...tree.descendants(unitId)];
  };

  svc.auditList = async (user, query) => {
    const sectionId = get(query, 'sectionId');
    const userId = get(query, 'userId');
    const { limit, offset } = pageOf(query);
    const staffRights = ['grades.manage', 'grades.review'];
    let unitIds = null;
    const enrolled = (await db.listSectionEnrollments({ userId: user.id })).map((e) => e.sectionId);
    if (sectionId) {
      const section = await svc.sectionOr404(sectionId);
      const ok = !enrolled.includes(section.id) && (staffRights.some((k) => svc.rights.can(user, k, svc.rights.unitOf(section))) || await svc.rights.canEnter(user, section));
      if (!ok) throw svc.deny(user, section);
    } else if (userId) {
      const student = userId.length <= 80 && userId !== user.id ? await db.findUserById(userId) : null;
      if (!student || !staffRights.some((k) => svc.rights.can(user, k, student))) throw svc.fail(404, 'not_found');
      if (!sectionId) unitIds = svc.rights.scopeOf(user, staffRights);
    } else if (svc.rights.scopeOf(user, staffRights) !== null) {
      if (!staffRights.some((k) => svc.rights.can(user, k))) throw svc.fail(403, 'forbidden');
      throw svc.invalid({ sectionId: 'required' });
    }
    const filter = { ...(sectionId ? { sectionId } : {}), ...(userId ? { userId } : {}), ...(unitIds ? { unitIds } : {}), except: { userId: user.id, sectionIds: enrolled } };
    const rows = await db.listGradeAudit({ ...filter, limit, offset });
    const total = await db.countGradeAudit(filter);
    const users = await svc.namesOf([...new Set(rows.flatMap((r) => [r.by, r.userId]).filter((x) => x && x !== 'system'))]);
    const sections = new Map();
    const scored = [...new Set(rows.filter((r) => r.what === 'score' && r.sectionId).map((r) => r.sectionId))];
    const parts = new Map((scored.length ? await db.listGradeSheets({ sectionIds: scored, limit: scored.length }) : []).flatMap((s) => (s.components || []).map((c) => [`${s.sectionId}:${c.id}`, c.name])));
    const partOf = (r) => (r.what === 'score' ? parts.get(`${r.sectionId}:${String(r.to || r.from || '').split(':')[0]}`) || null : null);
    const items = [];
    for (const r of rows) {
      if (r.sectionId && !sections.has(r.sectionId)) sections.set(r.sectionId, await db.getSection(r.sectionId));
      const s = r.sectionId ? sections.get(r.sectionId) : null;
      const by = users.get(r.by);
      const st = r.userId ? users.get(r.userId) : null;
      items.push({
        at: r.at, by: { name: r.by === 'system' ? 'system' : by ? by.name : '' }, sectionId: r.sectionId, courseCode: s ? s.courseCode : null,
        student: st ? { id: st.id, name: st.name, studentId: st.studentId } : null, what: r.what, from: r.from, to: r.to, reason: r.reason, caseId: r.caseId,
        part: partOf(r),
      });
    }
    return { items, total };
  };

  svc.session = async (user) => {
    const own = access.is.student(user);
    let teaching = false;
    if (access.can(user, 'grades.enter')) {
      for (const s of await db.listSections({ teacherId: user.id, limit: 50 })) {
        if (await svc.rights.canEnter(user, s)) {
          teaching = true;
          break;
        }
      }
    }
    return { own, teaching, office: svc.rights.anyStaff(user), settings: access.can(user, 'grades.manage', { unitId: access.tree().rootId }), allUnits: svc.rights.scopeOf(user, ['grades.manage', 'grades.review']) === null };
  };

  return svc;
}

module.exports = { createGradeService, DB_METHODS, supported };
