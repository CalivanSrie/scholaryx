'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const { targetsOf } = require('../grades/rights');

function createApprover({ db, access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
  const usable = (user) => Boolean(user) && user.active !== false && !held(user);
  const can = (user, right, target) => usable(user) && access.can(user, right, target);

  function caseUnit(c) {
    const tree = access.tree();
    return c && c.unitId && tree.byId.has(c.unitId) ? c.unitId : tree.rootId;
  }

  function chainOf(c) {
    const tree = access.tree();
    return new Set(tree.ancestors(caseUnit(c)).filter((id) => {
      const u = tree.byId.get(id);
      return u && u.active !== false;
    }));
  }

  async function liveSpec(c, spec, user) {
    if (!spec || !usable(user)) return false;
    if (spec.kind === 'permission') return can(user, spec.permission, { unitId: caseUnit(c) });
    if (spec.kind === 'role') {
      const chain = chainOf(c);
      return access.assignmentsOf(user).some((a) => a && a.roleId === spec.roleId && chain.has(a.scopeUnitId));
    }
    if (spec.kind === 'advisor') {
      const subject = await db.findUserById(c.subjectUserId);
      return isConfirmedAdvisor(user, subject);
    }
    if (spec.kind === 'context') {
      const list = c.context && Array.isArray(c.context[spec.key]) ? c.context[spec.key] : [];
      return list.includes(user.id);
    }
    return false;
  }

  async function holdsStep(c, user, stepId, extraOf) {
    const s = (c.steps || []).find((x) => x.stepId === stepId);
    if (!s) return false;
    const specs = [...(s.approvers || []), ...(s.escalatedAt && s.escalateTo ? [s.escalateTo] : [])];
    for (const spec of specs) {
      if (!(await liveSpec(c, spec, user))) continue;
      const rights = extraOf(stepId, spec) || [];
      if (rights.every((r) => can(user, r, { unitId: caseUnit(c) }))) return true;
    }
    return false;
  }

  async function eligible(c, user, step, { extraOf = () => [], exclude = async () => false } = {}) {
    if (!usable(user) || !c) return false;
    if (user.id === c.subjectUserId || user.id === c.createdBy) return false;
    if (await exclude(user, c)) return false;
    const ids = targetsOf(c, user, step);
    if (!ids.length) return false;
    for (const id of ids) if (!(await holdsStep(c, user, id, extraOf))) return false;
    return true;
  }

  return { eligible, can, held, usable, caseUnit };
}

module.exports = { createApprover };
