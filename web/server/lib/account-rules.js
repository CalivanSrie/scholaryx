'use strict';

const { HttpError, str } = require('./http');
const { hashPassword, temporaryPassword } = require('./password');
const { ROLES } = require('./access');
const { teachingFrom, nameKey } = require('./teaching');
const { createRoleAssign } = require('./role-assign');
const { invitesFor } = require('./invites');
const { noteSecret } = require('./known-secrets');
const { assertRolesGrantable } = require('./admin-guard');
const grants = require('./grants');
const selfGrant = require('./records/self-grant');
const appEvents = require('./events');
const { unsafe } = require('./plain-text');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STUDENT_ID = /^[A-Za-z0-9-]{3,32}$/;
const MAX_FACULTIES = 50;

function invalid(fields) {
  const err = new HttpError(400, 'invalid_fields');
  err.fields = fields;
  return err;
}

function createAccountRules({ db, auth, settings, access, mail = null }) {
  const roleAssign = createRoleAssign({ db, access, settings, auth, mail });
  const invites = invitesFor({ db, settings, mail });
  const handlesRequests = (role) => role === 'staff' || (role === 'admin' && access.adminCanHandleRequests);

  function facultiesFrom(body, role) {
    if (!handlesRequests(role)) return null;
    if (body.allFaculties === true) return null;
    const list = Array.isArray(body.staffFaculties) ? body.staffFaculties : [];
    const clean = [...new Set(list.map((f) => str(f, 120)).filter(Boolean))];
    if (!clean.length) throw invalid({ staffFaculties: 'required' });
    if (clean.length > MAX_FACULTIES) throw invalid({ staffFaculties: 'too_many' });
    return clean;
  }

  function readNew(body) {
    const account = {
      studentId: str(body.studentId, 32),
      email: str(body.email, 254).toLowerCase(),
      name: str(body.name, 120),
      faculty: str(body.faculty, 120),
      facultyEn: str(body.facultyEn, 120),
      role: ROLES.includes(body.role) ? body.role : '',
    };
    const fields = {};
    if (!STUDENT_ID.test(account.studentId)) fields.studentId = 'invalid';
    if (!EMAIL.test(account.email)) fields.email = 'invalid';
    if (!account.name) fields.name = 'required';
    else if (unsafe(account.name)) fields.name = 'invalid';
    if (!account.role) fields.role = 'required';
    if (Object.keys(fields).length) throw invalid(fields);
    account.staffFaculties = facultiesFrom(body, account.role);
    account.teaching = account.role === 'teacher' ? teachingFrom(body.teaching, { faculty: account.faculty }) : null;
    return account;
  }

  async function teachers() {
    return db.listUsers({ role: 'teacher', limit: 5000 });
  }

  async function sameNameTeacher(name, exceptId, list = null) {
    const key = nameKey(name);
    if (!key) return null;
    return (list || await teachers()).find((t) => t.id !== exceptId && nameKey(t.name) === key) || null;
  }

  function similarName(other) {
    const err = new HttpError(409, 'similar_name');
    err.detail = `${other.name} (${other.studentId}${other.faculty ? `, ${other.faculty}` : ''})`;
    return err;
  }

  function assertMayGrant(user, account) {
    if (access.grantsAdmin(account.role) && !access.can(user, 'admin.roles')) throw new HttpError(403, 'admin_roles_only');
    assertRolesGrantable(access, user, roleAssign.plannedRoles(account, user));
  }

  const needsProof = (role) => roleAssign.needsProofToCreate(role);

  async function newSecret() {
    const password = temporaryPassword();
    return { password, hash: await hashPassword(password) };
  }

  async function assertFree(account) {
    if (await db.findUserByLogin(account.studentId)) throw new HttpError(409, 'student_id_taken');
    if (await db.findUserByLogin(account.email)) throw new HttpError(409, 'email_taken');
  }

  async function create(account, user, { invite = false, secret = null, session = null } = {}) {
    access.require(user, 'admin.users');
    assertMayGrant(user, account);
    const assigned = await roleAssign.fromLegacy({ role: account.role, faculty: account.faculty, staffFaculties: account.staffFaculties }, user);
    const own = session || grants.attach({ db, settings, access, mail }).session(user);
    const password = invite ? '' : secret ? secret.password : temporaryPassword();
    const passwordHash = invite ? '' : secret ? secret.hash : await hashPassword(password);
    let created;
    try {
      created = await selfGrant.serial(db, async () => {
        await access.reload(db);
        const maker = await db.findUserById(user.id);
        access.require(maker, 'admin.users');
        assertMayGrant(maker, account);
        if (assigned.roles.some((a) => a && !access.role(a.roleId))) throw invalid({ role: 'invalid' });
        const planned = await own.plan(null, assigned.roles);
        const made = await db.createUser({
          studentId: account.studentId,
          email: account.email,
          name: account.name,
          faculty: account.faculty,
          facultyEn: account.facultyEn || '',
          role: account.role,
          staffFaculties: account.staffFaculties,
          teaching: account.teaching,
          orgUnitId: assigned.orgUnitId,
          roles: assigned.roles,
          passwordHash,
          mustChangePassword: !invite,
        });
        return own.add(planned, made);
      });
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw new HttpError(409, err.field === 'email' ? 'email_taken' : 'student_id_taken');
      throw err;
    }
    if (!invite && created) await noteSecret(settings, created.id, user, passwordHash);
    settings.audit({ action: 'user_created', name: `${account.studentId} (${account.role})`, by: user.id, byName: user.name });
    if (created) appEvents.emit('account.created', { userId: created.id, kind: appEvents.accountKind(created) });
    const grant = session ? null : await own.finish();
    return { created, password, grant };
  }

  return {
    roleAssign, invites, handlesRequests, facultiesFrom, readNew, teachers, sameNameTeacher, similarName, assertMayGrant, needsProof, assertFree, newSecret, create,
  };
}

module.exports = { createAccountRules, invalid, EMAIL, STUDENT_ID, MAX_FACULTIES };
