'use strict';

const STAFF = ['grades.review', 'grades.approve', 'grades.manage', 'grades.view'];
const DECIDERS = ['grades.review', 'grades.approve'];
const STEP_RIGHTS = {
  'grades.sheet': { review: 'grades.review', approve: 'grades.approve' },
  'grades.change': { review: 'grades.review', registrar: 'grades.approve' },
};

const mineIn = (d, id) => d.by === id || d.onBehalfOf === id;
const decidedOn = (c) => new Set((c.steps || []).flatMap((s) => (s.decisions || []).flatMap((d) => [d.by, d.onBehalfOf])).filter(Boolean));

const currentStep = (c) => (c.steps || []).find((s) => s.status === 'active') || (c.steps || []).find((s) => s.status === 'waiting') || null;

function targetsOf(c, user, step) {
  if (step && step.stepId) return [step.stepId];
  const active = (c.steps || []).filter((s) => s.status === 'active');
  const mine = active.filter((s) => (s.assignees || []).includes(user.id));
  const list = mine.length ? mine : active.length ? active : [currentStep(c)].filter(Boolean);
  return list.map((s) => s.stepId);
}

function createRights({ db, access }) {
  const unitOf = (section) => ({ unitId: section && section.unitId ? section.unitId : null });
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const can = (user, right, target) => !(right.startsWith('grades.') && held(user)) && access.can(user, right, target);

  async function enrolledIn(userId, sectionId) {
    return (await db.listSectionEnrollments({ sectionId, userId })).length > 0;
  }

  async function canEnter(user, section) {
    if (!user || !section || user.active === false) return false;
    if (!can(user, 'grades.enter', unitOf(section))) return false;
    if (!(section.teacherIds || []).includes(user.id)) return false;
    return !(await enrolledIn(user.id, section.id));
  }

  function assigneeOf(user, c) {
    if (!user || !c || c.status !== 'pending' || held(user)) return false;
    return (c.steps || []).some((s) => (s.status === 'active' && (s.assignees || []).includes(user.id)) || (s.decisions || []).some((d) => mineIn(d, user.id)));
  }

  const holdsStep = (user, type, stepId, section) => {
    const right = (STEP_RIGHTS[type] || {})[stepId];
    return right ? can(user, right, unitOf(section)) : DECIDERS.some((k) => can(user, k, unitOf(section)));
  };

  const stepsRight = (user, type, stepIds, section) => stepIds.length > 0 && stepIds.every((id) => holdsStep(user, type, id, section));

  async function canSeeSheet(user, sheet, section, { eligible = null } = {}) {
    if (await canEnter(user, section)) return true;
    if (!user || user.active === false || held(user) || !sheet || !sheet.caseId || typeof db.getCase !== 'function') return false;
    if ((sheet.editors || []).includes(user.id) || (section.teacherIds || []).includes(user.id)) return false;
    const c = await db.getCase(sheet.caseId);
    if (!c || c.status !== 'pending') return false;
    if (await enrolledIn(user.id, section.id)) return false;
    if (assigneeOf(user, c) && c.steps.some((s) => ((s.status === 'active' && (s.assignees || []).includes(user.id)) || (s.decisions || []).some((d) => mineIn(d, user.id))) && holdsStep(user, c.type, s.stepId, section))) return true;
    return delegatedSheet(user, c, sheet, section, eligible);
  }

  async function delegatedSheet(user, c, sheet, section, eligible) {
    if (typeof eligible !== 'function' || typeof db.listDelegations !== 'function' || typeof db.findUserById !== 'function') return false;
    const decided = decidedOn(c);
    if (decided.has(user.id)) return false;
    const clears = async (who, s) => {
      try {
        return (await eligible(c, who, { stepId: s.stepId })) === true;
      } catch {
        return false;
      }
    };
    const active = [];
    for (const s of (c.steps || []).filter((x) => x.status === 'active')) if (await clears(user, s)) active.push(s);
    if (!active.length) return false;
    const barred = (id) => !id || id === user.id || id === c.subjectUserId || id === c.createdBy || decided.has(id) || (sheet.editors || []).includes(id) || (section.teacherIds || []).includes(id);
    const from = [...new Set((await db.listDelegations({ toUserId: user.id, at: new Date().toISOString() })).map((d) => d.fromUserId))];
    for (const id of from) {
      if (barred(id)) continue;
      const steps = active.filter((s) => (s.assignees || []).includes(id));
      if (!steps.length) continue;
      const who = await db.findUserById(id);
      if (!who || who.active === false || held(who)) continue;
      for (const s of steps) if (await clears(who, s)) return true;
    }
    return false;
  }

  const canSeeStudent = (user, student) => Boolean(user && student) && (user.id === student.id || access.can(user, 'grades.view', student));
  const staffOn = (user, section) => STAFF.some((k) => access.can(user, k, unitOf(section)));
  const anyStaff = (user) => STAFF.some((k) => access.can(user, k));
  const decidesOver = (user, unitId) => DECIDERS.some((k) => access.can(user, k, { unitId }));

  function scopeOf(user, rights = STAFF) {
    const sets = rights.filter((k) => can(user, k)).map((k) => access.scopeUnits(user, k));
    if (!sets.length) return [];
    if (sets.some((s) => s === null)) return null;
    return [...new Set(sets.flat())];
  }

  return { canEnter, canSeeSheet, canSeeStudent, staffOn, anyStaff, decidesOver, can, scopeOf, held, enrolledIn, assigneeOf, unitOf, stepsRight };
}

module.exports = { createRights, STAFF, DECIDERS, STEP_RIGHTS, targetsOf };
