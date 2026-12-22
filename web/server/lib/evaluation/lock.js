'use strict';

const { useLock } = require('../grades/lock');

const locked = async ({ db, studentId, sectionIds }) => (typeof db.evaluationPending === 'function'
  ? new Set(await db.evaluationPending({ userId: studentId, sectionIds, now: new Date().toISOString() }))
  : new Set());

useLock({
  key: 'evaluation',
  feature: 'evaluation',
  locked,
  link: { href: '/evaluation', label: { en: 'Evaluate this course to see the grade', th: 'ประเมินการสอนรายวิชานี้เพื่อดูเกรด' } },
});

module.exports = { locked };
