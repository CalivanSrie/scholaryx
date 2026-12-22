'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const onlyAdmin = (user) => {
    const ids = typeof access.roleIdsOf === 'function' ? access.roleIdsOf(user) : [];
    return ids.length > 0 && ids.every((id) => id === 'admin');
  };
  const manages = (user, resource) => active(user) && Boolean(resource) && access.can(user, 'bookings.manage', { unitId: resource.unitId || '' });
  const managesUnit = (user, unitId) => active(user) && access.can(user, 'bookings.manage', { unitId: unitId || '' });
  const managesAny = (user) => active(user) && access.can(user, 'bookings.manage');
  const managesRoot = (user) => active(user) && access.can(user, 'bookings.manage', { unitId: access.tree().rootId });
  const homeUnits = (user) => {
    const tree = access.tree();
    return user && user.orgUnitId && tree.byId.has(user.orgUnitId) ? tree.ancestors(user.orgUnitId) : [];
  };
  const mayBook = (user, resource) => active(user) && Boolean(resource) && resource.active !== false
    && (resource.audience === 'all' || (resource.audience === 'staff' && !isStudent(user) && !onlyAdmin(user)))
    && (!resource.unitOnly || homeUnits(user).includes(resource.unitId));
  const bookable = (user) => ({ student: isStudent(user) || onlyAdmin(user), unitIds: homeUnits(user) });
  return { held, active, isStudent, manages, managesUnit, managesAny, managesRoot, mayBook, homeUnits, bookable };
}

module.exports = { createRights };
