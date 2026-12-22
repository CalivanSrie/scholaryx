'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const OFFICE = ['registration.manage', 'registration.approve'];

function createRights({ db, access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const live = (user) => Boolean(user) && user.active !== false && !held(user);
  const can = (user, right, target) => live(user) && access.can(user, right, target);
  const rootId = () => access.tree().rootId;
  const sectionUnit = (section) => ({ unitId: section && section.unitId ? section.unitId : rootId() });

  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const office = (user) => OFFICE.some((k) => can(user, k));
  const manages = (user, student) => can(user, 'registration.manage', student);
  const approves = (user, student) => can(user, 'registration.approve', student);
  const seesStudent = (user, student) => Boolean(user && student) && (user.id === student.id || OFFICE.some((k) => can(user, k, student)));
  const advises = (user, student) => isConfirmedAdvisor(user, student);
  const root = (user, right = 'registration.manage') => can(user, right, { unitId: rootId() });

  function scopeOf(user, rights = OFFICE) {
    const sets = rights.filter((k) => can(user, k)).map((k) => access.scopeUnits(user, k));
    if (!sets.length) return [];
    if (sets.some((s) => s === null)) return null;
    return [...new Set(sets.flat())];
  }

  async function memberOf(user, section) {
    if (!user || !section) return false;
    if ((section.teacherIds || []).includes(user.id)) return true;
    if (can(user, 'registration.manage', sectionUnit(section))) return true;
    const mine = await db.listSectionEnrollments({ sectionId: section.id, userId: user.id });
    return mine.some((e) => e.status === 'enrolled' || e.status === 'audit');
  }

  const editsClassCode = (user, section) => live(user) && Boolean(section) && ((section.teacherIds || []).includes(user.id) || can(user, 'registration.manage', sectionUnit(section)));

  return { held, live, can, isStudent, office, manages, approves, seesStudent, advises, root, scopeOf, memberOf, editsClassCode, sectionUnit, OFFICE };
}

module.exports = { createRights, OFFICE };
