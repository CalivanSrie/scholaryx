'use strict';

const { HttpError, str } = require('../lib/http');
const P = require('../lib/permissions');
const { KINDS, FACULTY_SUBTYPES, newUnitId, cleanAssignments, sameAssignments } = require('../lib/org');
const { createRoleAssign } = require('../lib/role-assign');
const { invalid } = require('../lib/account-rules');
const { createUnitRules, cleanName } = require('../lib/org-rules');
const { nameMissing, pick, requiredLang } = require('../lib/languages');
const selfGrant = require('../lib/records/self-grant');
const { followSubject } = require('../lib/workflow/follow');
const grants = require('../lib/grants');
const { givesPrivileged, dropKnownSecrets, dropForHolders } = require('../lib/known-secrets');
const { ANY, LANG, rejectUnknown, assertGrantable, assertRolesGrantable, assertCanManage, assertCanChangeRole, assertUnitKeepsRights } = require('../lib/admin-guard');

const MAX_IDLE = 1440;
const MIN_IDLE = 5;
const ROLE_SHAPE = { id: ANY, name: LANG, permissions: ANY, requireTwoFactor: ANY, idleMinutes: ANY };
const PREVIEW_SHAPE = { userId: ANY, roles: ANY, orgUnitId: ANY, roleId: ANY, permissions: ANY, role: ANY, faculty: ANY, staffFaculties: ANY, allFaculties: ANY };

const has = (body, key) => Object.prototype.hasOwnProperty.call(body, key);

function register(route, ctx) {
  const { db, auth, settings, access, facultySites, mail = null, secondAdmin = null } = ctx;
  const roleAssign = createRoleAssign({ db, access, settings, auth, mail });
  const log = (user, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  const { sites, readUnit } = createUnitRules({ access, facultySites, settings });
  const tree = () => access.tree();
  const unitView = (u) => ({ ...u });
  const roleView = (r) => ({
    id: r.id, name: r.name, builtIn: r.builtIn === true, requireTwoFactor: access.roleTwoFactor(r.id), idleMinutes: access.roleIdle(r.id),
    permissions: [...access.rolePermissions(r.id)].filter(access.permissionOn).sort((a, b) => P.PERMISSIONS.findIndex((p) => p.key === a) - P.PERMISSIONS.findIndex((p) => p.key === b)),
    locked: r.id === 'admin', grantsAdmin: access.grantsAdmin(r.id),
  });
  const registry = () => P.PERMISSIONS.filter((p) => access.permissionOn(p.key) && !p.adminRoleOnly).map((p) => ({ ...p, name: { ...p.name } }));
  const keepHidden = (list, current) => P.cleanPermissions([
    ...list.filter(access.permissionOn),
    ...P.cleanPermissions(current ? current.permissions : []).filter((k) => !access.permissionOn(k)),
  ]);
  const reload = () => access.reload(db);
  const grantsOf = () => grants.attach(ctx);
  const exclusively = (check, write) => selfGrant.serial(db, async () => {
    await reload();
    await check();
    const out = await write();
    await reload();
    return out;
  });
  const conflict = (err, map) => {
    if (err.code === 'SCX_CONFLICT') throw new HttpError(409, map[err.field] || 'in_use');
    throw err;
  };

  route('GET', '/api/admin/permissions', async ({ user }) => {
    access.requireAny(user, ['admin.roles', 'admin.users']);
    return { permissions: registry(), groups: P.GROUPS };
  }, { feature: 'accounts' });

  route('GET', '/api/admin/org-units', async ({ user }) => {
    access.requireAny(user, ['admin.org', 'admin.users', 'admin.roles']);
    const folder = ((settings.get().sitePages || {}).folder) || 'edu';
    return {
      units: tree().list.map(unitView),
      rootId: tree().rootId,
      kinds: KINDS,
      subtypes: FACULTY_SUBTYPES,
      sites: sites().map((s) => ({ code: s.code, name: s.faculty, path: `/${folder}/${s.code}/` })),
      canEdit: access.can(user, 'admin.org'),
    };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/org-units', async ({ req, res, user, body }) => {
    access.require(user, 'admin.org');
    const unit = readUnit(body);
    if (unit.siteCode) await roleAssign.prove(req, user, body);
    let made;
    try {
      made = await db.createOrgUnit({ id: newUnitId(), ...unit, active: true, sort: unit.sort || 0 });
    } catch (err) {
      conflict(err, { code: 'code_taken', university: 'one_university', id: 'try_again' });
    }
    await reload();
    log(user, { action: 'org_unit_created', name: `${made.kind} ${made.code} (${pick(made.name, requiredLang(settings), settings)})` });
    res.statusCode = 201;
    return { unit: unitView(made) };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/org-units/:id', async ({ req, user, params, body }) => {
    access.require(user, 'admin.org');
    const current = tree().byId.get(params.id);
    if (!current || !access.loaded()) throw new HttpError(404, 'not_found');
    const patch = readUnit(body, current);
    const before = { ...current, parentId: current.parentId || null, active: current.active !== false, siteCode: current.siteCode || '', subtype: current.subtype || '' };
    const mayChange = async (by = user) => {
      await selfGrant.assertUnitChange({ db, access, user: by, id: current.id, patch });
      await assertUnitKeepsRights(db, access, by, current.id, patch);
    };
    await mayChange();
    if (Object.keys(patch).some((k) => k !== 'sort' && JSON.stringify(patch[k]) !== JSON.stringify(before[k]))) await roleAssign.prove(req, user, body);
    let widening = null;
    let saved;
    try {
      saved = await exclusively(async () => {
        readUnit(body, tree().byId.get(current.id) || current);
        await mayChange((await db.findUserById(user.id)) || { ...user, active: false });
      }, async () => {
        widening = await grantsOf().planUnit(user, current.id, patch);
        return widening ? current : db.updateOrgUnit(current.id, patch);
      });
    } catch (err) {
      conflict(err, { code: 'code_taken' });
    }
    if (widening) {
      const waiting = await grantsOf().askUnit(user, current.id, patch, widening);
      log(user, { action: 'org_unit_change_waiting', name: `${current.code}: ${Object.keys(patch).join(', ')}` });
      return { unit: unitView(current), grant: { waiting, unit: true } };
    }
    if (!saved) throw new HttpError(404, 'not_found');
    const changes = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(current[k] === undefined ? null : current[k]));
    if (changes.length) log(user, { action: 'org_unit_updated', name: `${current.code}: ${changes.map((k) => `${k} ${JSON.stringify(current[k] ?? null)} → ${JSON.stringify(patch[k])}`).join('; ')}` });
    return { unit: unitView(saved) };
  }, { feature: 'accounts' });

  route('DELETE', '/api/admin/org-units/:id', async ({ req, user, params, body }) => {
    access.require(user, 'admin.org');
    const current = tree().byId.get(params.id);
    if (!current || !access.loaded()) throw new HttpError(404, 'not_found');
    if (current.id === tree().rootId) throw new HttpError(409, 'in_use');
    const mayDelete = () => selfGrant.assertUnitChange({ db, access, user, id: current.id, patch: null });
    await mayDelete();
    await roleAssign.prove(req, user, body);
    try {
      await exclusively(mayDelete, () => db.deleteOrgUnit(current.id));
    } catch (err) {
      conflict(err, { in_use: 'in_use', api_keys: 'unit_has_api_keys' });
    }
    log(user, { action: 'org_unit_deleted', name: `${current.kind} ${current.code} (${pick(current.name, requiredLang(settings), settings)})` });
    return { ok: true };
  }, { feature: 'accounts' });

  route('GET', '/api/admin/roles', async ({ user }) => {
    access.requireAny(user, ['admin.roles', 'admin.users']);
    return { roles: access.roles().map(roleView), permissions: registry(), fixedPermissions: P.PERMISSIONS.filter((p) => p.adminRoleOnly && access.permissionOn(p.key)).map((p) => ({ key: p.key, name: { ...p.name } })), groups: P.GROUPS, canEdit: access.can(user, 'admin.roles') };
  }, { feature: 'accounts' });

  function readRole(body, current = null) {
    const fields = {};
    const out = {};
    if (!current) {
      out.id = str(body.id, 40).toLowerCase();
      if (!P.ROLE_ID.test(out.id)) fields.id = 'invalid';
      else if (access.role(out.id)) fields.id = 'taken';
    }
    if (!current || has(body, 'name')) {
      out.name = cleanName(body.name);
      if (nameMissing(out.name, settings)) fields.name = 'required';
    }
    if (!current || has(body, 'permissions')) {
      if (!Array.isArray(body.permissions) || body.permissions.some((k) => typeof k !== 'string' || !P.KEYS.has(k))) fields.permissions = 'invalid';
      else out.permissions = P.cleanPermissions(body.permissions);
    }
    if (!current || has(body, 'requireTwoFactor')) out.requireTwoFactor = body.requireTwoFactor === true;
    if (!current || has(body, 'idleMinutes')) {
      const n = body.idleMinutes === undefined || body.idleMinutes === null ? 0 : typeof body.idleMinutes === 'number' ? body.idleMinutes : NaN;
      if (!Number.isInteger(n) || n < 0 || n > MAX_IDLE || (n > 0 && n < MIN_IDLE)) fields.idleMinutes = 'invalid';
      else out.idleMinutes = n;
    }
    if (Object.keys(fields).length) throw invalid(fields);
    return out;
  }

  route('POST', '/api/admin/roles', async ({ req, res, user, body }) => {
    access.require(user, 'admin.roles');
    rejectUnknown(body, ROLE_SHAPE, { code: 'invalid_fields' });
    const role = readRole(body);
    role.permissions = keepHidden(role.permissions, null);
    const mayCreate = async () => {
      assertGrantable(access, user, role.permissions);
      await selfGrant.assertRoleChange({ db, access, user, role });
    };
    await mayCreate();
    await roleAssign.prove(req, user, body);
    let made;
    try {
      made = await exclusively(mayCreate, () => db.createRole({ ...role, builtIn: false }));
    } catch (err) {
      conflict(err, { id: 'role_taken' });
    }
    log(user, { action: 'role_created', name: `${made.id}: ${made.permissions.join(', ') || '–'}` });
    res.statusCode = 201;
    return { role: roleView(made) };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/roles/:id', async ({ req, user, params, body }) => {
    access.require(user, 'admin.roles');
    const current = access.role(params.id);
    if (!current) throw new HttpError(404, 'not_found');
    assertCanChangeRole(access, user, current.id);
    rejectUnknown(body, ROLE_SHAPE, { code: 'invalid_fields' });
    const patch = readRole(body, current);
    if (patch.permissions) patch.permissions = keepHidden(patch.permissions, current);
    if (current.id === 'admin' && patch.permissions && JSON.stringify(patch.permissions) !== JSON.stringify(P.cleanPermissions(current.permissions))) throw new HttpError(403, 'role_locked');
    if (current.id === 'admin') delete patch.permissions;
    const mayPatch = async () => {
      if (!patch.permissions) return;
      const had = new Set(access.rolePermissions(current.id));
      assertGrantable(access, user, patch.permissions.filter((k) => !had.has(k)), tree().rootId);
      await selfGrant.assertRoleChange({ db, access, user, role: { id: current.id, permissions: patch.permissions } });
    };
    await mayPatch();
    await roleAssign.prove(req, user, body);
    assertCanChangeRole(access, user, current.id);
    let planned = null;
    const had = new Set(access.rolePermissions(current.id));
    if (secondAdmin && patch.permissions) await secondAdmin.forRoleRights(user, current, patch.permissions.filter((k) => !had.has(k)));
    const own = grantsOf().session(user);
    const saved = await exclusively(async () => {
      assertCanChangeRole(access, user, current.id);
      await mayPatch();
    }, async () => {
      if (patch.permissions) {
        planned = await grantsOf().planRole(user, current.id, [...access.rolePermissions(current.id)], patch.permissions);
        patch.permissions = planned.now;
      }
      const out = await db.updateRole(current.id, patch);
      if (out && planned) {
        await reload();
        await own.applyRole(current.id, planned);
      }
      return out;
    });
    if (!saved) throw new HttpError(404, 'not_found');
    if ([...access.rolePermissions(current.id)].some((k) => P.PRIVILEGED.has(k) && !had.has(k))) await dropForHolders(ctx, current.id, user);
    const members = await own.finish();
    const asked = planned && planned.waiting.length ? { waiting: await grantsOf().askRole(user, current.id, planned), rights: planned.waiting } : null;
    const told = members.first.length || members.waiting ? { members } : null;
    const grant = asked || told ? { ...asked, ...told } : null;
    const changes = Object.keys(patch).filter((k) => JSON.stringify(patch[k]) !== JSON.stringify(current[k]));
    if (changes.length) log(user, { action: 'role_updated', name: `${current.id}: ${changes.map((k) => `${k} ${JSON.stringify(current[k] ?? null)} → ${JSON.stringify(patch[k])}`).join('; ')}` });
    return { role: roleView(saved), ...(grant ? { grant } : {}) };
  }, { feature: 'accounts' });

  route('DELETE', '/api/admin/roles/:id', async ({ req, user, params, body }) => {
    access.require(user, 'admin.roles');
    const current = access.role(params.id);
    if (!current) throw new HttpError(404, 'not_found');
    if (current.builtIn || P.BUILT_IN_IDS.has(current.id)) throw new HttpError(403, 'built_in');
    assertCanChangeRole(access, user, current.id);
    await roleAssign.prove(req, user, body);
    assertCanChangeRole(access, user, current.id);
    let gone;
    try {
      gone = await exclusively(async () => {
        if (!access.role(current.id)) throw new HttpError(404, 'not_found');
        assertCanChangeRole(access, user, current.id);
      }, () => db.deleteRole(current.id));
    } catch (err) {
      conflict(err, { in_use: 'in_use' });
    }
    if (gone === false) throw new HttpError(404, 'not_found');
    log(user, { action: 'role_deleted', name: current.id });
    return { ok: true };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/users/:id/roles', async ({ req, user, params, body }) => {
    access.require(user, 'admin.users');
    if (!access.loaded()) throw new HttpError(404, 'not_available');
    const found = await db.findUserById(params.id);
    if (!found) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, found);
    const target = { ...found, roles: access.assignmentsOf(found).map((a) => ({ ...a })) };
    if (target.id === user.id) throw new HttpError(403, 'cannot_change_self');
    const orgUnitId = typeof body.orgUnitId === 'string' ? body.orgUnitId : '';
    const roles = cleanAssignments(body.roles, { roleExists: (id) => Boolean(access.role(id)), unitExists: (id) => tree().byId.has(id) });
    const fields = {};
    if (!tree().byId.has(orgUnitId)) fields.orgUnitId = 'invalid';
    if (!roles) fields.roles = 'invalid';
    if (Object.keys(fields).length) throw invalid(fields);
    roleAssign.checkAdminGrant(user, target.roles, roles);
    assertRolesGrantable(access, user, roleAssign.addedRoles(target.roles, roles));
    const mayMove = async () => selfGrant.assertAccountChange({ db, access, user, target: (await db.findUserById(target.id)) || found, patch: { orgUnitId, roles } });
    await mayMove();
    await roleAssign.checkAdminsRemain(target, roles, target.active !== false);
    await roleAssign.prove(req, user, body);
    if (secondAdmin) await secondAdmin.forRoles(user, target, roleAssign.addedRoles(target.roles, roles));
    const patch = { orgUnitId, roles, ...roleAssign.legacyFields(roles, orgUnitId, { orgUnitId: target.orgUnitId || null }) };
    const session = grantsOf().session(user);
    const stillThere = () => {
      if (!tree().byId.has(orgUnitId) || roles.some((a) => !access.role(a.roleId) || (a.scopeUnitId !== null && !tree().byId.has(a.scopeUnitId)))) throw invalid({ roles: 'invalid' });
    };
    const saved = await exclusively(async () => {
      stillThere();
      const now = await db.findUserById(target.id);
      if (!now) throw new HttpError(404, 'not_found');
      assertCanManage(access, user, now);
      const held = access.assignmentsOf(now);
      roleAssign.checkAdminGrant(user, held, roles);
      assertRolesGrantable(access, user, roleAssign.addedRoles(held, roles));
      await mayMove();
      await roleAssign.checkAdminsRemain({ ...now, roles: held.map((a) => ({ ...a })) }, roles, now.active !== false);
    }, async () => {
      const fresh = await db.findUserById(target.id);
      if (!fresh) return null;
      const planned = await session.plan(fresh, roles);
      const out = await db.updateUser(target.id, patch);
      return out && session.add(planned, out);
    });
    if (!saved) throw new HttpError(404, 'not_found');
    if (givesPrivileged(access, roleAssign.addedRoles(target.roles, roles))) await dropKnownSecrets(ctx, target.id, user);
    const grant = await session.finish();
    const moved = (target.orgUnitId || null) !== orgUnitId;
    const changed = !sameAssignments(target.roles, roles) || moved;
    if (moved) await followSubject(ctx, target.id);
    if (changed) {
      await auth.endAllSessions(target.id);
      log(user, {
        action: 'user_roles_changed',
        name: `${target.studentId}: ${roleAssign.describe(target.roles)} → ${roleAssign.describe(roles)}; unit ${(tree().byId.get(target.orgUnitId) || {}).code || '–'} → ${tree().byId.get(orgUnitId).code}`,
      });
    }
    const fresh = await db.findUserById(target.id);
    return {
      user: { id: fresh.id, role: fresh.role, orgUnitId: fresh.orgUnitId || null, roles: fresh.roles || [], faculty: fresh.faculty || '', staffFaculties: Array.isArray(fresh.staffFaculties) ? fresh.staffFaculties : null },
      waiting: await grantsOf().waitingFor(fresh),
      grant,
    };
  }, { feature: 'accounts' });

  route('GET', '/api/admin/users/:id/waiting', async ({ user, params }) => {
    access.require(user, 'admin.users');
    const found = await db.findUserById(params.id);
    if (!found) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, found);
    return { waiting: await grantsOf().waitingFor(found) };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/grants/preview', async ({ user, body }) => {
    access.requireAny(user, ['admin.users', 'admin.roles']);
    rejectUnknown(body, PREVIEW_SHAPE, { code: 'invalid_fields', proof: false });
    if (typeof body.roleId === 'string') {
      access.require(user, 'admin.roles');
      const role = access.role(body.roleId);
      if (!role) throw new HttpError(404, 'not_found');
      if (!Array.isArray(body.permissions) || body.permissions.some((k) => typeof k !== 'string' || !P.KEYS.has(k))) throw invalid({ permissions: 'invalid' });
      const planned = await grantsOf().planRole(user, role.id, [...access.rolePermissions(role.id)], P.cleanPermissions(body.permissions));
      return { waits: planned.waiting, first: planned.first, assignments: [] };
    }
    access.require(user, 'admin.users');
    let target = null;
    if (typeof body.userId === 'string' && body.userId) {
      target = await db.findUserById(body.userId);
      if (!target) throw new HttpError(404, 'not_found');
      assertCanManage(access, user, target);
    }
    let roles;
    if (body.roles !== undefined) {
      roles = cleanAssignments(body.roles, { roleExists: (id) => Boolean(access.role(id)), unitExists: (id) => tree().byId.has(id) });
      if (!roles) throw invalid({ roles: 'invalid' });
    } else {
      const role = P.LEGACY_ROLES.includes(body.role) ? body.role : '';
      if (!role) throw invalid({ role: 'required' });
      const staffFaculties = body.allFaculties === true || !Array.isArray(body.staffFaculties) ? null : body.staffFaculties.filter((f) => typeof f === 'string').slice(0, 50);
      roles = roleAssign.plannedRoles({ role, faculty: typeof body.faculty === 'string' ? body.faculty.slice(0, 120) : '', staffFaculties }, user);
    }
    const planned = await grantsOf().session(user).plan(target, roles);
    const waits = [...new Set(planned.ask.flatMap((e) => e.rights))];
    return { waits, first: planned.first, assignments: planned.ask.map((e) => ({ roleId: e.roleId, scopeUnitId: e.scopeUnitId, rights: e.rights })) };
  }, { feature: 'accounts' });
}

module.exports = { register };
