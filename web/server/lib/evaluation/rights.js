'use strict';

function createRights({ db, access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const can = (user, right, unitId) => active(user) && access.can(user, right, unitId === undefined ? undefined : { unitId: unitId || '' });
  const enrolled = async (userId, sectionId) => (await db.listSectionEnrollments({ sectionId, userId })).some((e) => e.status === 'enrolled');
  const inSection = async (userId, sectionId) => (await db.listSectionEnrollments({ sectionId, userId })).length > 0;
  async function teachesNow(user, section) {
    if (!active(user) || !section || !(section.teacherIds || []).includes(user.id)) return false;
    return !(await inSection(user.id, section.id));
  }
  async function taught(user, tally) {
    if (!active(user) || !tally || !tally.closed || !(tally.teacherIds || []).includes(user.id)) return false;
    return !(await inSection(user.id, tally.sectionId));
  }
  const manages = (user, unitId) => can(user, 'evaluation.manage', unitId);
  const managesRoot = (user) => can(user, 'evaluation.manage', access.tree().rootId);
  const managesAny = (user) => can(user, 'evaluation.manage');
  const views = (user, unitId) => can(user, 'evaluation.view', unitId);
  const viewsAny = (user) => can(user, 'evaluation.view');
  return { held, active, enrolled, teachesNow, taught, manages, managesRoot, managesAny, views, viewsAny };
}

module.exports = { createRights };
