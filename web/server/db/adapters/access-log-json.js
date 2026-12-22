'use strict';

const LIMIT = 5000;
const BATCH = 500;
const KINDS = new Set(['user', 'apikey', 'system']);
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v.map(String) : [String(v)]);
const newest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
const ms = (v) => (v ? Date.parse(v) : NaN);

module.exports = function accessLogJson({ data, persist, copy }) {
  data.dataAccess = data.dataAccess || [];

  const inTime = (at, from, to) => {
    const t = Date.parse(at);
    const f = ms(from);
    const u = ms(to);
    return (Number.isNaN(f) || t >= f) && (Number.isNaN(u) || t < u);
  };

  const matches = ({ subjectId, viewerId, what, unitIds, from, to } = {}) => {
    const whats = asList(what);
    const units = Array.isArray(unitIds) ? new Set(unitIds.map(String)) : null;
    return (r) => (!subjectId || r.subjectId === String(subjectId)) && (!viewerId || r.viewerId === String(viewerId))
      && (!whats || whats.includes(r.what)) && (!units || (r.unitId !== null && units.has(r.unitId))) && inTime(r.at, from, to);
  };

  const personal = ({ subjectId, from, to, sources, accessWhats } = {}) => {
    const id = String(subjectId || '');
    if (!id) return [];
    const want = asList(sources) || ['grades', 'records', 'access'];
    const whats = asList(accessWhats);
    const out = [];
    if (want.includes('grades')) {
      for (const v of data.gradeViews || []) {
        if (v.studentId === id && v.viewerId !== id && inTime(v.at, from, to)) out.push({ id: v.id, at: v.at, source: 'grades', what: `grades.${v.what}`, viewerId: v.viewerId, viewerKind: 'user', viewerRef: null });
      }
    }
    if (want.includes('records')) {
      for (const v of data.recordViews || []) {
        if (v.recordUserId === id && v.viewerId !== id && inTime(v.at, from, to)) out.push({ id: v.id, at: v.at, source: 'records', what: `records.${v.what}`, viewerId: v.viewerId, viewerKind: 'user', viewerRef: null });
      }
    }
    if (want.includes('access')) {
      for (const r of data.dataAccess) {
        if (r.subjectId === id && r.viewerId !== id && (!whats || whats.includes(r.what)) && inTime(r.at, from, to)) {
          out.push({ id: r.id, at: r.at, source: 'access', what: r.what, viewerId: r.viewerId, viewerKind: r.viewerKind, viewerRef: r.viewerRef });
        }
      }
    }
    return out;
  };

  return {
    async addDataAccess(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return 0;
      if (items.length > BATCH) throw new Error(`addDataAccess takes at most ${BATCH} rows`);
      const now = new Date().toISOString();
      const rows = items.map((r) => {
        if (!r || typeof r.id !== 'string' || !r.id || typeof r.subjectId !== 'string' || !r.subjectId || typeof r.what !== 'string' || !r.what) throw new Error('a data access row needs an id, a subject and what');
        const kind = KINDS.has(r.viewerKind) ? r.viewerKind : 'user';
        return {
          id: r.id, subjectId: r.subjectId, viewerId: r.viewerId ? String(r.viewerId) : null, viewerKind: kind, viewerRef: r.viewerRef ? String(r.viewerRef) : null,
          what: r.what, ref: String(r.ref || '').slice(0, 80), unitId: r.unitId ? String(r.unitId) : null, at: r.at ? new Date(r.at).toISOString() : now,
        };
      });
      const ids = new Set(data.dataAccess.map((r) => r.id));
      const fresh = rows.filter((r) => !ids.has(r.id) && ids.add(r.id));
      data.dataAccess.push(...fresh);
      await persist();
      return fresh.length;
    },

    async listDataAccess({ limit = 50, offset = 0, ...filter } = {}) {
      const from = off(offset);
      return data.dataAccess.filter(matches(filter)).sort(newest).slice(from, from + lim(limit)).map(copy);
    },

    async countDataAccess(filter = {}) {
      return data.dataAccess.filter(matches(filter)).length;
    },

    async listPersonalViews({ limit = 50, offset = 0, ...filter } = {}) {
      const from = off(offset);
      return personal(filter).sort(newest).slice(from, from + lim(limit)).map(({ id, ...row }) => copy(row));
    },

    async countPersonalViews(filter = {}) {
      return personal(filter).length;
    },

    async dataAccessHeavy({ from, to, unitIds, minSubjects = 50, limit = 200 } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds.map(String)) : null;
      const by = new Map();
      for (const r of data.dataAccess) {
        if (!inTime(r.at, from, to) || (units && (r.unitId === null || !units.has(r.unitId)))) continue;
        const key = `${r.viewerKind}|${r.viewerId || r.viewerRef || ''}`;
        if (!by.has(key)) by.set(key, { viewerId: r.viewerId, viewerKind: r.viewerKind, viewerRef: r.viewerId ? null : r.viewerRef, subjects: new Set(), reads: 0 });
        const e = by.get(key);
        e.subjects.add(r.subjectId);
        e.reads += 1;
      }
      const min = Math.max(1, Math.floor(Number(minSubjects) || 1));
      return [...by.values()].filter((e) => e.subjects.size >= min)
        .map((e) => ({ viewerId: e.viewerId, viewerKind: e.viewerKind, viewerRef: e.viewerRef, subjects: e.subjects.size, reads: e.reads }))
        .sort((a, b) => b.subjects - a.subjects || (String(a.viewerId || a.viewerRef) < String(b.viewerId || b.viewerRef) ? -1 : 1))
        .slice(0, lim(limit));
    },

    async countDataAccessBefore({ before }) {
      return data.dataAccess.filter((r) => r.at < before).length;
    },

    async deleteDataAccessBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      let removed = 0;
      data.dataAccess = data.dataAccess.filter((r) => {
        if (removed >= max || !(r.at < before)) return true;
        removed += 1;
        return false;
      });
      if (removed) await persist();
      return removed;
    },
  };
};
