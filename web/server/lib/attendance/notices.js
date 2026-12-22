'use strict';

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticesFor = async (user, since) => {
    if (!svc.on() || !user || !svc.rights.active(user)) return [];
    const from = new Date(since).toISOString();
    const out = [];
    const sections = new Map();
    const sectionOf = async (id) => {
      if (!sections.has(id)) sections.set(id, await db.getSection(id));
      return sections.get(id);
    };
    for (const w of await db.listAttendanceWarnings({ userId: user.id, since: from, limit: 50 })) {
      const s = await sectionOf(w.sectionId);
      if (!s) continue;
      const limit = w.level === 'limit';
      out.push({
        kind: limit ? 'attendance_limit' : 'attendance_warning', at: w.at, href: '/attendance',
        title: limit ? { en: `Over the absence limit: ${s.courseCode} section ${s.section}`, th: `ขาดเรียนเกินเกณฑ์: ${s.courseCode} กลุ่ม ${s.section}` }
          : { en: `Attendance warning: ${s.courseCode} section ${s.section}`, th: `แจ้งเตือนการเข้าเรียน: ${s.courseCode} กลุ่ม ${s.section}` },
      });
    }
    if (svc.rights.active(user) && svc.access.can(user, 'attendance.take')) {
      const termId = await svc.academics.currentTermId();
      const mine = [];
      for (const s of termId ? await db.listSections({ teacherId: user.id, termId, limit: 200 }) : []) {
        if (await svc.rights.teaches(user, s)) {
          mine.push(s);
          sections.set(s.id, s);
        }
      }
      if (mine.length) {
        const groups = new Map();
        for (const w of await db.listAttendanceWarnings({ sectionIds: mine.map((s) => s.id), level: 'limit', since: from, limit: 500 })) {
          const key = `${w.sectionId}\n${svc.dayOf(w.at)}`;
          const g = groups.get(key) || { sectionId: w.sectionId, count: 0, at: w.at };
          g.count += 1;
          if (w.at > g.at) g.at = w.at;
          groups.set(key, g);
        }
        for (const g of groups.values()) {
          const s = sections.get(g.sectionId);
          out.push({
            kind: 'attendance_students_over', at: g.at, href: `/attendance?section=${encodeURIComponent(g.sectionId)}#teach`,
            title: { en: `${s.courseCode} section ${s.section}: ${g.count} students over the absence limit`, th: `${s.courseCode} กลุ่ม ${s.section}: นักศึกษา ${g.count} คนขาดเรียนเกินเกณฑ์` },
          });
        }
      }
    }
    return out;
  };
};
