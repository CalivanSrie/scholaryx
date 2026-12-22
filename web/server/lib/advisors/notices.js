'use strict';

module.exports = function notices(svc) {
  const { db } = svc;
  const recent = (iso, from) => Boolean(iso) && Date.parse(iso) >= Date.parse(from);
  const when = (a) => `${a.date} ${a.start}`;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const out = [];
    if (svc.rights.mayAdvise(user)) {
      const live = svc.liveFlags();
      if (svc.flagsLive(live)) {
        const days = new Map();
        for (const s of await db.listAdvisees({ advisorId: user.id, flaggedSince: from, limit: 500 })) {
          if (!Object.keys(svc.flagsOf(s.flag, live)).length) continue;
          const day = svc.dayOf(s.flag.flaggedAt);
          const g = days.get(day) || { count: 0, at: s.flag.flaggedAt };
          g.count += 1;
          if (s.flag.flaggedAt > g.at) g.at = s.flag.flaggedAt;
          days.set(day, g);
        }
        for (const g of days.values()) {
          out.push({
            kind: 'advisees_flagged', at: g.at, href: '/advisees?flagged=1',
            title: { en: `${g.count} of your advisees may need help`, th: `นักศึกษาในความดูแล ${g.count} คนอาจต้องการความช่วยเหลือ` },
          });
        }
      }
      for (const a of await db.listAdvisorAppointments({ advisorId: user.id, since: from, limit: 100 })) {
        if (a.bookedBy === 'student' && recent(a.bookedAt, from)) {
          out.push({ kind: 'advisor_appointment_booked', at: a.bookedAt, href: '/advisees#appointments', title: { en: `An advisee booked ${when(a)}`, th: `นักศึกษาในความดูแลจองนัดหมาย ${when(a)}` } });
        }
        if (a.cancelledBy === 'student' && recent(a.cancelledAt, from)) {
          out.push({ kind: 'advisor_appointment_cancelled', at: a.cancelledAt, href: '/advisees#appointments', title: { en: `An advisee cancelled ${when(a)}`, th: `นักศึกษาในความดูแลยกเลิกนัดหมาย ${when(a)}` } });
        }
      }
    }
    if (svc.rights.isStudent(user)) {
      for (const a of await db.listAdvisorAppointments({ studentId: user.id, since: from, limit: 100 })) {
        if (a.bookedBy === 'advisor' && recent(a.bookedAt, from)) {
          out.push({ kind: 'advisor_appointment_set', at: a.bookedAt, href: '/advisor', title: { en: `Your advisor set an appointment: ${when(a)}`, th: `อาจารย์ที่ปรึกษานัดหมาย ${when(a)}` } });
        }
        if (a.cancelledBy === 'advisor' && a.bookedAt && recent(a.cancelledAt, from)) {
          out.push({ kind: 'advisor_appointment_cancelled', at: a.cancelledAt, href: '/advisor', title: { en: `Your advisor cancelled the appointment of ${when(a)}`, th: `อาจารย์ที่ปรึกษายกเลิกนัดหมาย ${when(a)}` } });
        }
      }
      if (svc.notesOn()) {
        for (const n of await db.listAdvisorNotes({ studentId: user.id, shared: true, since: from, limit: 50 })) {
          out.push({ kind: 'advisor_note_shared', at: n.updatedAt, href: '/advisor', title: { en: `Your advisor shared a note of ${n.on}`, th: `อาจารย์ที่ปรึกษาแบ่งปันบันทึกวันที่ ${n.on}` } });
        }
      }
    }
    return out;
  };
};
