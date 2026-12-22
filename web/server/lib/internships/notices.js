'use strict';

const BR = require('../bookings/rules');

const DECIDED = {
  approved: { en: 'approved', th: 'อนุมัติแล้ว' },
  rejected: { en: 'not approved', th: 'ไม่อนุมัติ' },
  returned: { en: 'sent back for changes', th: 'ส่งกลับให้แก้ไข' },
  cancelled: { en: 'cancelled by the office', th: 'ยกเลิกโดยงานฝึกงาน' },
};

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const midnight = BR.instantOf(svc.today(), '00:00', svc.timezone());
    const out = [];
    const push = (kind, at, href, en, th) => out.push({ kind, at, href, title: { en, th } });
    if (svc.rights.student(user)) {
      const [decided, assigned, results, own] = await Promise.all([
        db.listInternships({ studentId: user.id, decidedSince: from, limit: 50 }),
        db.listInternships({ studentId: user.id, supervisorSince: from, limit: 50 }),
        db.listInternships({ studentId: user.id, resultSince: from, limit: 50 }),
        svc.config().logs ? db.listInternships({ studentId: user.id, status: ['approved', 'done'], limit: 20 }) : [],
      ]);
      for (const i of decided) {
        const word = DECIDED[i.status];
        if (word) push('internship_decided', i.decidedAt, `/internships?id=${encodeURIComponent(i.id)}`, `Internship ${i.termId}: ${word.en}`, `การฝึกงาน ${i.termId}: ${word.th}`);
      }
      for (const i of assigned) push('internship_supervisor_set', i.supervisorAt, `/internships?id=${encodeURIComponent(i.id)}`, `Internship ${i.termId}: supervisor assigned`, `การฝึกงาน ${i.termId}: มีอาจารย์นิเทศแล้ว`);
      for (const i of results) push('internship_result_set', i.resultAt, `/internships?id=${encodeURIComponent(i.id)}`, `Internship ${i.termId}: result recorded`, `การฝึกงาน ${i.termId}: บันทึกผลแล้ว`);
      if (own.length) {
        for (const l of await db.listInternLogs({ internshipIds: own.map((i) => i.id), status: 'reviewed', reviewedSince: from, limit: 100 })) {
          push('intern_log_reviewed', l.reviewedAt, `/internships?id=${encodeURIComponent(l.internshipId)}#logs`, `Weekly log ${l.week} reviewed`, `บันทึกสัปดาห์ที่ ${l.week} ได้รับการตรวจแล้ว`);
        }
      }
    }
    if (svc.rights.maySupervise(user)) {
      const [mine, mentored] = await Promise.all([
        db.listInternships({ supervisorId: user.id, status: 'approved', limit: 500 }),
        db.listInternships({ supervisorId: user.id, mentorSince: from, limit: 50 }),
      ]);
      const waiting = mine.length && svc.config().logs ? await db.countInternLogs({ internshipIds: mine.map((i) => i.id), status: 'submitted' }) : 0;
      if (waiting) push('intern_logs_waiting', midnight, '/internships-office#supervising', `Weekly logs to review: ${waiting}`, `บันทึกประจำสัปดาห์รอตรวจ: ${waiting}`);
      for (const i of mentored) {
        if (i.mentorEval) push('internship_mentor_done', i.mentorEval.at, `/internships-office?id=${encodeURIComponent(i.id)}#supervising`, `Internship ${i.termId}: mentor evaluation received`, `การฝึกงาน ${i.termId}: พี่เลี้ยงประเมินแล้ว`);
      }
    }
    if (svc.rights.managesAny(user)) {
      const scope = svc.scopeOf(user, ['internships.manage']);
      const count = await db.countInternships({ ...(scope ? { unitIds: scope } : {}), status: 'approved', noSupervisor: true });
      if (count) push('internships_without_supervisor', midnight, '/internships-office?noSupervisor=true#office', `Internships without a supervisor: ${count}`, `การฝึกงานที่ยังไม่มีอาจารย์นิเทศ: ${count}`);
    }
    return out;
  };
};
