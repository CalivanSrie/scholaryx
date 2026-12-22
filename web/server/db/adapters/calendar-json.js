'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const TOUCH_MS = 15 * 60 * 1000;
const FIELDS = ['userId', 'name', 'sources', 'lang', 'tokenHash', 'tokenHint', 'status', 'revokedReason', 'createdAt', 'lastFetchedAt', 'fetches', 'revokedAt'];
const STATUSES = new Set(['active', 'revoked']);
const REASONS = new Set(['owner', 'rotated', 'account', 'admin', 'idle']);
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const ms = (v) => (v ? Date.parse(v) : NaN);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const iso = (v) => (v ? new Date(v).toISOString() : null);

module.exports = function calendarJson({ data, persist, copy, ConflictError }) {
  data.calendarFeeds = data.calendarFeeds || [];
  const byId = new Map(data.calendarFeeds.map((f) => [f.id, f]));
  const byHash = new Map(data.calendarFeeds.map((f) => [f.tokenHash, f]));
  const nowIso = () => new Date().toISOString();

  const rowOf = (f, cur) => {
    const row = { id: f.id || `cf_${crypto.randomUUID()}` };
    for (const k of FIELDS) row[k] = f[k] === undefined ? null : JSON.parse(JSON.stringify(f[k]));
    row.sources = Array.isArray(row.sources) ? row.sources.map(String) : [];
    row.status = STATUSES.has(row.status) ? row.status : 'active';
    row.revokedReason = row.status === 'revoked' && REASONS.has(row.revokedReason) ? row.revokedReason : null;
    row.revokedAt = row.status === 'revoked' ? iso(row.revokedAt) || nowIso() : null;
    row.createdAt = cur ? cur.createdAt : iso(row.createdAt) || nowIso();
    row.lastFetchedAt = iso(row.lastFetchedAt);
    row.fetches = Math.max(0, Math.floor(Number(row.fetches) || 0));
    row.version = (cur ? cur.version : 0) + 1;
    return row;
  };

  const matches = ({ userId, status, revokedSince } = {}) => {
    const statuses = asList(status);
    return (f) => (!userId || f.userId === userId) && (!statuses || statuses.includes(f.status)) && (!revokedSince || (f.revokedAt && ms(f.revokedAt) >= ms(revokedSince)));
  };
  const order = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

  return {
    async getCalendarFeed(id) {
      const f = byId.get(id);
      return f ? copy(f) : null;
    },

    async findCalendarFeedByHash(hash) {
      const f = typeof hash === 'string' ? byHash.get(hash) : null;
      return f ? copy(f) : null;
    },

    async listCalendarFeeds({ limit = 50, offset = 0, ...filter } = {}) {
      return page(data.calendarFeeds.filter(matches(filter)).sort(order), limit, offset).map(copy);
    },

    async countCalendarFeeds(filter = {}) {
      return data.calendarFeeds.filter(matches(filter)).length;
    },

    async saveCalendarFeed(f, { expectedVersion = 0 } = {}) {
      const cur = f.id ? byId.get(f.id) || null : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = rowOf(f, cur);
      if (!row.userId || !row.tokenHash) throw new ConflictError('feed');
      const other = byHash.get(row.tokenHash);
      if (other && other.id !== row.id) throw new ConflictError('token');
      if (cur) {
        if (cur.tokenHash !== row.tokenHash) byHash.delete(cur.tokenHash);
        data.calendarFeeds[data.calendarFeeds.indexOf(cur)] = row;
      } else {
        data.calendarFeeds.push(row);
      }
      byId.set(row.id, row);
      byHash.set(row.tokenHash, row);
      await persist();
      return copy(row);
    },

    async touchCalendarFeed({ id, at }) {
      const f = byId.get(id);
      const when = ms(at);
      if (!f || f.status !== 'active' || !Number.isFinite(when)) return false;
      if (f.lastFetchedAt && when - ms(f.lastFetchedAt) < TOUCH_MS) return false;
      f.lastFetchedAt = new Date(when).toISOString();
      f.fetches = (Number(f.fetches) || 0) + 1;
      await persist();
      return true;
    },

    async revokeCalendarFeeds({ userId, all = false, reason, at } = {}) {
      if (!REASONS.has(reason)) throw new RangeError('revokeCalendarFeeds needs a reason');
      if (!all && !userId) throw new RangeError('revokeCalendarFeeds needs userId or all');
      const when = iso(at) || nowIso();
      let n = 0;
      for (const f of data.calendarFeeds) {
        if (f.status !== 'active' || (!all && f.userId !== userId)) continue;
        Object.assign(f, { status: 'revoked', revokedReason: reason, revokedAt: when, version: f.version + 1 });
        n += 1;
      }
      if (n) await persist();
      return n;
    },

    async calendarInvigilatedSlots({ userId, from, to, limit = 500 } = {}) {
      if (!userId) return [];
      const slots = Array.isArray(data.examSlots) ? data.examSlots : [];
      return page(slots.filter((s) => {
        const p = s.published;
        return s.status !== 'cancelled' && p && typeof p === 'object' && Array.isArray(p.invigilatorIds) && p.invigilatorIds.includes(userId)
          && typeof p.date === 'string' && (!from || p.date >= from) && (!to || p.date <= to);
      }).sort((a, b) => String(a.published.date).localeCompare(String(b.published.date)) || String(a.published.start || '').localeCompare(String(b.published.start || '')) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), limit, 0)
        .map((s) => ({ id: s.id, sectionId: s.sectionId, kind: s.kind, cancel: s.cancel === true, published: copy(s.published) }));
    },

    async countRevokedCalendarFeedsBefore({ before }) {
      return data.calendarFeeds.filter((f) => f.status === 'revoked' && f.revokedAt && f.revokedAt < before).length;
    },

    async deleteRevokedCalendarFeedsBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let removed = 0;
      data.calendarFeeds = data.calendarFeeds.filter((f) => {
        if (removed >= max || !(f.status === 'revoked' && f.revokedAt && f.revokedAt < before)) return true;
        removed += 1;
        byId.delete(f.id);
        if (byHash.get(f.tokenHash) === f) byHash.delete(f.tokenHash);
        return false;
      });
      if (removed) await persist();
      return removed;
    },
  };
};
