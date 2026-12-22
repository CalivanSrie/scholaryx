'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const rootId = () => access.tree().rootId;
  const admin = (user) => active(user) && access.can(user, 'admin.settings', { unitId: rootId() });
  return { held, active, rootId, admin };
}

module.exports = { createRights };
