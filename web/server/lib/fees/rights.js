'use strict';

const RIGHTS = ['fees.view', 'fees.collect', 'fees.confirm', 'fees.manage'];

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const isStudent = (user) => Boolean(user) && access.is.student(user);
  const over = (unitId) => ({ unitId: unitId || '' });
  const has = (user, right, unitId) => active(user) && access.can(user, right, over(unitId));
  const sees = (user, student) => Boolean(student) && RIGHTS.some((r) => has(user, r, student.orgUnitId));
  const collects = (user, student) => Boolean(student) && has(user, 'fees.collect', student.orgUnitId);
  const confirmsUnit = (user, unitId) => has(user, 'fees.confirm', unitId);
  const manages = (user, unitId) => has(user, 'fees.manage', unitId);
  const managesRoot = (user) => active(user) && access.can(user, 'fees.manage', { unitId: access.tree().rootId });
  const anyRight = (user) => active(user) && RIGHTS.some((r) => access.can(user, r));
  const holds = (user, right) => active(user) && access.can(user, right);
  const own = (user, student) => active(user) && isStudent(user) && Boolean(student) && user.id === student.id;
  return { held, active, isStudent, sees, collects, confirmsUnit, manages, managesRoot, anyRight, holds, own, RIGHTS };
}

module.exports = { createRights, RIGHTS };
