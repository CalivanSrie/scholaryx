'use strict';

const { blocksFor, standingFor } = require('./blocks');

const ACTIONS = ['add', 'drop', 'withdraw', 'audit'];
const ADDS = ['add', 'audit'];
const COUNTED = ['enrolled', 'audit'];
const OPEN_TERMS = ['registration', 'teaching'];
const WINDOWS = { add: ['registration', 'add_drop'], audit: ['registration', 'add_drop'], drop: ['add_drop'], withdraw: ['withdraw'] };
const SOFT = new Set(['section_full', 'over_credit_limit', 'under_credit_minimum', 'probation_limit', 'missing_prerequisite', 'time_clash', 'exam_clash']);
const EXCEPTIONS = ['over_credit_limit', 'under_credit_minimum', 'probation_limit', 'missing_prerequisite', 'time_clash', 'exam_clash'];
const PROBATION = ['probation', 'low_probation'];

const minutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const overlap = (a, b) => {
  const [as, ae, bs, be] = [minutes(a.start), minutes(a.end), minutes(b.start), minutes(b.end)];
  return [as, ae, bs, be].every((x) => x !== null) && as < be && bs < ae;
};
const meetingsClash = (x, y) => (x.schedule || []).some((m) => (y.schedule || []).some((n) => Number(m.day) === Number(n.day) && overlap(m, n)));
const on = (features, key) => !features || typeof features.on !== 'function' || features.on(key) !== false;
const isRefusal = (code) => Boolean(code) && !SOFT.has(code);

async function windowOpen(svc, termId, action, unitId, today) {
  for (const kind of WINDOWS[action] || []) {
    const w = await svc.academics.window(termId, kind, unitId || null).catch(() => null);
    if (w && w.startsOn && w.endsOn && w.startsOn <= today && today <= w.endsOn) return true;
  }
  return false;
}

async function recordStatus(svc, student) {
  const { db, features } = svc;
  if (!on(features, 'studentRecords') || typeof db.getStudentRecord !== 'function') return null;
  const rec = await db.getStudentRecord(student.id).catch(() => null);
  const status = rec && rec.open && typeof rec.open.status === 'string' ? rec.open.status : null;
  return status || null;
}

async function gradeRows(svc, student) {
  const { db, features } = svc;
  if (!on(features, 'grades') || typeof db.listGrades !== 'function') return [];
  try {
    const { rowsFor } = require('../grades/summary');
    if (typeof rowsFor !== 'function') return [];
    return (await rowsFor({ db, settings: svc.settings, features, log: svc.log }, student, student)).rows || [];
  } catch (err) {
    svc.log.warn(`[registration] grade rows not read (${err && (err.code || err.message)})`);
    return null;
  }
}

async function standingOf(svc, student, termId) {
  const { db, features } = svc;
  return standingFor({ db, features, log: svc.log }, { studentId: student.id, termId });
}

async function examSlots(svc, termId, sectionIds) {
  const { db, features } = svc;
  if (!on(features, 'examTimetable') || typeof db.listExamSlots !== 'function' || !sectionIds.length) return [];
  try {
    const got = await db.listExamSlots({ termId, sectionIds, live: true, limit: 500 });
    return (Array.isArray(got) ? got : got && Array.isArray(got.items) ? got.items : []).map((s) => (s && s.published ? { ...s, ...s.published } : s));
  } catch {
    return [];
  }
}

async function evaluate(svc, { student, termId, items, ownRequestId = null, windows = true }) {
  const { db } = svc;
  const cfg = svc.config();
  const today = svc.today();
  const checks = [];
  const add = (itemId, code) => checks.push({ itemId, code });
  const term = (await db.listTerms()).find((t) => t.id === termId) || null;
  const mine = await db.listSectionEnrollments({ userId: student.id, termId });
  const current = new Map(mine.map((e) => [e.sectionId, e]));
  const status = await recordStatus(svc, student);
  const blocks = items.some((x) => ADDS.includes(x.action)) ? await blocksFor({ db, features: svc.features, log: svc.log }, { studentId: student.id, termId }) : [];
  const sections = new Map();
  const courses = new Map();
  const sectionOf = async (id) => {
    if (!sections.has(id)) sections.set(id, typeof id === 'string' && id.length <= 120 ? await db.getSection(id) : null);
    return sections.get(id);
  };
  const courseOf = async (code) => {
    if (!courses.has(code)) courses.set(code, await db.getCourse(code));
    return courses.get(code);
  };
  for (const e of mine) await sectionOf(e.sectionId);
  const enrolledCourses = new Set();
  for (const e of mine) if (COUNTED.includes(e.status) && sections.get(e.sectionId)) enrolledCourses.add(sections.get(e.sectionId).courseCode);
  const details = [];
  const seenCourses = new Set();
  for (const item of items) {
    let code = null;
    const section = await sectionOf(item.sectionId);
    const course = section ? await courseOf(section.courseCode) : null;
    const cur = section ? current.get(section.id) : null;
    if (!ACTIONS.includes(item.action)) code = 'invalid';
    else if (!section || section.termId !== termId) code = 'section_unknown';
    else if (!term || !OPEN_TERMS.includes(term.status)) code = 'term_not_open';
    else if (!course || course.active === false) code = 'course_closed';
    else if (status && status !== 'studying') code = 'student_status';
    else if (windows && !(await windowOpen(svc, termId, item.action, section.unitId, today))) code = 'window_closed';
    else if (ADDS.includes(item.action)) {
      if ((cur && COUNTED.includes(cur.status)) || enrolledCourses.has(section.courseCode)) code = 'already_enrolled';
      else if (seenCourses.has(section.courseCode)) code = 'duplicate';
      else if (blocks.length) code = `blocked:${blocks[0].key}`;
      seenCourses.add(section.courseCode);
    } else if (!cur || !COUNTED.includes(cur.status)) code = 'not_enrolled';
    else if (item.action === 'withdraw' && on(svc.features, 'grades') && typeof db.getGradeSheet === 'function') {
      const sheet = await db.getGradeSheet(section.id).catch(() => null);
      if (sheet && sheet.status && sheet.status !== 'open') code = 'grades_submitted';
    }
    if (code) add(item.itemId, code);
    details.push({ item, section, course, refused: Boolean(code) });
  }
  const live = details.filter((d) => !d.refused);
  const adds = live.filter((d) => ADDS.includes(d.item.action));
  if (adds.length) {
    const counts = new Map((await db.seatCounts(adds.map((d) => d.section.id))).map((c) => [c.sectionId, c]));
    const ownHolds = ownRequestId && typeof db.listSeatHolds === 'function' ? new Set((await db.listSeatHolds({ requestId: ownRequestId })).map((h) => h.sectionId)) : new Set();
    for (const d of adds) {
      const c = counts.get(d.section.id);
      if (!c || c.seats === null) continue;
      const taken = c.enrolled + c.audit + c.held - (ownHolds.has(d.section.id) ? 1 : 0);
      if (taken >= c.seats) add(d.item.itemId, 'section_full');
    }
  }
  const leaving = new Set(live.filter((d) => !ADDS.includes(d.item.action)).map((d) => d.section.id));
  let credits = 0;
  for (const e of mine) {
    if (e.status !== 'enrolled' || leaving.has(e.sectionId)) continue;
    const s = sections.get(e.sectionId);
    const c = s ? await courseOf(s.courseCode) : null;
    credits += c ? Number(c.credits) || 0 : 0;
  }
  for (const d of adds) if (d.item.action === 'add') credits += Number(d.course.credits) || 0;
  credits = Math.round(credits * 100) / 100;
  const exceptions = new Set();
  if (term) {
    const summer = term.kind === 'summer';
    const max = summer ? cfg.maxCredits.summer : svc.creditLimit();
    const min = summer ? cfg.minCredits.summer : cfg.minCredits.regular;
    if (credits > max) exceptions.add('over_credit_limit');
    if (credits < min && live.length) exceptions.add('under_credit_minimum');
    if (credits > cfg.probationMaxCredits && adds.length && PROBATION.includes(await standingOf(svc, student, termId))) exceptions.add('probation_limit');
  }
  if (adds.some((d) => (d.course.prerequisites || []).length)) {
    const rows = await gradeRows(svc, student);
    const passed = new Set((rows || []).filter((r) => r.locked || (r.earn && r.repeat !== 'superseded')).map((r) => r.courseCode));
    const graded = new Set((rows || []).map((r) => `${r.termId}|${r.courseCode}`));
    const going = new Set();
    for (const e of await db.listSectionEnrollments({ userId: student.id, status: 'enrolled' })) {
      if (e.termId === termId) continue;
      const s = await sectionOf(e.sectionId);
      if (s && !graded.has(`${s.termId}|${s.courseCode}`)) going.add(s.courseCode);
    }
    for (const d of adds) {
      const need = d.course.prerequisites || [];
      if (need.length && (rows === null || need.some((code) => !passed.has(code) && !going.has(code)))) {
        add(d.item.itemId, 'missing_prerequisite');
        exceptions.add('missing_prerequisite');
      }
    }
  }
  const staying = mine.filter((e) => COUNTED.includes(e.status) && !leaving.has(e.sectionId)).map((e) => sections.get(e.sectionId)).filter(Boolean);
  for (const d of adds) {
    const others = [...staying, ...adds.filter((x) => x !== d).map((x) => x.section)].filter((s) => s.id !== d.section.id);
    if (others.some((s) => meetingsClash(d.section, s))) {
      add(d.item.itemId, 'time_clash');
      exceptions.add('time_clash');
    }
  }
  if (adds.length) {
    const all = [...new Set([...staying.map((s) => s.id), ...adds.map((d) => d.section.id)])];
    const slots = (await examSlots(svc, termId, all)).filter((s) => s && s.status !== 'cancelled' && all.includes(s.sectionId) && (s.kind !== 'makeup' || (s.forUserIds || []).includes(student.id)));
    for (const d of adds) {
      const own = slots.filter((s) => s.sectionId === d.section.id);
      if (own.some((a) => slots.some((b) => b.sectionId !== a.sectionId && b.date === a.date && overlap(a, b)))) {
        add(d.item.itemId, 'exam_clash');
        exceptions.add('exam_clash');
      }
    }
  }
  for (const code of exceptions) if (!checks.some((c) => c.code === code)) add(null, code);
  return {
    term,
    checks,
    refusals: checks.filter((c) => isRefusal(c.code)),
    exceptions: EXCEPTIONS.filter((c) => exceptions.has(c)),
    credits,
    blocks,
    details: details.map((d) => ({
      itemId: d.item.itemId, action: d.item.action, sectionId: d.item.sectionId, courseCode: d.section ? d.section.courseCode : '',
      credits: d.course ? Number(d.course.credits) || 0 : 0, baseStatus: d.section && current.get(d.section.id) ? current.get(d.section.id).status : null,
    })),
  };
}

module.exports = { evaluate, isRefusal, windowOpen, meetingsClash, ACTIONS, ADDS, COUNTED, OPEN_TERMS, EXCEPTIONS, SOFT };
