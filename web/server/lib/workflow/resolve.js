'use strict';

const { confirmedAdvisorId, isConfirmedAdvisor } = require('../advisor-rule');
const MAX_PEOPLE = 100;
const MAX_HOLDERS = 5000;
const CANDIDATES = new Map();

function useCandidates(type, fn) {
  if (typeof fn === 'function') CANDIDATES.set(type, fn);
  else CANDIDATES.delete(type);
}

function createResolver({ db, access }) {
  const active = (u) => Boolean(u) && u.active !== false;
  const teaches = (u) => Boolean(access.is) && typeof access.is.teacher === 'function' && access.is.teacher(u) === true;

  async function holders(roleId) {
    if (typeof db.listUsers !== 'function') return [];
    return (await db.listUsers({ roleId, active: true, limit: MAX_HOLDERS })).filter(active);
  }

  function caseUnit(c) {
    const tree = access.tree();
    return c.unitId && tree.byId.has(c.unitId) ? c.unitId : tree.rootId;
  }

  function chainOf(c) {
    const tree = access.tree();
    return tree.ancestors(caseUnit(c)).filter((id) => {
      const u = tree.byId.get(id);
      return u && u.active !== false;
    });
  }

  const contextOf = (c, key) => {
    const list = c.context && Array.isArray(c.context[key]) ? c.context[key] : [];
    return [...new Set(list.filter((x) => typeof x === 'string'))].slice(0, MAX_PEOPLE);
  };

  async function byRole(c, roleId) {
    const chain = chainOf(c);
    const people = await holders(roleId);
    for (const level of chain) {
      const found = people.filter((u) => access.assignmentsOf(u).some((a) => a && a.roleId === roleId && a.scopeUnitId === level));
      if (found.length) return found.map((u) => u.id);
    }
    return [];
  }

  async function byPermission(c, permission) {
    const roleIds = access.roles().filter((r) => access.rolePermissions(r.id).has(permission)).map((r) => r.id);
    const out = new Set();
    for (const roleId of roleIds) {
      for (const u of await holders(roleId)) if (access.can(u, permission, { unitId: caseUnit(c) })) out.add(u.id);
    }
    return [...out];
  }

  async function byAdvisor(c) {
    const subject = await db.findUserById(c.subjectUserId);
    if (!confirmedAdvisorId(subject)) return [];
    const advisor = await db.findUserById(confirmedAdvisorId(subject));
    return active(advisor) && teaches(advisor) ? [advisor.id] : [];
  }

  async function byContext(c, key) {
    const out = [];
    for (const id of contextOf(c, key)) {
      if (active(await db.findUserById(id))) out.push(id);
    }
    return out;
  }

  async function one(c, a) {
    if (!a) return [];
    if (a.kind === 'role') return byRole(c, a.roleId);
    if (a.kind === 'permission') return byPermission(c, a.permission);
    if (a.kind === 'advisor') return byAdvisor(c);
    if (a.kind === 'context') return byContext(c, a.key);
    return [];
  }

  async function fromType(c) {
    const fn = c && CANDIDATES.get(c.type);
    if (!fn) return null;
    try {
      const list = await fn(c, { db, access });
      return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  async function resolve(c, approvers, exclude = new Set(), keep = null) {
    const out = [];
    const own = await fromType(c);
    if (own) {
      for (const id of [...new Set(own)]) {
        if (exclude.has(id)) continue;
        if (!active(await db.findUserById(id))) continue;
        if (keep && !(await keep(id))) continue;
        out.push(id);
        if (out.length >= MAX_PEOPLE) break;
      }
      return out;
    }
    for (const a of approvers || []) {
      for (const id of await one(c, a)) {
        if (exclude.has(id) || out.includes(id)) continue;
        if (keep && !(await keep(id))) continue;
        out.push(id);
        if (out.length >= MAX_PEOPLE) return out;
      }
    }
    return out.slice(0, MAX_PEOPLE);
  }

  async function live(c, a, user, find = (id) => db.findUserById(id)) {
    if (!a || !active(user)) return false;
    if (a.kind === 'role') {
      const chain = new Set(chainOf(c));
      return access.assignmentsOf(user).some((x) => x && x.roleId === a.roleId && chain.has(x.scopeUnitId));
    }
    if (a.kind === 'permission') return access.can(user, a.permission, { unitId: caseUnit(c) });
    if (a.kind === 'advisor') {
      const subject = await find(c.subjectUserId);
      return isConfirmedAdvisor(user, subject) && teaches(user);
    }
    if (a.kind === 'context') return contextOf(c, a.key).includes(user.id);
    return false;
  }

  async function managers(c) {
    const out = new Set();
    for (const r of access.roles()) {
      if (!access.rolePermissions(r.id).has('workflow.manage')) continue;
      for (const u of await holders(r.id)) if (access.can(u, 'workflow.manage', { unitId: caseUnit(c) })) out.add(u.id);
    }
    return [...out];
  }

  return { resolve, live, own: fromType, managers, caseUnit };
}

module.exports = { createResolver, useCandidates, MAX_PEOPLE };
