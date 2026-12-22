'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const ms = (v) => (v ? Date.parse(v) : NaN);
const low = (v) => String(v || '').trim().toLowerCase();
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const ACTIVITY_FIELDS = ['unitId', 'category', 'name', 'description', 'campusId', 'place', 'link', 'sessions', 'firstStartsAt', 'lastEndsAt', 'audience', 'unitIds', 'capacity', 'waitlist',
  'signUp', 'signUpFrom', 'signUpTo', 'staffIds', 'status', 'confirmedBy', 'confirmedAt', 'createdBy', 'idemKey', 'idemHash'];
const CLAIM_FIELDS = ['userId', 'unitId', 'category', 'title', 'organiser', 'on', 'minutes', 'fileIds', 'status', 'caseId', 'decidedAt', 'idemKey', 'idemHash'];
const HOURS_FIELDS = ['userId', 'activityId', 'claimId', 'category', 'termId', 'on', 'minutes', 'status', 'idemKey', 'by', 'at', 'revokedBy', 'revokedAt', 'reason'];

module.exports = function activitiesJson({ data, persist, copy, ConflictError }) {
  data.activities = data.activities || [];
  data.activitySignUps = data.activitySignUps || [];
  data.activityCheckins = data.activityCheckins || [];
  data.activityHours = data.activityHours || [];
  data.activityClaims = data.activityClaims || [];
  const nowIso = () => new Date().toISOString();
  const activityIndex = new Map(data.activities.map((a) => [a.id, a]));
  const signUpIndex = new Map(data.activitySignUps.map((s) => [`${s.activityId}|${s.userId}`, s]));
  const checkinIndex = new Map(data.activityCheckins.map((c) => [`${c.activityId}|${c.sessionId}|${c.userId}`, c]));
  const hoursIndex = new Map(data.activityHours.map((h) => [h.idemKey, h]));
  const claimIndex = new Map(data.activityClaims.map((c) => [c.id, c]));
  const usersOf = () => new Map((data.users || []).map((u) => [u.id, u]));

  const activityRow = (a, cur) => {
    const row = { id: a.id || `act_${crypto.randomUUID()}`, ref: a.ref || (cur && cur.ref) || null };
    for (const k of ACTIVITY_FIELDS) row[k] = a[k] === undefined ? null : clone(a[k]);
    row.name = row.name && typeof row.name === 'object' ? row.name : { en: '', th: '' };
    row.description = row.description && typeof row.description === 'object' ? row.description : { en: '', th: '' };
    row.sessions = Array.isArray(row.sessions) ? row.sessions : [];
    row.unitIds = Array.isArray(row.unitIds) ? row.unitIds : [];
    row.staffIds = Array.isArray(row.staffIds) ? row.staffIds : [];
    row.waitlist = row.waitlist === true;
    row.place = row.place || '';
    row.version = (cur ? cur.version : 0) + 1;
    row.createdAt = cur ? cur.createdAt : a.createdAt || nowIso();
    row.updatedAt = nowIso();
    return row;
  };

  const activityMatches = ({ unitIds, status, category, from, to, q, ids, endedBefore, firstStartsFrom, firstStartsBefore, updatedSince, idemKey, staffId } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    return (a) => (!units || units.has(a.unitId)) && (!statuses || statuses.includes(a.status)) && (!category || a.category === category) && (!only || only.has(a.id))
      && (!from || ms(a.lastEndsAt) >= ms(from)) && (!to || ms(a.firstStartsAt) < ms(to)) && (!endedBefore || ms(a.lastEndsAt) <= ms(endedBefore))
      && (!firstStartsFrom || ms(a.firstStartsAt) > ms(firstStartsFrom)) && (!firstStartsBefore || ms(a.firstStartsAt) <= ms(firstStartsBefore))
      && (!updatedSince || ms(a.updatedAt) >= ms(updatedSince)) && (!idemKey || a.idemKey === idemKey) && (!staffId || a.staffIds.includes(staffId))
      && (!needle || low(a.ref).includes(needle) || low(a.name && a.name.en).includes(needle) || low(a.name && a.name.th).includes(needle));
  };
  const byStart = (a, b) => ms(a.firstStartsAt) - ms(b.firstStartsAt) || a.id.localeCompare(b.id);
  const taken = (activityId) => {
    let n = 0;
    for (const s of data.activitySignUps) if (s.activityId === activityId && s.status === 'signed_up') n += 1;
    return n;
  };
  const rankOf = (s) => {
    if (s.status !== 'waitlisted') return null;
    let n = 0;
    for (const w of data.activitySignUps) if (w.activityId === s.activityId && w.status === 'waitlisted' && w.position <= s.position) n += 1;
    return n;
  };
  const signUpOut = (s) => ({ ...copy(s), rank: rankOf(s) });
  const homeOk = (a, homes) => !a.unitIds.length || (Array.isArray(homes) && a.unitIds.some((u) => homes.includes(u)));

  const claimRow = (c, cur) => {
    const row = { id: c.id || `acl_${crypto.randomUUID()}` };
    for (const k of CLAIM_FIELDS) row[k] = c[k] === undefined ? null : clone(c[k]);
    row.fileIds = Array.isArray(row.fileIds) ? row.fileIds : [];
    row.version = (cur ? cur.version : 0) + 1;
    row.createdAt = cur ? cur.createdAt : c.createdAt || nowIso();
    return row;
  };
  const claimMatches = ({ userId, excludeUserId, unitIds, status, caseId, decidedSince, idemKey, ids } = {}) => {
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (c) => (!userId || c.userId === userId) && (!excludeUserId || c.userId !== excludeUserId) && (!units || units.has(c.unitId)) && (!statuses || statuses.includes(c.status)) && (!caseId || c.caseId === caseId)
      && (!decidedSince || (c.decidedAt && ms(c.decidedAt) >= ms(decidedSince))) && (!idemKey || c.idemKey === idemKey) && (!only || only.has(c.id));
  };
  const hoursMatches = ({ userId, status, termId, category, activityId, claimId, activityIds, claimIds, since } = {}) => {
    const statuses = asList(status);
    const acts = Array.isArray(activityIds) ? new Set(activityIds) : null;
    const claims = Array.isArray(claimIds) ? new Set(claimIds) : null;
    return (h) => (!userId || h.userId === userId) && (!statuses || statuses.includes(h.status)) && (!termId || h.termId === termId) && (!category || h.category === category)
      && (!activityId || h.activityId === activityId) && (!claimId || h.claimId === claimId) && (!acts || acts.has(h.activityId)) && (!claims || claims.has(h.claimId)) && (!since || ms(h.at) >= ms(since));
  };
  const signUpMatches = ({ userId, status, activityStatus, from, to, startsAfter, startsBefore, activitySince, promotedSince, cancelledBy } = {}) => {
    const statuses = asList(status);
    const astatus = asList(activityStatus);
    return (s) => {
      if (userId && s.userId !== userId) return false;
      if (statuses && !statuses.includes(s.status)) return false;
      if (cancelledBy && s.cancelledBy !== cancelledBy) return false;
      if (promotedSince && !(s.promotedAt && ms(s.promotedAt) >= ms(promotedSince))) return false;
      const a = activityIndex.get(s.activityId);
      if (!a) return false;
      return (!astatus || astatus.includes(a.status)) && (!from || ms(a.lastEndsAt) >= ms(from)) && (!to || ms(a.lastEndsAt) < ms(to))
        && (!startsAfter || ms(a.firstStartsAt) > ms(startsAfter)) && (!startsBefore || ms(a.firstStartsAt) <= ms(startsBefore)) && (!activitySince || ms(a.updatedAt) >= ms(activitySince));
    };
  };
  const byHours = (a, b) => (a.on < b.on ? 1 : a.on > b.on ? -1 : b.id.localeCompare(a.id));

  const attendeesOf = (activityId, q) => {
    if (!activityIndex.has(activityId)) return [];
    const needle = low(q);
    const users = needle ? usersOf() : null;
    const per = new Map();
    for (const c of data.activityCheckins) if (c.activityId === activityId) per.set(c.userId, (per.get(c.userId) || 0) + 1);
    return [...per].filter(([id]) => {
      if (!needle) return true;
      const u = users.get(id);
      return Boolean(u) && (low(u.name).includes(needle) || low(u.studentId).includes(needle));
    }).map(([userId, checkins]) => ({ userId, checkins })).sort((x, y) => (x.userId < y.userId ? -1 : x.userId > y.userId ? 1 : 0));
  };

  return {
    async getActivity(id) {
      const a = activityIndex.get(id);
      return a ? copy(a) : null;
    },

    async getActivityByRef(ref) {
      const a = data.activities.find((x) => x.ref === ref);
      return a ? copy(a) : null;
    },

    async listActivities({ limit = 200, offset = 0, order = 'asc', ...filter } = {}) {
      const list = data.activities.filter(activityMatches(filter)).sort(byStart);
      if (order === 'desc') list.reverse();
      return page(list, limit, offset).map(copy);
    },

    async countActivities(filter = {}) {
      return data.activities.filter(activityMatches(filter)).length;
    },

    async saveActivity(a, { expectedVersion = 0 } = {}) {
      const cur = a.id ? activityIndex.get(a.id) || null : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = activityRow(a, cur);
      if (!row.ref || data.activities.some((x) => x.id !== row.id && x.ref === row.ref)) throw new ConflictError('ref');
      if (row.idemKey && data.activities.some((x) => x.id !== row.id && x.idemKey === row.idemKey)) throw new ConflictError('idem');
      if (cur) data.activities[data.activities.indexOf(cur)] = row;
      else data.activities.push(row);
      activityIndex.set(row.id, row);
      await persist();
      return copy(row);
    },

    async activitiesFor({ unitIds, student = false, userId = '', from, category, q, limit = 50, offset = 0 } = {}) {
      const list = data.activities.filter((a) => a.status === 'open' && (student || a.audience === 'all') && homeOk(a, unitIds)
        && activityMatches({ from, category, q })(a)).sort(byStart);
      const shown = page(list, limit, offset);
      const counts = new Map(shown.map((a) => [a.id, 0]));
      for (const s of data.activitySignUps) if (s.status === 'signed_up' && counts.has(s.activityId)) counts.set(s.activityId, counts.get(s.activityId) + 1);
      return shown.map((a) => {
        const mine = userId ? signUpIndex.get(`${a.id}|${userId}`) : null;
        return { ...copy(a), taken: counts.get(a.id), mine: mine && mine.status !== 'cancelled' ? signUpOut(mine) : null };
      });
    },

    async countActivitiesFor({ unitIds, student = false, from, category, q } = {}) {
      return data.activities.filter((a) => a.status === 'open' && (student || a.audience === 'all') && homeOk(a, unitIds) && activityMatches({ from, category, q })(a)).length;
    },

    async takenCounts({ activityIds }) {
      const out = new Map((activityIds || []).map((id) => [id, 0]));
      for (const s of data.activitySignUps) if (s.status === 'signed_up' && out.has(s.activityId)) out.set(s.activityId, out.get(s.activityId) + 1);
      return out;
    },

    async signUpActivity({ activityId, userId, capacity = null, waitlist = false, at = nowIso() }) {
      const key = `${activityId}|${userId}`;
      const cur = signUpIndex.get(key) || null;
      if (cur && cur.status !== 'cancelled') return { ...signUpOut(cur), existing: true };
      const live = activityIndex.get(activityId);
      if (live) {
        if (live.status !== 'open') throw new ConflictError('closed');
        capacity = live.capacity;
        waitlist = live.waitlist === true;
      }
      let status = 'signed_up';
      let position = null;
      if (capacity !== null && capacity !== undefined && taken(activityId) >= capacity) {
        if (!waitlist) throw new ConflictError('full');
        status = 'waitlisted';
        position = data.activitySignUps.reduce((m, s) => (s.activityId === activityId && s.status === 'waitlisted' && s.position > m ? s.position : m), 0) + 1;
      }
      const row = cur || { activityId, userId, version: 0, cancelledAt: null, promotedAt: null };
      Object.assign(row, { status, position, signedAt: at, cancelledAt: null, cancelledBy: null, promotedAt: null, version: row.version + 1 });
      if (!cur) {
        data.activitySignUps.push(row);
        signUpIndex.set(key, row);
      }
      await persist();
      return { ...signUpOut(row), existing: false };
    },

    async cancelSignUp({ activityId, userId, expectedVersion = null, at = nowIso() }) {
      const cur = signUpIndex.get(`${activityId}|${userId}`);
      if (!cur || cur.status === 'cancelled') return null;
      if (expectedVersion !== null && expectedVersion !== undefined && cur.version !== Number(expectedVersion)) throw new ConflictError('version');
      const live = activityIndex.get(activityId);
      const capacity = live ? live.capacity : null;
      Object.assign(cur, { status: 'cancelled', cancelledBy: 'self', position: null, cancelledAt: at, version: cur.version + 1 });
      const promoted = [];
      for (;;) {
        if (capacity !== null && capacity !== undefined && taken(activityId) >= capacity) break;
        const next = data.activitySignUps.filter((s) => s.activityId === activityId && s.status === 'waitlisted').sort((a, b) => a.position - b.position)[0];
        if (!next) break;
        Object.assign(next, { status: 'signed_up', position: null, promotedAt: at, version: next.version + 1 });
        promoted.push(copy(next));
      }
      await persist();
      return { signUp: signUpOut(cur), promoted };
    },

    async promoteWaitlist({ activityId, capacity: given = null, at = nowIso() }) {
      const live = activityIndex.get(activityId);
      const capacity = live ? live.capacity : given;
      const promoted = [];
      for (;;) {
        if (capacity !== null && capacity !== undefined && taken(activityId) >= capacity) break;
        const next = data.activitySignUps.filter((s) => s.activityId === activityId && s.status === 'waitlisted').sort((a, b) => a.position - b.position)[0];
        if (!next) break;
        Object.assign(next, { status: 'signed_up', position: null, promotedAt: at, version: next.version + 1 });
        promoted.push(copy(next));
      }
      if (promoted.length) await persist();
      return promoted;
    },

    async cancelSignUps({ activityId, at = nowIso() }) {
      let n = 0;
      for (const s of data.activitySignUps) {
        if (s.activityId !== activityId || s.status === 'cancelled') continue;
        Object.assign(s, { status: 'cancelled', cancelledBy: 'organiser', position: null, cancelledAt: at, version: s.version + 1 });
        n += 1;
      }
      if (n) await persist();
      return n;
    },

    async getSignUp({ activityId, userId }) {
      const s = signUpIndex.get(`${activityId}|${userId}`);
      return s ? signUpOut(s) : null;
    },

    async listSignUps({ activityId, status, q, limit = 200, offset = 0 } = {}) {
      const statuses = asList(status);
      const needle = low(q);
      const users = needle ? usersOf() : null;
      const counts = new Map();
      for (const c of data.activityCheckins) if (c.activityId === activityId) counts.set(c.userId, (counts.get(c.userId) || 0) + 1);
      const list = data.activitySignUps.filter((s) => s.activityId === activityId && (!statuses || statuses.includes(s.status)) && (!needle || (() => {
        const u = users.get(s.userId);
        return Boolean(u) && (low(u.name).includes(needle) || low(u.studentId).includes(needle));
      })())).sort((a, b) => (a.status === b.status ? (a.position || 0) - (b.position || 0) || ms(a.signedAt) - ms(b.signedAt) || a.userId.localeCompare(b.userId) : a.status.localeCompare(b.status)));
      return page(list, limit, offset).map((s) => ({ ...signUpOut(s), checkins: counts.get(s.userId) || 0 }));
    },

    async countSignUps({ activityId, status, q } = {}) {
      const statuses = asList(status);
      const needle = low(q);
      const users = needle ? usersOf() : null;
      return data.activitySignUps.filter((s) => s.activityId === activityId && (!statuses || statuses.includes(s.status)) && (!needle || (() => {
        const u = users.get(s.userId);
        return Boolean(u) && (low(u.name).includes(needle) || low(u.studentId).includes(needle));
      })())).length;
    },

    async signUpCounts({ activityId }) {
      const out = { signed_up: 0, waitlisted: 0, cancelled: 0 };
      for (const s of data.activitySignUps) if (s.activityId === activityId) out[s.status] += 1;
      return out;
    },

    async signUpsOf({ order = 'asc', limit = 50, offset = 0, ...filter } = {}) {
      const list = data.activitySignUps.filter(signUpMatches(filter)).sort((x, y) => {
        const a = activityIndex.get(x.activityId);
        const b = activityIndex.get(y.activityId);
        return ms(a.firstStartsAt) - ms(b.firstStartsAt) || x.activityId.localeCompare(y.activityId);
      });
      if (order === 'desc') list.reverse();
      return page(list, limit, offset).map(signUpOut);
    },

    async countSignUpsOf(filter = {}) {
      return data.activitySignUps.filter(signUpMatches(filter)).length;
    },

    async addCheckins(rows) {
      if (!Array.isArray(rows) || rows.length > 500) throw new RangeError('addCheckins takes at most 500 rows');
      let added = 0;
      for (const r of rows) {
        const key = `${r.activityId}|${r.sessionId}|${r.userId}`;
        if (checkinIndex.has(key)) continue;
        const row = { activityId: r.activityId, sessionId: r.sessionId, userId: r.userId, method: r.method, by: r.by || '', at: r.at || nowIso() };
        data.activityCheckins.push(row);
        checkinIndex.set(key, row);
        added += 1;
      }
      if (added) await persist();
      return added;
    },

    async removeCheckin({ activityId, sessionId, userId }) {
      const key = `${activityId}|${sessionId}|${userId}`;
      const cur = checkinIndex.get(key);
      if (!cur) return false;
      data.activityCheckins.splice(data.activityCheckins.indexOf(cur), 1);
      checkinIndex.delete(key);
      await persist();
      return true;
    },

    async checkinCounts({ activityId }) {
      const out = new Map();
      for (const c of data.activityCheckins) if (c.activityId === activityId) out.set(c.sessionId, (out.get(c.sessionId) || 0) + 1);
      return [...out].map(([sessionId, count]) => ({ sessionId, count })).sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    },

    async checkinsOf({ activityId, userId }) {
      return data.activityCheckins.filter((c) => c.activityId === activityId && c.userId === userId).sort((a, b) => a.sessionId.localeCompare(b.sessionId))
        .map((c) => ({ sessionId: c.sessionId, method: c.method, at: c.at }));
    },

    async attendanceOf({ activityId, afterUserId = '', userId = '', limit = 500 }) {
      const a = activityIndex.get(activityId);
      if (!a) return [];
      const sessions = new Map(a.sessions.map((s) => [s.id, s]));
      const per = new Map();
      for (const c of data.activityCheckins) {
        if (c.activityId !== activityId || (userId && c.userId !== userId) || (afterUserId && c.userId <= afterUserId)) continue;
        const s = sessions.get(c.sessionId);
        if (!s) continue;
        const cur = per.get(c.userId) || { userId: c.userId, minutes: 0, lastDate: '', sessions: 0 };
        cur.minutes += s.minutes;
        cur.sessions += 1;
        if (s.date > cur.lastDate) cur.lastDate = s.date;
        per.set(c.userId, cur);
      }
      return page([...per.values()].sort((x, y) => (x.userId < y.userId ? -1 : x.userId > y.userId ? 1 : 0)), limit, 0);
    },

    async listAttendees({ activityId, q, limit = 200, offset = 0 } = {}) {
      return page(attendeesOf(activityId, q), limit, offset);
    },

    async countAttendees({ activityId, q } = {}) {
      return attendeesOf(activityId, q).length;
    },

    async saveActivityHours(rows) {
      if (!Array.isArray(rows) || rows.length > 500) throw new RangeError('saveActivityHours takes at most 500 rows');
      const out = [];
      for (const r of rows) {
        const cur = hoursIndex.get(r.idemKey);
        if (cur) {
          if (cur.status !== 'revoked' && (cur.minutes !== r.minutes || cur.on !== r.on || cur.termId !== (r.termId || null) || cur.category !== r.category)) {
            Object.assign(cur, { minutes: r.minutes, on: r.on, termId: r.termId || null, category: r.category, reason: r.reason || '', version: cur.version + 1 });
            out.push(copy(cur));
          }
          continue;
        }
        const row = { id: r.id || `ah_${crypto.randomUUID()}` };
        for (const k of HOURS_FIELDS) row[k] = r[k] === undefined ? null : clone(r[k]);
        row.status = 'counted';
        row.termId = row.termId || null;
        row.at = row.at || nowIso();
        row.version = 1;
        data.activityHours.push(row);
        hoursIndex.set(row.idemKey, row);
        out.push(copy(row));
      }
      if (out.length) await persist();
      return out;
    },

    async getActivityHours(id) {
      const h = data.activityHours.find((x) => x.id === id);
      return h ? copy(h) : null;
    },

    async getActivityHoursByKey(idemKey) {
      const h = hoursIndex.get(idemKey);
      return h ? copy(h) : null;
    },

    async listActivityHours({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.activityHours.filter(hoursMatches(filter)).sort(byHours), limit, offset).map(copy);
    },

    async countActivityHours(filter = {}) {
      return data.activityHours.filter(hoursMatches(filter)).length;
    },

    async hoursTotals({ userId }) {
      const out = { minutes: 0, byCategory: {}, byTerm: {} };
      for (const h of data.activityHours) {
        if (h.userId !== userId || h.status !== 'counted') continue;
        out.minutes += h.minutes;
        out.byCategory[h.category] = (out.byCategory[h.category] || 0) + h.minutes;
        const t = h.termId || '';
        out.byTerm[t] = (out.byTerm[t] || 0) + h.minutes;
      }
      return out;
    },

    async hoursMinutes({ userIds }) {
      if (!Array.isArray(userIds) || userIds.length > 500) throw new RangeError('hoursMinutes takes at most 500 ids');
      const out = new Map(userIds.map((id) => [id, 0]));
      for (const h of data.activityHours) if (h.status === 'counted' && out.has(h.userId)) out.set(h.userId, out.get(h.userId) + h.minutes);
      return out;
    },

    async revokeActivityHours({ id, expectedVersion, by, at = nowIso(), reason = '' }) {
      const cur = data.activityHours.find((x) => x.id === id);
      if (!cur || cur.version !== (Number(expectedVersion) || 0) || cur.status !== 'counted') throw new ConflictError('version');
      Object.assign(cur, { status: 'revoked', revokedBy: by, revokedAt: at, reason, version: cur.version + 1 });
      await persist();
      return copy(cur);
    },

    async getActivityClaim(id) {
      const c = claimIndex.get(id);
      return c ? copy(c) : null;
    },

    async listActivityClaims({ limit = 50, offset = 0, ...filter } = {}) {
      return page(data.activityClaims.filter(claimMatches(filter)).sort((a, b) => ms(b.createdAt) - ms(a.createdAt) || b.id.localeCompare(a.id)), limit, offset).map(copy);
    },

    async countActivityClaims(filter = {}) {
      return data.activityClaims.filter(claimMatches(filter)).length;
    },

    async saveActivityClaim(c, { expectedVersion = 0 } = {}) {
      const cur = c.id ? claimIndex.get(c.id) || null : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = claimRow(c, cur);
      if (row.idemKey && data.activityClaims.some((x) => x.id !== row.id && x.idemKey === row.idemKey)) throw new ConflictError('idem');
      if (['pending', 'approved'].includes(row.status) && row.fileIds.some((f) => data.activityClaims.some((x) => x.id !== row.id && ['pending', 'approved'].includes(x.status) && x.fileIds.includes(f)))) throw new ConflictError('file_used');
      if (cur) data.activityClaims[data.activityClaims.indexOf(cur)] = row;
      else data.activityClaims.push(row);
      claimIndex.set(row.id, row);
      await persist();
      return copy(row);
    },

    async claimFileUse({ fileId, exceptId = '' }) {
      return data.activityClaims.some((c) => c.id !== exceptId && c.status !== 'withdrawn' && c.status !== 'rejected' && c.fileIds.includes(fileId));
    },

    async activityCounts({ unitIds, from, to } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const rows = new Map();
      const wanted = new Set();
      for (const a of data.activities) {
        if (a.status === 'draft' || (units && !units.has(a.unitId)) || (from && ms(a.firstStartsAt) < ms(from)) || (to && ms(a.firstStartsAt) >= ms(to))) continue;
        wanted.add(a.id);
      }
      const signed = new Map();
      for (const s of data.activitySignUps) if (s.status === 'signed_up' && wanted.has(s.activityId)) signed.set(s.activityId, (signed.get(s.activityId) || 0) + 1);
      const people = new Map();
      for (const c of data.activityCheckins) {
        if (!wanted.has(c.activityId)) continue;
        if (!people.has(c.activityId)) people.set(c.activityId, new Set());
        people.get(c.activityId).add(c.userId);
      }
      const minutes = new Map();
      for (const h of data.activityHours) if (h.status === 'counted' && h.activityId && wanted.has(h.activityId)) minutes.set(h.activityId, (minutes.get(h.activityId) || 0) + h.minutes);
      for (const a of data.activities) {
        if (!wanted.has(a.id)) continue;
        const key = `${a.unitId}|${a.category}`;
        const cur = rows.get(key) || { unitId: a.unitId, category: a.category, activities: 0, signUps: 0, attended: 0, minutes: 0 };
        cur.activities += 1;
        cur.signUps += signed.get(a.id) || 0;
        cur.attended += people.has(a.id) ? people.get(a.id).size : 0;
        cur.minutes += minutes.get(a.id) || 0;
        rows.set(key, cur);
      }
      return [...rows.values()].sort((a, b) => a.unitId.localeCompare(b.unitId) || a.category.localeCompare(b.category));
    },
  };
};
