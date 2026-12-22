'use strict';

const RIGHT = 'access.audit';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const audits = (user) => active(user) && access.can(user, RIGHT);
  const auditsRoot = (user) => active(user) && access.can(user, RIGHT, { unitId: access.tree().rootId });
  const auditsSubject = (user, subject) => active(user) && Boolean(subject) && access.can(user, RIGHT, subject);
  const auditsUnit = (user, unitId) => active(user) && access.can(user, RIGHT, { unitId: unitId || '' });
  const scope = (user) => access.scopeUnits(user, RIGHT);
  return { RIGHT, held, active, audits, auditsRoot, auditsSubject, auditsUnit, scope };
}

module.exports = { createRights, RIGHT };
