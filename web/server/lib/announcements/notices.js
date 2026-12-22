'use strict';

const R = require('./rules');

const OVERDUE_LOOKBACK_DAYS = 60;

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const today = svc.today();
    const cfg = svc.config();
    const out = [];
    const due = await db.listAnnouncementsFor({ userId: user.id, today, unacked: true, limit: 20 });
    for (const a of due) {
      if (!a.ackBy || a.ackBy < today) continue;
      const remindOn = R.addDays(a.ackBy, -cfg.ackReminderDays);
      if (remindOn > today) continue;
      const at = [svc.dayStart(remindOn), a.publishedAt].sort().pop();
      if (at < from) continue;
      out.push({
        kind: 'announcement_ack_due', at, ackBy: a.ackBy, href: `/announcements?id=${encodeURIComponent(a.id)}`,
        title: { en: `An announcement needs your acknowledgement by ${a.ackBy}`, th: `มีประกาศที่ต้องกดรับทราบภายในวันที่ ${a.ackBy}` },
      });
    }
    if (svc.rights.poster(user)) {
      const overdue = await db.listSentAnnouncements({ createdBy: user.id, ackOverdueOn: today, since: svc.dayStart(R.addDays(today, -OVERDUE_LOOKBACK_DAYS)), limit: 20 });
      const at = svc.dayStart(today);
      for (const a of overdue) {
        const missing = Math.max(0, (a.audienceCount || 0) - (a.ackCount || 0));
        if (!missing || a.fanout === 'pending' || at < from) continue;
        out.push({
          kind: 'announcement_ack_overdue', at, count: missing, href: `/staff?announcement=${encodeURIComponent(a.id)}#news`,
          title: { en: `${missing} people have not acknowledged an announcement due ${a.ackBy}`, th: `ยังไม่รับทราบประกาศที่ครบกำหนดวันที่ ${a.ackBy}: ${missing} คน` },
        });
      }
    }
    return out;
  };
};
