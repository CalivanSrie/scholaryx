'use strict';

const R = require('./rules');

const DAY = 864e5;

module.exports = function notices(svc) {
  const { db } = svc;

  const title = (kind, code, name) => Object.fromEntries(Object.entries(words(kind)).map(([lang, text]) => [lang, `${text}: ${[name, code].filter(Boolean).join(' · ')}`]));

  const words = (kind) => ({
    assignment_new: { en: 'New assignment', th: 'งานใหม่' },
    assignment_due: { en: 'Assignment due within 24 hours', th: 'งานใกล้ครบกำหนดส่งภายใน 24 ชั่วโมง' },
    assignment_returned: { en: 'Assignment returned for revision', th: 'งานถูกส่งคืนให้แก้ไข' },
    assignment_scores: { en: 'Assignment scores released', th: 'ประกาศคะแนนงาน' },
  })[kind];

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const termId = await svc.academics.currentTermId();
    if (!termId) return [];
    const enr = (await db.listSectionEnrollments({ userId: user.id, termId, status: R.COUNTED })).filter((e) => R.COUNTED.includes(e.status));
    const sectionIds = [...new Set(enr.map((e) => e.sectionId))];
    if (!sectionIds.length) return [];
    const from = Date.parse(new Date(since).toISOString());
    const now = svc.clock();
    const list = (await db.listAssignments({ sectionIds, status: ['published', 'closed'], limit: 5000 })).filter((a) => !a.opensAt || Date.parse(a.opensAt) <= now);
    if (!list.length) return [];
    const byId = new Map(list.map((a) => [a.id, a]));
    const subs = new Map((await svc.allSubmissions({ userId: user.id, assignmentIds: list.map((a) => a.id) })).map((s) => [s.assignmentId, s]));
    const codes = new Map();
    for (const id of sectionIds) {
      const s = await db.getSection(id);
      codes.set(id, s ? s.courseCode : '');
    }
    const out = [];
    const push = (kind, a, at) => out.push({ kind, at: new Date(at).toISOString(), href: `/assignments?id=${encodeURIComponent(a.id)}`, title: title(kind, codes.get(a.sectionId) || '', a.title) });
    for (const a of list) {
      const s = subs.get(a.id) || null;
      const shown = Math.max(Date.parse(a.publishedAt || a.createdAt), a.opensAt ? Date.parse(a.opensAt) : 0);
      if (shown >= from && shown <= now) push('assignment_new', a, shown);
      const last = R.lastFor(a, s);
      const warnAt = last - DAY;
      if (a.status === 'published' && !R.handedIn(s) && !(s && s.status === 'scored') && warnAt >= from && warnAt <= now && now < last) push('assignment_due', a, warnAt);
    }
    for (const e of await db.listSubmissionEvents({ userId: user.id, what: 'returned', since: new Date(from).toISOString(), limit: 100 })) {
      const a = byId.get(e.assignmentId);
      if (a) push('assignment_returned', a, Date.parse(e.at));
    }
    const released = list.filter((a) => a.scoresReleased && subs.has(a.id) && subs.get(a.id).status === 'scored');
    if (released.length) {
      const locked = await svc.lockedFor(user.id, [...new Set(released.map((a) => a.sectionId))]);
      for (const a of released) {
        if (locked.has(a.sectionId)) continue;
        const s = subs.get(a.id);
        const at = Math.max(Date.parse(a.releasedAt || a.updatedAt || 0) || 0, Date.parse(s.scoredAt || 0) || 0);
        if (at >= from && at <= now) push('assignment_scores', a, at);
      }
    }
    return out;
  };
};
