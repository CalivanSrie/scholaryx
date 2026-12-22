'use strict';

const LIMIT = 5000;
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const page = (list, limit, offset) => {
  const from = Math.max(0, Math.floor(Number(offset) || 0));
  return list.slice(from, from + Math.max(0, Math.min(LIMIT, Math.floor(Number(limit) || 0))));
};
const RULE_FIELDS = ['categories', 'minGpax', 'normalYears', 'maxYears', 'tests', 'activityHours', 'equivalents', 'outsideMajor', 'updatedBy'];
const APP_FIELDS = ['userId', 'curriculumId', 'termId', 'unitId', 'digest', 'honours', 'status', 'caseId', 'createdAt', 'decidedAt'];

module.exports = function graduationJson({ data, persist, copy, ConflictError }) {
  data.curriculumRules = data.curriculumRules || [];
  data.graduationApplications = data.graduationApplications || [];
  const nowIso = () => new Date().toISOString();
  const appMatches = ({ userId, status, termId, unitIds, caseId, curriculumId } = {}) => {
    const statuses = asList(status);
    const units = Array.isArray(unitIds) ? new Set(unitIds) : null;
    return (a) => (!userId || a.userId === userId) && (!termId || a.termId === termId) && (!caseId || a.caseId === caseId) && (!curriculumId || a.curriculumId === curriculumId)
      && (!statuses || statuses.includes(a.status)) && (!units || units.has(a.unitId));
  };

  return {
    async getCurriculumRules(curriculumId) {
      const r = data.curriculumRules.find((x) => x.curriculumId === curriculumId);
      return r ? copy(r) : null;
    },

    async saveCurriculumRules(rules, { expectedVersion = 0 } = {}) {
      const i = data.curriculumRules.findIndex((x) => x.curriculumId === rules.curriculumId);
      const cur = i >= 0 ? data.curriculumRules[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      const row = { curriculumId: rules.curriculumId };
      for (const k of RULE_FIELDS) row[k] = rules[k] === undefined ? null : copy(rules[k]);
      row.version = (cur ? cur.version : 0) + 1;
      row.updatedAt = nowIso();
      if (cur) data.curriculumRules[i] = row;
      else data.curriculumRules.push(row);
      await persist();
      return copy(row);
    },

    async getGraduationApplication(id) {
      const a = data.graduationApplications.find((x) => x.id === id);
      return a ? copy(a) : null;
    },

    async listGraduationApplications({ limit = 50, offset = 0, ...filter } = {}) {
      const list = data.graduationApplications.filter(appMatches(filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
      return page(list, limit, offset).map(copy);
    },

    async countGraduationApplications(filter = {}) {
      return data.graduationApplications.filter(appMatches(filter)).length;
    },

    async saveGraduationApplication(app, { expectedVersion = 0 } = {}) {
      const i = data.graduationApplications.findIndex((x) => x.id === app.id);
      const cur = i >= 0 ? data.graduationApplications[i] : null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (!cur && app.status === 'pending' && data.graduationApplications.some((x) => x.userId === app.userId && x.status === 'pending')) throw new ConflictError('open');
      const row = { id: app.id };
      for (const k of APP_FIELDS) row[k] = app[k] === undefined ? null : copy(app[k]);
      row.createdAt = row.createdAt || nowIso();
      row.version = (cur ? cur.version : 0) + 1;
      if (cur) data.graduationApplications[i] = row;
      else data.graduationApplications.push(row);
      await persist();
      return copy(row);
    },
  };
};
