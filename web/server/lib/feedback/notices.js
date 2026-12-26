'use strict';

const R = require('./rules');

const PAGE = 200;
const UNITS_MAX = 20;
const HALF_DAY = 12 * 36e5;

module.exports = function notices(svc) {
  const { db } = svc;

  const title = (kind, value) => ({
    feedback_new: { en: `New feedback waiting: ${value}`, th: `ข้อเสนอแนะใหม่ที่รอดำเนินการ: ${value}` },
    feedback_answered: { en: `Your feedback of ${value} has an answer`, th: `ข้อเสนอแนะของท่านเมื่อวันที่ ${value} ได้รับคำตอบแล้ว` },
    feedback_closed: { en: `Your feedback of ${value} was closed`, th: `ข้อเสนอแนะของท่านเมื่อวันที่ ${value} ปิดเรื่องแล้ว` },
  })[kind];

  const answeredAt = (f) => f.replies.reduce((latest, r) => Math.max(latest, Date.parse((r && r.at) || '') || 0), 0) || Date.parse(f.updatedAt || '') || 0;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = Date.parse(new Date(since).toISOString());
    const now = svc.clock();
    const out = [];
    const push = (kind, at, value, href) => out.push({ kind, at: new Date(at).toISOString(), href, title: title(kind, value) });

    if (svc.rights.managesAny(user)) {
      const unitIds = svc.unitScope(user, ['feedback.manage']);
      const day = R.dayOf(from, svc.timezone());
      const perUnit = new Map();
      for (const r of await db.feedbackCounts({ ...(unitIds ? { unitIds } : {}), from: day })) {
        if (r.status === 'new') perUnit.set(r.unitId, (perUnit.get(r.unitId) || 0) + r.count);
      }
      const top = [...perUnit].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, UNITS_MAX);
      for (const [unitId, count] of top) {
        const [newest] = await db.listFeedback({ unitIds: [unitId], status: 'new', from: day, limit: 1 });
        if (!newest) continue;
        const midnight = Date.parse(R.midnightIn(newest.createdOn, svc.timezone()));
        const noon = midnight + HALF_DAY;
        push('feedback_new', Math.min(now >= noon ? noon : midnight, now), String(count), `/feedback-office?unit=${encodeURIComponent(unitId)}`);
      }
    }

    for (const f of await db.listFeedback({ senderId: user.id, status: ['answered', 'closed'], updatedSince: new Date(from).toISOString(), limit: PAGE })) {
      const at = f.status === 'answered' ? answeredAt(f) : Date.parse(f.updatedAt || '') || 0;
      if (f.anonymous || at < from || at > now) continue;
      push(f.status === 'closed' ? 'feedback_closed' : 'feedback_answered', at, f.createdOn, `/feedback-send?id=${encodeURIComponent(f.id)}`);
    }
    return out;
  };
};
