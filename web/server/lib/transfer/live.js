'use strict';

const held = (access, user) => typeof access.isHeld === 'function' && access.isHeld(user);
const usable = (access, user) => Boolean(user) && user.active !== false && !held(access, user);

function caseUnit(access, c) {
  const tree = access.tree();
  return c.unitId && tree.byId.has(c.unitId) ? c.unitId : tree.rootId;
}

function roleLive(access, c, user, roleId) {
  const tree = access.tree();
  const chain = new Set(tree.ancestors(caseUnit(access, c)).filter((id) => (tree.byId.get(id) || {}).active !== false));
  return access.assignmentsOf(user).some((a) => a && a.roleId === roleId && chain.has(a.scopeUnitId));
}

function stepTargets(c, step) {
  if (step && step.stepId) return [step.stepId];
  const steps = c.steps || [];
  const active = steps.filter((s) => s.status === 'active');
  return (active.length ? active : steps.filter((s) => s.status === 'waiting').slice(0, 1)).map((s) => s.stepId);
}

const specsOf = (s) => [...(s.approvers || []), ...(s.escalatedAt && s.escalateTo ? [s.escalateTo] : [])];

async function eligibleBy(access, c, user, step, kinds) {
  if (!usable(access, user)) return false;
  for (const id of stepTargets(c, step)) {
    const s = (c.steps || []).find((x) => x.stepId === id);
    for (const a of s ? specsOf(s) : []) {
      const holds = a && Object.hasOwn(kinds, a.kind) ? kinds[a.kind] : null;
      if (typeof holds === 'function' && (await holds(a)) === true) return true;
    }
  }
  return false;
}

async function usersByIds(db, list) {
  const ids = [...new Set(list.filter(Boolean))];
  const out = new Map();
  if (typeof db.listUsers !== 'function') {
    for (const id of ids) {
      const u = await db.findUserById(id);
      if (u) out.set(id, u);
    }
    return out;
  }
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    for (const u of await db.listUsers({ ids: chunk, limit: chunk.length })) out.set(u.id, u);
  }
  return out;
}

module.exports = { held, usable, caseUnit, roleLive, stepTargets, eligibleBy, usersByIds };
