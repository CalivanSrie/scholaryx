'use strict';

const LEGACY_TERM = /^(\d{4})\/([1-3])$/;
const NUMBERED_TERM = /^(\d{4})-([1-3])$/;
const THAI = /[฀-๿]/;

function termIdOf(term) {
  const s = String(term || '');
  const m = LEGACY_TERM.exec(s);
  return m ? `${m[1]}-${m[2]}` : s;
}

function legacyTermOf(id) {
  const s = String(id || '');
  const m = NUMBERED_TERM.exec(s);
  return m ? `${m[1]}/${m[2]}` : s;
}

const sectionIdOf = (termId, courseCode, section) => `${termId}|${courseCode}|${section}`;

function normalizeSectionId(id) {
  const s = String(id || '');
  const i = s.indexOf('|');
  return i < 0 ? s : termIdOf(s.slice(0, i)) + s.slice(i);
}

function termFromLegacy(term, now) {
  const id = termIdOf(term);
  const [year, code] = id.split('-');
  const summer = code === '3';
  return {
    id,
    year: Number(year),
    code,
    name: summer ? { en: `Summer ${year}`, th: `ภาคฤดูร้อน ${year}` } : { en: `Semester ${code}/${year}`, th: `ภาคเรียนที่ ${code}/${year}` },
    kind: summer ? 'summer' : 'regular',
    startsOn: null,
    endsOn: null,
    status: 'teaching',
    importedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

function courseNameFrom(text, current) {
  const v = String(text || '').trim();
  const base = current && current.name ? { en: current.name.en || '', th: current.name.th || '' } : { en: '', th: '' };
  if (!v) return base;
  return THAI.test(v) ? { ...base, th: v } : { ...base, en: v };
}

const legacyName = (name) => (name ? name.th || name.en || '' : '');

function courseFromLegacy(c, current, now) {
  if (current) {
    return {
      ...current,
      name: courseNameFrom(c.name, current),
      faculty: c.faculty === undefined ? current.faculty || '' : String(c.faculty || ''),
      unitId: current.unitId || c.unitId || null,
      updatedAt: now,
    };
  }
  return {
    code: c.code,
    name: courseNameFrom(c.name, null),
    credits: 0,
    creditPattern: '',
    unitId: c.unitId || null,
    prerequisites: [],
    description: { en: '', th: '' },
    active: true,
    faculty: String(c.faculty || ''),
    createdAt: now,
    updatedAt: now,
  };
}

function convertLegacy(timetable, now = new Date().toISOString()) {
  const out = { terms: [], courses: [], sections: [], enrollments: [] };
  const courses = new Map();
  for (const [term, t] of Object.entries((timetable && timetable.terms) || {})) {
    if (t.movedAt) continue;
    const termId = termIdOf(term);
    out.terms.push({ ...termFromLegacy(term, now), importedAt: t.importedAt || now });
    for (const c of t.courses || []) courses.set(c.code, courseFromLegacy(c, courses.get(c.code) || null, now));
    const ids = new Set();
    for (const s of t.sections || []) {
      const id = sectionIdOf(termId, s.courseCode, s.section);
      ids.add(id);
      out.sections.push({ id, termId, courseCode: s.courseCode, section: s.section, teacherIds: [...(s.teacherIds || [])], seats: null, schedule: s.schedule || [], unitId: null, createdAt: now, updatedAt: now });
    }
    const seen = new Set();
    for (const e of t.enrollments || []) {
      const sectionId = normalizeSectionId(e.sectionId);
      const key = `${e.userId}\n${sectionId}`;
      if (!ids.has(sectionId) || seen.has(key)) continue;
      seen.add(key);
      out.enrollments.push({ sectionId, userId: e.userId, termId, status: 'enrolled', source: 'import', at: now, by: '' });
    }
  }
  out.courses = [...courses.values()];
  return out;
}

const KIND_ORDER = { regular: 0, summer: 1 };

function compareTerms(a, b) {
  return (a.year - b.year)
    || (a.startsOn && b.startsOn ? a.startsOn.localeCompare(b.startsOn) : 0)
    || ((KIND_ORDER[a.kind] || 0) - (KIND_ORDER[b.kind] || 0))
    || String(a.code).localeCompare(String(b.code), 'en', { numeric: true })
    || String(a.id).localeCompare(String(b.id));
}

const compareSections = (a, b) => a.courseCode.localeCompare(b.courseCode) || String(a.section).localeCompare(String(b.section), 'en', { numeric: true }) || a.id.localeCompare(b.id);

module.exports = { compareTerms, compareSections, termIdOf, legacyTermOf, sectionIdOf, normalizeSectionId, termFromLegacy, courseFromLegacy, courseNameFrom, legacyName, convertLegacy };
