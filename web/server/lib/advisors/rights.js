'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const mayAdvise = (user) => active(user) && access.can(user, 'advisors.advise');
  const advises = (user, student) => mayAdvise(user) && Boolean(student) && student.active !== false && isStudent(student) && student.id !== user.id
    && student.advisorId === user.id && student.advisorRecords === user.id;
  const oversees = (user, student) => active(user) && Boolean(student) && access.can(user, 'advisors.manage', { orgUnitId: student.orgUnitId || '' });
  const managesAny = (user) => active(user) && access.can(user, 'advisors.manage');
  const managesRoot = (user) => active(user) && access.can(user, 'advisors.manage', { unitId: access.tree().rootId });
  return { held, active, isStudent, mayAdvise, advises, oversees, managesAny, managesRoot };
}

module.exports = { createRights };
