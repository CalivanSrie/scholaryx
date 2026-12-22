'use strict';

const { COUNTED } = require('./rules');

const RIGHT = 'assignments.teach';

function createRights({ db, access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const active = (user) => Boolean(user) && user.active !== false && !held(user);
  const enrolment = async (userId, sectionId) => {
    const list = await db.listSectionEnrollments({ sectionId, userId });
    return list.find((e) => COUNTED.includes(e.status)) || null;
  };
  async function teaches(user, section, right = RIGHT) {
    if (!active(user) || !section || !(section.teacherIds || []).includes(user.id)) return false;
    if (!access.can(user, right, { unitId: section.unitId || '' })) return false;
    return !(await db.listSectionEnrollments({ sectionId: section.id, userId: user.id })).length;
  }
  const mayTeach = (user) => active(user) && access.can(user, RIGHT);
  return { held, active, enrolment, teaches, mayTeach, RIGHT };
}

module.exports = { createRights };
