'use strict';

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit === undefined ? 50 : limit) || 0))));
};
const peopleOf = (t) => [...(t.advisors || []).map((a) => a.userId), ...(t.committee || []).map((m) => m.userId)].filter(Boolean);

module.exports = function thesisJson({ data, persist, copy, ConflictError }) {
  data.theses = data.theses || [];
  data.thesisEvents = data.thesisEvents || [];
  data.thesisSubmissions = data.thesisSubmissions || [];
  const nowIso = () => new Date().toISOString();

  function saveIn(list, r, expectedVersion) {
    const i = list.findIndex((x) => x.id === r.id);
    const current = i >= 0 ? list[i] : null;
    if ((current ? current.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
    const now = nowIso();
    const saved = { ...copy(r), version: (current ? current.version : 0) + 1, createdAt: current ? current.createdAt : r.createdAt || now, updatedAt: now };
    if (i >= 0) list[i] = saved;
    else list.push(saved);
    return saved;
  }

  function thesisMatches({ userId, unitIds, status, personId, caseId } = {}) {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (t) => (!userId || t.userId === userId) && (!statuses || statuses.includes(t.status)) && (!units || units.has(t.unitId || null))
      && (!personId || peopleOf(t).includes(personId)) && (!caseId || (t.caseIds || []).includes(caseId));
  }

  return {
    async getThesis(id) {
      const t = data.theses.find((x) => x.id === id);
      return t ? copy(t) : null;
    },

    async listTheses(filter = {}) {
      const list = data.theses.filter(thesisMatches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return page(list, filter.limit, filter.offset).map(copy);
    },

    async countTheses(filter = {}) {
      return data.theses.filter(thesisMatches(filter)).length;
    },

    async saveThesis(t, { expectedVersion = 0 } = {}) {
      const saved = saveIn(data.theses, t, expectedVersion);
      await persist();
      return copy(saved);
    },

    async getThesisEvent(id) {
      const e = data.thesisEvents.find((x) => x.id === id);
      return e ? copy(e) : null;
    },

    async listThesisEvents({ thesisId, thesisIds, status, caseId, limit = 200, offset = 0 } = {}) {
      const ids = Array.isArray(thesisIds) ? new Set(thesisIds) : null;
      const statuses = asList(status);
      const list = data.thesisEvents.filter((e) => (!thesisId || e.thesisId === thesisId) && (!ids || ids.has(e.thesisId)) && (!statuses || statuses.includes(e.status)) && (!caseId || e.caseId === caseId))
        .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async saveThesisEvent(e, { expectedVersion = 0 } = {}) {
      const saved = saveIn(data.thesisEvents, e, expectedVersion);
      await persist();
      return copy(saved);
    },

    async createThesisSubmission(s) {
      if (data.thesisSubmissions.some((x) => x.id === s.id)) throw new ConflictError('id');
      if (data.thesisSubmissions.some((x) => x.thesisId === s.thesisId && x.status === 'pending')) throw new ConflictError('pending');
      const row = { ...copy(s), status: s.status || 'pending', createdAt: s.createdAt || nowIso() };
      data.thesisSubmissions.push(row);
      await persist();
      return copy(row);
    },

    async getThesisSubmission(id) {
      const s = data.thesisSubmissions.find((x) => x.id === id);
      return s ? copy(s) : null;
    },

    async listThesisSubmissions({ thesisId, caseId, status } = {}) {
      const statuses = asList(status);
      return data.thesisSubmissions.filter((s) => (!thesisId || s.thesisId === thesisId) && (!caseId || s.caseId === caseId) && (!statuses || statuses.includes(s.status)))
        .sort((a, b) => a.round - b.round || a.id.localeCompare(b.id)).map(copy);
    },

    async updateThesisSubmission(id, patch, { from } = {}) {
      const s = data.thesisSubmissions.find((x) => x.id === id);
      if (!s || (from && s.status !== from)) return null;
      for (const k of ['status', 'decidedAt']) if (patch[k] !== undefined) s[k] = patch[k];
      await persist();
      return copy(s);
    },
  };
};
