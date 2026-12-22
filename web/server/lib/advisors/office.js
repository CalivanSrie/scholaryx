'use strict';

const R = require('./rules');
const { isAdvisor } = require('../records/rights');

const LOAD_DAYS = 90;
const ADVISOR_FILTERS = ['any', 'none', 'unconfirmed'];

module.exports = function office(svc) {
  const { db, access } = svc;
  const yes = (query, key) => ['1', 'true'].includes(svc.get(query, key));
  const text = (query) => R.plain(svc.get(query, 'q'), 80);

  svc.advisees = async (user, query) => {
    svc.requireAdvisor(user);
    const { limit, offset } = svc.pageOf(query);
    const live = svc.liveFlags();
    const filter = { advisorId: user.id, q: text(query), flagged: yes(query, 'flagged'), live };
    const [list, total] = await Promise.all([db.listAdvisees({ ...filter, limit, offset }), db.countAdvisees(filter)]);
    const ids = list.map((s) => s.id);
    const last = svc.notesOn() && ids.length ? new Map((await db.lastAdvisorNotes({ advisorId: user.id, studentIds: ids })).map((r) => [r.studentId, r.lastOn])) : new Map();
    const next = new Map();
    if (ids.length) {
      for (const a of await db.listAdvisorAppointments({ advisorId: user.id, status: 'booked', from: svc.nowIso(), limit: 500 })) {
        if (a.studentId && !next.has(a.studentId)) next.set(a.studentId, { date: a.date, start: a.start, end: a.end });
      }
    }
    return {
      items: list.map((s) => ({
        userId: s.id, studentId: s.studentId, name: s.name, unit: svc.unitName(s.orgUnitId), flags: svc.flagsOf(s.flag, live), lastNoteOn: last.get(s.id) || null, next: next.get(s.id) || null,
      })),
      total,
    };
  };

  svc.advisee = async (user, userId) => {
    const student = await svc.adviseeOr404(user, userId);
    const [row] = await db.listAdvisees({ advisorId: user.id, userId: student.id, limit: 1 });
    let curriculum = null;
    if (svc.featureOn('studentRecords') && typeof db.getStudentRecord === 'function') {
      const rec = await db.getStudentRecord(student.id);
      const cid = rec && rec.open ? rec.open.curriculumId : null;
      const c = cid && typeof db.getCurriculum === 'function' ? await db.getCurriculum(cid).catch(() => null) : null;
      curriculum = c ? { id: c.id, code: c.code || '', name: c.name || {} } : null;
    }
    let results = null;
    if (svc.gradesOn()) {
      const r = await require('../grades/summary').resultsFor(svc.gradesCtx(), student, student);
      if (r) {
        results = { gpax: r.gpax, creditsEarned: r.creditsEarned, creditsCounted: r.creditsCounted, resultsAsOf: r.resultsAsOf };
        if (typeof db.addGradeView === 'function') await db.addGradeView({ studentId: student.id, viewerId: user.id, what: 'advising' });
      }
    }
    let attendance = null;
    const att = svc.attendance();
    if (att) {
      const termId = await svc.academics.currentTermId();
      const levels = termId ? (await att.levelsFor({ userIds: [student.id], termId })).get(student.id) || [] : [];
      attendance = { termId: termId || null, items: levels.map((l) => ({ courseCode: l.courseCode, section: l.section, absences: l.absences, planned: l.planned, percent: l.percent, level: l.level })) };
    }
    const now = svc.clock();
    const list = await db.listAdvisorAppointments({ advisorId: user.id, studentId: student.id, from: new Date(now - 365 * R.DAY).toISOString(), limit: 100 });
    return {
      student: { userId: student.id, studentId: student.studentId || '', name: student.name || '', email: student.email || '', unit: svc.unitName(student.orgUnitId), curriculum },
      results,
      attendance,
      flags: svc.flagsOf(row ? row.flag : null),
      appointments: list.map((a) => svc.advisorPub(a, new Map([[student.id, student]]))),
      notes: svc.notesOn(),
      links: {
        record: svc.featureOn('studentRecords') && isAdvisor(access, user, student),
        graduation: svc.featureOn('graduation') && student.advisorId === user.id,
      },
    };
  };

  const scope = (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitId = svc.get(query, 'unitId');
    if (unitId && !svc.idOf(unitId)) throw svc.fail(404, 'not_found');
    return svc.unitScope(user, ['advisors.manage'], unitId);
  };

  svc.office = async (user, query) => {
    const unitIds = scope(user, query);
    const { limit, offset } = svc.pageOf(query);
    const advisor = svc.get(query, 'advisor');
    if (advisor && !ADVISOR_FILTERS.includes(advisor)) throw svc.invalid({ advisor: 'invalid' });
    const live = svc.liveFlags();
    const filter = { unitIds: unitIds === null ? undefined : unitIds, advisor: advisor || undefined, flagged: yes(query, 'flagged'), q: text(query), live };
    const [list, total, counts] = await Promise.all([db.listAdvisingStudents({ ...filter, limit, offset }), db.countAdvisingStudents(filter), db.advisingCounts({ unitIds: filter.unitIds, live })]);
    const names = await svc.namesOf(list.map((s) => s.advisorId));
    const showFlags = svc.flagsLive(live);
    return {
      items: list.map((s) => {
        const a = s.advisorId ? names.get(s.advisorId) : null;
        return {
          userId: s.id, studentId: s.studentId, name: s.name, unit: svc.unitName(s.orgUnitId), advisor: a ? { id: a.id, name: a.name || '' } : null,
          confirmed: Boolean(s.advisorId) && s.advisorRecords === s.advisorId, flags: svc.flagsOf(s.flag, live),
        };
      }),
      total,
      counts: { students: counts.students, withAdvisor: counts.withAdvisor, unconfirmed: counts.unconfirmed, ...(showFlags ? { flagged: counts.flagged } : {}) },
    };
  };

  svc.officeAdvisors = async (user, query) => {
    const unitIds = scope(user, query);
    const { limit, offset } = svc.pageOf(query);
    const since = new Date(svc.clock() - LOAD_DAYS * R.DAY).toISOString();
    const live = svc.liveFlags();
    const filter = { unitIds: unitIds === null ? undefined : unitIds, since, live };
    let list = await db.advisorLoads({ ...filter, limit, offset });
    let total = list.length ? list[0].total : 0;
    if (!list.length && offset > 0) {
      const first = await db.advisorLoads({ ...filter, limit: 1, offset: 0 });
      total = first.length ? first[0].total : 0;
    }
    const names = await svc.namesOf(list.map((r) => r.advisorId));
    const showFlags = svc.flagsLive(live);
    list = list.map((r) => ({
      advisorId: r.advisorId, name: (names.get(r.advisorId) || {}).name || '', advisees: r.advisees, ...(showFlags ? { flagged: r.flagged } : {}), meetings: r.meetings,
      lastNoteOn: svc.notesOn() ? r.lastNoteOn : null,
    }));
    return { items: list, total };
  };
};
