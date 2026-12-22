'use strict';

const R = require('./rules');
const { sendWarning } = require('./mail');

module.exports = function warnings(svc) {
  const { db } = svc;

  svc.recompute = async (sectionOrId) => {
    const section = typeof sectionOrId === 'string' ? await db.getSection(sectionOrId) : sectionOrId;
    if (!section) return [];
    const cfg = svc.config();
    const planned = await svc.plannedFor(section);
    const enrolled = new Set((await svc.roster(section.id)).map((e) => e.userId));
    const at = svc.nowIso();
    const rows = [];
    for (const t of await db.attendanceTotals({ sectionId: section.id })) {
      if (!enrolled.has(t.userId)) continue;
      const s = R.share(t, planned, cfg);
      if (s.level === 'ok') continue;
      const base = { sectionId: section.id, userId: t.userId, termId: section.termId, unitId: section.unitId || null, absences: s.absences, planned, at };
      rows.push({ ...base, level: 'warn' });
      if (s.level === 'limit') rows.push({ ...base, level: 'limit' });
    }
    const made = rows.length ? await db.addAttendanceWarnings(rows) : [];
    const top = new Map();
    for (const r of made) if (!top.has(r.userId) || r.level === 'limit') top.set(r.userId, r);
    const students = top.size ? await svc.namesOf([...top.keys()]) : new Map();
    for (const r of top.values()) {
      const student = students.get(r.userId);
      if (student) sendWarning(svc, student, section, r);
    }
    return made;
  };
};
