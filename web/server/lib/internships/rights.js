'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const student = (user) => active(user) && isStudent(user);
  const manages = (user, internship) => active(user) && Boolean(internship) && internship.studentId !== user.id && access.can(user, 'internships.manage', { unitId: internship.unitId || '' });
  const managesPlacement = (user, placement) => active(user) && Boolean(placement) && access.can(user, 'internships.manage', { unitId: placement.unitId || '' });
  const managesUnit = (user, unitId) => active(user) && access.can(user, 'internships.manage', { unitId: unitId || '' });
  const managesAny = (user) => active(user) && access.can(user, 'internships.manage');
  const managesRoot = (user) => active(user) && access.can(user, 'internships.manage', { unitId: access.tree().rootId });
  const maySupervise = (user) => active(user) && access.can(user, 'internships.supervise');
  const supervises = (user, internship) => maySupervise(user) && Boolean(internship) && internship.studentId !== user.id && Boolean(internship.supervisorId) && internship.supervisorId === user.id;
  const own = (user, internship) => student(user) && Boolean(internship) && internship.studentId === user.id;
  const advises = (advisor, pupil) => active(advisor) && Boolean(pupil) && pupil.id !== advisor.id && pupil.advisorId === advisor.id && pupil.advisorRecords === advisor.id
    && access.can(advisor, 'advisors.advise');
  const homeUnits = (user) => {
    const tree = access.tree();
    return user && user.orgUnitId && tree.byId.has(user.orgUnitId) ? tree.ancestors(user.orgUnitId) : [tree.rootId];
  };
  return { held, active, isStudent, student, manages, managesPlacement, managesUnit, managesAny, managesRoot, maySupervise, supervises, own, advises, homeUnits };
}

module.exports = { createRights };
