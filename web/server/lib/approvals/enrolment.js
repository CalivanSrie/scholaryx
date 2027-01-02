'use strict';

const { HttpError } = require('../http');
const AR = require('../academics/rules');

const TYPE = 'academics.enrolment';
const EXCEPTIONS = 'exceptions';

const DEFAULT_LIMIT = AR.DEFAULT_SETTINGS.creditLimit;
const OPEN_TERMS = ['registration', 'teaching'];
const COUNTED = ['enrolled', 'audit'];
const METHODS = ['listTerms', 'getSection', 'getCourse', 'listSections', 'listSectionEnrollments', 'setEnrollment', 'listCases'];

const STEPS = [
  {
    id: 'advisor',
    name: { en: 'Advisor', th: 'อาจารย์ที่ปรึกษา' },
    approvers: [{ kind: 'advisor' }],
    mode: 'any',
    parallel: false,
    slaHours: 72,
    escalateTo: { kind: 'role', roleId: 'department_head', scope: 'case' },
    requireProof: false,
  },
  {
    id: 'head',
    name: { en: 'Head of department', th: 'หัวหน้าสาขา' },
    approvers: [{ kind: 'role', roleId: 'department_head', scope: 'case' }],
    mode: 'any',
    parallel: false,
    slaHours: 72,
    escalateTo: { kind: 'role', roleId: 'dean', scope: 'case' },
    requireProof: false,
    onlyIf: EXCEPTIONS,
  },
  {
    id: 'registrar',
    name: { en: 'Registrar', th: 'งานทะเบียน' },
    approvers: [{ kind: 'role', roleId: 'registrar', scope: 'case' }],
    mode: 'any',
    parallel: false,
    slaHours: 48,
    escalateTo: null,
    requireProof: false,
  },
];

function refuse(code) {
  return new HttpError(409, code);
}

function failure(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function creditLimit(settings) {
  return AR.settingsOf(settings).creditLimit;
}

async function checkEnrolment(db, settings, { userId, sectionId }) {
  if (!METHODS.every((m) => typeof db[m] === 'function')) throw new HttpError(404, 'not_found');
  const section = typeof sectionId === 'string' && sectionId.length <= 120 ? await db.getSection(sectionId) : null;
  if (!section) throw new HttpError(404, 'not_found');
  const course = await db.getCourse(section.courseCode);
  if (!course || course.active === false) throw refuse('course_closed');
  const terms = await db.listTerms();
  const term = terms.find((t) => t.id === section.termId);
  if (!term || !OPEN_TERMS.includes(term.status)) throw refuse('term_not_open');
  const mine = await db.listSectionEnrollments({ userId });
  if (mine.some((e) => e.sectionId === section.id && COUNTED.includes(e.status))) throw refuse('already_enrolled');
  if (Number.isInteger(section.seats)) {
    const taken = (await db.listSectionEnrollments({ sectionId: section.id, status: COUNTED })).length;
    if (taken >= section.seats) throw refuse('section_full');
  }
  const exceptions = [];
  let credits = Number(course.credits) || 0;
  const sameTerm = mine.filter((e) => e.termId === section.termId && COUNTED.includes(e.status) && e.sectionId !== section.id);
  for (const e of sameTerm) {
    const s = await db.getSection(e.sectionId);
    const c = s ? await db.getCourse(s.courseCode) : null;
    credits += c ? Number(c.credits) || 0 : 0;
  }
  if (credits > creditLimit(settings)) exceptions.push('over_credit_limit');
  const earlier = new Set();
  for (const e of mine.filter((x) => x.termId !== section.termId && x.status === 'enrolled')) {
    const s = await db.getSection(e.sectionId);
    if (s) earlier.add(s.courseCode);
  }
  if ((course.prerequisites || []).some((code) => !earlier.has(code))) exceptions.push('missing_prerequisite');
  return { section, course, term, credits, exceptions };
}

function createEnrolmentFlow({ db, settings, features = null, engine = () => null }) {
  const flowOf = () => {
    const e = engine();
    return e && typeof e.ready === 'function' && e.ready() ? e : null;
  };
  const on = () => Boolean(flowOf()) && METHODS.every((m) => typeof db[m] === 'function') && (!features || typeof features.on !== 'function' || features.on('academics'));

  const registrationOn = () => Boolean(features) && typeof features.on === 'function' && features.on('registration') === true;

  async function start({ userId, sectionId, by = null }) {
    const e = flowOf();
    if (!e || !on() || registrationOn()) throw new HttpError(404, 'not_found');
    const checked = await checkEnrolment(db, settings, { userId, sectionId });
    const open = await db.listCases({ type: TYPE, subjectUserId: userId, status: ['pending', 'returned'], limit: 500 });
    if (open.some((c) => c.payload && c.payload.sectionId === checked.section.id)) throw refuse('already_requested');
    const { section, course } = checked;
    return e.start({
      type: TYPE,
      subjectUserId: userId,
      createdBy: by || userId,
      unitId: section.unitId || course.unitId || null,
      title: { en: `${course.code} ${(course.name || {}).en || ''}`.trim(), th: `${course.code} ${(course.name || {}).th || ''}`.trim() },
      payload: { sectionId: section.id, termId: section.termId, courseCode: course.code, credits: Number(course.credits) || 0 },
      context: { [EXCEPTIONS]: checked.exceptions },
    });
  }

  async function onDecided(c) {
    if (c.status !== 'approved') return;
    if (!c.steps.some((s) => s.decisions.some((d) => d.action === 'approve'))) throw failure('no_approval');
    const p = c.payload || {};
    const section = await db.getSection(p.sectionId);
    if (!section) throw failure('section_gone');
    const existing = (await db.listSectionEnrollments({ sectionId: section.id, userId: c.subjectUserId }))[0];
    if (existing && COUNTED.includes(existing.status)) return;
    if (Number.isInteger(section.seats)) {
      const taken = (await db.listSectionEnrollments({ sectionId: section.id, status: COUNTED })).length;
      if (taken >= section.seats) throw failure('section_full');
    }
    const last = [...c.history].reverse().find((h) => h && h.action === 'approve' && h.by) || {};
    try {
      await db.setEnrollment({ sectionId: section.id, userId: c.subjectUserId, status: 'enrolled', source: 'registration', at: new Date().toISOString(), by: last.by || '' }, { seats: true });
    } catch (err) {
      throw err && err.code === 'SCX_CONFLICT' && err.field === 'seats' ? failure('section_full') : err;
    }
    settings.audit({ action: 'enrolment_approved', name: `${c.reference} ${section.id}`, by: last.by || '', byName: last.byName || '' });
  }

  return { on, start, check: (args) => checkEnrolment(db, settings, args), onDecided };
}

function describe(c) {
  const p = c.payload || {};
  const ex = (c.context && c.context[EXCEPTIONS]) || [];
  return [
    { label: { en: 'Course', th: 'รายวิชา' }, value: String(p.courseCode || '') },
    { label: { en: 'Section', th: 'กลุ่มเรียน' }, value: String(p.sectionId || '') },
    { label: { en: 'Credits', th: 'หน่วยกิต' }, value: String(p.credits === undefined ? '' : p.credits) },
    ...(ex.length ? [{ label: { en: 'Needs the head of department', th: 'ต้องผ่านหัวหน้าสาขา' }, value: ex.join(', ') }] : []),
  ];
}

module.exports = { TYPE, STEPS, EXCEPTIONS, DEFAULT_LIMIT, checkEnrolment, createEnrolmentFlow, describe, creditLimit };
