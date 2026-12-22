'use strict';

const R = require('./rules');
const L = require('./legacy');

const METHODS = [
  'listTerms', 'saveTerm', 'deleteTerm', 'listCalendarEvents', 'saveCalendarEvent', 'deleteCalendarEvent', 'listCourses', 'getCourse', 'saveCourse',
  'listCurricula', 'getCurriculum', 'saveCurriculum', 'listSections', 'getSection', 'saveSection', 'deleteSection', 'listSectionEnrollments',
  'setEnrollment', 'removeEnrollment',
];

const supportedBy = (db) => METHODS.every((m) => typeof db[m] === 'function');

async function currentTermId(db, settings) {
  if (typeof db.listTerms !== 'function') return '';
  const terms = await db.listTerms();
  if (!terms.length) return '';
  const chosen = L.termIdOf(((settings.get() || {}).timetable || {}).currentTerm || '');
  const withSections = new Set();
  if (typeof db.listTermIdsWithSections === 'function') {
    for (const id of await db.listTermIdsWithSections()) withSections.add(id);
  } else if (typeof db.listSections === 'function') {
    for (const t of terms) if ((await db.listSections({ termId: t.id, limit: 1 })).length) withSections.add(t.id);
  }
  return R.currentTermOf(terms, { chosen, today: R.today(R.settingsOf(settings).timezone), withSections });
}

async function reachOf(db, user, is) {
  const out = { teaching: false, enrolled: false };
  if (!supportedBy(db) || !user) return out;
  if (is.teacher(user)) out.teaching = (await db.listSections({ teacherId: user.id, limit: 1 })).length > 0;
  if (is.student(user)) out.enrolled = (await db.listSectionEnrollments({ userId: user.id })).length > 0;
  return out;
}

function createAcademics({ db, settings, access }) {
  const supported = () => supportedBy(db);
  return {
    supported,
    settings: () => R.settingsOf(settings),
    currentTermId: () => currentTermId(db, settings),
    async window(termId, kind, unitId = null) {
      if (!supported()) return null;
      return R.windowOf(await db.listCalendarEvents({ termId }), { kind, unitId, tree: access.tree() });
    },
  };
}

module.exports = { METHODS, supportedBy, currentTermId, reachOf, createAcademics };
