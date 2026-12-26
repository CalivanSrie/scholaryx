'use strict';

const AR = require('../academics/rules');
const { createAcademics } = require('../academics');
const { createBase, addDays } = require('../exams/common');
const { DEFAULTS, readSettings } = require('./settings');
const R = require('./rules');
const { createRights } = require('./rights');
const { dutiesOutside } = require('../academics/outside');

const DB_METHODS = ['getAttendanceSession', 'listAttendanceSessions', 'countAttendanceSessions', 'saveAttendanceSession', 'checkIn', 'listAttendanceMarks', 'saveAttendanceMarks',
  'closeAttendanceSession', 'attendanceTotals', 'listAttendanceChanges', 'countAttendanceChanges', 'getAttendancePlan', 'listAttendancePlans', 'saveAttendancePlan',
  'addAttendanceWarnings', 'listAttendanceWarnings', 'countAttendanceWarnings', 'getSection', 'listSections', 'listSectionEnrollments', 'listTerms'];
const LEAVE_PAGE = 500;
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function createAttendance({ db, settings, access, features = null, mail = null, log = console }) {
  const svc = createBase({ db, settings, access, features, mail, log, feature: 'attendance', tag: 'attendance' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => R.dayOf(svc.clock(), svc.timezone());
  svc.dayOf = (iso) => R.dayOf(Date.parse(iso), svc.timezone());
  svc.academics = createAcademics({ db, settings, access });
  svc.rights = createRights({ db, access });
  svc.config = () => svc.settingsOf('attendance', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };

  svc.sectionOf = async (id) => {
    const sid = svc.idOf(id);
    return sid ? db.getSection(sid) : null;
  };
  svc.sessionOf = async (id) => (typeof id === 'string' && R.SESSION_ID.test(id) ? db.getAttendanceSession(id) : null);
  svc.teaching = async (user, sectionId) => {
    const section = await svc.sectionOf(sectionId);
    if (!section || !(await svc.rights.teaches(user, section))) throw svc.fail(404, 'not_found');
    return section;
  };
  svc.viewing = async (user, sectionId) => {
    const section = await svc.sectionOf(sectionId);
    if (section && await svc.rights.teaches(user, section)) return { section, readOnly: false };
    if (section && svc.rights.manages(user, section)) return { section, readOnly: true };
    throw svc.fail(404, 'not_found');
  };
  svc.sessionFor = async (user, id, { write = true } = {}) => {
    const s = await svc.sessionOf(id);
    if (!s) throw svc.fail(404, 'not_found');
    const view = write ? { section: await svc.teaching(user, s.sectionId), readOnly: false } : await svc.viewing(user, s.sectionId);
    return { session: s, ...view };
  };
  svc.pub = (s) => ({
    id: s.id, sectionId: s.sectionId, termId: s.termId, date: s.date, mode: s.mode, startsAt: s.startsAt, lateAfter: s.lateAfter, endsAt: s.endsAt, status: s.status,
    closedAt: s.closedAt, counts: s.counts, version: s.version,
  });
  svc.roster = async (sectionId) => (await db.listSectionEnrollments({ sectionId, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status));
  svc.plannedFor = async (section) => R.plannedOf(await db.getAttendancePlan(section.id), section, svc.config());
  svc.courseName = async (code) => {
    const c = typeof db.getCourse === 'function' ? await db.getCourse(code) : null;
    return c && c.name ? c.name : { en: '', th: '' };
  };
  svc.leaves = async (section) => {
    const out = new Map();
    if (!svc.featureOn('absences') || typeof db.listAbsenceRequests !== 'function') return out;
    for (let offset = 0; ; offset += LEAVE_PAGE) {
      const list = await db.listAbsenceRequests({ termId: section.termId, kind: 'class', sectionIds: [section.id], limit: LEAVE_PAGE, offset });
      for (const r of list) {
        const entry = (r.caseIds || []).find((c) => c.sectionId === section.id && c.status === 'approved');
        if (!entry || !AR.validDate(r.from) || !AR.validDate(r.to)) continue;
        if (!out.has(r.userId)) out.set(r.userId, []);
        out.get(r.userId).push({ from: r.from, to: r.to });
      }
      if (list.length < LEAVE_PAGE) return out;
    }
  };
  svc.sheetOpen = async (sectionId) => {
    if (!svc.featureOn('grades') || typeof db.getGradeSheet !== 'function') return true;
    const sheet = await db.getGradeSheet(sectionId);
    return !sheet || sheet.status === 'open';
  };
  svc.correctable = async (s) => svc.today() <= addDays(s.date, svc.config().correctionDays) && await svc.sheetOpen(s.sectionId);

  svc.levelsFor = async ({ userIds, termId }) => {
    const out = new Map();
    const users = [...new Set((Array.isArray(userIds) ? userIds : []).map(String))].slice(0, 500);
    if (!users.length || !termId) return out;
    const totals = await db.attendanceTotals({ userIds: users, termId, enrolledOnly: true });
    if (!totals.length) return out;
    const sectionIds = [...new Set(totals.map((t) => t.sectionId))];
    const plans = new Map((await db.listAttendancePlans(sectionIds)).map((p) => [p.sectionId, p]));
    const sections = new Map((await db.listSections({ ids: sectionIds, limit: sectionIds.length })).map((s) => [s.id, s]));
    const cfg = svc.config();
    for (const t of totals) {
      const section = sections.get(t.sectionId);
      if (!section) continue;
      const planned = R.plannedOf(plans.get(section.id), section, cfg);
      const s = R.share(t, planned, cfg);
      if (!out.has(t.userId)) out.set(t.userId, []);
      out.get(t.userId).push({ sectionId: section.id, courseCode: section.courseCode, section: section.section, absences: s.absences, planned, percent: s.percent, level: s.level });
    }
    return out;
  };

  require('./warnings')(svc);
  require('./sessions')(svc);
  require('./marks')(svc);
  require('./notices')(svc);

  svc.session = async (user) => {
    const termId = await svc.academics.currentTermId();
    let own = false;
    let teaching = false;
    let outside = false;
    if (termId && svc.rights.active(user)) {
      own = (await db.listSectionEnrollments({ userId: user.id, termId, status: R.COUNTED })).some((e) => R.COUNTED.includes(e.status));
      if (access.can(user, 'attendance.take')) {
        for (const s of await db.listSections({ teacherId: user.id, termId, limit: 200 })) {
          if (!teaching && await svc.rights.teaches(user, s)) teaching = true;
          if (dutiesOutside({ access, features }, user, s).includes('attendance')) outside = true;
        }
      }
    }
    return { own, teaching, office: svc.rights.managesAny(user), root: svc.rights.managesRoot(user), ...(outside ? { outside } : {}) };
  };

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createAttendance({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, mail: ctx.mail }));
  return made.get(ctx.db);
}

module.exports = { createAttendance, forCtx, supported, DB_METHODS };
