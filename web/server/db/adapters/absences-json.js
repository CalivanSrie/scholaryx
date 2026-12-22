'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const FIELDS = ['userId', 'kind', 'termId', 'from', 'to', 'sectionIds', 'examSlotId', 'reasonCode', 'sealed', 'shareNote', 'evidenceIds', 'status', 'caseIds', 'makeupSlotId', 'decidedAt'];

module.exports = function absencesJson({ data, persist, copy, ConflictError }) {
  data.absenceRequests = data.absenceRequests || [];
  const nowIso = () => new Date().toISOString();

  const matches = ({ userId, termId, kind, status, unitIds, caseId, sectionIds } = {}) => {
    const statuses = asList(status);
    const kinds = asList(kind);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const sections = Array.isArray(sectionIds) ? new Set(sectionIds) : null;
    const homeOf = units ? new Map((data.users || []).map((u) => [u.id, u.orgUnitId || null])) : null;
    return (r) => (!userId || r.userId === userId) && (!termId || r.termId === termId) && (!kinds || kinds.includes(r.kind)) && (!statuses || statuses.includes(r.status))
      && (!units || units.has(homeOf.get(r.userId))) && (!caseId || (r.caseIds || []).some((c) => c.caseId === caseId))
      && (!sections || (r.sectionIds || []).some((id) => sections.has(id)));
  };

  return {
    async getAbsenceRequest(id) {
      const r = data.absenceRequests.find((x) => x.id === id);
      return r ? copy(r) : null;
    },

    async listAbsenceRequests({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.absenceRequests.filter(matches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countAbsenceRequests(filter = {}) {
      return data.absenceRequests.filter(matches(filter)).length;
    },

    async saveAbsenceRequest(r, { expectedVersion = 0 } = {}) {
      const i = r.id ? data.absenceRequests.findIndex((x) => x.id === r.id) : -1;
      const cur = i >= 0 ? data.absenceRequests[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { id: r.id || `abs_${crypto.randomUUID()}` };
      for (const k of FIELDS) row[k] = r[k] === undefined ? null : JSON.parse(JSON.stringify(r[k]));
      row.sectionIds = Array.isArray(row.sectionIds) ? row.sectionIds : [];
      row.evidenceIds = Array.isArray(row.evidenceIds) ? row.evidenceIds : [];
      row.caseIds = Array.isArray(row.caseIds) ? row.caseIds : [];
      row.shareNote = row.shareNote === true;
      row.status = row.status || 'pending';
      row.version = (cur ? cur.version : 0) + 1;
      row.createdAt = cur ? cur.createdAt : r.createdAt || nowIso();
      if (cur) data.absenceRequests[i] = row;
      else data.absenceRequests.push(row);
      await persist();
      return copy(row);
    },
  };
};
