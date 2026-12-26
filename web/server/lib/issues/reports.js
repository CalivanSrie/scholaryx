'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const { holdOwnFiles } = require('../keyed-lock');

const KEYS = ['category', 'campusId', 'building', 'room', 'place', 'title', 'description', 'priority', 'photoIds'];
const EVENT_PAGE = 200;
const EVENT_OFFSET = /^\d{1,7}$/;

module.exports = function reports(svc) {
  const { db } = svc;

  svc.role = (user, issue) => {
    if (svc.rights.staffOf(user, issue)) return 'staff';
    return issue.reporterId === user.id && svc.rights.active(user) ? 'reporter' : null;
  };

  const settled = (i) => i.status === 'resolved' || i.status === 'closed';
  svc.reopenOpen = (i) => i.reopened < R.LIMITS.reopens && Boolean(i.resolvedAt) && svc.clock() <= Date.parse(i.resolvedAt) + svc.config().reopenDays * R.DAY;
  svc.rateOpen = (i) => Boolean(i.resolvedAt) && svc.clock() <= Date.parse(i.resolvedAt) + svc.config().rateDays * R.DAY;

  svc.pub = (i, names, staff = false) => {
    const a = i.assigneeId ? names.get(i.assigneeId) : null;
    const r = names.get(i.reporterId);
    return {
      id: i.id, ref: i.ref, category: i.category, campusId: i.campusId, building: i.building, room: i.room, place: i.place, title: i.title, description: i.description, priority: i.priority,
      status: i.status, dueAt: i.dueAt, overdue: R.overdue(i, svc.clock()), createdAt: i.createdAt, updatedAt: i.updatedAt, resolvedAt: i.resolvedAt, closedAt: i.closedAt, reopened: i.reopened,
      rating: i.rating, ratingNote: i.ratingNote, ratedAt: i.ratedAt, version: i.version, assignee: a ? { id: a.id, name: a.name || '' } : null,
      ...(staff ? { unitId: i.unitId, reporter: r ? { id: r.id, name: r.name || '', email: r.email || '' } : { id: i.reporterId, name: '', email: '' } } : {}),
    };
  };

  svc.eventView = async (e, ctx) => {
    const by = e.by === 'system' ? { system: true }
      : e.by === ctx.viewerId ? { self: true }
        : ctx.staff || e.by === ctx.assigneeId ? { name: (ctx.names.get(e.by) || {}).name || '' } : { staff: true };
    const unitName = (id) => {
      const u = id ? ctx.tree.byId.get(id) : null;
      return u && u.name ? u.name : null;
    };
    let { from, to } = e;
    if (e.what === 'assigned') {
      const shown = (id) => (ctx.staff || id === ctx.assigneeId ? (ctx.names.get(id) || {}).name || '' : { staff: true });
      from = from ? shown(from) : null;
      to = to ? shown(to) : null;
    }
    if (e.what === 'reassigned') {
      from = unitName(from);
      to = unitName(to);
    }
    return { id: e.id, what: e.what, from, to, text: e.text, internal: e.internal, by, at: e.at, photos: await svc.photoViews(e.by, e.photoIds) };
  };

  svc.options = async (user) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const tree = svc.access.tree();
    return {
      categories: svc.config().categories.filter((c) => c.active).map((c) => ({ key: c.key, name: c.name, anyPriority: svc.rights.handles(user, { unitId: c.unitId }) })),
      campuses: tree.list.filter((u) => u.kind === 'campus' && u.active !== false).map((u) => ({ id: u.id, code: u.code || '', name: u.name })),
      priorities: svc.rights.handlesAny(user) ? R.PRIORITIES : ['normal', 'urgent'],
      ...(svc.rights.handlesAny(user) || svc.rights.managesAny(user) ? svc.unitsFor(user) : {}),
    };
  };

  svc.unitsFor = (user) => {
    const tree = svc.access.tree();
    const scope = svc.scopeOf(user, ['issues.handle', 'issues.manage']);
    const all = svc.rights.managesAny(user);
    const allowed = scope === null ? null : new Set(scope);
    const units = tree.list.filter((u) => u.active !== false && (all || !allowed || allowed.has(u.id))).map((u) => ({ id: u.id, kind: u.kind, subtype: u.subtype || '', parentId: u.parentId || null, name: u.name }));
    return { units, scope, manageScope: svc.scopeOf(user, ['issues.manage']) };
  };

  svc.create = async (user, body) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const given = svc.plain(body, KEYS);
    const fields = {};
    const cat = svc.config().categories.find((c) => c.key === given.category && c.active);
    if (!cat) fields.category = 'invalid';
    const tree = svc.access.tree();
    const campusRaw = given.campusId === undefined || given.campusId === '' ? null : given.campusId;
    const campus = campusRaw === null ? null : typeof campusRaw === 'string' ? tree.byId.get(campusRaw) : null;
    if (campusRaw !== null && !(campus && campus.kind === 'campus' && campus.active !== false)) fields.campusId = 'invalid';
    const short = (k, max) => {
      const raw = given[k] === undefined ? '' : given[k];
      const v = svc.text(raw, max + 1);
      if (typeof raw !== 'string' || Array.from(v).length > max) fields[k] = 'invalid';
      return v;
    };
    const building = short('building', R.LIMITS.building);
    const room = short('room', R.LIMITS.room);
    const place = short('place', R.LIMITS.place);
    if (!room && !place && !fields.room && !fields.place) fields.place = 'required';
    const title = svc.text(given.title, R.LIMITS.title + 1);
    if (!title || Array.from(title).length > R.LIMITS.title) fields.title = 'invalid';
    const rawDescription = given.description === undefined ? '' : given.description;
    const description = typeof rawDescription === 'string' ? svc.longText(rawDescription, R.LIMITS.description + 1) : null;
    if (description === null || Array.from(description).length > R.LIMITS.description) fields.description = 'invalid';
    const priority = given.priority === undefined ? 'normal' : given.priority;
    const mayAny = cat ? svc.rights.handles(user, { unitId: cat.unitId }) : false;
    if (!R.PRIORITIES.includes(priority) || (!mayAny && priority !== 'normal' && priority !== 'urgent')) fields.priority = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    const photoIds = await svc.ownPhotos(user, given.photoIds, R.LIMITS.photos);
    const createdAt = svc.nowIso();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const saved = await db.addIssue({
          id: `iss_${crypto.randomUUID()}`, ref: R.newRef(), reporterId: user.id, category: cat.key, unitId: cat.unitId, campusId: campus ? campus.id : null, building, room, place, title, description,
          photoIds, priority, status: 'new', assigneeId: null, dueAt: R.dueAt(createdAt, cat.slaHours, priority), resolvedAt: null, closedAt: null, reopened: 0, rating: null, ratingNote: '',
          ratedAt: null, createdAt,
        }, { what: 'created', from: null, to: 'new', text: '', photoIds: [], internal: false, by: user.id, at: createdAt });
        return { issue: svc.pub(saved, new Map([[user.id, user]])) };
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    throw svc.fail(503, 'try_again');
  };

  svc.me = async (user, query) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const view = svc.get(query, 'status') || 'all';
    if (!R.VIEWS.includes(view)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { reporterId: user.id, ...(R.statusGroup(view) ? { status: R.statusGroup(view) } : {}) };
    const [list, total] = await Promise.all([db.listIssues({ ...filter, limit, offset }), db.countIssues(filter)]);
    return {
      items: list.map((i) => ({ id: i.id, ref: i.ref, category: i.category, title: i.title, status: i.status, createdAt: i.createdAt, resolvedAt: i.resolvedAt, rating: i.rating })), total,
    };
  };

  svc.view = async (user, id, query = null) => {
    const issue = await svc.issueOf(id);
    const role = issue ? svc.role(user, issue) : null;
    if (!role) throw svc.fail(404, 'not_found');
    const staff = role === 'staff';
    const rawOffset = svc.get(query, 'offset');
    if (rawOffset !== '' && !EVENT_OFFSET.test(rawOffset)) throw svc.invalid({ offset: 'invalid' });
    const offset = rawOffset === '' ? 0 : Number(rawOffset);
    const page = await db.listIssueEvents({ issueId: issue.id, ...(staff ? {} : { internal: false }), limit: EVENT_PAGE + 1, offset });
    const events = page.slice(0, EVENT_PAGE);
    const ids = [issue.reporterId, issue.assigneeId, ...events.flatMap((e) => [e.by, e.what === 'assigned' ? e.from : null, e.what === 'assigned' ? e.to : null])];
    const names = await svc.names(ids);
    const ctx = { names, staff, viewerId: user.id, assigneeId: issue.assigneeId, tree: svc.access.tree() };
    const cat = svc.categoryOf(issue.category);
    return {
      issue: svc.pub(issue, names, staff),
      category: { key: issue.category, name: cat ? cat.name : { en: issue.category, th: issue.category } },
      events: await Promise.all(events.map((e) => svc.eventView(e, ctx))),
      eventsNext: page.length > EVENT_PAGE ? offset + EVENT_PAGE : null,
      photos: await svc.photoViews(issue.reporterId, issue.photoIds),
      viewer: {
        reporter: issue.reporterId === user.id, staff, handler: svc.rights.handles(user, issue), manager: svc.rights.manages(user, issue),
        reopenDays: svc.config().reopenDays, rateDays: svc.config().rateDays, maxReopens: R.LIMITS.reopens,
        canReopen: issue.reporterId === user.id && settled(issue) && svc.reopenOpen(issue),
        canRate: issue.reporterId === user.id && settled(issue) && !issue.rating && svc.rateOpen(issue),
      },
    };
  };

  svc.download = async (user, id, fileId) => {
    const issue = await svc.issueOf(id);
    const role = issue ? svc.role(user, issue) : null;
    if (!role || typeof fileId !== 'string' || !R.FILE_ID.test(fileId) || !svc.files) throw svc.fail(404, 'not_found');
    let owner = issue.photoIds.includes(fileId) ? issue.reporterId : null;
    if (!owner) {
      const [e] = await db.listIssueEvents({ issueId: issue.id, ...(role === 'staff' ? {} : { internal: false }), photoId: fileId, limit: 1 });
      owner = e && e.photoIds.includes(fileId) ? e.by : null;
    }
    const file = owner ? await svc.files.read(owner, fileId) : null;
    if (!file) throw svc.fail(404, 'not_found');
    return file;
  };

  holdOwnFiles(svc, ['create']);
};
