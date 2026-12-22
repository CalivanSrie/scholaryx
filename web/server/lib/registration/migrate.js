'use strict';

const crypto = require('node:crypto');
const P = require('../permissions');
const grants = require('../grants');

const GRANTS = {
  teacher: ['integrity.report', 'attendance.take', 'assignments.teach', 'advisors.advise', 'scholarships.review', 'internships.supervise'],
  department_head: ['graduation.view', 'evaluation.view', 'advisors.manage', 'dashboard.view'],
  dean: ['graduation.view', 'evaluation.view', 'advisors.manage', 'dashboard.view'],
  staff: ['feedback.manage', 'issues.handle', 'issues.manage', 'bookings.manage', 'scholarships.manage', 'activities.manage', 'activities.checkin', 'internships.manage', 'announcements.post', 'quality.view'],
  finance: ['fees.view', 'fees.collect', 'fees.confirm', 'fees.manage', 'scholarships.award'],
  registrar: [
    'registration.manage', 'registration.approve', 'exams.manage', 'exams.approve', 'absences.manage', 'graduation.view', 'graduation.manage', 'standing.manage',
    'competency.manage', 'competency.approve', 'transfer.approve', 'thesis.manage', 'attendance.manage', 'evaluation.manage', 'advisors.manage',
    'announcements.post', 'quality.view', 'dashboard.view', 'stats.export', 'stats.manage',
  ],
  admin: [...P.ADMIN_GRANTS],
};
const STEP7_FEATURES = ['registration', 'examTimetable', 'assistance', 'absences', 'graduation', 'academicStanding', 'competency', 'classLists', 'creditTransfer', 'thesis', 'integrity'];
const STEP8_FEATURES = ['attendance', 'assignments', 'evaluation'];
const STEP9A_FEATURES = ['advisors', 'feedback', 'issues', 'bookings'];
const STEP9B_FEATURES = ['fees', 'scholarships', 'activities', 'internships'];
const STEP10A_FEATURES = ['calendarFeeds', 'dataQuality', 'systemHealth', 'execDashboard', 'accessLog'];
const STEP10B_FEATURES = ['privacy', 'dataExport', 'retention', 'statsExport', 'integrations', 'backups'];
const STEP11_FEATURES = ['admissions'];
const LATER_FEATURES = ['studentRecords', 'academics', 'docgen', 'grades', ...STEP7_FEATURES, ...STEP8_FEATURES, ...STEP9A_FEATURES, ...STEP9B_FEATURES, ...STEP10A_FEATURES, ...STEP10B_FEATURES, ...STEP11_FEATURES];
const STEP10_RIGHTS = ['announcements.post'];
const MAX_ACCOUNTS = 500000;
const KEY = 'registrySetup';

const featuresOf = (p) => (Array.isArray(p.feature) ? p.feature : [p.feature]);
const later = () => new Set([...P.PERMISSIONS.filter((p) => featuresOf(p).some((f) => LATER_FEATURES.includes(f))).map((p) => p.key), ...STEP10_RIGHTS]);
const holdsAdmin = (access, u) => u.role === 'admin' || access.holdsAdminRights(u);
const upgradeCaseId = (userId, roleId) => `wf_rgm${crypto.createHash('sha256').update(`registry|${userId}|${roleId}`).digest('base64url').slice(0, 24)}`;
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const scopeKey = (a) => (a.scopeUnitId === undefined || a.scopeUnitId === null ? '' : String(a.scopeUnitId));
const memberKey = (userId, a) => `${userId}|${a.roleId}|${scopeKey(a)}`;
const known = () => [...new Set(Object.values(GRANTS).flat())].filter((k) => P.KEYS.has(k));

function setupOf(settings) {
  const s = settings.getOverrides()[KEY];
  return s && typeof s === 'object' ? s : {};
}

function handledOf(settings) {
  const list = setupOf(settings).handled;
  return new Set(Array.isArray(list) ? list.filter((k) => typeof k === 'string') : []);
}

async function rolePlan({ db, settings }) {
  if (typeof settings.getOverrides !== 'function' || typeof db.listRoles !== 'function' || typeof db.updateRole !== 'function') return null;
  const handled = handledOf(settings);
  const fresh = known().filter((k) => !handled.has(k));
  if (!fresh.length) return null;
  const skip = later();
  const others = (list) => P.cleanPermissions(list).filter((k) => !skip.has(k)).sort();
  const plan = [];
  for (const role of await db.listRoles()) {
    const added = (GRANTS[role.id] || []).filter((k) => fresh.includes(k));
    const def = P.BUILT_IN_ROLES.find((r) => r.id === role.id);
    if (!added.length || !def) continue;
    const have = P.cleanPermissions(role.permissions);
    if (!same(others(have), others(def.permissions))) continue;
    const once = new Set(Array.isArray(role.grandfathered) ? role.grandfathered : []);
    const missing = added.filter((k) => !have.includes(k) && !once.has(k));
    if (missing.length) plan.push({ role, have, missing });
  }
  return { plan, fresh };
}

function saveSetup(settings, patch) {
  const overrides = settings.getOverrides();
  const next = { ...(overrides[KEY] || {}), ...patch };
  if (!Array.isArray(next.pending) || !next.pending.length) delete next.pending;
  settings.saveOverrides({ ...overrides, [KEY]: next });
}

function pendingOf(settings) {
  const list = setupOf(settings).pending;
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

async function grantRoles({ db, access, settings }) {
  const out = await rolePlan({ db, settings });
  if (!out) return [];
  const { plan, fresh } = out;
  const changed = [];
  const added = [];
  for (const { role, missing } of plan) {
    const rights = missing.filter((k) => P.PROTECTED.has(k));
    if (rights.length) added.push({ roleId: role.id, rights, members: await membersNow(db, access, role.id) });
  }
  const given = [...pendingOf(settings), ...added];
  if (plan.length) saveSetup(settings, { pending: given });
  for (const { role, have, missing } of plan) {
    await db.updateRole(role.id, { permissions: P.cleanPermissions([...have, ...missing]), grandfathered: missing });
    changed.push(`${role.id} +${missing.join(' +')}`);
  }
  if (changed.length) settings.audit({ action: 'registry_roles_granted', name: changed.join(', '), by: 'system', byName: 'system' });
  if (changed.length || given.length) await access.reload(db);
  if (given.length) {
    const asked = await confirmMembers(db, access, await stillGiven(db, given));
    if (asked.length) settings.audit({ action: 'registry_roles_withheld_from_admins', name: `${new Set(asked).size} account(s)`, by: 'system', byName: 'system' });
  }
  saveSetup(settings, { handled: [...new Set([...handledOf(settings), ...fresh])].sort(), pending: [] });
  return changed;
}

async function migrateRegistryAtStart({ db, settings, access, log = console }) {
  try {
    const roles = await grantRoles({ db, access, settings });
    try {
      await grants.ctxOf(db).latchAtStart();
    } catch (err) {
      if (err.code !== 'grants_not_ready') throw err;
    }
    if (roles.length) log.log(`[registry] step 7 rights given to the built-in roles: ${roles.join(', ')}`);
    return { roles };
  } catch (err) {
    log.warn(`[registry] could not give the step 7 rights to the built-in roles: ${err.message}`);
    return { roles: [] };
  }
}

module.exports = { GRANTS, KEY, LATER_FEATURES, later, rolePlan, grantRoles, migrateRegistryAtStart, upgradeCaseId };
