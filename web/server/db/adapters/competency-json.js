'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const TYPE_FIELDS = ['name', 'parts', 'pass', 'certificate', 'active', 'updatedBy'];
const BATCH_FIELDS = ['typeKey', 'unitId', 'type', 'count', 'digest', 'editors', 'status', 'caseId', 'createdBy', 'createdAt'];
const RESULT_FIELDS = ['userId', 'typeKey', 'takenOn', 'parts', 'total', 'passed', 'typeVersion', 'status', 'batchId', 'source', 'createdAt', 'approvedAt'];

module.exports = function competencyJson({ data, persist, copy, ConflictError }) {
  data.competencyTypes = data.competencyTypes || [];
  data.competencyBatches = data.competencyBatches || [];
  data.competencyResults = data.competencyResults || [];
  const nowIso = () => new Date().toISOString();
  const batchMatches = ({ typeKey, unitIds, status, caseId } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (b) => (!typeKey || b.typeKey === typeKey) && (!caseId || b.caseId === caseId) && (!statuses || statuses.includes(b.status)) && (!units || units.has(b.unitId));
  };
  const resultMatches = ({ userId, typeKey, batchId, status, userIds } = {}) => {
    const statuses = asList(status);
    const users = Array.isArray(userIds) ? new Set(userIds) : null;
    return (r) => (!userId || r.userId === userId) && (!users || users.has(r.userId)) && (!typeKey || r.typeKey === typeKey) && (!batchId || r.batchId === batchId) && (!statuses || statuses.includes(r.status));
  };
  const resultRow = (r, version) => {
    const out = { id: r.id || `cr_${crypto.randomBytes(12).toString('base64url')}` };
    for (const k of RESULT_FIELDS) out[k] = r[k] === undefined ? null : copy(r[k]);
    out.createdAt = out.createdAt || nowIso();
    out.version = version;
    return out;
  };

  return {
    async listCompetencyTypes() {
      return [...data.competencyTypes].sort((a, b) => a.key.localeCompare(b.key)).map(copy);
    },

    async getCompetencyType(key) {
      const t = data.competencyTypes.find((x) => x.key === key);
      return t ? copy(t) : null;
    },

    async saveCompetencyType(type, { expectedVersion = 0 } = {}) {
      const i = data.competencyTypes.findIndex((x) => x.key === type.key);
      const cur = i >= 0 ? data.competencyTypes[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { key: type.key };
      for (const k of TYPE_FIELDS) row[k] = type[k] === undefined ? null : copy(type[k]);
      row.version = (cur ? cur.version : 0) + 1;
      row.updatedAt = nowIso();
      if (cur) data.competencyTypes[i] = row;
      else data.competencyTypes.push(row);
      await persist();
      return copy(row);
    },

    async getCompetencyBatch(id) {
      const b = data.competencyBatches.find((x) => x.id === id);
      return b ? copy(b) : null;
    },

    async listCompetencyBatches({ limit = 50, offset = 0, ...filter } = {}) {
      const list = data.competencyBatches.filter(batchMatches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countCompetencyBatches(filter = {}) {
      return data.competencyBatches.filter(batchMatches(filter)).length;
    },

    async saveCompetencyBatch(batch, { expectedVersion = 0 } = {}) {
      const i = data.competencyBatches.findIndex((x) => x.id === batch.id);
      const cur = i >= 0 ? data.competencyBatches[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { id: batch.id };
      for (const k of BATCH_FIELDS) row[k] = batch[k] === undefined ? null : copy(batch[k]);
      row.createdAt = row.createdAt || nowIso();
      row.version = (cur ? cur.version : 0) + 1;
      if (cur) data.competencyBatches[i] = row;
      else data.competencyBatches.push(row);
      await persist();
      return copy(row);
    },

    async replaceCompetencyResults(batchId, { batchVersion, results }) {
      const b = data.competencyBatches.find((x) => x.id === batchId);
      if (!b || b.version !== Number(batchVersion) || !['open', 'returned'].includes(b.status)) throw new ConflictError('batch');
      data.competencyResults = data.competencyResults.filter((r) => r.batchId !== batchId);
      const rows = (Array.isArray(results) ? results : []).map((r) => resultRow({ ...r, batchId, status: 'pending' }, 1));
      data.competencyResults.push(...rows);
      b.version += 1;
      b.count = rows.length;
      await persist();
      return { batch: copy(b), results: rows.map(copy) };
    },

    async listCompetencyResults({ limit = 200, offset = 0, ...filter } = {}) {
      const list = data.competencyResults.filter(resultMatches(filter)).sort((a, b) => a.userId.localeCompare(b.userId) || a.typeKey.localeCompare(b.typeKey) || String(a.takenOn).localeCompare(String(b.takenOn)) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async settleCompetencyResults(batchId, { status, passed = {}, at = null }) {
      let n = 0;
      for (const r of data.competencyResults) {
        if (r.batchId !== batchId || r.status !== 'pending') continue;
        r.status = status;
        if (status === 'current') {
          r.passed = passed[r.id] === true;
          r.approvedAt = at || nowIso();
        }
        r.version += 1;
        n += 1;
      }
      if (n) await persist();
      return n;
    },
  };
};
