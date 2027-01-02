'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const P = require('../permissions');
const { backupBeforeMove } = require('../academics/migrate');
const { supported } = require('./index');
const vault = require('../vault');
const grants = require('../grants');
const { allAccounts } = require('../account-facts');

const GRANTS = { registrar: ['records.view', 'records.manage', 'records.approve'], dean: ['records.view'], department_head: ['records.view'] };
const LATER = new Set(P.PERMISSIONS.filter((p) => ['studentRecords', 'academics', 'docgen', 'grades'].includes(p.feature)).map((p) => p.key));
const PAGE = 500;
const MAX_ACCOUNTS = 500000;

const holdsAdmin = (access, u) => u.role === 'admin' || access.holdsAdminRights(u);
const upgradeCaseId = (userId, roleId) => `wf_grm${crypto.createHash('sha256').update(`${userId}|${roleId}`).digest('base64url').slice(0, 24)}`;

const others = (list) => P.cleanPermissions(list).filter((k) => !LATER.has(k)).sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

async function rolePlan({ db, settings }) {
  if (typeof settings.getOverrides !== 'function' || typeof db.listRoles !== 'function' || typeof db.updateRole !== 'function') return null;
  const setup = settings.getOverrides().recordsSetup;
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
  const next = { ...(overrides.recordsSetup || {}), ...patch };
  if (!Array.isArray(next.pending) || !next.pending.length) delete next.pending;
  settings.saveOverrides({ ...overrides, recordsSetup: next });
}

const scopeKey = (a) => (a.scopeUnitId === undefined || a.scopeUnitId === null ? '' : String(a.scopeUnitId));
const memberKey = (userId, a) => `${userId}|${a.roleId}|${scopeKey(a)}`;

function pendingOf(settings) {
  const list = (settings.getOverrides().recordsSetup || {}).pending;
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

async function grantRoles({ db, access, settings }, planned = undefined) {
  const plan = planned === undefined ? await rolePlan({ db, settings }) : planned;
  if (!plan) return [];
  const changed = [];
  const fresh = [];
  for (const { role, missing } of plan) fresh.push({ roleId: role.id, rights: missing, members: await membersNow(db, access, role.id) });
  const given = [...pendingOf(settings), ...fresh];
  if (plan.length) saveSetup(settings, { pending: given });
  for (const { role, have, missing } of plan) {
    await db.updateRole(role.id, { permissions: P.cleanPermissions([...have, ...missing]), grandfathered: missing });
    changed.push(`${role.id} +${missing.join(' +')}`);
  }
  if (changed.length) settings.audit({ action: 'record_roles_granted', name: changed.join(', '), by: 'system', byName: 'system' });
  if (given.length) {
    await access.reload(db);
    const asked = await confirmMembers(db, access, await stillGiven(db, given));
    if (asked.length) settings.audit({ action: 'record_roles_withheld_from_admins', name: `${new Set(asked).size} account(s)`, by: 'system', byName: 'system' });
  }
  saveSetup(settings, { roles: true, pending: [] });
  return changed;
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

async function recordsToMake({ db, access, settings }) {
  if (!supported(db) || typeof db.listUsers !== 'function') return null;
  const have = new Set();
  for (let offset = 0; ; offset += PAGE) {
    const page = await db.listStudentRecords({ limit: PAGE, offset });
    page.forEach((r) => have.add(r.userId));
    if (page.length < PAGE) break;
  }
  const missing = await allAccounts(db, { active: true }, (u) => access.is.student(u) && !have.has(u.id));
  const overrides = typeof settings.getOverrides === 'function' ? settings.getOverrides() : {};
  return { missing, first: !(overrides.recordsSetup && overrides.recordsSetup.made === true) };
}

const keyReady = () => vault.hasKey('records') && !vault.keyProblem('records');

async function makeRecords({ db, access, settings, records, root = '', jsonFile = '', backup = true, log = console, todo = undefined, saved: before = '' }) {
  const found = todo === undefined ? await recordsToMake({ db, access, settings }) : todo;
  if (!found) return { made: 0 };
  const { missing, first } = found;
  const done = () => {
    if (!first || typeof settings.saveOverrides !== 'function') return;
    const now = settings.getOverrides();
    settings.saveOverrides({ ...now, recordsSetup: { ...(now.recordsSetup || {}), made: true } });
  };
  if (!missing.length) {
    done();
    return { made: 0 };
  }
  if (!keyReady()) {
    log.warn(`[records] student records are not made: SCX_RECORDS_KEY is ${vault.hasKey('records') ? 'not the key the records were sealed with' : 'missing'}`);
    return { made: 0, failed: missing.length };
  }
  let saved = before;
  if (!saved && first && backup && root && !db.createdFromSeed) {
    try {
      saved = backupBeforeMove({ db, root, jsonFile, label: 'student-records' });
    } catch (err) {
      log.warn(`[records] ${err.message}; student records are not made until a backup works`);
      return { made: 0, failed: missing.length };
    }
  }
  let made = 0;
  for (const u of missing) {
    try {
      await db.saveStudentRecord({ userId: u.id, ...records.shapeOf(records.initialValues(u), null) }, { expectedVersion: 0 });
      made += 1;
    } catch (err) {
      if (!err || err.code !== 'SCX_CONFLICT') throw err;
    }
  }
  done();
  if (made) {
    settings.audit({ action: 'student_records_made', name: `${made}${saved ? `; backup ${path.basename(saved)}` : ''}`, by: 'system', byName: 'system' });
    log.log(`[records] student records made for ${made} student account(s)${saved ? ` (backup ${path.basename(saved)})` : ''}`);
  }
  return { made };
}

async function latch(db) {
  try {
    await grants.ctxOf(db).latchAtStart();
  } catch (err) {
    if (err.code !== 'grants_not_ready') throw err;
  }
}

async function migrateRecordsAtStart({ db, config, settings, access, records, jsonFile = '', backup = true, log = console }) {
  const plan = await rolePlan({ db, settings });
  const todo = await recordsToMake({ db, access, settings });
  const makes = Boolean(todo && todo.first && todo.missing.length && keyReady());
  let saved = '';
  const attempted = Boolean(((plan && plan.length) || makes) && backup && config.root && !db.createdFromSeed);
  if (attempted) {
    try {
      saved = backupBeforeMove({ db, root: config.root, jsonFile, label: 'student-records' });
    } catch (err) {
      log.warn(`[records] ${err.message}; record rights and student records are not changed until a backup works`);
      await latch(db);
      return { roles: [], made: { made: 0, failed: todo ? todo.missing.length : 0 } };
    }
  }
  const roles = await grantRoles({ db, access, settings }, plan);
  await latch(db);
  const made = await makeRecords({ db, access, settings, records, root: config.root, jsonFile, backup: backup && !attempted, log, todo, saved });
  return { roles, made };
}

module.exports = { grantRoles, rolePlan, makeRecords, migrateRecordsAtStart, GRANTS, upgradeCaseId };
