'use strict';

const { HttpError, str } = require('../lib/http');
const { createAcademics, supportedBy } = require('../lib/academics');

const LIMITS = [10, 25, 50, 100];
const DEFAULT_LIMIT = 25;
const MIN_TEXT = 2;
const MAX_QUERY = 60;
const opt = { feature: 'academics' };

function readQuery(raw) {
  const q = String(raw || '').normalize('NFC').trim();
  const front = q.startsWith('*');
  const back = q.endsWith('*');
  const text = q.replace(/^\*+/, '').replace(/\*+$/, '').trim();
  const anchor = front && !back ? 'end' : back && !front ? 'start' : 'none';
  return { text, anchor };
}

function register(route, { db, settings, access }) {
  const academics = createAcademics({ db, settings, access });
  const need = () => {
    if (!supportedBy(db) || typeof db.searchTeachers !== 'function') throw new HttpError(404, 'not_found');
  };

  route('GET', '/api/teachers/search', async ({ query }) => {
    need();
    const { text, anchor } = readQuery(str(query.get('q'), MAX_QUERY));
    if ([...text].length < MIN_TEXT) throw new HttpError(400, 'query_too_short');
    const asked = Number.parseInt(query.get('limit'), 10);
    const limit = LIMITS.includes(asked) ? asked : DEFAULT_LIMIT;
    const found = await db.searchTeachers({ text, anchor, limit });
    return {
      limit,
      teachers: found.map((u) => {
        const unit = u.orgUnitId ? access.tree().byId.get(u.orgUnitId) : null;
        return { id: u.id, name: u.name, faculty: u.faculty || '', unit: unit ? unit.name : null };
      }),
    };
  }, opt);

  route('GET', '/api/teachers/:id/timetable', async ({ params, query }) => {
    need();
    const teacher = await db.findUserById(params.id);
    if (!teacher || teacher.active === false) throw new HttpError(404, 'not_found');
    const terms = await db.listTerms();
    const current = await academics.currentTermId();
    const asked = str(query.get('term'), 20);
    if (asked && !terms.some((t) => t.id === asked)) throw new HttpError(400, 'bad_term');
    const termId = asked || current;
    const list = termId ? await db.listSections({ termId, teacherId: teacher.id, limit: 1000 }) : [];
    if (!access.is.teacher(teacher) && !(await db.listSections({ teacherId: teacher.id, limit: 1 })).length) throw new HttpError(404, 'not_found');
    const courses = new Map();
    for (const code of new Set(list.map((s) => s.courseCode))) courses.set(code, await db.getCourse(code));
    const unit = teacher.orgUnitId ? access.tree().byId.get(teacher.orgUnitId) : null;
    return {
      teacher: { id: teacher.id, name: teacher.name, faculty: teacher.faculty || '', unit: unit ? unit.name : null },
      terms: terms.map((t) => ({ id: t.id, name: t.name })),
      termId,
      currentTermId: current,
      sections: list.map((s) => {
        const c = courses.get(s.courseCode);
        return {
          id: s.id,
          code: s.courseCode,
          name: c ? c.name : {},
          credits: c ? c.credits : 0,
          section: s.section,
          schedule: s.schedule.map((m) => ({ day: m.day, start: m.start, end: m.end, room: m.room || '' })),
        };
      }),
    };
  }, opt);
}

module.exports = { register };
