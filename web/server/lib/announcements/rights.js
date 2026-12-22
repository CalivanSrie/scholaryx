'use strict';

function createRights({ access }) {
  const active = (user) => Boolean(user) && user.active !== false;
  const rootId = () => access.tree().rootId;
  const root = (user) => active(user) && access.can(user, 'staff.content', { unitId: rootId() });
  const posterAny = (user) => active(user) && access.can(user, 'announcements.post');
  const poster = (user) => root(user) || posterAny(user);
  const unitOf = (a) => (a && a.unitId) || rootId();
  const postsOver = (user, unitId) => active(user) && access.can(user, 'announcements.post', { unitId: unitId || rootId() });
  const postScope = (user) => {
    if (root(user)) return null;
    if (!posterAny(user)) return [];
    return access.scopeUnits(user, 'announcements.post');
  };
  const editor = (user, a) => active(user) && Boolean(a) && (root(user) || (a.createdBy === user.id && posterAny(user)));
  const seesPeople = (user, a) => active(user) && Boolean(a) && (a.createdBy === user.id || root(user) || postsOver(user, unitOf(a)));
  return { active, rootId, root, posterAny, poster, postScope, postsOver, editor, seesPeople, unitOf };
}

module.exports = { createRights };
