'use strict';

const { minutes } = require('./common');

const COUNTED = new Set(['enrolled', 'audit']);
const dayOf = (date) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const overlaps = (a, b, pad = 0) => Boolean(a.date) && a.date === b.date && minutes(a.start) < minutes(b.end) + pad && minutes(b.start) < minutes(a.end) + pad;

function createConflicts(svc) {
  const { db } = svc;

  const BULK_AFTER = 20;

  async function rosterOf(slot, bySection = null) {
    if (slot.kind === 'makeup') return [...new Set(slot.forUserIds || [])];
    if (bySection) return bySection.get(slot.sectionId) || [];
    return (await db.listSectionEnrollments({ sectionId: slot.sectionId })).filter((e) => COUNTED.has(e.status)).map((e) => e.userId);
  }

  async function termRosters(termId) {
    const out = new Map();
    for (const e of await db.listSectionEnrollments({ termId })) {
      if (!COUNTED.has(e.status)) continue;
      if (!out.has(e.sectionId)) out.set(e.sectionId, []);
      out.get(e.sectionId).push(e.userId);
    }
    return out;
  }

  async function check(termId, { focusIds = null, unitIds = null, batch = false } = {}) {
    const term = await svc.termById(termId);
    const listed = (await db.listExamSlots({ termId, limit: 5000 })).filter((s) => s.status !== 'cancelled');
    const open = listed.filter((s) => !s.cancel);
    const openIds = new Set(open.map((s) => s.id));
    const focusSet = new Set(focusIds ? focusIds.filter((id) => openIds.has(id)) : open.filter((s) => !unitIds || unitIds.includes(s.unitId)).map((s) => s.id));
    const all = listed.filter((s) => focusSet.has(s.id) || !s.cancel || s.published).map((s) => (focusSet.has(s.id) || !s.published ? s : { ...s, ...s.published }));
    const byId = new Map(all.map((s) => [s.id, s]));
    const counted = (s) => focusSet.has(s.id) || !batch || s.status === 'published' || Boolean(s.published);
    const pair = (a, b) => (focusSet.has(a.id) || focusSet.has(b.id)) && counted(a) && counted(b);
    const focus = all.filter((s) => focusSet.has(s.id));
    const rosters = new Map();
    const dates = new Set(focus.map((s) => s.date).filter(Boolean));
    const needed = all.filter((s) => focusSet.has(s.id) || (dates.has(s.date) && counted(s)));
    const bySection = new Set(needed.filter((s) => s.kind !== 'makeup').map((s) => s.sectionId)).size > BULK_AFTER ? await termRosters(termId) : null;
    for (const s of needed) rosters.set(s.id, await rosterOf(s, bySection));
    const students = [...new Set([...rosters.values()].flat())];
    const adjust = await svc.adjustments(students);
    const pad = Math.max(0, ...[...adjust.values()].map((a) => Number(a.extraMinutes) || 0));
    const cfg = svc.config();
    const blocking = [];
    const warnings = [];

    const rooms = [];
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const [a, b] = [all[i], all[j]].sort((p, q) => p.id.localeCompare(q.id));
        if (!pair(a, b) || !overlaps(a, b, pad)) continue;
        const other = new Set(rosters.get(b.id) || []);
        for (const userId of new Set(rosters.get(a.id) || [])) {
          if (other.has(userId) && overlaps(a, b, Number((adjust.get(userId) || {}).extraMinutes) || 0)) blocking.push({ code: 'student_clash', userId, slotIds: [a.id, b.id] });
        }
        if (!overlaps(a, b)) continue;
        for (const r of a.rooms || []) {
          if ((b.rooms || []).some((x) => x.room === r.room && (x.building || '') === (r.building || '') && (x.campusId || '') === (r.campusId || ''))) {
            rooms.push({ code: 'room_clash', slotIds: [a.id, b.id], room: r.room, building: r.building || '' });
          }
        }
      }
    }
    blocking.push(...rooms);
    const windows = new Map();
    const windowOf = async (kind, unitId) => {
      const key = `${kind}|${unitId || ''}`;
      if (!windows.has(key)) windows.set(key, await svc.academics.window(termId, kind, unitId || null).catch(() => null));
      return windows.get(key);
    };
    for (const s of focus) {
      const n = (rosters.get(s.id) || []).length;
      const cap = (s.rooms || []).reduce((sum, r) => sum + (Number(r.capacity) || 0), 0);
      if (n > cap) blocking.push({ code: 'seats_short', slotIds: [s.id], students: n, capacity: cap });
      if (term && s.date && ((term.startsOn && s.date < term.startsOn) || (term.endsOn && s.date > term.endsOn))) blocking.push({ code: 'outside_term', slotIds: [s.id] });
      if (s.kind !== 'makeup' && s.date) {
        const win = await windowOf(s.kind, s.unitId);
        if (win && (s.date < win.startsOn || s.date > win.endsOn)) warnings.push({ code: 'outside_window', slotIds: [s.id] });
      }
    }
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const a = all[i];
        const b = all[j];
        if (!pair(a, b) || !overlaps(a, b)) continue;
        for (const id of (a.invigilatorIds || []).filter((x) => (b.invigilatorIds || []).includes(x))) blocking.push({ code: 'invigilator_clash', userId: id, slotIds: [a.id, b.id] });
      }
    }
    const perStudent = new Map();
    for (const [slotId, list] of rosters) {
      const s = byId.get(slotId);
      if (!s || !s.date) continue;
      for (const u of list) {
        if (!perStudent.has(u)) perStudent.set(u, []);
        perStudent.get(u).push(s);
      }
    }
    for (const [userId, list] of perStudent) {
      const byDate = new Map();
      for (const s of list) {
        if (!byDate.has(s.date)) byDate.set(s.date, []);
        byDate.get(s.date).push(s);
      }
      for (const [date, day] of byDate) {
        if (!day.some((s) => focusSet.has(s.id))) continue;
        if (day.length > cfg.maxPerDay) warnings.push({ code: 'max_per_day', userId, date, count: day.length });
        const sorted = [...day].sort((a, b) => minutes(a.start) - minutes(b.start));
        for (let k = 1; k < sorted.length; k += 1) {
          const gap = minutes(sorted[k].start) - minutes(sorted[k - 1].end);
          if (gap >= 0 && gap < cfg.minGapMinutes && (focusSet.has(sorted[k].id) || focusSet.has(sorted[k - 1].id))) warnings.push({ code: 'short_gap', userId, slotIds: [sorted[k - 1].id, sorted[k].id], minutes: gap });
        }
      }
    }
    const invigilators = [...new Set(focus.flatMap((s) => s.invigilatorIds || []))];
    for (const id of invigilators) {
      const teaching = await db.listSections({ termId, teacherId: id, limit: 200 });
      for (const s of focus.filter((x) => (x.invigilatorIds || []).includes(id) && x.date)) {
        const day = dayOf(s.date);
        if (teaching.some((sec) => (sec.schedule || []).some((m) => Number(m.day) === day && minutes(m.start) < minutes(s.end) && minutes(s.start) < minutes(m.end)))) {
          warnings.push({ code: 'invigilator_teaching', userId: id, slotIds: [s.id] });
        }
      }
    }
    return { blocking: blocking.slice(0, 500), warnings: warnings.slice(0, 500), rosters, adjust };
  }

  return { check, rosterOf };
}

module.exports = { createConflicts, overlaps, dayOf };
