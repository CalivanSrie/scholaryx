'use strict';

/**
 * Account management for admins (permission admin.users).
 *   - add accounts (a temporary password is made and shown once; it must be changed at first sign-in)
 *   - change name, email, faculty, role, the faculties a staff account covers, turn accounts off or on
 *   - reset a password (a one-time link to the person; without email a temporary password, shown once); this also removes the person's passkeys and
 *     ends any "forgot password" link still out
 *   - see how many passkeys (fingerprint/face sign-in) each person has, and remove them all
 * Guards: nobody changes their own role or turns themselves off; the last working admin cannot be
 * removed; changes to access sign the person out everywhere. Every change goes to the change history.
 * Needs db.listUsers, db.updateUser and db.listFaculties (server/db/CONTRACT.md).
 */

const crypto = require('node:crypto');
const { HttpError, str } = require('../lib/http');
const { hashPassword, temporaryPassword } = require('../lib/password');
const { ROLES } = require('../lib/access');
const { teachingFrom } = require('../lib/teaching');
const { isPasskeyReady, removeAllPasskeys, passkeyCounts } = require('./passkey');
const { forgetResetLinks } = require('./reset');
const { facultyKey, facultyNames } = require('../lib/org');
const { createAccountRules, invalid, EMAIL } = require('../lib/account-rules');
const { assertRolesGrantable, assertCanManage } = require('../lib/admin-guard');
const selfGrant = require('../lib/records/self-grant');
const { followSubject } = require('../lib/workflow/follow');
const { holdBefore } = require('../lib/protected-holds');
const grants = require('../lib/grants');
const { unsafe } = require('../lib/plain-text');
const { givesPrivileged, dropKnownSecrets, noteSecret } = require('../lib/known-secrets');
const appEvents = require('../lib/events');

/** `passkeys`: how many the person has, or undefined while fingerprint/face sign-in is off. */
function adminView(u, passkeys, withheld = [], tree = null) {
  return {
    id: u.id,
    studentId: u.studentId,
    email: u.email,
    name: u.name,
    faculty: u.faculty || '',
    facultyEn: u.facultyEn || '',
    facultyName: facultyNames(u, tree),
    role: u.role,
    active: u.active !== false,
    staffFaculties: Array.isArray(u.staffFaculties) ? u.staffFaculties : null,
    teaching: u.role === 'teacher' ? (u.teaching || { faculties: [u.faculty].filter(Boolean), department: '' }) : null,
    advisorId: u.advisorId || null,
    orgUnitId: u.orgUnitId || null,
    roles: Array.isArray(u.roles) ? u.roles : [],
    withheld: withheld.map((w) => ({ roleId: w.roleId, scopeUnitId: w.scopeUnitId === undefined ? null : w.scopeUnitId, rights: w.rights, caseId: null })),
    mustChangePassword: u.mustChangePassword === true,
    hasPassword: Boolean(u.passwordHash),
    invitedAt: u.invitedAt || null,
    twoFactor: Boolean(u.twoFactor && u.twoFactor.enabled),
    ...(passkeys === undefined ? {} : { passkeys }),
    createdAt: u.createdAt,
  };
}

function register(route, ctx) {
  const { db, auth, settings, access, mail = null, demoGuard = null, secondAdmin = null } = ctx;
  const rules = createAccountRules({ db, auth, settings, access, mail });
  const { roleAssign, invites, facultiesFrom, sameNameTeacher, similarName } = rules;
  const supported = () => ['listUsers', 'updateUser', 'listFaculties'].every((m) => typeof db[m] === 'function');
  const guard = (user) => {
    access.require(user, 'admin.users');
    if (!supported()) throw new HttpError(404, 'not_available');
  };
  const log = (user, entry) => settings.audit({ ...entry, by: user.id, byName: user.name });
  const tellChange = (person, what, details) => {
    if (mail && typeof mail.signInChanged === 'function') mail.signInChanged(person, what, details);
  };
  /** People as the admin screen shows them, with their passkey count while passkeys are on. */
  const marked = (u, view) => (demoGuard && demoGuard.isProtected(u) ? { ...view, demoAccount: true } : view);
  const stillManaged = async (user, id) => {
    const fresh = await db.findUserById(id);
    if (!fresh) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, fresh);
    return fresh;
  };
  const withheldOf = (u) => (typeof access.withheldOf === 'function' ? access.withheldOf(u) : []);
  async function viewsOf(list) {
    const tree = typeof access.tree === 'function' ? access.tree() : null;
    const ssoOn = !ctx.features || typeof ctx.features.on !== 'function' || ctx.features.on('sso');
    const view = (u, passkeys) => marked(u, { ...adminView(u, passkeys, withheldOf(u), tree), twoFactorRequired: access.twoFactorRequired(u), ...(invites.resetReady(u) ? { resetByLink: true } : {}), ...(ssoOn && u.ssoSubject ? { universityAccount: true } : {}) });
    if (!isPasskeyReady(db, settings)) return list.map((u) => view(u, undefined));
    const counts = await passkeyCounts(db, list.map((u) => u.id));
    return list.map((u) => view(u, counts[u.id] || 0));
  }

  async function activeAdmins() {
    return (await db.listUsers({ roleId: 'admin', active: true, limit: 100000 })).filter((u) => access.isWorkingAdmin(u));
  }

  route('GET', '/api/admin/users', async ({ user, query }) => {
    guard(user);
    const role = str(query.get('role'), 10);
    const state = str(query.get('state'), 10);
    const roleId = str(query.get('roleId'), 40);
    const unit = str(query.get('unit'), 64);
    const q = str(query.get('q'), 100).trim();
    const pending = state === 'two_factor';
    const shown = q ? 20 : 300;
    const users = await db.listUsers({
      q,
      strict: Boolean(q),
      role: ROLES.includes(role) ? role : '',
      roleId: roleId && access.role(roleId) ? roleId : '',
      orgUnitId: unit && access.tree().byId.has(unit) ? unit : undefined,
      active: state === 'active' || pending ? true : state === 'off' ? false : undefined,
      limit: pending ? 50000 : shown,
    });
    return {
      users: await viewsOf(pending ? users.filter((u) => access.needsTwoFactorSetup(u)).slice(0, shown) : users),
      faculties: await db.listFaculties(),
      adminCanHandleRequests: access.adminCanHandleRequests,
      canInvite: invites.ready(),
    };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/users', async ({ req, res, user, body }) => {
    guard(user);
    const account = rules.readNew(body);
    if (account.role === 'teacher' && body.confirmSameName !== true) {
      const other = await sameNameTeacher(account.name);
      if (other) throw similarName(other);
    }
    rules.assertMayGrant(user, account);
    if (rules.needsProof(account.role)) await roleAssign.prove(req, user, body);
    const invite = body.invite === true;
    if (invite) invites.assertCanSend(user);
    await rules.assertFree(account);
    if (secondAdmin) await secondAdmin.forRoles(user, account, roleAssign.plannedRoles(account, user));
    const { created, password, grant } = await rules.create(account, user, { invite });
    res.statusCode = 201;
    if (invite) return { user: (await viewsOf([await invites.send(created, user)]))[0], invited: true, grant };
    // The only time this password is ever shown.
    return { user: (await viewsOf([created]))[0], temporaryPassword: password, grant };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/users/:id', async ({ req, user, params, body }) => {
    guard(user);
    const found = await db.findUserById(params.id);
    if (!found) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, found);
    // A copy: some adapters hand back the stored object itself, which the update then changes.
    const target = { ...found, staffFaculties: Array.isArray(found.staffFaculties) ? [...found.staffFaculties] : found.staffFaculties };

    const patch = {};
    if (body.name !== undefined) {
      patch.name = str(body.name, 120);
      if (!patch.name) throw invalid({ name: 'required' });
      if (patch.name !== target.name && unsafe(patch.name)) throw invalid({ name: 'invalid' });
    }
    if (body.email !== undefined) {
      patch.email = str(body.email, 254).toLowerCase();
      if (!EMAIL.test(patch.email)) throw invalid({ email: 'invalid' });
    }
    if (body.faculty !== undefined) patch.faculty = str(body.faculty, 120);
    if (body.facultyEn !== undefined) patch.facultyEn = str(body.facultyEn, 120);
    if (body.role !== undefined) {
      if (!ROLES.includes(body.role)) throw invalid({ role: 'required' });
      patch.role = body.role;
    }
    if (body.active !== undefined) patch.active = body.active === true;
    // Remove all of the person's passkeys (a lost or shared device). Their own screen removes one at a time.
    if (body.removePasskeys === true) {
      if (!isPasskeyReady(db, settings)) throw new HttpError(404, 'not_available');
      if (target.id === user.id) throw new HttpError(403, 'cannot_change_self');
    }
    const role = patch.role || target.role;
    if (body.role !== undefined || body.allFaculties !== undefined || body.staffFaculties !== undefined) {
      patch.staffFaculties = facultiesFrom(body, role);
    }
    // What a teacher teaches. Leaving the teacher role clears it.
    if (role === 'teacher' && (body.teaching !== undefined || target.role !== 'teacher')) {
      patch.teaching = teachingFrom(body.teaching, { faculty: patch.faculty ?? target.faculty });
    } else if (role !== 'teacher' && target.teaching) {
      patch.teaching = null;
    }
    if (role === 'teacher' && body.confirmSameName !== true && (patch.name !== undefined || target.role !== 'teacher')) {
      const other = await sameNameTeacher(patch.name ?? target.name, target.id);
      if (other) throw similarName(other);
    }

    const self = target.id === user.id;
    const roleChanges = patch.role !== undefined && patch.role !== target.role;
    const turnsOff = patch.active === false && target.active !== false;
    if (self && (roleChanges || turnsOff)) throw new HttpError(403, 'cannot_change_self');
    if (((roleChanges && patch.role !== 'admin') || turnsOff) && access.isWorkingAdmin(target)) {
      if ((await activeAdmins()).length <= 1) throw new HttpError(409, 'last_admin');
    }
    const scopeKey = (v) => (Array.isArray(v) ? JSON.stringify([...new Set(v.map(facultyKey))].sort()) : 'all');
    const scopeChanges = patch.staffFaculties !== undefined && scopeKey(patch.staffFaculties) !== scopeKey(target.staffFaculties);
    const facultyMoves = patch.faculty !== undefined && facultyKey(patch.faculty) !== facultyKey(target.faculty);
    if ((roleChanges || scopeChanges || facultyMoves) && !roleAssign.isLegacyShaped(target)) throw new HttpError(409, 'roles_not_legacy');
    if (roleChanges || scopeChanges) {
      if ((access.grantsAdmin(role) || access.assignmentsOf(target).some((a) => access.grantsAdmin(a.roleId))) && !access.can(user, 'admin.roles')) throw new HttpError(403, 'admin_roles_only');
    }
    const legacy = { role, faculty: patch.faculty ?? target.faculty, staffFaculties: patch.staffFaculties !== undefined ? patch.staffFaculties : target.staffFaculties };
    const placed = roleChanges || scopeChanges || facultyMoves;
    let givesRecordRights = false;
    let gainsPrivileged = false;
    let added = [];
    if (placed) {
      const planned = roleAssign.plannedRoles(legacy, user);
      added = roleAssign.addedRoles(access.assignmentsOf(target), planned);
      assertRolesGrantable(access, user, added);
      await selfGrant.assertAccountChange({ db, access, user, target, patch: { orgUnitId: roleAssign.plannedUnit(legacy, user), roles: planned } });
      givesRecordRights = selfGrant.givesRecords(access, added);
      gainsPrivileged = givesPrivileged(access, added);
    }
    const emailChanges = patch.email !== undefined && patch.email !== target.email;
    if (emailChanges) {
      const holder = await db.findUserByLogin(patch.email);
      if (holder && holder.id !== target.id) throw new HttpError(409, 'email_taken');
    }
    const reactivates = patch.active === true && target.active === false;
    if (emailChanges || reactivates || body.removePasskeys === true) await roleAssign.proveBoth(req, user, body);
    else if (roleChanges || scopeChanges || facultyMoves || turnsOff || givesRecordRights) await roleAssign.prove(req, user, body);
    await stillManaged(user, target.id);
    if (secondAdmin) await secondAdmin.forRoles(user, target, reactivates ? [...access.assignmentsOf(target), ...added] : added);
    if (placed) Object.assign(patch, await roleAssign.fromLegacy(legacy, user));
    const told = new Set();
    if (!self) {
      const hold = async (reason) => {
        const held = await holdBefore(ctx, target, { reason, by: user });
        if (held && held.told) told.add(reason);
      };
      if (emailChanges) await hold('email_changed');
      if (reactivates) await hold('reactivated');
      if (body.removePasskeys === true) await hold('passkeys_removed');
    }

    let updated;
    const session = grants.attach(ctx).session(user);
    try {
      updated = await selfGrant.serial(db, async () => {
        await access.reload(db);
        const fresh = await stillManaged(user, target.id);
        if (((roleChanges && patch.role !== 'admin') || turnsOff) && access.isWorkingAdmin(fresh) && (await activeAdmins()).length <= 1) throw new HttpError(409, 'last_admin');
        if (!placed) return db.updateUser(target.id, patch);
        assertRolesGrantable(access, user, roleAssign.addedRoles(access.assignmentsOf(fresh), patch.roles));
        await selfGrant.assertAccountChange({ db, access, user, target: fresh, patch });
        const planned = await session.plan(fresh, patch.roles);
        const out = await db.updateUser(target.id, patch);
        return out && session.add(planned, out);
      });
    } catch (err) {
      if (err.code === 'SCX_CONFLICT') throw new HttpError(409, 'email_taken');
      throw err;
    }

    if (gainsPrivileged) await dropKnownSecrets(ctx, target.id, user);
    if (patch.orgUnitId !== undefined && patch.orgUnitId !== (target.orgUnitId || null)) await followSubject(ctx, target.id);
    const show = (v) => (Array.isArray(v) ? v.join(', ') || '–' : v === null || v === undefined ? 'all' : String(v));
    const changes = [];
    if (patch.teaching !== undefined && JSON.stringify(patch.teaching) !== JSON.stringify(target.teaching || null)) {
      const tch = patch.teaching;
      changes.push(tch ? `teaching: ${tch.faculties.join(', ')}${tch.department ? `; ${tch.department}` : ''}` : 'teaching: –');
    }
    for (const key of ['name', 'email', 'faculty', 'facultyEn', 'role', 'active', 'staffFaculties']) {
      if (patch[key] === undefined) continue;
      const before = key === 'active' ? target.active !== false : key === 'staffFaculties' ? (target.staffFaculties || null) : key === 'facultyEn' ? target.facultyEn || '' : target[key];
      if (JSON.stringify(before ?? null) !== JSON.stringify(patch[key] ?? null)) changes.push(`${key}: ${show(before)} → ${show(patch[key])}`);
    }
    let removed = 0;
    try {
      if (body.removePasskeys === true) removed = await removeAllPasskeys(db, target.id);
    } finally {
      // Access changed: sign the person out everywhere, so they start again with what they may now do.
      if (roleChanges || turnsOff || (emailChanges && !self) || body.removePasskeys === true || changes.some((c) => c.startsWith('staffFaculties'))) await auth.endAllSessions(target.id);
    }
    if ((patch.email !== undefined && patch.email !== target.email) || turnsOff) await forgetResetLinks(settings, target.id);
    if (changes.length) log(user, { action: 'user_updated', name: `${target.studentId}: ${changes.join('; ')}` });
    if (turnsOff && updated) appEvents.emit('account.deactivated', { userId: target.id, kind: appEvents.accountKind(updated) });
    if (emailChanges && !told.has('email_changed')) tellChange(target, 'email_changed', { byAdmin: !self });
    if (removed > 0 && !told.has('passkeys_removed')) tellChange(target, 'passkeys_removed', { byAdmin: !self });
    if (body.removePasskeys === true) log(user, { action: 'user_passkeys_removed', name: `${target.studentId}: ${removed}` });
    const grant = await session.finish();
    return { user: (await viewsOf([updated]))[0], grant };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/users/:id/password', async ({ req, user, params, body }) => {
    guard(user);
    const target = await db.findUserById(params.id);
    if (!target) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, target);
    if (target.id === user.id) throw new HttpError(403, 'cannot_change_self'); // use "change my password" instead
    await roleAssign.proveBoth(req, user, body);
    const byLink = invites.resetReady(await stillManaged(user, target.id));
    if (byLink && target.active === false) throw new HttpError(409, 'account_off');
    if (byLink) invites.takeTurn(target, user);
    const held = await holdBefore(ctx, target, { reason: 'password_reset', by: user });
    const password = byLink ? crypto.randomBytes(32).toString('base64url') : temporaryPassword();
    const passwordHash = await hashPassword(password);
    const fresh = await selfGrant.serial(db, async () => {
      await access.reload(db);
      const now = await stillManaged(user, target.id);
      if (byLink && !invites.resetReady(now)) throw new HttpError(403, 'sign_in_again');
      await db.updateUser(target.id, { passwordHash, mustChangePassword: !byLink });
      return { ...now, passwordHash };
    });
    if (!byLink) await noteSecret(settings, target.id, user, passwordHash);
    await forgetResetLinks(settings, target.id);
    // A passkey signs in without the password, so it goes too (whoever took over the account may have added one).
    let passkeys = 0;
    try {
      passkeys = await removeAllPasskeys(db, target.id);
    } finally {
      await auth.endAllSessions(target.id);
    }
    const sent = byLink ? await invites.sendReset(fresh, user) : null;
    if (!sent && !(held && held.told)) tellChange(target, 'password_reset', { byAdmin: true });
    log(user, { action: 'user_password_reset', name: `${target.studentId}${sent ? ` → ${sent.email}` : ''}${passkeys ? `; passkeys removed: ${passkeys}` : ''}` });
    return sent ? { sent } : { temporaryPassword: password };
  }, { feature: 'accounts' });

  route('POST', '/api/admin/users/:id/sso/unlink', async ({ req, user, params, body }) => {
    guard(user);
    const target = await db.findUserById(params.id);
    if (!target) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, target);
    if (target.id === user.id) throw new HttpError(403, 'cannot_change_self');
    if (!target.ssoSubject) throw new HttpError(409, 'no_university_account');
    await roleAssign.proveBoth(req, user, body);
    await stillManaged(user, target.id);
    const held = await holdBefore(ctx, target, { reason: 'sso_unlinked', by: user });
    const updated = await selfGrant.serial(db, async () => {
      await access.reload(db);
      await stillManaged(user, target.id);
      return db.updateUser(target.id, { ssoSubject: null, ssoUnlinked: true });
    });
    await auth.endAllSessions(target.id);
    if (!(held && held.told)) tellChange(target, 'university_unlinked', { byAdmin: true });
    log(user, { action: 'user_sso_unlinked', name: target.studentId });
    return { user: (await viewsOf([updated]))[0] };
  }, { feature: 'sso' });

  route('POST', '/api/admin/users/:id/sessions/end', async ({ req, user, params, body }) => {
    guard(user);
    const target = await db.findUserById(params.id);
    if (!target) throw new HttpError(404, 'not_found');
    assertCanManage(access, user, target);
    if (target.id === user.id) throw new HttpError(403, 'cannot_change_self');
    await roleAssign.prove(req, user, body);
    await stillManaged(user, target.id);
    const open = typeof auth.listSessions === 'function' ? (await auth.listSessions(req, target.id)).length : 0;
    await auth.endAllSessions(target.id);
    log(user, { action: 'user_sessions_ended', name: `${target.studentId}: ${open}` });
    return { ended: open };
  }, { feature: 'accounts' });
}

module.exports = { register };
