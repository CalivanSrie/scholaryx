'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const FIELDS = ['userId', 'termId', 'needs', 'extraMinutes', 'sealed', 'evidenceIds', 'consentShare', 'validFrom', 'validTo', 'status', 'caseId', 'decidedAt', 'endedSealed'];

module.exports = function assistanceJson({ data, persist, copy, ConflictError }) {
  data.assistRequests = data.assistRequests || [];
  data.assistViews = data.assistViews || [];
  const nowIso = () => new Date().toISOString();

  const matches = ({ userId, userIds, status, unitIds, caseId, activeOn, validToBefore } = {}) => {
    const statuses = asList(status);
    const users = Array.isArray(userIds) ? new Set(userIds) : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const homeOf = units ? new Map((data.users || []).map((u) => [u.id, u.orgUnitId || null])) : null;
    return (r) => (!userId || r.userId === userId) && (!users || users.has(r.userId)) && (!statuses || statuses.includes(r.status)) && (!caseId || r.caseId === caseId)
      && (!units || units.has(homeOf.get(r.userId))) && (!activeOn || (r.validFrom <= activeOn && r.validTo >= activeOn)) && (!validToBefore || r.validTo < validToBefore);
  };

  return {
    async getAssistRequest(id) {
      const r = data.assistRequests.find((x) => x.id === id);
      return r ? copy(r) : null;
    },

    async listAssistRequests({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.assistRequests.filter(matches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countAssistRequests(filter = {}) {
      return data.assistRequests.filter(matches(filter)).length;
    },

    async saveAssistRequest(r, { expectedVersion = 0 } = {}) {
      const i = r.id ? data.assistRequests.findIndex((x) => x.id === r.id) : -1;
      const cur = i >= 0 ? data.assistRequests[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { id: r.id || `asr_${crypto.randomUUID()}` };
      for (const k of FIELDS) row[k] = r[k] === undefined ? null : JSON.parse(JSON.stringify(r[k]));
      row.needs = Array.isArray(row.needs) ? row.needs : [];
      row.evidenceIds = Array.isArray(row.evidenceIds) ? row.evidenceIds : [];
      row.extraMinutes = Number(row.extraMinutes) || 0;
      row.consentShare = row.consentShare === true;
      row.status = row.status || 'pending';
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : r.createdAt || nowIso();
      if (cur) data.assistRequests[i] = row;
      else data.assistRequests.push(row);
      await persist();
      return copy(row);
    },

    async addAssistView(v) {
      const row = { id: v.id || `asv_${crypto.randomUUID()}`, requestId: v.requestId, studentId: v.studentId, viewerId: v.viewerId, at: v.at || nowIso(), what: v.what === 'evidence' ? 'evidence' : 'request' };
      data.assistViews.push(row);
      await persist();
      return copy(row);
    },

    async listAssistViews({ studentId, requestId, limit = 200, offset = 0 } = {}) {
      const list = data.assistViews.filter((v) => (!studentId || v.studentId === studentId) && (!requestId || v.requestId === requestId))
        .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },
  };
};
