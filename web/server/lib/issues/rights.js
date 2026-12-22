'use strict';

function createRights({ access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const over = (user, right, unitId) => active(user) && access.can(user, right, { unitId: unitId || '' });
  const handles = (user, issue) => over(user, 'issues.handle', issue && issue.unitId);
  const manages = (user, issue) => over(user, 'issues.manage', issue && issue.unitId);
  const staffOf = (user, issue) => handles(user, issue) || manages(user, issue);
  const handlesAny = (user) => active(user) && access.can(user, 'issues.handle');
  const managesAny = (user) => active(user) && access.can(user, 'issues.manage');
  const managesRoot = (user) => active(user) && access.can(user, 'issues.manage', { unitId: access.tree().rootId });
  return { held, active, handles, manages, staffOf, handlesAny, managesAny, managesRoot };
}

module.exports = { createRights };
