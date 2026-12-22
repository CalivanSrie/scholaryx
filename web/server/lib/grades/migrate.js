'use strict';

const crypto = require('node:crypto');
const P = require('../permissions');
const grants = require('../grants');

const GRANTS = {
  teacher: ['grades.enter'],
  department_head: ['grades.review', 'grades.view'],
  dean: ['grades.review', 'grades.view'],
  registrar: ['grades.approve', 'grades.view', 'grades.manage'],
};
const LATER = new Set(P.PERMISSIONS.filter((p) => ['studentRecords', 'academics', 'docgen', 'grades'].includes(p.feature)).map((p) => p.key));
const MAX_ACCOUNTS = 500000;
const KEY = 'gradesSetup';

const holdsAdmin = (access, u) => u.role === 'admin' || access.holdsAdminRights(u);
const upgradeCaseId = (userId, roleId) => `wf_ggm${crypto.createHash('sha256').update(`grades|${userId}|${roleId}`).digest('base64url').slice(0, 24)}`;
const others = (list) => P.cleanPermissions(list).filter((k) => !LATER.has(k)).sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const scopeKey = (a) => (a.scopeUnitId === undefined || a.scopeUnitId === null ? '' : String(a.scopeUnitId));
const memberKey = (userId, a) => `${userId}|${a.roleId}|${scopeKey(a)}`;

async function rolePlan({ db, settings }) {
  if (typeof settings.getOverrides !== 'function' || typeof db.listRoles !== 'function' || typeof db.updateRole !== 'function') return null;
  const setup = settings.getOverrides()[KEY];
  if (setup && setup.roles === true) return null;
  const plan = [];
  for (const role of await db.listRoles()) {
    const added = GRANTS[role.id];
    const def = P.BUILT_IN_ROLES.find((r) => r.id === role.id);
    if (!added || !def) continue;
    const have = P.cleanPermissions(role.permissions);
    if (!same(others(have), others(def.permissions))) continue;
    const once = new Set(Array.isArray(role.grandfathered) ? role.grandfathered : []);
    const missing = added.filter((k) => !have.includes(k) && !once.has(k));
    if (missing.length) plan.push({ role, have, missing });
  }
  return plan;
}

function saveSetup(settings, patch) {
  const overrides = settings.getOverrides();
  const next = { ...(overrides[KEY] || {}), ...patch };
  if (!Array.isArray(next.pending) || !next.pending.length) delete next.pending;
  settings.saveOverrides({ ...overrides, [KEY]: next });
}

function pendingOf(settings) {
  const list = (settings.getOverrides()[KEY] || {}).pending;
  return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.roleId === 'string' && Array.isArray(p.rights))
    .map((p) => ({
      roleId: p.roleId,
      rights: p.rights.filter((k) => typeof k === 'string'),
      members: (Array.isArray(p.members) ? p.members : []).filter((m) => typeof m === 'string'),
    }));
}

async function membersNow(db, access, roleId) {
  const out = [];
  if (typeof db.listUsers !== 'function') return out;
  for (const u of await db.listUsers({ roleId, limit: MAX_ACCOUNTS })) {
    if (!u || u.active === false) continue;
    for (const a of access.assignmentsOf(u)) if (a && a.roleId === roleId) out.push(memberKey(u.id, a));
  }
  return [...new Set(out)];
}

async function stillGiven(db, list) {
  const roles = new Map((await db.listRoles()).map((r) => [r.id, r]));
  const out = [];
  for (const { roleId, rights, members } of list) {
    const role = roles.get(roleId);
    if (!role || !members.length) continue;
    const once = new Set(Array.isArray(role.grandfathered) ? role.grandfathered : []);
    const have = P.cleanPermissions(role.permissions);
    const keep = rights.filter((k) => once.has(k) && have.includes(k));
    if (keep.length) out.push({ roleId, rights: keep, members });
  }
  return out;
}

async function confirmMembers(db, access, given) {
  let flow = null;
  try {
    flow = grants.ctxOf(db);
  } catch {
    flow = null;
  }
  const asked = [];
  if (typeof db.listUsers !== 'function') return asked;
  for (const { roleId, rights, members } of given) {
    const listed = new Set(members);
    for (const u of await db.listUsers({ roleId, limit: MAX_ACCOUNTS })) {
      const mine = access.assignmentsOf(u).filter((a) => a && a.roleId === roleId && listed.has(memberKey(u.id, a)));
      if (!mine.length || u.active === false) continue;
      if (!holdsAdmin(access, u)) {
        await grants.confirmRole(db, access, u, roleId, rights, 'upgrade', (a) => listed.has(memberKey(u.id, a)));
        continue;
      }
      asked.push(u.id);
      if (flow) await flow.askFor(u, upgradeCaseId(u.id, roleId), mine.map((a) => ({ roleId, scopeUnitId: a.scopeUnitId === undefined ? null : a.scopeUnitId, rights })));
    }
  }
  return asked;
}

async function grantRoles({ db, access, settings }, planned = undefined) {
  const plan = planned === undefined ? await rolePlan({ db, settings }) : planned;
  if (!plan) return [];
  const changed = [];
  const fresh = [];
  for (const { role, missing } of plan) {
    const rights = missing.filter((k) => P.PROTECTED.has(k));
    if (rights.length) fresh.push({ roleId: role.id, rights, members: await membersNow(db, access, role.id) });
  }
  const given = [...pendingOf(settings), ...fresh];
  if (plan.length) saveSetup(settings, { pending: given });
  for (const { role, have, missing } of plan) {
    await db.updateRole(role.id, { permissions: P.cleanPermissions([...have, ...missing]), grandfathered: missing });
    changed.push(`${role.id} +${missing.join(' +')}`);
  }
  if (changed.length) settings.audit({ action: 'grade_roles_granted', name: changed.join(', '), by: 'system', byName: 'system' });
  if (changed.length || given.length) await access.reload(db);
  if (given.length) {
    const asked = await confirmMembers(db, access, await stillGiven(db, given));
    if (asked.length) settings.audit({ action: 'grade_roles_withheld_from_admins', name: `${new Set(asked).size} account(s)`, by: 'system', byName: 'system' });
  }
  saveSetup(settings, { roles: true, pending: [] });
  return changed;
}

async function migrateGradesAtStart({ db, settings, access, log = console }) {
  try {
    const roles = await grantRoles({ db, access, settings });
    try {
      await grants.ctxOf(db).latchAtStart();
    } catch (err) {
      if (err.code !== 'grants_not_ready') throw err;
    }
    if (roles.length) log.log(`[grades] grade rights given to the built-in roles: ${roles.join(', ')}`);
    return { roles };
  } catch (err) {
    log.warn(`[grades] could not give the grade rights to the built-in roles: ${err.message}`);
    return { roles: [] };
  }
}

module.exports = { GRANTS, rolePlan, grantRoles, migrateGradesAtStart, upgradeCaseId };
