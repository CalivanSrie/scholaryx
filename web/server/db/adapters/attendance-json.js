'use strict';

const crypto = require('node:crypto');
const { newestWrittenFirst } = require('../ordering');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const SESSION_FIELDS = ['sectionId', 'termId', 'unitId', 'date', 'mode', 'startsAt', 'lateAfter', 'endsAt', 'status', 'secret', 'openedBy', 'closedAt', 'closedBy', 'counts'];
const STATUSES = ['present', 'late', 'absent', 'excused'];
const emptyCounts = () => ({ present: 0, late: 0, absent: 0, excused: 0 });

module.exports = function attendanceJson({ data, persist, copy, ConflictError }) {
  data.attendanceSessions = data.attendanceSessions || [];
  data.attendanceMarks = data.attendanceMarks || [];
  data.attendanceChanges = data.attendanceChanges || [];
  data.attendancePlans = data.attendancePlans || [];
  data.attendanceWarnings = data.attendanceWarnings || [];
  const nowIso = () => new Date().toISOString();
  const sessionOf = (id) => data.attendanceSessions.find((s) => s.id === id) || null;
  const markIndex = (sessionId, userId) => data.attendanceMarks.findIndex((m) => m.sessionId === sessionId && m.userId === userId);
  const countsOf = (sessionId) => {
    const out = emptyCounts();
    for (const m of data.attendanceMarks) if (m.sessionId === sessionId && STATUSES.includes(m.status)) out[m.status] += 1;
    return out;
  };
  const markRow = (m, sectionId, version) => ({
    sessionId: m.sessionId, sectionId, userId: m.userId, status: m.status, source: m.source || 'teacher', at: m.at || nowIso(), deviceHash: m.deviceHash || null, version,
  });

  const sessionMatches = ({ sectionId, sectionIds, status, endsBefore } = {}) => {
    const statuses = asList(status);
    const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    return (s) => (!sectionId || s.sectionId === sectionId) && (!sections || sections.has(s.sectionId)) && (!statuses || statuses.includes(s.status))
      && (!endsBefore || Date.parse(s.endsAt) < Date.parse(endsBefore));
  };
  const markMatches = ({ sessionId, sectionId, userId, excludeUserId } = {}) => (m) => (!sessionId || m.sessionId === sessionId) && (!sectionId || m.sectionId === sectionId) && (!userId || m.userId === userId)
    && (!excludeUserId || m.userId !== excludeUserId);
  const warningMatches = ({ userId, sectionId, sectionIds, termId, unitIds, level, since } = {}) => {
    const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const levels = asList(level);
    return (w) => (!userId || w.userId === userId) && (!sectionId || w.sectionId === sectionId) && (!sections || sections.has(w.sectionId)) && (!termId || w.termId === termId)
      && (!units || units.has(w.unitId)) && (!levels || levels.includes(w.level)) && (!since || Date.parse(w.at) >= Date.parse(since));
  };
  const byNewest = (a, b) => String(b.at).localeCompare(String(a.at)) || a.sectionId.localeCompare(b.sectionId) || a.userId.localeCompare(b.userId) || String(a.level || a.id || '').localeCompare(String(b.level || b.id || ''));

  return {
    async getAttendanceSession(id) {
      const s = sessionOf(id);
      return s ? copy(s) : null;
    },

    async listAttendanceSessions({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.attendanceSessions.filter(sessionMatches(filter))
        .sort((a, b) => b.date.localeCompare(a.date) || String(b.startsAt).localeCompare(String(a.startsAt)) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countAttendanceSessions(filter = {}) {
      return data.attendanceSessions.filter(sessionMatches(filter)).length;
    },

    async saveAttendanceSession(s, { expectedVersion = 0 } = {}) {
      const i = s.id ? data.attendanceSessions.findIndex((x) => x.id === s.id) : -1;
      const cur = i >= 0 ? data.attendanceSessions[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { id: s.id || `ats_${crypto.randomUUID()}` };
      for (const k of SESSION_FIELDS) row[k] = s[k] === undefined ? null : JSON.parse(JSON.stringify(s[k]));
      row.counts = row.counts && typeof row.counts === 'object' ? { ...emptyCounts(), ...row.counts } : emptyCounts();
      if (row.status === 'open' && data.attendanceSessions.some((x) => x.id !== row.id && x.sectionId === row.sectionId && x.status === 'open')) throw new ConflictError('session_open');
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : s.createdAt || nowIso();
      if (cur) data.attendanceSessions[i] = row;
      else data.attendanceSessions.push(row);
      await persist();
      return copy(row);
    },

    async checkIn({ sessionId, sectionId, userId, status, at, deviceHash }) {
      const s = sessionOf(sessionId);
      if (!s || s.status !== 'open') return { ok: false, reason: 'not_open' };
      const i = markIndex(sessionId, userId);
      if (i >= 0) return { ok: false, reason: 'already', mark: copy(data.attendanceMarks[i]) };
      if (deviceHash && data.attendanceMarks.some((m) => m.sessionId === sessionId && m.deviceHash === deviceHash)) return { ok: false, reason: 'device_used' };
      const mark = markRow({ sessionId, userId, status, source: 'qr', at, deviceHash }, sectionId || s.sectionId, 1);
      data.attendanceMarks.push(mark);
      s.counts = countsOf(sessionId);
      await persist();
      return { ok: true, mark: copy(mark) };
    },

    async listAttendanceMarks({ limit = 5000, offset = 0, ...filter } = {}) {
      const list = data.attendanceMarks.filter(markMatches(filter)).sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.userId.localeCompare(b.userId));
      return page(list, limit, offset).map(copy);
    },

    async saveAttendanceMarks(sessionId, { items = [], changes = [], expectedStatus = null } = {}) {
      const s = sessionOf(sessionId);
      if (!s || (expectedStatus && s.status !== expectedStatus)) throw new ConflictError('session');
      const results = [];
      const written = new Set();
      for (const { mark, expectedVersion = 0 } of items) {
        const i = markIndex(sessionId, mark.userId);
        const cur = i >= 0 ? data.attendanceMarks[i] : null;
        if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) {
          results.push({ userId: mark.userId, ok: false, error: 'mark_changed' });
          continue;
        }
        const row = markRow({ ...mark, sessionId, deviceHash: cur ? cur.deviceHash : null }, s.sectionId, (cur ? cur.version : 0) + 1);
        if (cur) data.attendanceMarks[i] = row;
        else data.attendanceMarks.push(row);
        written.add(mark.userId);
        results.push({ userId: mark.userId, ok: true, version: row.version });
      }
      for (const c of changes) {
        if (!written.has(c.userId)) continue;
        data.attendanceChanges.push({
          id: `atc_${crypto.randomUUID()}`, sessionId, sectionId: s.sectionId, userId: c.userId, from: c.from || null, to: c.to, reason: String(c.reason || '').slice(0, 300), by: c.by, at: c.at || nowIso(),
        });
      }
      if (written.size) s.counts = countsOf(sessionId);
      await persist();
      return results;
    },

    async closeAttendanceSession({ sessionId, expectedVersion, missing = [], at, by }) {
      const s = sessionOf(sessionId);
      if (!s || s.version !== Number(expectedVersion) || s.status !== 'open') throw new ConflictError('version');
      const when = at || nowIso();
      for (const m of missing) {
        if (markIndex(sessionId, m.userId) >= 0) continue;
        data.attendanceMarks.push(markRow({ sessionId, userId: m.userId, status: m.status, source: m.source || 'system', at: when }, s.sectionId, 1));
      }
      s.status = 'closed';
      s.closedAt = when;
      s.closedBy = by || 'system';
      s.counts = countsOf(sessionId);
      s.version += 1;
      await persist();
      return copy(s);
    },

    async attendanceTotals({ sectionId, sectionIds, userId, userIds, termId, enrolledOnly = false } = {}) {
      const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
      const users = Array.isArray(userIds) ? new Set(userIds) : null;
      const enrolled = enrolledOnly ? new Set(((data.academics || {}).enrollments || []).filter((e) => ['enrolled', 'audit'].includes(e.status)).map((e) => `${e.sectionId}\n${e.userId}`)) : null;
      const closed = new Map(data.attendanceSessions.filter((s) => s.status === 'closed' && (!termId || s.termId === termId)).map((s) => [s.id, s]));
      const out = new Map();
      for (const m of data.attendanceMarks) {
        if (!closed.has(m.sessionId) || (sectionId && m.sectionId !== sectionId) || (sections && !sections.has(m.sectionId)) || (userId && m.userId !== userId) || (users && !users.has(m.userId))) continue;
        const key = `${m.sectionId}\n${m.userId}`;
        if (enrolled && !enrolled.has(key)) continue;
        if (!out.has(key)) out.set(key, { sectionId: m.sectionId, userId: m.userId, ...emptyCounts() });
        if (STATUSES.includes(m.status)) out.get(key)[m.status] += 1;
      }
      return [...out.values()].sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.userId.localeCompare(b.userId));
    },

    async listAttendanceChanges({ limit = 200, offset = 0, ...filter } = {}) {
      const list = newestWrittenFirst(data.attendanceChanges.filter(markMatches(filter)), (a, b) => String(b.at).localeCompare(String(a.at)) || a.sectionId.localeCompare(b.sectionId) || a.userId.localeCompare(b.userId));
      return page(list, limit, offset).map(copy);
    },

    async countAttendanceChanges(filter = {}) {
      return data.attendanceChanges.filter(markMatches(filter)).length;
    },

    async getAttendancePlan(sectionId) {
      const p = data.attendancePlans.find((x) => x.sectionId === sectionId);
      return p ? copy(p) : null;
    },

    async listAttendancePlans(sectionIds) {
      const want = new Set(Array.isArray(sectionIds) ? sectionIds : []);
      return data.attendancePlans.filter((p) => want.has(p.sectionId)).map(copy);
    },

    async saveAttendancePlan(p) {
      const i = data.attendancePlans.findIndex((x) => x.sectionId === p.sectionId);
      if (p.plannedSessions === null || p.plannedSessions === undefined) {
        if (i >= 0) data.attendancePlans.splice(i, 1);
        await persist();
        return null;
      }
      const row = { sectionId: p.sectionId, plannedSessions: Number(p.plannedSessions), updatedBy: p.updatedBy || null, updatedAt: p.updatedAt || nowIso() };
      if (i >= 0) data.attendancePlans[i] = row;
      else data.attendancePlans.push(row);
      await persist();
      return copy(row);
    },

    async addAttendanceWarnings(rows) {
      const made = [];
      for (const r of rows || []) {
        if (data.attendanceWarnings.some((w) => w.sectionId === r.sectionId && w.userId === r.userId && w.level === r.level)) continue;
        const row = {
          sectionId: r.sectionId, userId: r.userId, level: r.level, termId: r.termId, unitId: r.unitId || null, absences: Number(r.absences) || 0, planned: Number(r.planned) || 0, at: r.at || nowIso(),
        };
        data.attendanceWarnings.push(row);
        made.push(row);
      }
      if (made.length) await persist();
      return made.sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.userId.localeCompare(b.userId) || a.level.localeCompare(b.level)).map(copy);
    },

    async listAttendanceWarnings({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.attendanceWarnings.filter(warningMatches(filter)).sort(byNewest);
      return page(list, limit, offset).map(copy);
    },

    async countAttendanceWarnings(filter = {}) {
      return data.attendanceWarnings.filter(warningMatches(filter)).length;
    },
  };
};
