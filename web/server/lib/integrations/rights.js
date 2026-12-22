'use strict';

const RIGHT = 'admin.integrations';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const usable = (user) => Boolean(user) && user.active !== false && !held(user);
  const rootId = () => access.tree().rootId;
  const manages = (user) => usable(user) && access.can(user, RIGHT, { unitId: rootId() });
  return { RIGHT, usable, rootId, manages };
}

module.exports = { createRights, RIGHT };
