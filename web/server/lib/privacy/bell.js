'use strict';

const { addDays } = require('../exams/common');

const DUE_AHEAD = 3;
const ANSWERED_DAYS = 30;
const DAY = 864e5;

module.exports = function bell(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.requestsOn() || !svc.rights.active(user)) return [];
    const out = [];
    const today = svc.today();
    if (svc.rights.manages(user)) {
      const open = await db.countPrivacyRequests({ status: 'open' });
      if (open) {
        const newest = (await db.listPrivacyRequests({ status: 'open', limit: 1 }))[0];
        out.push({
          kind: 'privacy_request_new', at: newest ? newest.createdAt : svc.nowIso(), href: '/privacy-office#requests',
          title: { en: `Privacy requests waiting to be taken: ${open}`, th: `คำขอเกี่ยวกับข้อมูลส่วนบุคคลที่รอรับเรื่อง: ${open} รายการ` },
        });
      }
      const limit = addDays(today, DUE_AHEAD);
      const due = await db.countPrivacyRequests({ open: true, dueBefore: limit });
      if (due) {
        const first = (await db.listPrivacyRequests({ open: true, dueBefore: limit, sort: 'due', limit: 1 }))[0];
        const at = first ? new Date(Math.min(svc.clock(), Date.parse(svc.dayStart(addDays(first.dueOn, -DUE_AHEAD))))).toISOString() : svc.nowIso();
        out.push({
          kind: 'privacy_request_due', at, href: '/privacy-office#requests',
          title: { en: `Privacy requests due within ${DUE_AHEAD} days: ${due}`, th: `คำขอเกี่ยวกับข้อมูลส่วนบุคคลที่ครบกำหนดภายใน ${DUE_AHEAD} วัน: ${due} รายการ` },
        });
      }
    }
    const closedSince = new Date(Math.max(Number.isFinite(since) ? since : 0, svc.clock() - ANSWERED_DAYS * DAY)).toISOString();
    const mine = await db.listPrivacyRequests({ userId: user.id, status: ['answered', 'refused'], closedSince, limit: 3 });
    for (const r of mine) {
      out.push({
        kind: 'privacy_request_answered', at: r.closedAt, href: '/privacy#requests',
        title: { en: `Your privacy request ${r.ref} has been answered`, th: `คำขอเกี่ยวกับข้อมูลส่วนบุคคล ${r.ref} ของท่านได้รับคำตอบแล้ว` },
      });
    }
    return out;
  };
};
