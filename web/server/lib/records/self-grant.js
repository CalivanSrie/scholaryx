'use strict';

const { HttpError } = require('../http');
const P = require('../permissions');

const ANY_UNIT = '*';
const queues = new WeakMap();

const protectedRights = () => [...P.PROTECTED];
const rightsIn = (access, roleId) => protectedRights().filter((k) => access.rolePermissions(roleId).has(k));
const givesRecords = (access, assignments) => (assignments || []).some((a) => a && rightsIn(access, a.roleId).length > 0);

function refuse(rights) {
  if (!rights.length) return;
  const err = new HttpError(403, 'records_no_self_grant');
  err.detail = rights.join(', ');
  throw err;
}

async function serial(db, fn) {
  const before = queues.get(db) || Promise.resolve();
  let release;
  queues.set(db, new Promise((resolve) => { release = resolve; }));
  await before;
  try {
    return await fn();
  } finally {
    release();
  }
}

function reach(access, user, right, { potential = false } = {}) {
  const out = new Set();
  const scopes = potential && typeof access.potentialScopes === 'function' ? access.potentialScopes(user, right) : access.scopesHeld(user, right);
  for (const scope of scopes) {
    out.add(ANY_UNIT);
    if (scope !== null) for (const id of access.tree().descendants(scope)) out.add(id);
  }
  return out;
}

function routes(access, user, right) {
  const out = new Map();
  const list = typeof access.potentialRoutes === 'function' ? access.potentialRoutes(user, right) : [];
  for (const r of list) {
    const key = `${r.roleId}|${r.scopeUnitId === undefined || r.scopeUnitId === '' ? null : r.scopeUnitId}`;
    const ids = out.get(key) || new Set([ANY_UNIT]);
    if (r.scopeUnitId) for (const id of access.tree().descendants(r.scopeUnitId)) ids.add(id);
    out.set(key, ids);
  }
  return out;
}

function gainedBySelf(access, actor, { units = null, roles = null, self = null } = {}) {
  const changed = self ? { ...actor, ...self } : actor;
  const next = units || roles ? access.whatIf({ units, roles }) : access;
  if (!givesRecords(next, next.assignmentsOf(changed))) return [];
  const known = access.tree().byId;
  const none = new Set();
  return protectedRights().filter((right) => {
    const held = reach(access, actor, right);
    const before = routes(access, actor, right);
    for (const [key, ids] of routes(next, changed, right)) {
      const was = before.get(key) || none;
      if ([...ids].some((id) => !held.has(id) && !was.has(id) && (id === ANY_UNIT || known.has(id)))) return true;
    }
    return false;
  });
}

function gainedByMove(access, actor, fromUnit, toUnit) {
  const tree = access.tree();
  const at = (id) => (id && tree.byId.has(id) ? id : tree.rootId);
  const from = at(fromUnit);
  const to = at(toUnit);
  if (from === to) return [];
  return protectedRights().filter((right) => {
    const held = reach(access, actor, right, { potential: true });
    return held.has(to) && !held.has(from);
  });
}

async function gainedAdvisor(db, access, actor, { units = null, roles = null, self = null } = {}) {
  const changed = self ? { ...actor, ...self } : actor;
  const next = units || roles ? access.whatIf({ units, roles }) : access;
  if (access.is.teacher(actor) || !next.is.teacher(changed) || typeof db.listUsers !== 'function') return [];
  const advises = (await db.listUsers({ advisorId: actor.id, advisorRecords: actor.id, limit: 1 })).some((u) => u.advisorId === actor.id && u.advisorRecords === actor.id);
  return advises ? ['advisor'] : [];
}

const actorNow = async (db, user) => (await db.findUserById(user.id)) || user;

async function keepsRecord(db, access, target) {
  if (access.is.student(target)) return true;
  if (typeof db.getStudentRecord === 'function' && await db.getStudentRecord(target.id)) return true;
  if (typeof db.listRecordChanges === 'function' && (await db.listRecordChanges({ userId: target.id, limit: 1 })).length) return true;
  return typeof db.listRecordPhotos === 'function' && (await db.listRecordPhotos(target.id)).length > 0;
}

async function assertAccountChange({ db, access, user, target, patch }) {
  if (patch.orgUnitId === undefined && patch.roles === undefined) return;
  const actor = await actorNow(db, user);
  if (target.id === user.id) {
    refuse([...gainedBySelf(access, actor, { self: patch }), ...await gainedAdvisor(db, access, actor, { self: patch })]);
    return;
  }
  if (patch.orgUnitId === undefined) return;
  const gained = gainedByMove(access, actor, target.orgUnitId, patch.orgUnitId);
  if (gained.length && await keepsRecord(db, access, target)) refuse(gained);
}

function unitsAfter(access, id, patch) {
  return access.tree().list.flatMap((u) => (u.id !== id ? [u] : patch ? [{ ...u, ...patch }] : []));
}

async function assertUnitChange({ db, access, user, id, patch }) {
  const actor = await actorNow(db, user);
  const units = unitsAfter(access, id, patch);
  refuse([...gainedBySelf(access, actor, { units }), ...await gainedAdvisor(db, access, actor, { units })]);
}

async function assertRoleChange({ db, access, user, role }) {
  const list = access.roles();
  const current = list.find((r) => r.id === role.id);
  const roles = current ? list.map((r) => (r.id === role.id ? { ...r, ...role } : r)) : [...list, role];
  const actor = await actorNow(db, user);
  refuse([...gainedBySelf(access, actor, { roles }), ...await gainedAdvisor(db, access, actor, { roles })]);
}

module.exports = {
  get RECORD_RIGHTS() { return protectedRights(); },
  refuse, serial, givesRecords, gainedBySelf, gainedAdvisor, gainedByMove, actorNow, assertAccountChange, assertUnitChange, assertRoleChange,
};
