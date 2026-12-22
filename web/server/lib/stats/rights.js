'use strict';

const EXPORT = 'stats.export';
const MANAGE = 'stats.manage';
const BASE = 'dashboard.view';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const rootId = () => access.tree().rootId;
  const extraOf = (def) => def.rights.filter((r) => r !== BASE);
  return {
    EXPORT,
    MANAGE,
    active,
    exportsAny: (user) => active(user) && access.can(user, EXPORT),
    exportsUnit: (user, unitId) => active(user) && Boolean(unitId) && access.can(user, EXPORT, { unitId }),
    manages: (user) => active(user) && access.can(user, MANAGE, { unitId: rootId() }),
    usesAny: (user) => active(user) && (access.can(user, EXPORT) || access.can(user, MANAGE, { unitId: rootId() })),
    scope: (user) => (active(user) && access.can(user, EXPORT) ? access.scopeUnits(user, EXPORT) : []),
    extraOf,
    metricAllowed: (user, def, unitId) => active(user) && extraOf(def).every((r) => access.can(user, r, { unitId })),
  };
}

module.exports = { createRights, EXPORT, MANAGE };
