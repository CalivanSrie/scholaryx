'use strict';

const RIGHT = 'privacy.manage';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const manages = (user) => active(user) && access.can(user, RIGHT, { unitId: access.tree().rootId });
  const student = (user) => Boolean(user) && Boolean(access.is) && typeof access.is.student === 'function' && access.is.student(user);
  return { RIGHT, held, active, manages, student };
}

module.exports = { createRights, RIGHT };
