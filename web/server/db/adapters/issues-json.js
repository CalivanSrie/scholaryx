'use strict';

const crypto = require('node:crypto');
const { oldestWrittenFirst } = require('../ordering');

const LIMIT = 5000;
const OPEN = ['new', 'assigned', 'in_progress', 'waiting'];
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const ms = (v) => (v ? Date.parse(v) : NaN);
const FIELDS = ['ref', 'reporterId', 'category', 'unitId', 'campusId', 'building', 'room', 'place', 'title', 'description', 'photoIds', 'priority', 'status', 'assigneeId', 'dueAt',
  'resolvedAt', 'closedAt', 'reopened', 'rating', 'ratingNote', 'ratedAt'];
const norm = (v) => String(v || '').normalize('NFC').toLowerCase();

module.exports = function issuesJson({ data, persist, copy, ConflictError }) {
  data.issues = data.issues || [];
  data.issueEvents = data.issueEvents || [];
  const nowIso = () => new Date().toISOString();
  const issueRow = (i, cur) => {
    const row = { id: i.id || `iss_${crypto.randomUUID()}` };
    for (const k of FIELDS) row[k] = i[k] === undefined ? null : JSON.parse(JSON.stringify(i[k]));
    row.photoIds = Array.isArray(row.photoIds) ? row.photoIds : [];
    row.building = row.building || '';
    row.room = row.room || '';
    row.place = row.place || '';
    row.description = row.description || '';
    row.ratingNote = row.ratingNote || '';
    row.reopened = Number(row.reopened) || 0;
    row.version = (cur ? cur.version : 0) + 1;
    row.createdAt = cur ? cur.createdAt : i.createdAt || nowIso();
    row.updatedAt = cur ? nowIso() : row.createdAt;
    return row;
  };
  const eventRow = (issueId, e) => ({
    id: `ise_${crypto.randomUUID()}`, issueId, what: e.what, from: e.from === undefined || e.from === null ? null : String(e.from), to: e.to === undefined || e.to === null ? null : String(e.to),
    text: e.text || '', photoIds: Array.isArray(e.photoIds) ? [...e.photoIds] : [], internal: e.internal === true, by: String(e.by || ''), at: e.at || nowIso(),
  });
  const matches = ({ unitIds, reporterId, assigneeId, unassigned, status, category, priority, overdueAt, q, from, to, updatedSince } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const needle = norm(q).trim();
    return (i) => (!units || units.has(i.unitId)) && (!reporterId || i.reporterId === reporterId) && (!assigneeId || i.assigneeId === assigneeId) && (!unassigned || !i.assigneeId)
      && (!statuses || statuses.includes(i.status)) && (!category || i.category === category) && (!priority || i.priority === priority)
      && (!overdueAt || (OPEN.includes(i.status) && ms(i.dueAt) < ms(overdueAt)))
      && (!needle || i.ref.toLowerCase() === needle || norm(i.title).includes(needle)) && (!from || ms(i.createdAt) >= ms(from)) && (!to || ms(i.createdAt) < ms(to))
      && (!updatedSince || ms(i.updatedAt) >= ms(updatedSince));
  };
  const newest = (a, b) => ms(b.createdAt) - ms(a.createdAt) || a.id.localeCompare(b.id);
  const refTaken = (ref, id) => data.issues.some((x) => x.ref === ref && x.id !== id);

  return {
    async addIssue(issue, event = null) {
      const id = issue.id || `iss_${crypto.randomUUID()}`;
      if (data.issues.some((x) => x.id === id) || refTaken(issue.ref, id)) throw new ConflictError('ref');
      const row = issueRow({ ...issue, id }, null);
      data.issues.push(row);
      if (event) data.issueEvents.push(eventRow(row.id, event));
      await persist();
      return copy(row);
    },

    async getIssue(id) {
      const i = data.issues.find((x) => x.id === id);
      return i ? copy(i) : null;
    },

    async getIssueByRef(ref) {
      const i = data.issues.find((x) => x.ref === String(ref || '').toUpperCase());
      return i ? copy(i) : null;
    },

    async listIssues({ limit = 50, offset = 0, ...filter } = {}) {
      return page(data.issues.filter(matches(filter)).sort(newest), limit, offset).map(copy);
    },

    async countIssues(filter = {}) {
      return data.issues.filter(matches(filter)).length;
    },

    async saveIssue(issue, { expectedVersion = 0, events = [] } = {}) {
      const i = data.issues.findIndex((x) => x.id === issue.id);
      const cur = i >= 0 ? data.issues[i] : null;
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = issueRow({ ...cur, ...issue, createdAt: cur.createdAt }, cur);
      data.issues[i] = row;
      for (const e of events) data.issueEvents.push(eventRow(row.id, e));
      await persist();
      return copy(row);
    },

    async appendIssueEvents(issueId, { expectedVersion = 0, events = [] } = {}) {
      const cur = data.issues.find((x) => x.id === issueId);
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      for (const e of events) data.issueEvents.push(eventRow(cur.id, e));
      await persist();
      return copy(cur);
    },

    async listIssueEvents({ issueId, issueIds, internal, what, since, photoId, limit = 200, offset = 0 } = {}) {
      const ids = Array.isArray(issueIds) ? new Set(issueIds) : null;
      const whats = asList(what);
      const list = oldestWrittenFirst(data.issueEvents.filter((e) => (!issueId || e.issueId === issueId) && (!ids || ids.has(e.issueId)) && (internal === undefined || internal === null || e.internal === internal)
        && (!whats || whats.includes(e.what)) && (!since || ms(e.at) >= ms(since)) && (!photoId || e.photoIds.includes(String(photoId)))), (a, b) => ms(a.at) - ms(b.at));
      return page(list, limit, offset).map(copy);
    },

    async issueCounts({ unitIds, from, to, now } = {}) {
      const at = ms(now || nowIso());
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const out = new Map();
      for (const i of data.issues) {
        if ((units && !units.has(i.unitId)) || (from && ms(i.createdAt) < ms(from)) || (to && ms(i.createdAt) >= ms(to))) continue;
        const key = `${i.unitId}\n${i.category}\n${i.status}`;
        if (!out.has(key)) out.set(key, { unitId: i.unitId, category: i.category, status: i.status, count: 0, overdue: 0, ratingSum: 0, ratingCount: 0, resolveHoursSum: 0 });
        const c = out.get(key);
        c.count += 1;
        if (OPEN.includes(i.status) && ms(i.dueAt) < at) c.overdue += 1;
        if (i.rating) {
          c.ratingSum += i.rating;
          c.ratingCount += 1;
        }
        if (i.resolvedAt) c.resolveHoursSum += (ms(i.resolvedAt) - ms(i.createdAt)) / 3600e3;
      }
      return [...out.values()].sort((a, b) => a.unitId.localeCompare(b.unitId) || a.category.localeCompare(b.category) || a.status.localeCompare(b.status));
    },

    async closeResolvedIssues({ before, at } = {}) {
      const stamp = at || nowIso();
      let n = 0;
      for (let k = 0; k < data.issues.length; k += 1) {
        const cur = data.issues[k];
        if (cur.status !== 'resolved' || !cur.resolvedAt || !(ms(cur.resolvedAt) < ms(before))) continue;
        data.issues[k] = { ...cur, status: 'closed', closedAt: stamp, version: cur.version + 1, updatedAt: stamp };
        data.issueEvents.push(eventRow(cur.id, { what: 'status', from: 'resolved', to: 'closed', by: 'system', at: stamp }));
        n += 1;
      }
      if (n) await persist();
      return n;
    },

    async issuePhotoUse({ ids } = {}) {
      const wanted = new Set(Array.isArray(ids) ? ids.map(String) : []);
      const used = new Set();
      for (const i of data.issues) for (const id of i.photoIds) if (wanted.has(id)) used.add(id);
      for (const e of data.issueEvents) for (const id of e.photoIds) if (wanted.has(id)) used.add(id);
      return [...used];
    },

    async countIssuePhotosClosedBefore({ before }) {
      const withEventPhotos = new Set(data.issueEvents.filter((e) => e.photoIds.length).map((e) => e.issueId));
      return data.issues.filter((i) => ['closed', 'rejected'].includes(i.status) && i.closedAt && ms(i.closedAt) < ms(before) && (i.photoIds.length || withEventPhotos.has(i.id))).length;
    },

    async issuePhotosClosedBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      const eventsOf = new Map();
      for (const e of data.issueEvents) {
        if (!e.photoIds.length) continue;
        if (!eventsOf.has(e.issueId)) eventsOf.set(e.issueId, []);
        eventsOf.get(e.issueId).push(e);
      }
      return data.issues.filter((i) => ['closed', 'rejected'].includes(i.status) && i.closedAt && ms(i.closedAt) < ms(before) && (i.photoIds.length || eventsOf.has(i.id)))
        .sort((a, b) => ms(a.closedAt) - ms(b.closedAt) || a.id.localeCompare(b.id))
        .slice(0, max)
        .map((i) => ({
          issueId: i.id,
          files: [...i.photoIds.map((id) => ({ owner: i.reporterId, id })), ...(eventsOf.get(i.id) || []).flatMap((e) => e.photoIds.map((id) => ({ owner: e.by, id })))],
        }));
    },

    async clearIssuePhotos({ issueIds, before }) {
      const ids = new Set(Array.isArray(issueIds) ? issueIds.map(String) : []);
      let n = 0;
      for (let k = 0; k < data.issues.length; k += 1) {
        const cur = data.issues[k];
        if (!ids.has(cur.id) || !['closed', 'rejected'].includes(cur.status) || !cur.closedAt || !(ms(cur.closedAt) < ms(before))) continue;
        data.issues[k] = { ...cur, photoIds: [], version: cur.version + 1 };
        for (const e of data.issueEvents) if (e.issueId === cur.id && e.photoIds.length) e.photoIds = [];
        n += 1;
      }
      if (n) await persist();
      return n;
    },
  };
};
