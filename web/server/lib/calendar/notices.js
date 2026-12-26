'use strict';

const STOPPED = new Set(['account', 'admin', 'idle']);
const TITLE = {
  account: { en: 'A calendar link was stopped because your account was signed out everywhere', th: 'ลิงก์ปฏิทินถูกหยุดเพราะบัญชีของท่านออกจากระบบทุกอุปกรณ์' },
  admin: { en: 'A calendar link was stopped by the administrator', th: 'ผู้ดูแลระบบหยุดลิงก์ปฏิทิน' },
  idle: { en: 'A calendar link was stopped because it was not used for a long time', th: 'ลิงก์ปฏิทินถูกหยุดเพราะไม่ได้ใช้เป็นเวลานาน' },
};

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.rights.active(user)) return [];
    const from = new Date(Number.isFinite(Number(since)) ? Number(since) : since);
    if (Number.isNaN(from.getTime())) return [];
    const rows = await db.listCalendarFeeds({ userId: user.id, status: 'revoked', revokedSince: from.toISOString(), limit: 20, offset: 0 });
    return rows.filter((f) => STOPPED.has(f.revokedReason) && f.revokedAt).map((f) => ({
      kind: 'calendar_feed_stopped', at: f.revokedAt, href: '/calendar-links', title: { ...TITLE[f.revokedReason] },
    }));
  };
};
