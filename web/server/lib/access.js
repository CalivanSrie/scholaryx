'use strict';

const { HttpError } = require('./http');
const P = require('./permissions');
const { facultyKey, createTree, virtualTree, legacyAssignments } = require('./org');

const ROLES = P.LEGACY_ROLES;

function createAccess(appConfig = {}, { features = null, lockedPermissions = [], twoFactorExempt = null, twoFactorEveryone = null } = {}) {
  const adminCanHandleRequests = (appConfig.roles || {}).adminCanHandleRequests === true;
  const twoFactorRoles = P.twoFactorRolesOf(appConfig);
  const idleByRole = ((appConfig.session || {}).idleMinutes) || {};
  let tree = virtualTree();
  let roles = new Map(P.defaultRoles(appConfig).map((r) => [r.id, r]));
  let loaded = false;
  let reloads = 0;
  let usedReload = 0;
  let heldUntil = () => 0;
  const featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  const locked = new Set(lockedPermissions);
  const permissionOn = (permission) => P.KEYS.has(permission) && !locked.has(permission) && featureOn(P.byKey.get(permission).feature);

  function isHeld(user, opts) {
    return Boolean(user) && heldUntil(user, opts) > 0;
  }

  function useHolds(fn) {
    heldUntil = typeof fn === 'function' ? fn : () => 0;
  }

  function useOrg({ units, roles: list }) {
    const next = Array.isArray(units) && units.length ? createTree(units) : virtualTree();
    tree = next.rootId ? next : virtualTree();
    if (Array.isArray(list) && list.length) roles = new Map(list.map((r) => [r.id, r]));
    loaded = Array.isArray(units) && units.length > 0;
  }

  async function reload(db) {
    if (!db || typeof db.listOrgUnits !== 'function' || typeof db.listRoles !== 'function') return;
    reloads += 1;
    const turn = reloads;
    const org = { units: await db.listOrgUnits(), roles: await db.listRoles() };
    if (turn < usedReload) return;
    usedReload = turn;
    useOrg(org);
  }

  const permissionCache = new WeakMap();
  function rolePermissions(roleId) {
    const role = roles.get(roleId);
    if (!role) return new Set();
    const key = `${roleId}|${adminCanHandleRequests ? 1 : 0}|${JSON.stringify(role.permissions)}`;
    const hit = permissionCache.get(role);
    if (hit && hit.key === key) return new Set(hit.list);
    const list = new Set(roleId === 'admin' ? [...P.BUILT_IN_ROLES.find((r) => r.id === 'admin').permissions, ...P.ADMIN_GRANTS] : P.cleanPermissions(role.permissions));
    if (roleId === 'admin' && adminCanHandleRequests) P.STAFF_WORK.forEach((p) => list.add(p));
    permissionCache.set(role, { key, list: [...list] });
    return list;
  }

  function assignmentsOf(user) {
    if (!user) return [];
    if (user.orgUnitId || (Array.isArray(user.roles) && user.roles.length)) return Array.isArray(user.roles) ? user.roles : [];
    return legacyAssignments(user, tree).roles;
  }

  function scopeUsable(scopeUnitId) {
    if (scopeUnitId === null) return true;
    const unit = tree.byId.get(scopeUnitId);
    return Boolean(unit) && unit.active !== false;
  }

  const scopeOf = (v) => (v === undefined || v === '' ? null : v);
  const sameScope = (a, b) => scopeOf(a) === scopeOf(b);
  const explicit = (user) => Boolean(user) && Boolean(user.orgUnitId || (Array.isArray(user.roles) && user.roles.length));

  function tokenOf(roleId, permission) {
    const role = roles.get(roleId);
    if (!role) return null;
    const ids = role.rightIds;
    if (!ids || typeof ids !== 'object' || Array.isArray(ids)) return '';
    return typeof ids[permission] === 'string' ? ids[permission] : null;
  }

  const confirmedOf = (user) => (user && Array.isArray(user.confirmed)
    ? user.confirmed.filter((c) => c && typeof c.roleId === 'string' && typeof c.right === 'string' && typeof c.token === 'string')
    : []);

  function confirmedFor(user, a, permission) {
    if (!P.PROTECTED.has(permission)) return true;
    if (!a || !explicit(user) || !Array.isArray(user.roles) || !user.roles.some((x) => x && x.roleId === a.roleId && sameScope(x.scopeUnitId, a.scopeUnitId))) return false;
    const token = tokenOf(a.roleId, permission);
    if (token === null) return false;
    return confirmedOf(user).some((c) => c.roleId === a.roleId && sameScope(c.scopeUnitId, a.scopeUnitId) && c.right === permission && c.token === token);
  }

  function grants(user, permission, { anyFeature = false, potential = false, routes = false } = {}) {
    if (!user || user.active === false || !P.KEYS.has(permission) || locked.has(permission)) return [];
    if (!anyFeature && !permissionOn(permission)) return [];
    if (!anyFeature && P.PROTECTED.has(permission) && isHeld(user)) return [];
    const rootOnly = P.byKey.get(permission).rootOnly;
    const out = [];
    for (const a of assignmentsOf(user)) {
      if (!a || !rolePermissions(a.roleId).has(permission) || !scopeUsable(a.scopeUnitId)) continue;
      if (!potential && !confirmedFor(user, a, permission)) continue;
      if (rootOnly && a.scopeUnitId !== tree.rootId) continue;
      out.push(routes ? { roleId: a.roleId, scopeUnitId: a.scopeUnitId } : a.scopeUnitId);
    }
    return out;
  }

  function coveredBy(user, permission, scope) {
    const scopes = grants({ ...user, active: true }, permission, { anyFeature: true });
    if (scope === null) return scopes.length > 0;
    return scopes.some((s) => s !== null && (s === tree.rootId || tree.covers(s, scope)));
  }

  function withheldOf(user) {
    const out = [];
    for (const a of assignmentsOf(user)) {
      if (!a) continue;
      const rights = [...rolePermissions(a.roleId)].filter((k) => P.PROTECTED.has(k) && !confirmedFor(user, a, k) && !coveredBy(user, k, scopeOf(a.scopeUnitId)));
      if (rights.length) out.push({ roleId: a.roleId, scopeUnitId: scopeOf(a.scopeUnitId), rights });
    }
    return out;
  }

  function unitOf(target) {
    if (!target || typeof target !== 'object') return null;
    if (typeof target.unitId === 'string') return target.unitId;
    if (target.student !== undefined) return unitOf(target.student);
    return typeof target.orgUnitId === 'string' && target.orgUnitId ? target.orgUnitId : null;
  }

  function can(user, permission, target) {
    const scopes = grants(user, permission);
    if (!scopes.length) return false;
    if (target === undefined) return true;
    if (!target) return false;
    const unitId = unitOf(target);
    const at = unitId && tree.byId.has(unitId) ? unitId : tree.rootId;
    return scopes.some((s) => s !== null && tree.covers(s, at));
  }

  function scopeUnits(user, permission) {
    const scopes = grants(user, permission);
    if (scopes.includes(tree.rootId)) return null;
    const out = new Set();
    for (const s of scopes) if (s !== null) tree.descendants(s).forEach((id) => out.add(id));
    return [...out];
  }

  const scopesHeld = (user, permission) => grants(user, permission, { anyFeature: true });
  const potentialScopes = (user, permission) => grants(user, permission, { anyFeature: true, potential: true });
  const potentialRoutes = (user, permission) => grants(user, permission, { anyFeature: true, potential: true, routes: true });

  function whatIf({ units = null, roles: list = null } = {}) {
    const next = createAccess(appConfig, { features, lockedPermissions, twoFactorExempt, twoFactorEveryone });
    next.useOrg({ units: units || tree.list, roles: list || [...roles.values()] });
    next.useHolds(heldUntil);
    return next;
  }

  const permissions = (user) => P.PERMISSIONS.map((p) => p.key).filter((k) => grants(user, k).length > 0);
  const heldPermissions = (user) => P.PERMISSIONS.map((p) => p.key).filter((k) => grants(user, k, { anyFeature: true }).length > 0);
  const coversAll = (user, permission = 'staff.requests') => grants(user, permission).includes(tree.rootId);

  function require(user, permission, target) {
    if (can(user, permission, target)) return;
    const code = permission.startsWith('admin.') ? 'admin_only'
      : permission === 'staff.content' && can(user, 'staff.requests') ? 'all_faculties_only'
        : 'staff_only';
    throw new HttpError(403, code);
  }

  function requireAny(user, list) {
    if (list.some((p) => can(user, p))) return;
    require(user, list[0]);
  }

  const inScope = (user, student) => can(user, 'staff.requests', { orgUnitId: (student && student.orgUnitId) || '' });

  function requireRequest(user, request, { act = false } = {}) {
    require(user, 'staff.requests');
    if (!request || !inScope(user, request.student)) throw new HttpError(404, 'not_found');
    if (act && request.userId === user.id) throw new HttpError(403, 'own_request');
  }

  function homePath(user) {
    if (can(user, 'admin.settings')) return '/console';
    if (can(user, 'staff.requests') || can(user, 'staff.content')) return '/staff';
    if (can(user, 'sign.requests')) return '/teacher';
    return '/home';
  }

  function siteUnit(site) {
    if (!site) return null;
    return tree.bySiteCode(site.code) || tree.byName(site.faculty && site.faculty.th, ['faculty', 'department', 'program'])
      || tree.byName(site.faculty && site.faculty.en, ['faculty', 'department', 'program']);
  }

  function canEditSite(user, site) {
    if (!can(user, 'faculty.site')) return false;
    if (can(user, 'site.edit')) return true;
    const unit = siteUnit(site);
    return can(user, 'faculty.site', { unitId: unit ? unit.id : tree.rootId });
  }

  const canEditFaculty = (user, facultyName) => canEditSite(user, { code: '', faculty: { th: facultyName } });

  const isSignerOf = (user, request) => can(user, 'sign.requests')
    && Boolean(request) && (request.signers || []).some((s) => s.userId === user.id);

  const roleIdsOf = (user) => [...new Set(assignmentsOf(user).map((a) => a && a.roleId).filter(Boolean))];

  const privilegedRole = (id) => [...rolePermissions(id)].some((key) => P.PRIVILEGED.has(key));
  const ownTwoFactor = (id) => twoFactorRoles.has(id) || Boolean((roles.get(id) || {}).requireTwoFactor);
  const ownIdle = (id) => [Number(idleByRole[id]), Number((roles.get(id) || {}).idleMinutes)].filter((n) => n > 0);
  const roleTwoFactor = (id) => ownTwoFactor(id) || (privilegedRole(id) && ownTwoFactor('admin'));
  function roleIdle(id) {
    const values = ownIdle(id);
    if (privilegedRole(id)) values.push(...ownIdle('admin'));
    return values.length ? Math.min(...values) : 0;
  }

  function twoFactorRequired(user) {
    if (!user) return false;
    if (typeof twoFactorExempt === 'function' && twoFactorExempt(user)) return false;
    if (typeof twoFactorEveryone === 'function' && twoFactorEveryone()) return true;
    return roleIdsOf(user).some(roleTwoFactor);
  }
  const needsTwoFactorSetup = (user) => twoFactorRequired(user) && !(user.twoFactor && user.twoFactor.enabled);

  function idleMinutes(user) {
    const values = roleIdsOf(user).map(roleIdle).filter((n) => n > 0);
    return values.length ? Math.min(...values) : 0;
  }

  const isWorkingAdmin = (user) => Boolean(user) && user.active !== false
    && assignmentsOf(user).some((a) => a && a.roleId === 'admin' && a.scopeUnitId === tree.rootId);

  const grantsAdmin = (roleId) => [...rolePermissions(roleId)].some(P.isAdminPermission);
  const holdsRole = (user, roleId) => roleIdsOf(user).includes(roleId);
  const holdsAdminRights = (user) => assignmentsOf(user).some((a) => a && grantsAdmin(a.roleId));
  const holdsPrivileged = (user) => assignmentsOf(user).some((a) => a && [...rolePermissions(a.roleId)].some((key) => P.PRIVILEGED.has(key)));
  function holdsOver(user, permission, scopeUnitId) {
    const scopes = grants(user, permission, { anyFeature: true });
    if (P.ADMIN_OVERSEES.has(permission) && user && user.active !== false && !locked.has(permission)) {
      for (const a of assignmentsOf(user)) if (a && a.roleId === 'admin' && scopeUsable(a.scopeUnitId)) scopes.push(a.scopeUnitId);
    }
    if (scopeUnitId === null) return scopes.length > 0;
    return scopes.some((s) => s !== null && (s === tree.rootId || tree.covers(s, scopeUnitId)));
  }

  function unheldRights(user, assignments) {
    const out = new Set();
    for (const a of assignments) {
      if (!a) continue;
      for (const key of rolePermissions(a.roleId)) {
        if (P.PRIVILEGED.has(key) && !holdsOver(user, key, a.scopeUnitId)) out.add(key);
      }
    }
    return [...out];
  }

  function confirms(user, permission, scopeUnitId) {
    if (!user || user.active === false || !P.KEYS.has(permission)) return false;
    if (P.PROTECTED.has(permission) && isHeld(user)) return false;
    const scopes = grants(user, permission, { anyFeature: true }).filter((s) => s !== null);
    if (!scopes.length) return false;
    if (permissionOn(permission) && !can(user, permission, scopeUnitId === null ? undefined : { unitId: scopeUnitId })) return false;
    return scopeUnitId === null || scopes.some((s) => s === tree.rootId || tree.covers(s, scopeUnitId));
  }

  const canManageAccount = (user, target) => can(user, 'admin.users') && (!holdsAdminRights(target) || can(user, 'admin.roles'))
    && !unheldRights(user, assignmentsOf(target)).length;
  const is = {
    teacher: (user) => Boolean(user) && grants({ ...user, active: true }, 'sign.requests', { anyFeature: true }).length > 0,
    student: (user) => holdsRole(user, 'student'),
  };

  return {
    permissions, heldPermissions, permissionOn, featureOn, can, require, requireAny, inScope, requireRequest, homePath, canEditFaculty, canEditSite, coversAll, isSignerOf,
    adminCanHandleRequests, twoFactorRequired, needsTwoFactorSetup, scopeUnits, idleMinutes, roleTwoFactor, roleIdle, assignmentsOf, isWorkingAdmin,
    grantsAdmin, rolePermissions, useOrg, reload, unitOf, holdsRole, is, roleIdsOf, holdsAdminRights, holdsPrivileged, canManageAccount, holdsOver, unheldRights,
    scopesHeld, whatIf, useHolds, isHeld, heldUntil: (user) => (user ? heldUntil(user) : 0), withheldOf, confirms,
    potentialScopes, potentialRoutes, confirmedOf, confirmedFor, tokenOf,
    tree: () => tree,
    roles: () => [...roles.values()],
    role: (id) => roles.get(id) || null,
    loaded: () => loaded,
  };
}

module.exports = { createAccess, facultyKey, ROLES };
