'use strict';

const crypto = require('node:crypto');
const P = require('../permissions');
const { EMAIL, STUDENT_ID } = require('../account-rules');
const { sameAssignments, unitName } = require('../org');
const { gainedByMove } = require('../records/self-grant');
const { unsafe, shown } = require('../plain-text');

const DEFAULT_SHARE = 10;
const SAFE_RIGHTS = new Set(['requests.own', 'sign.requests', 'academics.view']);
const beyondSafe = (access, roleId) => [...access.rolePermissions(roleId)].some((k) => P.PRIVILEGED.has(k) || !SAFE_RIGHTS.has(k));

function isPrivileged(access, user) {
  if (!user) return false;
  if (user.role === 'admin' || access.holdsPrivileged(user) || access.holdsAdminRights(user)) return true;
  return access.assignmentsOf(user).some((a) => a && beyondSafe(access, a.roleId));
}

function mappingProblem(access, mapping) {
  const role = access.role(mapping.roleId);
  if (!role || mapping.roleId === 'admin') return 'role_missing';
  if (beyondSafe(access, mapping.roleId)) return 'role_privileged';
  const unit = access.tree().byId.get(mapping.unitId);
  if (!unit || unit.active === false) return 'unit_missing';
  return '';
}

function legacyOf(access, mapping) {
  const faculty = access.tree().facultyOf(mapping.unitId);
  return {
    role: P.primaryRole([mapping.roleId]),
    faculty: faculty ? unitName(faculty) : '',
    orgUnitId: mapping.unitId,
    roles: [{ roleId: mapping.roleId, scopeUnitId: mapping.unitId }],
  };
}

function accountNumberOf(person) {
  if (STUDENT_ID.test(person.employeeId)) return person.employeeId;
  const local = person.email.split('@')[0] || '';
  return STUDENT_ID.test(local) ? local : '';
}

const movesIntoReach = (access, actors, user, patch) => patch.orgUnitId !== undefined
  && actors.some((actor) => gainedByMove(access, actor, user.orgUnitId, patch.orgUnitId).length > 0);

function makePlan({ answer, users, mappings, access, domains, maxShare = DEFAULT_SHARE, actors = [] }) {
  const out = { create: [], update: [], deactivate: [], conflicts: [], unchanged: 0, held: [], inScope: 0, linked: 0, skipped: [] };
  const lower = (v) => String(v || '').toLowerCase();
  const allowed = new Set(domains.map(lower));
  const problems = mappings.map((m) => mappingProblem(access, m));
  if (problems.length && problems.every(Boolean)) out.held.push('mapping_not_allowed');
  const lists = answer.lists || [];
  if (!answer.prefix || lists.length !== mappings.length || lists.every((l) => !l.length)) out.held.push('empty_answer');
  else if (lists.some((l) => !l.length)) out.held.push('scope_empty');
  if (out.held.length) return finish(out);

  const prefix = `${answer.prefix}|`;
  const byDir = new Map();
  const byLogin = new Map();
  for (const u of users) {
    if (u.directoryId) byDir.set(u.directoryId, u);
    if (u.email) byLogin.set(lower(u.email), u);
    if (u.studentId) byLogin.set(lower(u.studentId), u);
  }
  const people = new Map();
  const kept = new Set();
  lists.forEach((list, index) => {
    if (problems[index]) return;
    for (const p of list) if (!people.has(p.key)) people.set(p.key, { ...p, mapping: index });
  });
  problems.forEach((reason, index) => {
    if (!reason) return;
    const m = mappings[index];
    out.skipped.push({ scope: m.scope, label: m.label || '', roleId: m.roleId, unitId: m.unitId, reason });
    out.conflicts.push({ reason: 'mapping_skipped', name: m.label || m.scope, email: '', userId: null, studentId: '' });
    for (const p of lists[index]) if (!people.has(p.key)) kept.add(`${prefix}${p.key}`);
  });
  const managedSets = mappings.filter((m, index) => !problems[index]).map((m) => legacyOf(access, m).roles);
  const managed = (u) => managedSets.some((r) => sameAssignments(access.assignmentsOf(u), r));
  const emailOk = (p) => p.verified === true && EMAIL.test(p.email) && p.email.split('@').length === 2 && allowed.has(p.email.split('@')[1]);
  const conflict = (reason, p, u = null) => out.conflicts.push({ reason, name: shown(p ? p.name : u.name), email: p ? p.email : u.email, userId: u ? u.id : null, studentId: u ? u.studentId : '' });
  const seenEmail = new Set();
  const claimed = new Set();

  for (const p of people.values()) {
    if (!p.enabled) continue;
    out.inScope += 1;
    const dirId = `${prefix}${p.key}`;
    kept.add(dirId);
    if (seenEmail.has(p.email)) {
      conflict('duplicate_email', p);
      continue;
    }
    seenEmail.add(p.email);
    const target = legacyOf(access, mappings[p.mapping]);
    const linked = byDir.get(dirId);
    if (linked) {
      out.linked += 1;
      if (isPrivileged(access, linked)) {
        conflict('privileged_account', p, linked);
        continue;
      }
      if (linked.active === false) {
        conflict('account_off', p, linked);
        continue;
      }
      const patch = {};
      const changes = [];
      if (p.name && p.name !== linked.name) {
        if (unsafe(p.name)) conflict('name_not_allowed', p, linked);
        else {
          patch.name = p.name;
          changes.push('name');
        }
      }
      if (p.email !== lower(linked.email)) {
        const holder = byLogin.get(p.email);
        if (!emailOk(p)) conflict('email_not_allowed', p, linked);
        else if (holder && holder.id !== linked.id) conflict('email_taken', p, linked);
        else {
          patch.email = p.email;
          changes.push('email');
        }
      }
      if (managed(linked) && !sameAssignments(access.assignmentsOf(linked), target.roles)) {
        if (movesIntoReach(access, actors, linked, target)) conflict('records_scope', p, linked);
        else {
          Object.assign(patch, target);
          changes.push('roles');
        }
      }
      if (changes.length) out.update.push({ userId: linked.id, studentId: linked.studentId, name: linked.name, email: linked.email, changes, patch });
      else out.unchanged += 1;
      continue;
    }
    if (!emailOk(p)) {
      conflict('email_not_allowed', p);
      continue;
    }
    const existing = byLogin.get(p.email);
    if (existing) {
      const why = existing.directoryId ? 'linked_elsewhere' : isPrivileged(access, existing) ? 'privileged_account'
        : existing.signedUp ? 'made_on_signup' : existing.active === false ? 'account_off' : lower(existing.email) !== p.email ? 'email_taken' : '';
      if (why) {
        conflict(why, p, existing);
        continue;
      }
      if (claimed.has(existing.id)) {
        conflict('duplicate_email', p, existing);
        continue;
      }
      claimed.add(existing.id);
      out.update.push({ userId: existing.id, studentId: existing.studentId, name: existing.name, email: existing.email, changes: ['link'], patch: { directoryId: dirId } });
      continue;
    }
    if (unsafe(p.name)) {
      conflict('name_not_allowed', p);
      continue;
    }
    const studentId = accountNumberOf(p);
    if (!studentId) {
      conflict('no_account_number', p);
      continue;
    }
    if (byLogin.has(lower(studentId)) || claimed.has(`sid:${lower(studentId)}`)) {
      conflict('account_number_taken', p);
      continue;
    }
    claimed.add(`sid:${lower(studentId)}`);
    out.create.push({ directoryId: dirId, studentId, email: p.email, name: p.name || p.email, ...target, unitId: mappings[p.mapping].unitId });
  }

  let base = 0;
  for (const u of users) {
    if (!u.directoryId || !u.directoryId.startsWith(prefix) || u.active === false) continue;
    if (isPrivileged(access, u)) {
      if (!kept.has(u.directoryId)) conflict('privileged_account', null, u);
      continue;
    }
    base += 1;
    if (!kept.has(u.directoryId)) out.deactivate.push({ userId: u.id, studentId: u.studentId, name: u.name, email: u.email, directoryId: u.directoryId });
  }
  const share = Number.isInteger(maxShare) && maxShare > 0 ? maxShare : DEFAULT_SHARE;
  if (out.deactivate.length && out.deactivate.length * 100 > base * share) out.held.push('too_many_leaving');
  return finish(out);
}

function finish(out) {
  const ops = [
    ...out.create.map((c) => ['c', c.directoryId, c.studentId, c.email, c.name, c.roles]),
    ...out.update.map((u) => ['u', u.userId, u.changes, u.patch]),
    ...out.deactivate.map((d) => ['d', d.userId]),
    ...out.conflicts.map((c) => ['x', c.reason, c.email, c.userId]),
  ].map((x) => JSON.stringify(x)).sort();
  out.digest = crypto.createHash('sha256').update(JSON.stringify([out.held, ops])).digest('base64url');
  return out;
}

module.exports = { makePlan, movesIntoReach, isPrivileged, mappingProblem, legacyOf, DEFAULT_SHARE, SAFE_RIGHTS };
