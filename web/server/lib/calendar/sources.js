'use strict';

const BR = require('../bookings/rules');

const MAX_EVENTS = 2000;
const COUNTED = ['enrolled', 'audit'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const WORDS = {
  section: { en: 'sec', th: 'กลุ่ม' },
  midterm: { en: 'Midterm exam', th: 'สอบกลางภาค' },
  final: { en: 'Final exam', th: 'สอบปลายภาค' },
  makeup: { en: 'Make-up exam', th: 'สอบชดเชย' },
  due: { en: 'Due', th: 'กำหนดส่ง' },
  booking: { en: 'Booking', th: 'จอง' },
  appointment: { en: 'Advising appointment', th: 'นัดพบอาจารย์ที่ปรึกษา' },
};

const word = (key, lang) => (lang === 'th' ? WORDS[key].th : WORDS[key].en);
const textOf = (value, lang) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const pick = (k) => (typeof value[k] === 'string' && value[k].trim() ? value[k] : '');
  return pick(lang) || pick('en') || pick('th') || Object.values(value).find((v) => typeof v === 'string' && v.trim()) || '';
};
const placeOf = (...parts) => parts.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean).join(' ');

function createSources(svc) {
  const { db } = svc;
  const has = (...methods) => methods.every((m) => typeof db[m] === 'function');

  const spanNow = () => {
    const cfg = svc.config();
    const tz = svc.timezone();
    const today = svc.today();
    const fromDate = BR.addDays(today, -cfg.pastDays);
    const toDate = BR.addDays(today, cfg.futureDays);
    return { tz, today, fromDate, toDate, fromIso: BR.instantOf(fromDate, '00:00', tz), toIso: BR.instantOf(BR.addDays(toDate, 1), '00:00', tz) };
  };

  const inWindow = (w, startIso, endIso) => Date.parse(endIso || startIso) >= Date.parse(w.fromIso) && Date.parse(startIso) < Date.parse(w.toIso);
  const datesInWindow = (w, startDate, endDate) => startDate <= w.toDate && (endDate || startDate) >= w.fromDate;

  async function sectionsOf(user, w, memo) {
    if (memo.sections) return memo.sections;
    const terms = (await db.listTerms()).filter((t) => t && DATE.test(t.startsOn || '') && DATE.test(t.endsOn || '') && t.startsOn <= w.toDate && t.endsOn >= w.fromDate);
    const termById = new Map(terms.map((t) => [t.id, t]));
    const out = new Map();
    if (terms.length) {
      const mine = (await db.listSectionEnrollments({ userId: user.id, status: COUNTED })).filter((e) => termById.has(e.termId));
      const taught = [];
      for (const t of terms) taught.push(...await db.listSections({ termId: t.id, teacherId: user.id, limit: 200 }));
      for (const s of taught) out.set(s.id, { section: s, teaches: true });
      const ids = [...new Set(mine.map((e) => e.sectionId))].filter((id) => !out.has(id)).slice(0, 200);
      if (ids.length) for (const s of await db.listSections({ ids, limit: 200 })) out.set(s.id, { section: s, teaches: false });
    }
    memo.sections = { list: [...out.values()].filter((x) => termById.has(x.section.termId)), termById };
    return memo.sections;
  }

  const SOURCES = {
    async classes(user, w, lang, memo) {
      if (!has('listTerms', 'listSectionEnrollments', 'listSections')) return [];
      const { list, termById } = await sectionsOf(user, w, memo);
      const out = [];
      for (const { section } of list) {
        const term = termById.get(section.termId);
        const from = term.startsOn > w.fromDate ? term.startsOn : w.fromDate;
        const to = term.endsOn < w.toDate ? term.endsOn : w.toDate;
        if (from > to) continue;
        const summary = `${section.courseCode} ${word('section', lang)} ${section.section}`;
        for (const m of Array.isArray(section.schedule) ? section.schedule : []) {
          const day = Number(m && m.day);
          if (!(day >= 1 && day <= 7) || !TIME.test(m.start || '') || !TIME.test(m.end || '') || m.end <= m.start) continue;
          let date = BR.addDays(from, (day - BR.weekday(from) + 7) % 7);
          for (; date <= to; date = BR.addDays(date, 7)) {
            out.push({
              source: 'classes', id: `${section.id}-${date}-${m.start}`, summary, location: placeOf(m.building, m.room),
              start: BR.instantOf(date, m.start, w.tz), end: BR.instantOf(date, m.end, w.tz), url: '/class-timetable',
            });
            if (out.length >= MAX_EVENTS) return out;
          }
        }
      }
      return out;
    },

    async exams(user, w, lang) {
      if (!has('listExamSlots', 'listSections')) return [];
      const own = await db.listExamSlots({ userId: user.id, live: true, limit: 500 });
      const watched = typeof db.calendarInvigilatedSlots === 'function' ? await db.calendarInvigilatedSlots({ userId: user.id, from: w.fromDate, to: w.toDate, limit: 500 }) : [];
      const seats = own.length && typeof db.listExamSeats === 'function' ? new Map((await db.listExamSeats({ userId: user.id })).map((x) => [x.slotId, x])) : new Map();
      const slots = new Map();
      for (const s of [...own, ...watched]) {
        const p = s.published;
        if (p && DATE.test(p.date || '') && TIME.test(p.start || '') && TIME.test(p.end || '') && datesInWindow(w, p.date)) slots.set(s.id, s);
      }
      if (!slots.size) return [];
      const sectionIds = [...new Set([...slots.values()].map((s) => s.sectionId))].slice(0, 200);
      const sections = new Map((await db.listSections({ ids: sectionIds, limit: 200 })).map((s) => [s.id, s]));
      const out = [];
      for (const s of slots.values()) {
        const p = s.published;
        const code = (sections.get(s.sectionId) || {}).courseCode || '';
        const kind = WORDS[s.kind] ? s.kind : 'final';
        const seat = seats.get(s.id);
        const rooms = Array.isArray(p.rooms) ? p.rooms : [];
        const room = seat && seat.room ? rooms.find((r) => r && r.room === seat.room) || { room: seat.room } : null;
        const location = room ? placeOf(room.building, room.room) : rooms.slice(0, 5).map((r) => placeOf(r && r.building, r && r.room)).filter(Boolean).join(', ');
        out.push({
          source: 'exams', id: s.id, summary: `${word(kind, lang)} ${code}`.trim(), location,
          start: BR.instantOf(p.date, p.start, w.tz), end: BR.instantOf(p.date, p.end, w.tz), url: '/class-timetable', cancelled: p.cancel === true || s.cancel === true,
        });
      }
      return out;
    },

    async academic(user, w, lang) {
      if (!has('listCalendarEvents')) return [];
      const tree = svc.access.tree();
      const homes = new Set(user.orgUnitId && tree.byId.has(user.orgUnitId) ? tree.ancestors(user.orgUnitId) : [tree.rootId]);
      const out = [];
      for (const e of await db.listCalendarEvents({})) {
        if (!e || !DATE.test(e.startsOn || '')) continue;
        const end = DATE.test(e.endsOn || '') && e.endsOn >= e.startsOn ? e.endsOn : e.startsOn;
        if (!datesInWindow(w, e.startsOn, end)) continue;
        if (e.unitId && !homes.has(e.unitId)) continue;
        out.push({ source: 'academic', id: e.id, summary: textOf(e.name, lang), allDay: true, startDate: e.startsOn, endDate: end, url: '/academics' });
        if (out.length >= MAX_EVENTS) break;
      }
      return out;
    },

    async assignments(user, w, lang, memo) {
      if (!has('listAssignments', 'listTerms', 'listSectionEnrollments', 'listSections')) return [];
      const { list } = await sectionsOf(user, w, memo);
      if (!list.length) return [];
      const codes = new Map(list.map((x) => [x.section.id, x.section.courseCode]));
      const rows = await db.listAssignments({ sectionIds: [...codes.keys()], status: ['published', 'closed'], dueFrom: w.fromIso, dueTo: w.toIso, limit: 1000 });
      return rows.filter((a) => a && a.dueAt && !Number.isNaN(Date.parse(a.dueAt))).map((a) => ({
        source: 'assignments', id: a.id, summary: `${word('due', lang)}: ${codes.get(a.sectionId) || ''} ${textOf(a.title, lang)}`.replace(/\s+/g, ' ').trim(),
        start: new Date(a.dueAt).toISOString(), end: new Date(a.dueAt).toISOString(), url: '/assignments',
      }));
    },

    async bookings(user, w, lang) {
      if (!has('listBookings', 'listBookingResources')) return [];
      const rows = await db.listBookings({ userId: user.id, status: ['approved', 'checked_out', 'returned', 'cancelled'], from: w.fromIso, to: w.toIso, limit: 500 });
      if (!rows.length) return [];
      const ids = [...new Set(rows.map((b) => b.resourceId))].slice(0, 500);
      const resources = new Map((await db.listBookingResources({ ids, limit: 500 })).map((r) => [r.id, r]));
      const out = [];
      for (const b of rows) {
        const r = resources.get(b.resourceId) || {};
        const base = { source: 'bookings', id: b.id, summary: `${word('booking', lang)}: ${r.code || ''}`.trim(), location: r.kind === 'room' ? placeOf(r.building, r.room) : '', url: '/bookings', cancelled: b.status === 'cancelled' };
        if (b.kind === 'equipment' && DATE.test(b.fromDate || '') && DATE.test(b.toDate || '')) out.push({ ...base, allDay: true, startDate: b.fromDate, endDate: b.toDate });
        else if (b.startsAt && b.endsAt) out.push({ ...base, start: b.startsAt, end: b.endsAt });
      }
      return out;
    },

    async appointments(user, w, lang) {
      if (!has('listAdvisorAppointments')) return [];
      const statuses = ['booked', 'held', 'missed', 'cancelled'];
      const [asStudent, asAdvisor] = await Promise.all([
        db.listAdvisorAppointments({ studentId: user.id, status: statuses, from: w.fromIso, to: w.toIso, limit: 500 }),
        db.listAdvisorAppointments({ advisorId: user.id, status: statuses, from: w.fromIso, to: w.toIso, limit: 500 }),
      ]);
      const out = [];
      const seen = new Set();
      for (const [a, mine] of [...asStudent.map((a) => [a, true]), ...asAdvisor.map((a) => [a, false])]) {
        if (!a || seen.has(a.id) || !a.studentId || !a.startsAt || !a.endsAt) continue;
        seen.add(a.id);
        out.push({
          source: 'appointments', id: a.id, summary: word('appointment', lang), location: a.mode === 'online' ? '' : placeOf(a.place),
          start: a.startsAt, end: a.endsAt, url: mine ? '/advisor' : '/advisees', cancelled: a.status === 'cancelled',
        });
      }
      return out;
    },

    async activities(user, w, lang) {
      if (!has('signUpsOf', 'listActivities')) return [];
      const signUps = await db.signUpsOf({ userId: user.id, status: ['signed_up', 'cancelled'], from: w.fromIso, startsBefore: w.toIso, limit: 200 });
      const wanted = new Map();
      for (const s of signUps) {
        if (s.status === 'signed_up') wanted.set(s.activityId, false);
        else if (s.cancelledBy === 'organiser' && !wanted.has(s.activityId)) wanted.set(s.activityId, true);
      }
      if (!wanted.size) return [];
      const out = [];
      for (const a of await db.listActivities({ ids: [...wanted.keys()], limit: 200 })) {
        if (!a || a.status === 'draft') continue;
        const cancelled = a.status === 'cancelled' || wanted.get(a.id) === true;
        const sessions = Array.isArray(a.sessions) ? a.sessions : [];
        for (const s of sessions) {
          if (!s || !DATE.test(s.date || '') || !TIME.test(s.start || '') || !TIME.test(s.end || '') || !datesInWindow(w, s.date)) continue;
          out.push({
            source: 'activities', id: `${a.id}-${s.id || s.date}`, summary: textOf(a.name, lang), location: placeOf(s.place || a.place),
            start: BR.instantOf(s.date, s.start, w.tz), end: BR.instantOf(s.date, s.end, w.tz), url: '/activities', cancelled,
          });
        }
      }
      return out;
    },
  };

  async function eventsFor(user, keys, lang) {
    const w = spanNow();
    const memo = {};
    const out = [];
    for (const key of keys) {
      const fn = SOURCES[key];
      if (!fn) continue;
      for (const e of await fn(user, w, lang, memo)) {
        if (e.allDay ? datesInWindow(w, e.startDate, e.endDate) : inWindow(w, e.start, e.end)) out.push(e);
      }
    }
    const at = (e) => (e.allDay ? Date.parse(BR.instantOf(e.startDate, '00:00', w.tz)) : Date.parse(e.start));
    out.sort((a, b) => at(a) - at(b) || `${a.source}-${a.id}`.localeCompare(`${b.source}-${b.id}`));
    return out.slice(0, MAX_EVENTS);
  }

  return { eventsFor, span: spanNow, SOURCES };
}

module.exports = { createSources, MAX_EVENTS, WORDS };
