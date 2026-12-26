'use strict';

const R = require('./rules');

const EVENTS = {
  booking_approved: { en: 'booking approved', th: 'อนุมัติการจองแล้ว' },
  booking_rejected: { en: 'booking not approved', th: 'ไม่อนุมัติการจอง' },
  booking_cancelled: { en: 'booking cancelled by the person in charge', th: 'ผู้รับผิดชอบยกเลิกการจอง' },
  booking_expired: { en: 'booking expired without a decision', th: 'การจองหมดอายุโดยยังไม่มีการพิจารณา' },
  booking_due_back: { en: 'due back within 24 hours', th: 'ครบกำหนดคืนภายใน 24 ชั่วโมง' },
  booking_overdue: { en: 'overdue, please return it', th: 'เกินกำหนดคืน กรุณานำมาคืน' },
};

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const nowMs = svc.clock();
    const now = new Date(nowMs).toISOString();
    const soon = new Date(nowMs + 24 * 3600e3).toISOString();
    const [decided, cancelled, due, overdue] = await Promise.all([
      db.listBookings({ userId: user.id, status: ['approved', 'rejected'], decidedSince: from, limit: 100 }),
      db.listBookings({ userId: user.id, status: ['cancelled', 'expired'], cancelledSince: from, limit: 100 }),
      db.listBookings({ userId: user.id, status: 'checked_out', kind: 'equipment', endsAfter: now, endsBefore: soon, limit: 50 }),
      db.listBookings({ userId: user.id, status: 'checked_out', endsBefore: now, limit: 50 }),
    ]);
    const res = await svc.resourcesOf([...decided, ...cancelled, ...due, ...overdue].map((b) => b.resourceId));
    const out = [];
    const add = (kind, b, at) => {
      const r = res.get(b.resourceId);
      const code = r ? r.code : '';
      out.push({ kind, at, href: `/bookings?id=${encodeURIComponent(b.id)}`, title: { en: `${code}: ${EVENTS[kind].en}`, th: `${code}: ${EVENTS[kind].th}` } });
    };
    for (const b of decided) {
      if (b.status === 'approved' && b.caseId) add('booking_approved', b, b.decidedAt);
      if (b.status === 'rejected') add('booking_rejected', b, b.decidedAt);
    }
    for (const b of cancelled) {
      if (b.status === 'cancelled' && b.cancelledBy === 'manager') add('booking_cancelled', b, b.cancelledAt);
      if (b.status === 'expired') add('booking_expired', b, b.cancelledAt);
    }
    for (const b of due) {
      const at = new Date(Date.parse(b.endsAt) - 24 * 3600e3).toISOString();
      if (at >= from) add('booking_due_back', b, at);
    }
    for (const b of overdue) if (b.endsAt >= from) add('booking_overdue', b, b.endsAt);
    if (svc.rights.managesAny(user)) {
      const scope = svc.scopeOf(user, ['bookings.manage']);
      const count = await db.countBookings({ ...(scope ? { unitIds: scope } : {}), status: 'checked_out', endsBefore: now });
      if (count) {
        out.push({
          kind: 'bookings_overdue', at: R.instantOf(svc.today(), '00:00', svc.timezone()), href: '/bookings-office?status=overdue#bookings',
          title: { en: `Loans overdue: ${count}`, th: `อุปกรณ์เกินกำหนดคืน: ${count} รายการ` },
        });
      }
    }
    return out;
  };
};
