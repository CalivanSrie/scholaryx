'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const can = (user, unitId) => active(user) && access.can(user, 'feedback.manage', unitId === undefined ? undefined : { unitId: unitId || '' });
  const office = (user, item) => Boolean(item) && can(user, item.unitId);
  const manages = (user, unitId) => can(user, unitId);
  const managesRoot = (user) => can(user, access.tree().rootId);
  const managesAny = (user) => can(user);
  return { held, active, office, manages, managesRoot, managesAny };
}

module.exports = { createRights };
