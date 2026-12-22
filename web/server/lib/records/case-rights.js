'use strict';

const F = require('./fields');
const R = require('./rights');
const { assertOwnOpen } = require('../protected-holds');

const APPROVE = 'records.approve';
const SENSITIVE = 'records.sensitive';
const SENSITIVE_TYPE = 'record.sensitive';

const needOfField = (key) => (F.isSensitiveField(key) ? SENSITIVE : APPROVE);

function needsOf(c, fields = []) {
  return [...new Set([c && c.type === SENSITIVE_TYPE ? SENSITIVE : APPROVE, ...fields.map(needOfField)])];
}

function remember(memo, kind, key, make) {
  if (!memo) return make();
  const seen = memo[kind] || (memo[kind] = new Map());
  if (!seen.has(key)) seen.set(key, make());
  return seen.get(key);
}

function createCaseRights({ db, access }) {
  const userOf = (id, memo) => remember(memo, 'users', id, () => db.findUserById(id));

  async function eligibleIn(c, user, memo) {
    const p = c.payload || {};
    const needs = needsOf(c, Array.isArray(p.fields) ? p.fields : []);
    if (user.id === c.subjectUserId || user.id === c.createdBy) return false;
    if (p.kind === 'import') {
      if (!needs.every((need) => access.can(user, need, { orgUnitId: c.unitId || '' }))) return false;
      if (typeof db.listRecordChanges !== 'function') return true;
      return !(await db.listRecordChanges({ caseId: c.id, userId: user.id, limit: 1 })).length;
    }
    const student = await userOf(c.subjectUserId, memo);
    return Boolean(student) && needs.every((need) => access.can(user, need, R.targetOf(student)));
  }

  const eligible = (c, user) => eligibleIn(c, user, null);
  const eligibleOnce = (c, user, memo) => remember(memo, 'eligible', user.id, () => eligibleIn(c, user, memo));

  async function approvesFor(c, viewer, student, memo = null) {
    if (!c) return false;
    const steps = c.steps || [];
    const decided = new Set(steps.flatMap((s) => (s.decisions || []).flatMap((d) => [d.by, d.onBehalfOf])).filter(Boolean));
    if (decided.has(viewer.id)) return true;
    if (c.status !== 'pending') return false;
    const asked = new Set(steps.filter((s) => s.status === 'active').flatMap((s) => s.assignees || []));
    const held = (user) => typeof access.isHeld === 'function' && access.isHeld(user);
    const holds = async (user) => Boolean(user) && user.active !== false && !held(user) && needsOf(c).every((need) => access.can(user, need, R.targetOf(student))) && Boolean(await eligibleOnce(c, user, memo));
    if (asked.has(viewer.id)) return holds(viewer);
    if (typeof db.listDelegations !== 'function') return false;
    let cleared = null;
    for (const d of await remember(memo, 'delegations', viewer.id, () => db.listDelegations({ toUserId: viewer.id, at: new Date().toISOString() }))) {
      const id = d.fromUserId;
      if (!asked.has(id) || id === c.subjectUserId || id === c.createdBy || decided.has(id)) continue;
      if (cleared === null) cleared = await holds(viewer);
      if (!cleared) return false;
      if (await holds(await userOf(id, memo))) return true;
    }
    return false;
  }

  async function changeAccess(viewer, change, known = undefined, memo = null) {
    if (!viewer || viewer.active === false) return null;
    const student = await userOf(change.userId, memo);
    if (!student) return null;
    if (viewer.id === change.userId) {
      assertOwnOpen(access, viewer);
      return { student, shown: new Set(change.fields), role: 'owner' };
    }
    const keys = R.visibleKeys(access, viewer, student);
    const shown = new Set(change.fields.filter((k) => keys.has(k)));
    if (viewer.id === change.createdBy) return shown.size ? { student, shown, role: 'creator' } : null;
    const at = R.targetOf(student);
    const decides = change.fields.filter((k) => access.can(viewer, needOfField(k), at));
    if (decides.length) {
      const c = known !== undefined ? known : change.caseId && typeof db.getCase === 'function' ? await db.getCase(change.caseId) : null;
      if (await approvesFor(c, viewer, student, memo)) {
        decides.forEach((k) => shown.add(k));
        return { student, shown, role: 'approver' };
      }
    }
    return shown.size && R.hasRecord(access, student) ? { student, shown, role: 'viewer' } : null;
  }

  function mayOpenEvidence(viewer, change, got) {
    if (got.role === 'owner') return true;
    if (!change.fields.every((k) => got.shown.has(k))) return false;
    if (got.role === 'approver') return true;
    const need = change.fields.some((k) => F.isSensitiveField(k)) ? SENSITIVE : 'records.manage';
    return access.can(viewer, need, R.targetOf(got.student));
  }

  return { eligible, changeAccess, mayOpenEvidence };
}

const cancellable = (c, user) => Boolean(user) && user.id === c.createdBy;

module.exports = { createCaseRights, needsOf, cancellable };
