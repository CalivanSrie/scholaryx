'use strict';

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const ROW_FIELDS = ['unitId', 'status', 'gpax', 'ca', 'reasonCodes', 'batchId', 'published', 'computedAt'];
const OPEN_BATCH = ['draft', 'returned', 'stale'];
const BATCH_FIELDS = ['termId', 'unitId', 'counts', 'digest', 'status', 'caseId', 'createdBy', 'createdAt'];

module.exports = function standingJson({ data, persist, copy, ConflictError }) {
  data.academicStanding = data.academicStanding || [];
  data.standingBatches = data.standingBatches || [];
  const nowIso = () => new Date().toISOString();
  const rowMatches = ({ termId, userId, userIds, unitIds, status, published, batchId, termIds } = {}) => {
    const people = Array.isArray(userIds) ? new Set(userIds) : null;
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    const terms = Array.isArray(termIds) ? new Set(termIds) : null;
    return (r) => (!termId || r.termId === termId) && (!terms || terms.has(r.termId)) && (!userId || r.userId === userId) && (!people || people.has(r.userId)) && (!units || units.has(r.unitId))
      && (!statuses || statuses.includes(r.status)) && (published === undefined || published === null || r.published === Boolean(published))
      && (batchId === undefined || (batchId === null ? !r.batchId : r.batchId === batchId));
  };
  const batchMatches = ({ termId, unitIds, status, caseId } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (b) => (!termId || b.termId === termId) && (!caseId || b.caseId === caseId) && (!statuses || statuses.includes(b.status)) && (!units || units.has(b.unitId));
  };
  const rowOf = (r, version) => {
    const out = { userId: r.userId, termId: r.termId };
    for (const k of ROW_FIELDS) out[k] = r[k] === undefined ? null : copy(r[k]);
    out.reasonCodes = Array.isArray(out.reasonCodes) ? out.reasonCodes : [];
    out.published = out.published === true;
    out.version = version;
    return out;
  };

  return {
    async getStanding(userId, termId) {
      const r = data.academicStanding.find((x) => x.userId === userId && x.termId === termId);
      return r ? copy(r) : null;
    },

    async listStanding({ limit = 50, offset = 0, ...filter } = {}) {
      const list = data.academicStanding.filter(rowMatches(filter)).sort((a, b) => a.termId.localeCompare(b.termId) || a.userId.localeCompare(b.userId));
      return page(list, limit, offset).map(copy);
    },

    async countStanding(filter = {}) {
      const out = {};
      for (const r of data.academicStanding.filter(rowMatches(filter))) out[r.status] = (out[r.status] || 0) + 1;
      return out;
    },

    async saveStandingRows(list) {
      let saved = 0;
      for (const r of Array.isArray(list) ? list : []) {
        const i = data.academicStanding.findIndex((x) => x.userId === r.userId && x.termId === r.termId);
        const cur = i >= 0 ? data.academicStanding[i] : null;
        if (cur && cur.published) continue;
        const row = rowOf({ ...r, published: false, batchId: r.batchId || null }, (cur ? cur.version : 0) + 1);
        if (cur) data.academicStanding[i] = row;
        else data.academicStanding.push(row);
        saved += 1;
      }
      if (saved) await persist();
      return saved;
    },

    async setStandingBatch({ termId, userIds, batchId }) {
      const ids = new Set(Array.isArray(userIds) ? userIds : []);
      let n = 0;
      const closed = new Set(batchId ? data.standingBatches.filter((b) => !OPEN_BATCH.includes(b.status) && b.id !== batchId).map((b) => b.id) : []);
      for (const r of data.academicStanding) {
        if (r.termId !== termId || !ids.has(r.userId) || r.published || (r.batchId && closed.has(r.batchId))) continue;
        r.batchId = batchId;
        r.version += 1;
        n += 1;
      }
      if (n) await persist();
      return n;
    },

    async publishStanding(batchId) {
      let n = 0;
      for (const r of data.academicStanding) {
        if (r.batchId !== batchId || r.published) continue;
        r.published = true;
        r.version += 1;
        n += 1;
      }
      if (n) await persist();
      return n;
    },

    async createStandingBatch(b) {
      if (data.standingBatches.some((x) => x.id === b.id)) throw new ConflictError('id');
      const row = { id: b.id };
      for (const k of BATCH_FIELDS) row[k] = b[k] === undefined ? null : copy(b[k]);
      row.createdAt = row.createdAt || nowIso();
      data.standingBatches.push(row);
      await persist();
      return copy(row);
    },

    async getStandingBatch(id) {
      const b = data.standingBatches.find((x) => x.id === id);
      return b ? copy(b) : null;
    },

    async updateStandingBatch(id, patch, { from = null } = {}) {
      const b = data.standingBatches.find((x) => x.id === id);
      if (!b) return null;
      const froms = asList(from);
      if (froms && !froms.includes(b.status)) throw new ConflictError('status');
      for (const k of ['counts', 'digest', 'status', 'caseId']) if (patch[k] !== undefined) b[k] = copy(patch[k]);
      await persist();
      return copy(b);
    },

    async listStandingBatches({ limit = 50, offset = 0, ...filter } = {}) {
      const list = data.standingBatches.filter(batchMatches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countStandingBatches(filter = {}) {
      return data.standingBatches.filter(batchMatches(filter)).length;
    },
  };
};
