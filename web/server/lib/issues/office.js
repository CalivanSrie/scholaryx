'use strict';

const R = require('./rules');

const HANDLER_ROLES_LIMIT = 500;
const HANDLERS_MAX = 20;
const RIGHTS = ['issues.handle', 'issues.manage'];
const TEXT_ID = /^[A-Za-z0-9_-]{3,80}$/;

module.exports = function office(svc) {
  const { db, access } = svc;

  const needStaff = (user) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (!svc.rights.handlesAny(user) && !svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
  };
  const scopeOf = (user, unitId = '') => svc.unitScope(user, RIGHTS, unitId);

  const staffIssue = async (user, id, { manage = false } = {}) => {
    needStaff(user);
    const issue = await svc.issueOf(id);
    if (!issue || !svc.rights.staffOf(user, issue)) throw svc.fail(404, 'not_found');
    if (manage && !svc.rights.manages(user, issue)) throw svc.fail(403, 'forbidden');
    return issue;
  };
  const evt = (what, user, extra = {}) => ({ what, from: null, to: null, text: '', photoIds: [], internal: false, by: user.id, at: svc.nowIso(), ...extra });
  const noteOf = (body, required) => {
    const raw = body.text === undefined ? '' : body.text;
    const text = typeof raw === 'string' ? svc.longText(raw, R.LIMITS.comment + 1) : null;
    if (text === null || Array.from(text).length > R.LIMITS.comment) throw svc.invalid({ text: 'invalid' });
    if (required && !text) throw svc.fail(400, 'note_required');
    return text;
  };
  const staffAnswer = async (saved) => ({ issue: svc.pub(saved, await svc.names([saved.reporterId, saved.assigneeId]), true) });
  const live = (issue) => {
    if (!R.isOpen(issue.status)) throw svc.fail(409, 'closed');
  };

  svc.canHandle = (u, unitId) => svc.rights.active(u) && access.can(u, 'issues.handle', { unitId: unitId || '' });

  svc.officeCounts = async (unitIds) => {
    const base = { unitIds };
    const [open, fresh, unassigned, late] = await Promise.all([
      db.countIssues({ ...base, status: R.OPEN }), db.countIssues({ ...base, status: 'new' }), db.countIssues({ ...base, status: R.OPEN, unassigned: true }),
      db.countIssues({ ...base, overdueAt: svc.nowIso() }),
    ]);
    return { open, new: fresh, unassigned, overdue: late };
  };

  svc.office = async (user, query) => {
    needStaff(user);
    const unitIds = scopeOf(user, svc.get(query, 'unitId'));
    if (Array.isArray(unitIds) && !unitIds.length) return { items: [], total: 0, counts: { open: 0, new: 0, unassigned: 0, overdue: 0 } };
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(unitIds ? { unitIds } : {}), ...svc.rangeOf(query) };
    const status = svc.get(query, 'status');
    if (status) {
      if (status === 'open' || status === 'done') filter.status = R.statusGroup(status);
      else if (R.STATUSES.includes(status)) filter.status = status;
      else throw svc.invalid({ status: 'invalid' });
    }
    const category = svc.get(query, 'category');
    if (category) {
      if (!R.CATEGORY_KEY.test(category)) throw svc.invalid({ category: 'invalid' });
      filter.category = category;
    }
    const priority = svc.get(query, 'priority');
    if (priority) {
      if (!R.PRIORITIES.includes(priority)) throw svc.invalid({ priority: 'invalid' });
      filter.priority = priority;
    }
    const assignee = svc.get(query, 'assignee');
    if (assignee === 'me') filter.assigneeId = user.id;
    else if (assignee === 'none') filter.unassigned = true;
    else if (assignee) {
      if (!TEXT_ID.test(assignee)) throw svc.invalid({ assignee: 'invalid' });
      filter.assigneeId = assignee;
    }
    if (['1', 'true'].includes(svc.get(query, 'overdue'))) filter.overdueAt = svc.nowIso();
    const q = svc.text(svc.get(query, 'q'), 60);
    if (q) filter.q = q;
    const [list, total, counts] = await Promise.all([db.listIssues({ ...filter, limit, offset }), db.countIssues(filter), svc.officeCounts(unitIds || undefined)]);
    const names = await svc.names(list.map((i) => i.assigneeId));
    const now = svc.clock();
    return {
      items: list.map((i) => ({
        id: i.id, ref: i.ref, category: i.category, unitId: i.unitId, title: i.title, place: i.place || i.room, priority: i.priority, status: i.status,
        assignee: i.assigneeId && names.get(i.assigneeId) ? { id: i.assigneeId, name: names.get(i.assigneeId).name || '' } : null, dueAt: i.dueAt, overdue: R.overdue(i, now), createdAt: i.createdAt,
      })),
      total,
      counts,
    };
  };

  svc.assign = async (user, id, body) => {
    const issue = await staffIssue(user, id);
    const given = svc.plain(body, ['version', 'assigneeId']);
    const version = svc.versionOf(given);
    if (typeof given.assigneeId !== 'string' || !TEXT_ID.test(given.assigneeId)) throw svc.invalid({ assigneeId: 'invalid' });
    live(issue);
    const target = await db.findUserById(given.assigneeId);
    if (!target || !svc.canHandle(target, issue.unitId)) throw svc.fail(400, 'not_a_handler');
    if (issue.assigneeId === target.id) return staffAnswer(issue);
    const saved = await svc.save({ ...issue, assigneeId: target.id, status: issue.status === 'new' ? 'assigned' : issue.status }, version,
      [evt('assigned', user, { from: issue.assigneeId, to: target.id })]);
    return staffAnswer(saved);
  };

  svc.setStatus = async (user, id, body) => {
    const issue = await staffIssue(user, id);
    const given = svc.plain(body, ['version', 'status', 'text']);
    const version = svc.versionOf(given);
    if (!R.STAFF_STATUSES.includes(given.status)) throw svc.invalid({ status: 'invalid' });
    const text = noteOf(given, R.NEEDS_NOTE.includes(given.status));
    if (issue.status === 'closed' || issue.status === 'rejected' || (issue.status === 'resolved' && given.status !== 'in_progress')) throw svc.fail(409, 'closed');
    if (issue.status === given.status) throw svc.invalid({ status: 'same' });
    const at = svc.nowIso();
    const next = { ...issue, status: given.status };
    if (given.status === 'resolved') next.resolvedAt = at;
    if (given.status === 'rejected') next.closedAt = at;
    if (given.status === 'in_progress') {
      next.resolvedAt = null;
      if (!issue.assigneeId && svc.rights.handles(user, issue)) next.assigneeId = user.id;
    }
    const events = [evt('status', user, { from: issue.status, to: given.status, text, at })];
    if (next.assigneeId !== issue.assigneeId) events.push(evt('assigned', user, { from: issue.assigneeId, to: next.assigneeId, at }));
    const saved = await svc.save(next, version, events);
    if (given.status === 'rejected') svc.audit({ action: 'issue_rejected', name: `${issue.ref} ${issue.unitId}` }, user);
    return staffAnswer(saved);
  };

  svc.setPriority = async (user, id, body) => {
    const issue = await staffIssue(user, id, { manage: true });
    const given = svc.plain(body, ['version', 'priority']);
    const version = svc.versionOf(given);
    if (!R.PRIORITIES.includes(given.priority)) throw svc.invalid({ priority: 'invalid' });
    live(issue);
    if (given.priority === issue.priority) return staffAnswer(issue);
    const saved = await svc.save({ ...issue, priority: given.priority, dueAt: R.dueAt(issue.createdAt, svc.slaOf(issue.category), given.priority) }, version,
      [evt('priority', user, { from: issue.priority, to: given.priority, internal: true })]);
    return staffAnswer(saved);
  };

  svc.reassign = async (user, id, body) => {
    const issue = await staffIssue(user, id, { manage: true });
    const given = svc.plain(body, ['version', 'unitId', 'text']);
    const version = svc.versionOf(given);
    const unit = typeof given.unitId === 'string' ? access.tree().byId.get(given.unitId) : null;
    if (!unit || unit.active === false || unit.id === issue.unitId) throw svc.invalid({ unitId: 'invalid' });
    const text = noteOf(given, true);
    live(issue);
    const saved = await svc.save({ ...issue, unitId: unit.id, assigneeId: null, status: 'new' }, version, [evt('reassigned', user, { from: issue.unitId, to: unit.id, text, internal: true })]);
    svc.audit({ action: 'issue_reassigned', name: `${issue.ref} ${issue.unitId} ${unit.id}` }, user);
    return { issue: svc.pub(saved, await svc.names([saved.reporterId]), false) };
  };

  svc.handlers = async (user, query) => {
    needStaff(user);
    const unitId = svc.get(query, 'unitId');
    if (!unitId) throw svc.invalid({ unitId: 'invalid' });
    if (!access.tree().byId.has(unitId) || !(svc.rights.handles(user, { unitId }) || svc.rights.manages(user, { unitId }))) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    const covering = access.tree().ancestors(unitId);
    const out = new Map();
    for (const role of access.roles()) {
      if (out.size >= HANDLERS_MAX) break;
      if (!access.rolePermissions(role.id).has('issues.handle')) continue;
      for (const u of await db.listUsers({ roleId: role.id, roleScopeUnitIds: covering, q, active: true, limit: HANDLER_ROLES_LIMIT })) {
        if (out.size >= HANDLERS_MAX) break;
        if (!out.has(u.id) && svc.canHandle(u, unitId)) out.set(u.id, { id: u.id, name: u.name || '' });
      }
    }
    return { items: [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'th')) };
  };

  svc.report = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['issues.manage'], svc.get(query, 'unitId'));
    if (Array.isArray(unitIds) && !unitIds.length) return { rows: [] };
    const list = await db.issueCounts({ ...(unitIds ? { unitIds } : {}), ...svc.rangeOf(query), now: svc.nowIso() });
    const rows = new Map();
    for (const c of list) {
      const key = `${c.unitId}\n${c.category}`;
      if (!rows.has(key)) rows.set(key, { unitId: c.unitId, category: c.category, total: 0, byStatus: {}, overdue: 0, ratingSum: 0, ratingCount: 0, resolved: 0, hoursSum: 0 });
      const r = rows.get(key);
      r.total += c.count;
      r.byStatus[c.status] = (r.byStatus[c.status] || 0) + c.count;
      r.overdue += c.overdue;
      r.ratingSum += c.ratingSum;
      r.ratingCount += c.ratingCount;
      if (c.status === 'resolved' || c.status === 'closed') r.resolved += c.count;
      r.hoursSum += c.resolveHoursSum;
    }
    const round = (x) => Math.round(x * 100) / 100;
    return {
      rows: [...rows.values()].map((r) => ({
        unitId: r.unitId, category: r.category, total: r.total, byStatus: r.byStatus, overdue: r.overdue, ratingCount: r.ratingCount,
        meanRating: r.ratingCount ? round(r.ratingSum / r.ratingCount) : null, meanHours: r.resolved ? round(r.hoursSum / r.resolved) : null,
      })),
    };
  };
};
