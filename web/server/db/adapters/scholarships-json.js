'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const low = (v) => String(v || '').normalize('NFC').trim().toLowerCase();
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
const CALL_FIELDS = ['unitId', 'code', 'name', 'description', 'sponsor', 'kind', 'amountSatang', 'currency', 'awards', 'opensOn', 'closesOn', 'termId', 'eligibility', 'documents',
  'committeeIds', 'minReviews', 'advisorStep', 'status', 'announcedOn', 'announcedAt', 'closedAt', 'idemKey', 'idemHash', 'createdBy', 'createdAt', 'updatedBy'];
const APP_FIELDS = ['callId', 'studentId', 'unitId', 'sealed', 'documents', 'shareGpax', 'status', 'caseId', 'reviews', 'awardId', 'idemKey', 'idemHash', 'createdAt', 'submittedAt', 'decidedAt'];
const AWARD_FIELDS = ['callId', 'applicationId', 'studentId', 'amountSatang', 'currency', 'termId', 'kind', 'payout', 'creditKey', 'creditStatus', 'status', 'reason', 'by', 'at', 'endedBy', 'endedAt'];
const FIXED_APP = ['callId', 'studentId', 'idemKey', 'idemHash', 'createdAt'];

module.exports = function scholarshipsJson({ data, persist, copy, ConflictError }) {
  data.scholarshipCalls = data.scholarshipCalls || [];
  data.scholarshipApplications = data.scholarshipApplications || [];
  data.scholarshipAwards = data.scholarshipAwards || [];
  const nowIso = () => new Date().toISOString();
  const calls = new Map(data.scholarshipCalls.map((c) => [c.id, c]));
  const apps = new Map(data.scholarshipApplications.map((a) => [a.id, a]));
  const awards = new Map(data.scholarshipAwards.map((a) => [a.id, a]));
  const usersById = () => new Map((data.users || []).map((u) => [u.id, u]));

  const callRow = (c, cur) => {
    const row = { id: cur ? cur.id : c.id || `sc_${crypto.randomUUID()}` };
    for (const k of CALL_FIELDS) row[k] = clone(c[k] === undefined ? (cur ? cur[k] : null) : c[k]);
    if (cur) for (const k of ['createdBy', 'createdAt', 'idemKey', 'idemHash']) row[k] = cur[k];
    row.name = row.name || { en: '', th: '' };
    row.description = row.description || { en: '', th: '' };
    row.sponsor = row.sponsor || '';
    row.eligibility = row.eligibility || { unitIds: [], admitYears: [], minGpax: null, showGpax: false };
    row.documents = Array.isArray(row.documents) ? row.documents : [];
    row.committeeIds = Array.isArray(row.committeeIds) ? row.committeeIds : [];
    row.advisorStep = row.advisorStep === true;
    row.status = row.status || 'draft';
    row.createdAt = row.createdAt || nowIso();
    row.version = (cur ? cur.version : 0) + 1;
    row.updatedAt = nowIso();
    return row;
  };
  const appRow = (a, cur) => {
    const row = { id: cur ? cur.id : a.id || `sa_${crypto.randomUUID()}` };
    for (const k of APP_FIELDS) row[k] = clone(a[k] === undefined ? (cur ? cur[k] : null) : a[k]);
    if (cur) for (const k of FIXED_APP) row[k] = cur[k];
    row.documents = Array.isArray(row.documents) ? row.documents : [];
    row.reviews = Array.isArray(row.reviews) ? row.reviews : [];
    row.shareGpax = row.shareGpax === true;
    row.sealed = row.sealed || '';
    row.status = row.status || 'draft';
    row.createdAt = row.createdAt || nowIso();
    row.version = (cur ? cur.version : 0) + 1;
    row.updatedAt = nowIso();
    return row;
  };

  const callMatches = ({ unitIds, status, q, ids, committeeId, closesBefore, idemKey, code } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    return (c) => (!units || units.has(c.unitId)) && (!statuses || statuses.includes(c.status)) && (!only || only.has(c.id))
      && (!committeeId || c.committeeIds.includes(committeeId)) && (!closesBefore || c.closesOn < closesBefore) && (!idemKey || c.idemKey === idemKey)
      && (!code || low(c.code) === low(code))
      && (!needle || low(c.code).includes(needle) || low(c.name.en).includes(needle) || low(c.name.th).includes(needle) || low(c.sponsor).includes(needle));
  };
  const byNewest = (a, b) => desc(a.createdAt, b.createdAt) || desc(a.id, b.id);
  const studentMatches = ({ unitIds, admitYear, today, q } = {}) => {
    const needle = low(q);
    const chain = new Set(Array.isArray(unitIds) ? unitIds : []);
    return (c) => c.status === 'open' && (!today || c.closesOn >= today)
      && (!c.eligibility.unitIds.length || c.eligibility.unitIds.some((id) => chain.has(id)))
      && (!c.eligibility.admitYears.length || (Number.isInteger(admitYear) && c.eligibility.admitYears.includes(admitYear)))
      && (!needle || low(c.code).includes(needle) || low(c.name.en).includes(needle) || low(c.name.th).includes(needle) || low(c.sponsor).includes(needle));
  };
  const byCloses = (a, b) => (a.closesOn < b.closesOn ? -1 : a.closesOn > b.closesOn ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  const appMatches = ({ callId, callIds, studentId, unitIds, status, caseId, q, ids, idemKey, notReviewedBy, excludeStudentId } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const callSet = Array.isArray(callIds) ? new Set(callIds) : null;
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    const needle = low(q);
    const users = needle ? usersById() : null;
    return (a) => {
      if ((callId && a.callId !== callId) || (callSet && !callSet.has(a.callId)) || (studentId && a.studentId !== studentId) || (units && !units.has(a.unitId))) return false;
      if ((statuses && !statuses.includes(a.status)) || (caseId && a.caseId !== caseId) || (only && !only.has(a.id)) || (idemKey && a.idemKey !== idemKey)) return false;
      if ((notReviewedBy && a.reviews.some((r) => r.by === notReviewedBy)) || (excludeStudentId && a.studentId === excludeStudentId)) return false;
      if (!needle) return true;
      const u = users.get(a.studentId);
      return Boolean(u) && (low(u.studentId).includes(needle) || low(u.name).includes(needle));
    };
  };
  const bySubmitted = (a, b) => desc(a.submittedAt || '', b.submittedAt || '') || desc(a.createdAt, b.createdAt) || desc(a.id, b.id);

  const awardMatches = ({ callId, callIds, studentId, unitIds, status, ids, applicationId, creditOpen, payout, excludeStudentId } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const callSet = Array.isArray(callIds) ? new Set(callIds) : null;
    const statuses = asList(status);
    const only = Array.isArray(ids) ? new Set(ids) : null;
    return (a) => (!callId || a.callId === callId) && (!callSet || callSet.has(a.callId)) && (!studentId || a.studentId === studentId)
      && (!units || (calls.has(a.callId) && units.has(calls.get(a.callId).unitId))) && (!statuses || statuses.includes(a.status)) && (!only || only.has(a.id))
      && (!applicationId || a.applicationId === applicationId) && (!payout || a.payout === payout) && (!creditOpen || (Boolean(a.creditKey) && a.creditStatus !== 'withdrawn')) && (!excludeStudentId || a.studentId !== excludeStudentId);
  };
  const byAwarded = (a, b) => desc(a.at, b.at) || desc(a.id, b.id);

  const takenBy = (row) => data.scholarshipApplications.some((x) => x.id !== row.id && x.callId === row.callId && x.studentId === row.studentId && x.status !== 'withdrawn' && row.status !== 'withdrawn');
  const mustBeOpen = (callId, today) => {
    const c = calls.get(callId);
    if (!c || c.status !== 'open' || c.opensOn > today || c.closesOn < today) throw new ConflictError('call_closed');
  };

  return {
    async getScholarshipCall(id) {
      const c = calls.get(id);
      return c ? copy(c) : null;
    },

    async listScholarshipCalls({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.scholarshipCalls.filter(callMatches(filter)).sort(byNewest), limit, offset).map(copy);
    },

    async countScholarshipCalls(filter = {}) {
      return data.scholarshipCalls.filter(callMatches(filter)).length;
    },

    async saveScholarshipCall(c, { expectedVersion = 0 } = {}) {
      const cur = c.id ? calls.get(c.id) || null : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = callRow(c, cur);
      if (cur && row.status === 'cancelled' && data.scholarshipAwards.some((x) => x.callId === row.id && x.status === 'active')) throw new ConflictError('has_awards');
      if (data.scholarshipCalls.some((x) => x.id !== row.id && low(x.code) === low(row.code))) throw new ConflictError('code');
      if (row.idemKey && data.scholarshipCalls.some((x) => x.id !== row.id && x.idemKey === row.idemKey)) throw new ConflictError('idem');
      if (cur) data.scholarshipCalls[data.scholarshipCalls.indexOf(cur)] = row;
      else data.scholarshipCalls.push(row);
      calls.set(row.id, row);
      await persist();
      return copy(row);
    },

    async callsForStudent({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.scholarshipCalls.filter(studentMatches(filter)).sort(byCloses), limit, offset).map(copy);
    },

    async countCallsForStudent(filter = {}) {
      return data.scholarshipCalls.filter(studentMatches(filter)).length;
    },

    async getScholarshipApplication(id) {
      const a = apps.get(id);
      return a ? copy(a) : null;
    },

    async listScholarshipApplications({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.scholarshipApplications.filter(appMatches(filter)).sort(bySubmitted), limit, offset).map(copy);
    },

    async countScholarshipApplications(filter = {}) {
      return data.scholarshipApplications.filter(appMatches(filter)).length;
    },

    async saveScholarshipApplication(a, { expectedVersion = 0, today = null } = {}) {
      const cur = a.id ? apps.get(a.id) || null : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (!cur && today) mustBeOpen(a.callId, today);
      const row = appRow(a, cur);
      if (!cur && row.idemKey && data.scholarshipApplications.some((x) => x.idemKey === row.idemKey)) throw new ConflictError('idem');
      if (takenBy(row)) throw new ConflictError('applied');
      if (cur) data.scholarshipApplications[data.scholarshipApplications.indexOf(cur)] = row;
      else data.scholarshipApplications.push(row);
      apps.set(row.id, row);
      await persist();
      return copy(row);
    },

    async submitScholarshipApplication({ id, expectedVersion, maxOpen, at, unitId, caseId, today = null }) {
      const cur = apps.get(id);
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (today) mustBeOpen(cur.callId, today);
      const open = data.scholarshipApplications.filter((x) => x.id !== cur.id && x.studentId === cur.studentId && x.status === 'submitted' && (calls.get(x.callId) || {}).status !== 'cancelled').length;
      if (open >= maxOpen) throw new ConflictError('too_many');
      const row = { ...cur, status: 'submitted', submittedAt: at, decidedAt: null, unitId: unitId === undefined ? cur.unitId : unitId, caseId: caseId === undefined ? cur.caseId : caseId, version: cur.version + 1, updatedAt: nowIso() };
      data.scholarshipApplications[data.scholarshipApplications.indexOf(cur)] = row;
      apps.set(row.id, row);
      await persist();
      return copy(row);
    },

    async saveScholarshipReview({ id, expectedVersion, review, members }) {
      const cur = apps.get(id);
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const kept = cur.reviews.filter((r) => r.by !== review.by);
      const counted = Array.isArray(members) ? kept.filter((r) => members.includes(r.by)) : kept;
      if (counted.length >= 20 || kept.length >= 100) throw new ConflictError('reviews_full');
      const row = { ...cur, reviews: [...kept, clone(review)], updatedAt: nowIso() };
      data.scholarshipApplications[data.scholarshipApplications.indexOf(cur)] = row;
      apps.set(row.id, row);
      await persist();
      return copy(row);
    },

    async createScholarshipAward({ award, max }) {
      const found = data.scholarshipAwards.find((x) => x.applicationId === award.applicationId && x.status === 'active');
      if (found) return { ...copy(found), existing: true };
      if ((calls.get(award.callId) || {}).status === 'cancelled') throw new ConflictError('call_cancelled');
      const app = apps.get(award.applicationId);
      if (!app || app.status !== 'submitted' || app.callId !== award.callId) throw new ConflictError('version');
      if (data.scholarshipAwards.filter((x) => x.callId === award.callId && x.status === 'active').length >= max) throw new ConflictError('awards_full');
      const row = { id: award.id || `saw_${crypto.randomUUID()}` };
      for (const k of AWARD_FIELDS) row[k] = clone(award[k] === undefined ? null : award[k]);
      row.status = 'active';
      row.at = row.at || nowIso();
      row.version = 1;
      data.scholarshipAwards.push(row);
      awards.set(row.id, row);
      const next = { ...app, status: 'awarded', awardId: row.id, decidedAt: row.at, version: app.version + 1, updatedAt: nowIso() };
      data.scholarshipApplications[data.scholarshipApplications.indexOf(app)] = next;
      apps.set(next.id, next);
      await persist();
      return { ...copy(row), existing: false };
    },

    async getScholarshipAward(id) {
      const a = awards.get(id);
      return a ? copy(a) : null;
    },

    async listScholarshipAwards({ limit = 200, offset = 0, ...filter } = {}) {
      return page(data.scholarshipAwards.filter(awardMatches(filter)).sort(byAwarded), limit, offset).map(copy);
    },

    async countScholarshipAwards(filter = {}) {
      return data.scholarshipAwards.filter(awardMatches(filter)).length;
    },

    async saveScholarshipAward(a, { expectedVersion }) {
      const cur = awards.get(a.id);
      if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { ...cur };
      for (const k of ['payout', 'creditKey', 'creditStatus', 'status', 'reason', 'endedBy', 'endedAt']) if (a[k] !== undefined) row[k] = clone(a[k]);
      row.version = cur.version + 1;
      data.scholarshipAwards[data.scholarshipAwards.indexOf(cur)] = row;
      awards.set(row.id, row);
      await persist();
      return copy(row);
    },

    async scholarshipCounts({ unitIds, callIds, excludeStudentId } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
      const only = Array.isArray(callIds) ? new Set(callIds) : null;
      const keep = (id) => calls.has(id) && (!units || units.has(calls.get(id).unitId)) && (!only || only.has(id));
      const per = new Map();
      for (const w of data.scholarshipAwards) {
        if (w.status !== 'active' || !keep(w.callId) || (excludeStudentId && w.studentId === excludeStudentId)) continue;
        const p = per.get(w.callId) || { awards: 0, awardedSatang: 0 };
        p.awards += 1;
        p.awardedSatang += w.amountSatang;
        if (!Number.isSafeInteger(p.awardedSatang)) throw new RangeError('scholarships: total out of range');
        per.set(w.callId, p);
      }
      const groups = new Map();
      for (const a of data.scholarshipApplications) {
        if (!keep(a.callId) || (excludeStudentId && a.studentId === excludeStudentId)) continue;
        const key = `${a.callId}\u0000${a.status}`;
        groups.set(key, (groups.get(key) || 0) + 1);
      }
      return [...groups].map(([key, count]) => {
        const [callId, status] = key.split('\u0000');
        const p = per.get(callId) || { awards: 0, awardedSatang: 0 };
        return { callId, status, count, awards: p.awards, awardedSatang: p.awardedSatang };
      }).sort((a, b) => (a.callId < b.callId ? -1 : a.callId > b.callId ? 1 : a.status < b.status ? -1 : a.status > b.status ? 1 : 0));
    },
  };
};
