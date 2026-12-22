'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit === undefined ? 50 : limit) || 0))));
};

module.exports = function integrityJson({ data, persist, copy, ConflictError }) {
  data.integrityCases = data.integrityCases || [];
  data.integrityViews = data.integrityViews || [];

  function matches({ studentId, reportedBy, status, unitIds, caseId, dueBefore, outcomeCodes } = {}) {
    const statuses = asList(status);
    const codes = Array.isArray(outcomeCodes) ? outcomeCodes : null;
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const homeOf = units ? new Map((data.users || []).map((u) => [u.id, u.orgUnitId || null])) : null;
    return (c) => (!studentId || c.studentId === studentId) && (!reportedBy || c.reportedBy === reportedBy) && (!statuses || statuses.includes(c.status))
      && (!units || units.has(homeOf.get(c.studentId))) && (!caseId || c.caseId === caseId) && (!dueBefore || (c.statementDue && c.statementDue <= dueBefore)) && (!codes || Boolean(c.outcome && codes.includes(c.outcome.code)));
  }

  return {
    async getIntegrityCase(id) {
      const c = data.integrityCases.find((x) => x.id === id);
      return c ? copy(c) : null;
    },

    async listIntegrityCases(filter = {}) {
      const list = data.integrityCases.filter(matches(filter)).sort((a, b) => b.reportedAt.localeCompare(a.reportedAt) || b.id.localeCompare(a.id));
      return page(list, filter.limit, filter.offset).map(copy);
    },

    async countIntegrityCases(filter = {}) {
      return data.integrityCases.filter(matches(filter)).length;
    },

    async saveIntegrityCase(c, { expectedVersion = 0 } = {}) {
      const i = data.integrityCases.findIndex((x) => x.id === c.id);
      const current = i >= 0 ? data.integrityCases[i] : null;
      if ((current ? current.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const now = new Date().toISOString();
      const saved = { ...copy(c), version: (current ? current.version : 0) + 1, createdAt: current ? current.createdAt : c.createdAt || now, updatedAt: now };
      if (i >= 0) data.integrityCases[i] = saved;
      else data.integrityCases.push(saved);
      await persist();
      return copy(saved);
    },

    async addIntegrityView(v) {
      const row = { id: v.id || crypto.randomUUID(), integrityId: v.integrityId, studentId: v.studentId, viewerId: v.viewerId, at: v.at || new Date().toISOString(), what: v.what };
      data.integrityViews.push(row);
      await persist();
      return copy(row);
    },

    async listIntegrityViews({ integrityId, studentId, limit = 200 } = {}) {
      return page(data.integrityViews.filter((v) => (!integrityId || v.integrityId === integrityId) && (!studentId || v.studentId === studentId))
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)), limit, 0).map(copy);
    },
  };
};
