'use strict';

const R = require('./rules');

const EVENTS = {
  activity_reminder: { en: 'starts within 24 hours', th: 'เริ่มภายใน 24 ชั่วโมง' },
  activity_promoted: { en: 'a place is now yours, you moved up from the waitlist', th: 'ได้ที่นั่งแล้ว ขยับจากรายชื่อสำรอง' },
  activity_cancelled: { en: 'cancelled by the organiser', th: 'ผู้จัดยกเลิกกิจกรรม' },
  activity_hours_counted: { en: 'hours counted', th: 'บันทึกชั่วโมงกิจกรรมแล้ว' },
};
const CLAIM_EVENTS = {
  approved: { en: 'activity hours request approved', th: 'อนุมัติคำขอชั่วโมงกิจกรรมแล้ว' },
  rejected: { en: 'activity hours request not approved', th: 'ไม่อนุมัติคำขอชั่วโมงกิจกรรม' },
};

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const nowMs = svc.clock();
    const now = new Date(nowMs).toISOString();
    const soon = new Date(nowMs + 24 * R.HOUR).toISOString();
    const [reminders, promoted, cancelled, hours, claims] = await Promise.all([
      db.signUpsOf({ userId: user.id, status: 'signed_up', activityStatus: ['open', 'closed'], startsAfter: now, startsBefore: soon, limit: 50 }),
      db.signUpsOf({ userId: user.id, status: 'signed_up', promotedSince: from, limit: 50 }),
      db.signUpsOf({ userId: user.id, status: 'cancelled', cancelledBy: 'organiser', activityStatus: 'cancelled', activitySince: from, limit: 50 }),
      db.listActivityHours({ userId: user.id, status: 'counted', since: from, limit: 50 }),
      db.listActivityClaims({ userId: user.id, status: ['approved', 'rejected'], decidedSince: from, limit: 50 }),
    ]);
    const acts = await svc.activityList([...reminders, ...promoted, ...cancelled].map((s) => s.activityId).concat(hours.map((h) => h.activityId).filter(Boolean)));
    const out = [];
    const add = (kind, a, at) => {
      out.push({ kind, at, href: `/activities?id=${encodeURIComponent(a.id)}`, title: { en: `${a.ref}: ${EVENTS[kind].en}`, th: `${a.ref}: ${EVENTS[kind].th}` } });
    };
    for (const s of reminders) {
      const a = acts.get(s.activityId);
      const at = a ? new Date(Date.parse(a.firstStartsAt) - 24 * R.HOUR).toISOString() : null;
      if (a && at >= from && at <= now) add('activity_reminder', a, at);
    }
    for (const s of promoted) {
      const a = acts.get(s.activityId);
      if (a && s.promotedAt) add('activity_promoted', a, s.promotedAt);
    }
    for (const s of cancelled) {
      const a = acts.get(s.activityId);
      if (a) add('activity_cancelled', a, a.updatedAt);
    }
    for (const h of hours) {
      const a = h.activityId ? acts.get(h.activityId) : null;
      if (a) out.push({ kind: 'activity_hours_counted', at: h.at, href: '/activities#hours', title: { en: `${a.ref}: ${EVENTS.activity_hours_counted.en}`, th: `${a.ref}: ${EVENTS.activity_hours_counted.th}` } });
    }
    for (const c of claims) {
      const e = CLAIM_EVENTS[c.status];
      const code = c.id.slice(4, 12);
      if (e) out.push({ kind: 'activity_claim_decided', at: c.decidedAt, href: '/activities#claims', title: { en: `${code}: ${e.en}`, th: `${code}: ${e.th}` } });
    }
    if (svc.rights.managesAny(user)) {
      const scope = svc.scopeOf(user, ['activities.manage']);
      const count = await db.countActivities({ ...(scope ? { unitIds: scope } : {}), status: 'closed', endedBefore: new Date(nowMs - 3 * R.DAY).toISOString() });
      if (count) {
        out.push({
          kind: 'activities_unconfirmed', at: R.instantOf(svc.today(), '00:00', svc.timezone()), href: '/activities-office?status=closed',
          title: { en: `Activities waiting to be confirmed: ${count}`, th: `กิจกรรมที่รอยืนยันการเข้าร่วม: ${count} รายการ` },
        });
      }
    }
    return out;
  };

  svc.cleanup = async () => {
    if (!svc.files) return { removed: 0 };
    const cutoff = svc.clock() - R.DAY;
    let removed = 0;
    for (const owner of await svc.files.owners()) {
      for (const f of await svc.files.list(owner)) {
        if (f.at > cutoff || (await db.claimFileUse({ fileId: f.id }))) continue;
        if (await svc.files.remove(owner, f.id, () => db.claimFileUse({ fileId: f.id }))) removed += 1;
      }
    }
    return { removed };
  };
};
