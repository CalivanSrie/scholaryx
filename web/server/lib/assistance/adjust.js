'use strict';

const AR = require('../academics/rules');

const COUNTED = new Set(['enrolled', 'audit']);

async function adjustmentsFor(ctx, viewer, userIds, { sectionId = null } = {}) {
  const { db, settings, access, features } = ctx;
  const out = new Map();
  if (!features || typeof features.on !== 'function' || !features.on('assistance') || typeof db.listAssistRequests !== 'function') return out;
  let ids = [...new Set((Array.isArray(userIds) ? userIds : []).filter((x) => typeof x === 'string'))];
  if (!ids.length) return out;
  if (viewer) {
    const held = typeof access.isHeld === 'function' && access.isHeld(viewer);
    const section = typeof sectionId === 'string' && sectionId ? await db.getSection(sectionId) : null;
    if (!section || viewer.active === false || held) return out;
    const teaches = (section.teacherIds || []).includes(viewer.id);
    const manages = access.can(viewer, 'exams.manage', { unitId: section.unitId || null });
    if (!teaches && !manages) return out;
    const enrolled = new Set((await db.listSectionEnrollments({ sectionId: section.id })).filter((e) => COUNTED.has(e.status)).map((e) => e.userId));
    ids = ids.filter((id) => enrolled.has(id));
    if (!ids.length) return out;
  }
  const today = AR.today(AR.settingsOf(settings).timezone);
  for (let i = 0; i < ids.length; i += 500) {
    const list = await db.listAssistRequests({ userIds: ids.slice(i, i + 500), status: 'approved', activeOn: today, limit: 5000 });
    for (const r of list) {
      if (r.consentShare !== true) continue;
      const cur = out.get(r.userId) || { extraMinutes: 0, separateRoom: false, needs: [] };
      const needs = [...new Set([...cur.needs, ...(r.needs || [])])].sort();
      out.set(r.userId, {
        extraMinutes: Math.max(cur.extraMinutes, (r.needs || []).includes('extra_time') ? Number(r.extraMinutes) || 0 : 0),
        separateRoom: cur.separateRoom || (r.needs || []).includes('separate_room'),
        needs,
      });
    }
  }
  return out;
}

module.exports = { adjustmentsFor };
