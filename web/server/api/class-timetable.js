'use strict';

const { HttpError } = require('../lib/http');
const R = require('../lib/academics/rules');
const { createAcademics, supportedBy } = require('../lib/academics');

const SHOWN = new Set(['enrolled', 'audit']);
const opt = { feature: 'academics' };

function register(route, { db, settings, access }) {
  const academics = createAcademics({ db, settings, access });
  const need = () => {
    if (!supportedBy(db)) throw new HttpError(404, 'not_found');
  };

  const campusOf = (id) => {
    const u = id ? access.tree().byId.get(id) : null;
    return u && u.kind === 'campus' ? { code: u.code, name: u.name } : null;
  };

  route('GET', '/api/me/class-timetable', async ({ user, query }) => {
    need();
    const terms = await db.listTerms();
    const mine = (await db.listSectionEnrollments({ userId: user.id })).filter((e) => SHOWN.has(e.status));
    const withData = new Set(mine.map((e) => e.termId));
    const current = await academics.currentTermId();
    const asked = R.termParam(query.get('termId'));
    const ordered = terms.filter((t) => withData.has(t.id));
    const termId = withData.has(asked) ? asked : withData.has(current) ? current : ordered.length ? ordered[ordered.length - 1].id : '';
    const sections = [];
    const shown = mine.filter((x) => x.termId === termId);
    const ids = [...new Set(shown.map((e) => e.sectionId))];
    const found = new Map(ids.length ? (await db.listSections({ ids, limit: ids.length })).filter((s) => ids.includes(s.id)).map((s) => [s.id, s]) : []);
    const teacherIds = [...new Set([...found.values()].flatMap((s) => s.teacherIds || []))];
    const people = new Map(teacherIds.length && typeof db.listUsers === 'function'
      ? (await db.listUsers({ ids: teacherIds, limit: teacherIds.length })).filter((u) => teacherIds.includes(u.id)).map((u) => [u.id, u]) : []);
    for (const e of shown) {
      const s = found.get(e.sectionId) || await db.getSection(e.sectionId);
      if (!s) continue;
      const c = await db.getCourse(s.courseCode);
      const teachers = [];
      for (const id of s.teacherIds) {
        const u = people.get(id) || await db.findUserById(id);
        if (u) teachers.push(u.name);
      }
      sections.push({
        id: s.id,
        code: s.courseCode,
        name: c ? c.name : {},
        credits: c ? c.credits : 0,
        creditPattern: c ? c.creditPattern || '' : '',
        section: s.section,
        status: e.status,
        teachers,
        schedule: s.schedule.map((m) => ({
          day: m.day, start: m.start, end: m.end, room: m.room || '', kind: m.kind || '', building: m.building || '', roomType: m.roomType || '', campus: campusOf(m.campusId),
        })),
      });
    }
    return {
      terms: terms.map((t) => ({ id: t.id, name: t.name, hasData: withData.has(t.id) })),
      termId,
      currentTermId: current,
      sections,
    };
  }, opt);
}

module.exports = { register };
