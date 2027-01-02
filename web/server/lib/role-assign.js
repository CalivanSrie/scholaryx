'use strict';

const { HttpError } = require('./http');
const { createProof } = require('./proof');
const P = require('./permissions');
const { facultyKey, newUnitId, unitName, sameAssignments, legacyAssignments } = require('./org');

const { givesRecords } = require('./records/self-grant');

const PLAIN_ROLES = new Set(['student', 'teacher']);
const MAX_ADMINS_LISTED = 100000;

function createRoleAssign({ db, access, settings, auth, mail = null }) {
  const audit = (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  let proof = null;
  const proofNow = () => {
    proof = proof || createProof({ db, auth, mail, audit, access });
    return proof;
  };
  const prove = (req, user, body) => proofNow().prove(req, user, body || {});
  const proveBoth = (req, user, body) => proofNow().proveBoth(req, user, body || {});

  function mainCampus() {
    const tree = access.tree();
    const campuses = tree.list.filter((u) => u.kind === 'campus' && u.parentId === tree.rootId);
    return campuses.find((u) => u.code === 'main' && u.active !== false) || campuses.find((u) => u.active !== false) || null;
  }

  async function freeCode() {
    const used = new Set(access.tree().list.map((u) => u.code));
    for (let n = 1; ; n += 1) if (!used.has(`faculty-${n}`)) return `faculty-${n}`;
  }

  async function unitForFaculty(name, { create = false } = {}) {
    const clean = String(name || '').normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!facultyKey(clean)) return null;
    const found = access.tree().byName(clean);
    if (found) return found.id;
    if (!create) return null;
    const campus = mainCampus();
    if (!campus || typeof db.createOrgUnit !== 'function') return null;
    for (let tries = 0; tries < 5; tries += 1) {
      try {
        const made = await db.createOrgUnit({
          id: newUnitId(), kind: 'faculty', parentId: campus.id, code: await freeCode(), name: { en: clean, th: clean },
          subtype: 'faculty', siteCode: '', active: true, sort: access.tree().list.filter((u) => u.kind === 'faculty').length + 1,
        });
        await access.reload(db);
        return made.id;
      } catch (err) {
        if (err.code !== 'SCX_CONFLICT') throw err;
        await access.reload(db);
        const again = access.tree().byName(clean);
        if (again) return again.id;
      }
    }
    return null;
  }

  async function fromLegacy({ role, faculty, staffFaculties }, user) {
    const create = Boolean(user) && access.can(user, 'admin.org');
    const rootId = access.tree().rootId;
    const home = (await unitForFaculty(faculty, { create })) || rootId;
    if (role === 'student' || role === 'teacher') return { orgUnitId: home, roles: [{ roleId: role, scopeUnitId: home }] };
    if (role === 'admin') {
      const roles = [{ roleId: 'admin', scopeUnitId: rootId }];
      return { orgUnitId: home, roles };
    }
    if (!Array.isArray(staffFaculties)) return { orgUnitId: home, roles: [{ roleId: 'staff', scopeUnitId: rootId }] };
    const ids = [];
    for (const f of staffFaculties) {
      const id = await unitForFaculty(f, { create });
      if (id && !ids.includes(id)) ids.push(id);
    }
    return { orgUnitId: home, roles: ids.length ? ids.map((id) => ({ roleId: 'staff', scopeUnitId: id })) : [{ roleId: 'staff', scopeUnitId: null }] };
  }

  function isLegacyShaped(target) {
    const legacy = legacyAssignments(target, access.tree());
    return sameAssignments(access.assignmentsOf(target), legacy.roles) && (!target.orgUnitId || target.orgUnitId === legacy.orgUnitId);
  }

  function describe(list) {
    const tree = access.tree();
    if (!list || !list.length) return '–';
    return list.map((a) => `${a.roleId}@${a.scopeUnitId === null ? '–' : tree.byId.has(a.scopeUnitId) ? tree.byId.get(a.scopeUnitId).code : a.scopeUnitId}`).join(', ');
  }

  function plannedRoles({ role, faculty, staffFaculties }, user) {
    const tree = access.tree();
    const { roles } = legacyAssignments({ role, faculty, staffFaculties }, tree);
    const makesFaculty = role === 'staff' && Array.isArray(staffFaculties) && staffFaculties.some((f) => !tree.byName(f)) && access.can(user, 'admin.org');
    return makesFaculty ? [...roles, { roleId: role, scopeUnitId: tree.rootId }] : roles;
  }

  function plannedUnit({ faculty }, user) {
    const tree = access.tree();
    const found = tree.byName(faculty);
    if (found) return found.id;
    const campus = facultyKey(faculty) && user && access.can(user, 'admin.org') ? mainCampus() : null;
    return campus ? campus.id : tree.rootId;
  }

  function addedRoles(before, after) {
    const key = (a) => `${a.roleId}|${a.scopeUnitId}`;
    const was = new Set((before || []).map(key));
    return (after || []).filter((a) => !was.has(key(a)));
  }

  const touchesAdmin = (before, after) => {
    const changed = [...addedRoles(after, before), ...addedRoles(before, after)];
    return changed.some((a) => access.grantsAdmin(a.roleId));
  };

  function checkAdminGrant(user, before, after) {
    if (touchesAdmin(before, after) && !access.can(user, 'admin.roles')) throw new HttpError(403, 'admin_roles_only');
  }

  async function checkAdminsRemain(target, after, activeAfter) {
    if (!access.isWorkingAdmin(target)) return;
    if (activeAfter && access.isWorkingAdmin({ ...target, orgUnitId: target.orgUnitId || access.tree().rootId, roles: after, active: true })) return;
    const others = (await db.listUsers({ roleId: 'admin', active: true, limit: MAX_ADMINS_LISTED }))
      .filter((u) => u.id !== target.id && access.isWorkingAdmin(u));
    if (!others.length) throw new HttpError(409, 'last_admin');
  }

  function legacyFields(assignments, orgUnitId, current) {
    const tree = access.tree();
    const staffLike = assignments.filter((a) => access.rolePermissions(a.roleId).has('staff.requests'));
    let staffFaculties = null;
    if (staffLike.length && !staffLike.some((a) => a.scopeUnitId === tree.rootId)) {
      staffFaculties = [...new Set(staffLike.filter((a) => a.scopeUnitId && tree.byId.has(a.scopeUnitId)).map((a) => unitName(tree.byId.get(a.scopeUnitId))))];
    }
    const out = { role: P.primaryRole(assignments.map((a) => a.roleId)), staffFaculties };
    if (orgUnitId !== current.orgUnitId) {
      const faculty = tree.facultyOf(orgUnitId);
      out.faculty = faculty ? unitName(faculty) : '';
    }
    return out;
  }

  const needsProofToCreate = (role) => !PLAIN_ROLES.has(role) || givesRecords(access, [{ roleId: role }]);

  return {
    prove, proveBoth, unitForFaculty, fromLegacy, plannedRoles, plannedUnit, addedRoles, isLegacyShaped, describe, checkAdminGrant, checkAdminsRemain, legacyFields, sameAssignments, needsProofToCreate,
  };
}

module.exports = { createRoleAssign };
