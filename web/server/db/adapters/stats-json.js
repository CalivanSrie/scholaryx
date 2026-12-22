'use strict';

const crypto = require('node:crypto');

const STATUSES = new Set(['active', 'retired']);
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);

function templateOf(t) {
  return {
    id: t.id, code: String(t.code), name: { ...plain(t.name) }, agency: typeof t.agency === 'string' ? t.agency : '', description: { ...plain(t.description) },
    rows: { ...plain(t.rows) }, columns: list(t.columns).map((c) => JSON.parse(JSON.stringify(c))), params: list(t.params).map(String), headerLang: String(t.headerLang || 'en'),
    format: t.format === 'xlsx' ? 'xlsx' : 'csv', status: STATUSES.has(t.status) ? t.status : 'active', version: Number(t.version) || 1, createdBy: t.createdBy || '', updatedAt: t.updatedAt || null,
  };
}

const runOf = (r) => ({
  id: r.id, templateId: r.templateId, templateVersion: Number(r.templateVersion) || 0, unitId: r.unitId, params: { ...plain(r.params) }, rows: Number(r.rows) || 0, cells: Number(r.cells) || 0,
  sha256: r.sha256 || '', by: r.by || '', at: r.at,
});

module.exports = function statsJson({ data, persist, copy, ConflictError }) {
  data.statsTemplates = data.statsTemplates || [];
  data.statsRuns = data.statsRuns || [];
  const byCode = (a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  const newest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const templateMatches = ({ status } = {}) => (t) => !status || t.status === status;
  const runMatches = ({ unitIds, by, templateId, since } = {}) => {
    const units = Array.isArray(unitIds) ? new Set(unitIds.map(String)) : null;
    return (r) => (!units || units.has(r.unitId)) && (!by || r.by === by) && (!templateId || r.templateId === templateId) && (!since || r.at >= since);
  };

  return {
    async getStatsTemplate(id) {
      const t = data.statsTemplates.find((x) => x.id === String(id));
      return t ? copy(templateOf(t)) : null;
    },

    async getStatsTemplateByCode(code) {
      const t = data.statsTemplates.find((x) => x.code === String(code));
      return t ? copy(templateOf(t)) : null;
    },

    async listStatsTemplates({ status, limit, offset } = {}) {
      return data.statsTemplates.filter(templateMatches({ status })).map(templateOf).sort(byCode).slice(off(offset), off(offset) + lim(limit)).map(copy);
    },

    async countStatsTemplates({ status } = {}) {
      return data.statsTemplates.filter(templateMatches({ status })).length;
    },

    async saveStatsTemplate(t, { expectedVersion = 0 } = {}) {
      if (!STATUSES.has(t.status)) throw new Error('saveStatsTemplate: bad status');
      const i = expectedVersion === 0 ? -1 : data.statsTemplates.findIndex((x) => x.id === String(t.id));
      const cur = i >= 0 ? data.statsTemplates[i] : null;
      if (expectedVersion !== 0 && (!cur || cur.version !== expectedVersion)) throw new ConflictError('version');
      if (expectedVersion === 0 && data.statsTemplates.some((x) => x.id === String(t.id))) throw new ConflictError('version');
      if (data.statsTemplates.some((x) => x.code === String(t.code) && x.id !== String(t.id))) throw new ConflictError('code');
      const next = templateOf({
        ...t, id: cur ? cur.id : String(t.id || `st_${crypto.randomUUID()}`), createdBy: cur ? cur.createdBy : t.createdBy || '', version: cur ? cur.version + 1 : 1,
        updatedAt: t.updatedAt || new Date().toISOString(),
      });
      if (cur) data.statsTemplates[i] = next;
      else data.statsTemplates.push(next);
      await persist();
      return copy(next);
    },

    async addStatsRun(run) {
      const row = runOf({ ...run, id: run.id || `sr_${crypto.randomUUID()}`, at: run.at || new Date().toISOString() });
      data.statsRuns.push(row);
      await persist();
      return copy(row);
    },

    async listStatsRuns({ unitIds, by, templateId, since, limit, offset } = {}) {
      return data.statsRuns.filter(runMatches({ unitIds, by, templateId, since })).sort(newest).slice(off(offset), off(offset) + lim(limit)).map((r) => copy(runOf(r)));
    },

    async countStatsRuns({ unitIds, by, templateId, since } = {}) {
      return data.statsRuns.filter(runMatches({ unitIds, by, templateId, since })).length;
    },
  };
};
