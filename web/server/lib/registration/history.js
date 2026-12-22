'use strict';

async function rowFor(db, { userId, section, change, fromStatus = null, toStatus = null, batchId = null, source = '', by = 'system', at = null }) {
  const course = section && typeof db.getCourse === 'function' ? await db.getCourse(section.courseCode).catch(() => null) : null;
  return {
    userId, termId: section.termId, sectionId: section.id, courseCode: section.courseCode, credits: course ? Number(course.credits) || 0 : 0,
    action: change, fromStatus, toStatus, batchId, source, at: at || new Date().toISOString(), by: by || 'system',
  };
}

async function record(db, entries, log = console) {
  if (!db || typeof db.addEnrolmentHistory !== 'function') return 0;
  const list = (Array.isArray(entries) ? entries : [entries]).filter((e) => e && e.section && e.userId);
  if (!list.length) return 0;
  try {
    const rows = [];
    for (const e of list) rows.push(await rowFor(db, e));
    return await db.addEnrolmentHistory(rows);
  } catch (err) {
    log.warn(`[registration] enrolment history not written (${err && (err.code || err.message)})`);
    return 0;
  }
}

function batchesOf(rows, { courseName = () => null, sectionOf = () => null } = {}) {
  const groups = new Map();
  for (const r of rows) {
    const key = r.batchId || r.id;
    if (!groups.has(key)) groups.set(key, { batchId: r.batchId || null, at: r.at, source: r.source, rows: [] });
    groups.get(key).rows.push(r);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    rows: g.rows.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id))).map((r, i) => ({
      seq: i + 1, at: r.at, courseCode: r.courseCode, action: r.action, courseName: courseName(r.courseCode), credits: r.credits, section: sectionOf(r.sectionId),
    })),
  }));
}

module.exports = { record, rowFor, batchesOf };
