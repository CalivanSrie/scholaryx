'use strict';

const AR = require('../academics/rules');
const { createAcademics } = require('../academics');
const { createBase } = require('../exams/common');
const { lockedSections } = require('../grades/lock');
const R = require('./rules');
const { createRights } = require('./rights');
const { createFileArea } = require('./files');
const { dutiesOutside } = require('../academics/outside');

const DB_METHODS = ['getAssignment', 'listAssignments', 'countAssignments', 'saveAssignment', 'deleteAssignment', 'getSubmission', 'listSubmissions', 'countSubmissions', 'saveSubmission',
  'saveScores', 'submissionCounts', 'addSubmissionEvents', 'listSubmissionEvents', 'getSection', 'listSections', 'listSectionEnrollments', 'listTerms'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const PAGE = 5000;

function createAssignments({ db, settings, access, features = null, uploads = null, grades = () => null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'assignments', tag: 'assignments' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.academics = createAcademics({ db, settings, access });
  svc.rights = createRights({ db, access });
  svc.uploads = uploads;
  svc.files = uploads && uploads.dir ? createFileArea(uploads.dir) : null;
  svc.grades = () => {
    if (!svc.featureOn('grades')) return null;
    let g = null;
    try {
      g = grades();
    } catch {
      g = null;
    }
    return g && typeof g.on === 'function' && g.on() && typeof g.saveEntries === 'function' ? g : null;
  };

  svc.sectionOf = async (id) => {
    const sid = svc.idOf(id);
    return sid ? db.getSection(sid) : null;
  };
  svc.assignmentOf = async (id) => (typeof id === 'string' && R.ASSIGNMENT_ID.test(id) ? db.getAssignment(id) : null);
  svc.teaching = async (user, sectionId) => {
    const section = await svc.sectionOf(sectionId);
    if (!section || !(await svc.rights.teaches(user, section))) throw svc.fail(404, 'not_found');
    return section;
  };
  svc.termOpen = async (section) => {
    const term = await svc.termById(section.termId);
    return Boolean(term) && term.status !== 'closed';
  };
  svc.enrolments = async (sectionId) => (await db.listSectionEnrollments({ sectionId })).filter((e) => e.status !== 'waitlisted');
  svc.countedStudents = async (sectionId) => (await db.listSectionEnrollments({ sectionId, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status)).map((e) => e.userId);
  svc.courseName = async (code) => {
    const c = typeof db.getCourse === 'function' ? await db.getCourse(code) : null;
    return c && c.name ? c.name : { en: '', th: '' };
  };
  svc.allSubmissions = async (filter) => {
    const out = [];
    for (let offset = 0; ; offset += PAGE) {
      const part = await db.listSubmissions({ ...filter, limit: PAGE, offset });
      out.push(...part);
      if (part.length < PAGE) return out;
    }
  };
  svc.usedFiles = async (sectionId) => {
    const used = new Set();
    const list = await db.listAssignments({ sectionId, limit: PAGE });
    for (const a of list) for (const id of a.attachmentIds || []) used.add(id);
    if (list.length) for (const s of await svc.allSubmissions({ assignmentIds: list.map((a) => a.id) })) for (const id of s.fileIds || []) used.add(id);
    return used;
  };
  svc.unusedCount = async (user, sectionId) => {
    const ids = new Set([sectionId]);
    for (const e of await db.listSectionEnrollments({ userId: user.id })) ids.add(e.sectionId);
    for (const s of await db.listSections({ teacherId: user.id, limit: 200 })) ids.add(s.id);
    const used = new Set();
    for (const a of await db.listAssignments({ sectionIds: [...ids], limit: PAGE })) for (const id of a.attachmentIds || []) used.add(id);
    for (const s of await svc.allSubmissions({ userId: user.id })) for (const id of s.fileIds || []) used.add(id);
    let count = 0;
    for (const id of ids) count += (await svc.files.list(id, user.id)).filter((f) => !used.has(f.id)).length;
    return count;
  };
  svc.lockInfo = (studentId, sectionIds) => lockedSections({ db, features, log }, studentId, sectionIds);
  svc.lockedFor = async (studentId, sectionIds) => (await svc.lockInfo(studentId, sectionIds)).locked;
  svc.fileView = (m) => (m ? { id: m.id, name: m.name, size: m.size, type: m.type } : null);
  svc.filesOf = async (sectionId, owners, ids) => {
    const out = [];
    if (!svc.files) return out;
    for (const id of ids || []) {
      for (const owner of [...new Set(owners.filter(Boolean))]) {
        const m = await svc.files.meta(sectionId, owner, id);
        if (m) {
          out.push(m);
          break;
        }
      }
    }
    return out;
  };
  svc.attachmentOwners = (a, section) => [a.createdBy, ...(a.editors || []), ...((section && section.teacherIds) || [])];

  require('./teach')(svc);
  require('./submit')(svc);
  require('./scores')(svc);
  require('./to-grades')(svc);
  require('./notices')(svc);

  svc.session = async (user) => {
    const termId = await svc.academics.currentTermId();
    let own = false;
    let teaching = false;
    let outside = false;
    if (termId && svc.rights.active(user)) {
      own = (await db.listSectionEnrollments({ userId: user.id, termId, status: R.COUNTED })).some((e) => R.COUNTED.includes(e.status));
      if (svc.rights.mayTeach(user)) {
        for (const s of await db.listSections({ teacherId: user.id, termId, limit: 200 })) {
          if (!teaching && await svc.rights.teaches(user, s)) teaching = true;
          if (dutiesOutside({ access, features }, user, s).includes('assignments')) outside = true;
        }
      }
    }
    return { own, teaching, ...(outside ? { outside } : {}) };
  };

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) {
    made.set(ctx.db, createAssignments({
      db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, uploads: ctx.uploads, grades: () => require('../approvals').attach(ctx).grades,
    }));
  }
  return made.get(ctx.db);
}

module.exports = { createAssignments, forCtx, supported, DB_METHODS };
