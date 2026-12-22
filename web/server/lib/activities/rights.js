'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const homeUnits = (user) => {
    const tree = access.tree();
    return user && user.orgUnitId && tree.byId.has(user.orgUnitId) ? tree.ancestors(user.orgUnitId) : [];
  };
  const manages = (user, activity) => active(user) && Boolean(activity) && access.can(user, 'activities.manage', { unitId: activity.unitId || '' });
  const managesUnit = (user, unitId) => active(user) && access.can(user, 'activities.manage', { unitId: unitId || '' });
  const managesAny = (user) => active(user) && access.can(user, 'activities.manage');
  const managesRoot = (user) => active(user) && access.can(user, 'activities.manage', { unitId: access.tree().rootId });
  const checksInAny = (user) => active(user) && (access.can(user, 'activities.checkin') || access.can(user, 'activities.manage'));
  const checksIn = (user, activity) => {
    if (!active(user) || !activity) return false;
    if (manages(user, activity)) return true;
    return access.can(user, 'activities.checkin', { unitId: activity.unitId || '' }) && (activity.staffIds || []).includes(user.id);
  };
  const fits = (user, activity) => {
    if (!active(user) || !activity) return false;
    if (activity.audience === 'students' && !isStudent(user)) return false;
    if (!(activity.unitIds || []).length) return true;
    const homes = homeUnits(user);
    return activity.unitIds.some((u) => homes.includes(u));
  };
  const mayJoin = (user, activity) => Boolean(activity) && activity.status === 'open' && fits(user, activity);
  return { held, active, isStudent, homeUnits, manages, managesUnit, managesAny, managesRoot, checksIn, checksInAny, fits, mayJoin };
}

module.exports = { createRights };
