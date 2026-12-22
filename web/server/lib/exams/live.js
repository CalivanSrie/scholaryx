'use strict';

const { isConfirmedAdvisor } = require('../advisor-rule');
const NAMED = new Set(['advisor', 'context']);

const currentStep = (c) => (c.steps || []).find((s) => s.status === 'active') || (c.steps || []).find((s) => s.status === 'waiting') || null;

function targetsOf(c, user, step) {
  if (step && step.stepId) return [step.stepId];
  const active = (c.steps || []).filter((s) => s.status === 'active');
  const mine = active.filter((s) => (s.assignees || []).includes(user.id));
  const list = mine.length ? mine : active.length ? active : [currentStep(c)].filter(Boolean);
  return list.map((s) => s.stepId);
}

const personal = (s) => Boolean(s) && [...(s.approvers || []), ...(s.escalatedAt && s.escalateTo ? [s.escalateTo] : [])].some((a) => a && NAMED.has(a.kind));

function createLive({ db, access }) {
  const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);

  function caseUnit(c) {
    const tree = access.tree();
    return c.unitId && tree.byId.has(c.unitId) ? c.unitId : tree.rootId;
  }

  function chainOf(c) {
    const tree = access.tree();
    return new Set(tree.ancestors(caseUnit(c)).filter((id) => {
      const u = tree.byId.get(id);
      return u && u.active !== false;
    }));
  }

  async function holdsSpec(c, a, user, rule) {
    if (!a) return false;
    if (a.kind === 'permission') return access.can(user, a.permission, { unitId: caseUnit(c) });
    if (a.kind === 'role') {
      const chain = chainOf(c);
      if (!access.assignmentsOf(user).some((x) => x && x.roleId === a.roleId && chain.has(x.scopeUnitId))) return false;
      const extra = (rule && rule.extra) || 'academics.view';
      return access.can(user, extra, { unitId: caseUnit(c) });
    }
    if (a.kind === 'advisor') {
      const subject = await db.findUserById(c.subjectUserId);
      return isConfirmedAdvisor(user, subject);
    }
    if (a.kind === 'context') {
      const list = c.context && Array.isArray(c.context[a.key]) ? c.context[a.key] : [];
      if (!list.includes(user.id)) return false;
      return rule && typeof rule.still === 'function' ? (await rule.still(c, user, a.key)) === true : false;
    }
    return false;
  }

  async function eligible(c, user, step, rules = {}) {
    if (!user || user.active === false || held(user)) return false;
    if (user.id === c.subjectUserId || user.id === c.createdBy) return false;
    const targets = targetsOf(c, user, step);
    if (!targets.length) return false;
    for (const id of targets) {
      const s = (c.steps || []).find((x) => x.stepId === id);
      if (!s) return false;
      const rule = rules[id] || {};
      const specs = [...(s.approvers || []), ...(s.escalatedAt && s.escalateTo ? [s.escalateTo] : [])];
      let ok = false;
      for (const a of specs) {
        if (await holdsSpec(c, a, user, rule)) {
          ok = true;
          break;
        }
      }
      if (!ok) return false;
      if (typeof rule.exclude === 'function' && (await rule.exclude(c, user)) === true) return false;
    }
    return true;
  }

  const hiddenFrom = (c, user) => Boolean(user) && (user.id === c.subjectUserId || user.id === c.createdBy) && held(user);

  return { eligible, hiddenFrom, caseUnit, held };
}

module.exports = { createLive, targetsOf, personal };
