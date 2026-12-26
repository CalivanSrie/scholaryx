'use strict';

module.exports = function notices(svc) {
  const { db } = svc;
  const after = (at, from) => Boolean(at) && Date.parse(at) >= Date.parse(from);

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const out = [];
    if (svc.rights.isStudent(user)) {
      const own = await db.listScholarshipApplications({ studentId: user.id, status: ['returned', 'awarded', 'not_awarded', 'withdrawn'], limit: 200 });
      const calls = await svc.callsOf(own.map((a) => a.callId));
      for (const a of own) {
        const call = calls.get(a.callId);
        if (!call) continue;
        const href = `/scholarships?id=${encodeURIComponent(a.id)}`;
        if (a.status === 'withdrawn') {
          if (svc.endedByCall(a, call) && after(a.decidedAt, from)) {
            out.push({ kind: 'scholarship_cancelled', at: a.decidedAt, href, title: { en: `Scholarship ${call.code}: cancelled by the university`, th: `ทุน ${call.code}: มหาวิทยาลัยยกเลิกทุนนี้` } });
          }
          continue;
        }
        if (a.status === 'returned' && after(a.decidedAt, from)) {
          out.push({ kind: 'scholarship_returned', at: a.decidedAt, href, title: { en: `Scholarship ${call.code}: application returned to you`, th: `ทุน ${call.code}: ใบสมัครถูกส่งกลับให้แก้ไข` } });
        }
        if (a.status !== 'returned' && svc.announced(call) && after(call.announcedAt, from)) {
          out.push({ kind: 'scholarship_result', at: call.announcedAt, href, title: { en: `Scholarship ${call.code}: result available`, th: `ทุน ${call.code}: ประกาศผลแล้ว` } });
        }
      }
      const ended = await db.listScholarshipAwards({ studentId: user.id, status: ['withdrawn', 'declined'], limit: 50 });
      const endedCalls = await svc.callsOf(ended.map((w) => w.callId));
      for (const w of ended) {
        const call = endedCalls.get(w.callId);
        if (!call || !svc.announced(call) || !after(w.endedAt, from) || !after(w.endedAt, call.announcedAt)) continue;
        out.push({ kind: 'scholarship_award_ended', at: w.endedAt, href: `/scholarships?id=${encodeURIComponent(w.applicationId)}`, title: { en: `Scholarship ${call.code}: award ended`, th: `ทุน ${call.code}: สิ้นสุดการให้ทุน` } });
      }
    }
    if (svc.rights.reviewsAny(user)) {
      const mine = (await db.listScholarshipCalls({ committeeId: user.id, status: ['open', 'closed'], limit: 200 })).filter((c) => svc.rights.reviews(user, c));
      const atCommittee = mine.length && typeof db.listCases === 'function'
        ? (await db.listCases({ type: svc.TYPE, status: 'pending', assignee: [user.id], limit: 2000 })).filter((c) => c.type === svc.TYPE && c.subjectUserId !== user.id
          && (c.steps || []).some((s) => s.stepId === 'committee' && s.status === 'active')).map((c) => (c.payload || {}).applicationId).filter((id) => typeof id === 'string')
        : [];
      if (atCommittee.length) {
        const callIds = mine.map((c) => c.id);
        const count = await db.countScholarshipApplications({ callIds, ids: atCommittee, status: 'submitted', notReviewedBy: user.id, excludeStudentId: user.id });
        const at = svc.midnight(svc.today());
        if (count && after(at, from)) {
          out.push({ kind: 'scholarship_reviews_waiting', at, href: '/scholarships-office#review', title: { en: `Scholarship applications to score: ${count}`, th: `ใบสมัครทุนที่รอให้คะแนน: ${count} รายการ` } });
        }
      }
    }
    if (svc.rights.managesAny(user)) {
      const scope = svc.scopeOf(user, ['scholarships.manage']);
      const closed = await db.listScholarshipCalls({ ...(scope ? { unitIds: scope } : {}), status: 'closed', limit: 50 });
      for (const c of closed) {
        if (!after(c.closedAt, from)) continue;
        out.push({ kind: 'scholarship_call_closed', at: c.closedAt, href: `/scholarships-office?call=${encodeURIComponent(c.id)}#calls`, title: { en: `Scholarship ${c.code}: applications closed`, th: `ทุน ${c.code}: ปิดรับสมัครแล้ว` } });
      }
    }
    return out;
  };
};
