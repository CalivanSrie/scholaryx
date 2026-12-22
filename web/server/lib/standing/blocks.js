'use strict';

const LINK = { href: '/graduation', label: { en: 'See your academic standing', th: 'ดูสถานภาพทางวิชาการ' } };

function hook() {
  let blocks = null;
  try {
    blocks = require('../registration/blocks');
  } catch {
    return false;
  }
  if (!blocks || typeof blocks.useBlock !== 'function') return false;
  blocks.useBlock({
    key: 'standing_retired',
    feature: 'academicStanding',
    blocked: async ({ db, studentId }) => {
      const s = require('../approvals').flowFor(db).standing;
      if (!s || !s.on()) return null;
      return (await s.retired(studentId)) ? { code: 'standing_retired', link: LINK } : null;
    },
  });
  if (typeof blocks.useStanding === 'function') {
    blocks.useStanding({
      key: 'academic_standing',
      feature: 'academicStanding',
      standing: async ({ db, studentId }) => {
        const s = require('../approvals').flowFor(db).standing;
        if (!s || !s.on()) return null;
        const last = await s.latestFor(null, { id: studentId });
        return last ? last.status : null;
      },
    });
  }
  return true;
}

const hooked = hook();

module.exports = { hooked, LINK };
