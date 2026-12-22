'use strict';

const { lockedSections } = require('./lock');

const MAX_REASON = 1000;
const DAY = 24 * 3600e3;

function createAppeals(svc) {
  const { db } = svc;

  async function appeal(user, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    for (const k of Object.keys(body)) if (!['gradeId', 'reason'].includes(k)) throw svc.invalid({ [k]: 'unknown_setting' });
    const grade = typeof body.gradeId === 'string' && body.gradeId.length <= 60 ? await db.getGrade(body.gradeId) : null;
    if (!grade || grade.userId !== user.id || grade.status !== 'current' || !grade.sectionId) throw svc.fail(404, 'not_found');
    const { locked } = await lockedSections({ db, features: svc.features, log: svc.log }, user.id, [grade.sectionId]);
    if (locked.has(grade.sectionId)) throw svc.fail(404, 'not_found');
    const section = await db.getSection(grade.sectionId);
    if (!section) throw svc.fail(404, 'not_found');
    const reason = svc.text(body.reason, MAX_REASON);
    if (!reason) throw svc.invalid({ reason: 'required' });
    const days = svc.config().appealDays;
    if (!days || Date.now() > Date.parse(grade.publishedAt) + days * DAY) throw svc.fail(409, 'appeal_window_closed');
    svc.requireEngine();
    return svc.serial(`appeal:${grade.id}`, async () => {
      const open = await db.listGradeChanges({ kind: 'appeal', userId: user.id, status: 'pending', limit: 200 });
      if (open.some((c) => (c.items || []).some((x) => x.gradeId === grade.id))) throw svc.fail(409, 'appeal_open');
      const teachers = (await svc.teachersOf(section)).map((t) => t.id).filter((id) => id !== user.id);
      if (!teachers.length) throw svc.fail(409, 'no_teacher');
      const change = await svc.startAppeal(user, grade, section, reason, teachers);
      return { appeal: { id: change.id, caseId: change.caseId, status: 'pending' } };
    });
  }

  return { appeal };
}

module.exports = { createAppeals };
