'use strict';

const { COUNTED } = require('./rules');

function createRights({ db, access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const enrolment = async (userId, sectionId) => {
    const list = await db.listSectionEnrollments({ sectionId, userId });
    return list.find((e) => COUNTED.includes(e.status)) || null;
  };
  async function teaches(user, section, right = 'attendance.take') {
    if (!active(user) || !section || !(section.teacherIds || []).includes(user.id)) return false;
    if (!access.can(user, right, { unitId: section.unitId || '' })) return false;
    return !(await db.listSectionEnrollments({ sectionId: section.id, userId: user.id })).length;
  }
  const manages = (user, section) => active(user) && access.can(user, 'attendance.manage', { unitId: (section && section.unitId) || '' });
  const managesRoot = (user) => active(user) && access.can(user, 'attendance.manage', { unitId: access.tree().rootId });
  const managesAny = (user) => active(user) && access.can(user, 'attendance.manage');
  return { held, active, enrolment, teaches, manages, managesRoot, managesAny };
}

module.exports = { createRights };
