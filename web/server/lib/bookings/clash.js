'use strict';

const R = require('./rules');

module.exports = function clash(svc) {
  const { db } = svc;

  svc.termsOn = async (fromDate, toDate) => (svc.featureOn('academics') && typeof db.listTerms === 'function' ? await db.listTerms() : [])
    .filter((t) => t && t.startsOn && t.endsOn && t.startsOn <= toDate && t.endsOn >= fromDate);
  svc.examsOn = () => svc.featureOn('examTimetable') && typeof db.listExamSlots === 'function';
  const live = (s) => ({ ...s, ...(s.published && typeof s.published === 'object' ? s.published : {}) });

  svc.examsAt = async (date, resources) => {
    if (!svc.examsOn()) return [];
    const out = [];
    for (const s of await db.listExamSlots({ date, live: true, limit: 500 })) {
      const p = live(s);
      if (s.status === 'cancelled' || p.date !== date) continue;
      for (const r of resources) {
        if ((p.rooms || []).some((x) => R.sameRoom(x, r))) out.push({ resourceId: r.id, sectionId: s.sectionId, date, start: p.start, end: p.end });
      }
    }
    return out;
  };

  const meetingsOn = async (resources, dates) => {
    const rooms = resources.filter((r) => r.kind === 'room' && r.timetableRoom && String(r.room || '').trim());
    if (!rooms.length || !dates.length) return [];
    const terms = await svc.termsOn(dates[0], dates[dates.length - 1]);
    if (!terms.length) return [];
    const meetings = await db.roomMeetings({ termIds: terms.map((t) => t.id), rooms: rooms.map((r) => ({ campusId: r.campusId || '', building: r.building || '', room: r.room })) });
    const out = [];
    for (const d of dates) {
      const wd = R.weekday(d);
      const termIds = new Set(terms.filter((t) => t.startsOn <= d && t.endsOn >= d).map((t) => t.id));
      if (!termIds.size) continue;
      for (const m of meetings) {
        if (m.day !== wd || !termIds.has(m.termId)) continue;
        for (const r of rooms) if (R.sameRoom(m, r)) out.push({ resourceId: r.id, date: d, day: wd, start: m.start, end: m.end, courseCode: m.courseCode, section: m.section });
      }
    }
    return out;
  };

  svc.meetingsFor = (resources, fromDate, toDate) => meetingsOn(resources, R.daySlots(fromDate, toDate));

  const sectionOf = async (id) => {
    const s = id && typeof db.getSection === 'function' ? await db.getSection(id) : null;
    return s ? { courseCode: s.courseCode, section: s.section } : { courseCode: '', section: '' };
  };

  svc.clashOf = async (resource, { date, start, end }) => {
    if (!resource || resource.kind !== 'room' || !resource.timetableRoom) return null;
    const m = (await svc.meetingsFor([resource], date, date)).find((x) => R.overlaps(x.start, x.end, start, end));
    if (m) return { kind: 'class', courseCode: m.courseCode, section: m.section, start: m.start, end: m.end };
    const e = (await svc.examsAt(date, [resource])).find((x) => R.overlaps(x.start, x.end, start, end));
    if (e) return { kind: 'exam', ...(await sectionOf(e.sectionId)), start: e.start, end: e.end };
    return null;
  };

  svc.clashMarks = async (bookings, resources) => {
    const marks = new Map();
    const timetable = new Map([...resources.values()].filter((r) => r.kind === 'room' && r.timetableRoom).map((r) => [r.id, r]));
    const list = bookings.filter((b) => timetable.has(b.resourceId) && ['pending', 'approved'].includes(b.status) && b.date && b.date >= svc.today());
    if (!list.length) return marks;
    const rooms = [...new Set(list.map((b) => b.resourceId))].map((id) => timetable.get(id));
    const dates = [...new Set(list.map((b) => b.date))].sort();
    const meetings = await meetingsOn(rooms, dates);
    const exams = [];
    for (let i = 0; i < dates.length; i += 31) for (const found of await Promise.all(dates.slice(i, i + 31).map((d) => svc.examsAt(d, rooms)))) exams.push(...found);
    const byKey = (items) => {
      const out = new Map();
      for (const x of items) {
        const key = `${x.resourceId}|${x.date}`;
        if (!out.has(key)) out.set(key, []);
        out.get(key).push(x);
      }
      return out;
    };
    const classAt = byKey(meetings);
    const examAt = byKey(exams);
    for (const b of list) {
      const hit = (x) => R.overlaps(x.start, x.end, b.start, b.end);
      const key = `${b.resourceId}|${b.date}`;
      if ((classAt.get(key) || []).some(hit)) marks.set(b.id, 'class');
      else if ((examAt.get(key) || []).some(hit)) marks.set(b.id, 'exam');
    }
    return marks;
  };
};
