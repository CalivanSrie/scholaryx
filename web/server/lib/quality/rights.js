'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const rootId = () => access.tree().rootId;
  const viewsAny = (user) => active(user) && access.can(user, 'quality.view');
  const viewsUnit = (user, unitId) => active(user) && access.can(user, 'quality.view', { unitId: unitId || rootId() });
  const holds = (user, rights, unitId) => active(user) && rights.some((r) => access.can(user, r, { unitId: unitId || rootId() }));
  const viewScope = (user) => (viewsAny(user) ? access.scopeUnits(user, 'quality.view') : []);
  return { held, active, rootId, viewsAny, viewsUnit, holds, viewScope };
}

module.exports = { createRights };
