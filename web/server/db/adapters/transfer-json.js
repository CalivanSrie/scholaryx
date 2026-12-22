'use strict';

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit === undefined ? 50 : limit) || 0))));
};

module.exports = function transferJson({ data, persist, copy, ConflictError }) {
  data.transferRequests = data.transferRequests || [];
  data.transferCredits = data.transferCredits || [];
  const nowIso = () => new Date().toISOString();

  function requestMatches({ userId, status, caseId, unitIds } = {}) {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const homeOf = units ? new Map((data.users || []).map((u) => [u.id, u.orgUnitId || null])) : null;
    return (r) => (!userId || r.userId === userId) && (!statuses || statuses.includes(r.status)) && (!caseId || r.caseId === caseId) && (!units || units.has(homeOf.get(r.userId)));
  }

  return {
    async getTransferRequest(id) {
      const r = data.transferRequests.find((x) => x.id === id);
      return r ? copy(r) : null;
    },

    async listTransferRequests(filter = {}) {
      const list = data.transferRequests.filter(requestMatches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return page(list, filter.limit, filter.offset).map(copy);
    },

    async countTransferRequests(filter = {}) {
      return data.transferRequests.filter(requestMatches(filter)).length;
    },

    async saveTransferRequest(r, { expectedVersion = 0 } = {}) {
      const i = data.transferRequests.findIndex((x) => x.id === r.id);
      const current = i >= 0 ? data.transferRequests[i] : null;
      if ((current ? current.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (r.status === 'draft' && data.transferRequests.some((x) => x.id !== r.id && x.userId === r.userId && x.status === 'draft')) throw new ConflictError('draft');
      const now = nowIso();
      const saved = { ...copy(r), version: (current ? current.version : 0) + 1, createdAt: current ? current.createdAt : r.createdAt || now, updatedAt: now };
      if (i >= 0) data.transferRequests[i] = saved;
      else data.transferRequests.push(saved);
      await persist();
      return copy(saved);
    },

    async createTransferCredits(list) {
      const rows = (Array.isArray(list) ? list : []).map((c) => ({
        id: c.id, userId: c.userId, curriculumId: c.curriculumId || null, courseCode: c.courseCode, credits: Number(c.credits) || 0, requestId: c.requestId || null,
        status: 'current', createdAt: c.createdAt || nowIso(), voidedAt: null, voidedBy: null,
      }));
      const ids = new Set(data.transferCredits.map((c) => c.id));
      const fresh = rows.filter((c) => !ids.has(c.id));
      data.transferCredits.push(...fresh);
      if (fresh.length) await persist();
      return fresh.map(copy);
    },

    async getTransferCredit(id) {
      const c = data.transferCredits.find((x) => x.id === id);
      return c ? copy(c) : null;
    },

    async listTransferCredits({ userId, status, requestId, limit = 1000, offset = 0 } = {}) {
      const statuses = asList(status);
      const list = data.transferCredits.filter((c) => (!userId || c.userId === userId) && (!statuses || statuses.includes(c.status)) && (!requestId || c.requestId === requestId))
        .sort((a, b) => a.courseCode.localeCompare(b.courseCode) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async voidTransferCredit(id, { by, at } = {}) {
      const c = data.transferCredits.find((x) => x.id === id);
      if (!c || c.status !== 'current') return null;
      Object.assign(c, { status: 'void', voidedAt: at || nowIso(), voidedBy: by || null });
      await persist();
      return copy(c);
    },
  };
};
