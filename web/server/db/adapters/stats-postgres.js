'use strict';

const crypto = require('node:crypto');

const STATUSES = new Set(['active', 'retired']);
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);

module.exports = function statsPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toTemplate = (r) => r && {
    id: r.id, code: r.code, name: { ...plain(r.name) }, agency: r.agency || '', description: { ...plain(r.description) }, rows: { ...plain(r.row_rule) }, columns: list(r.columns),
    params: list(r.params).map(String), headerLang: r.header_lang || 'en', format: r.format === 'xlsx' ? 'xlsx' : 'csv', status: STATUSES.has(r.status) ? r.status : 'active',
    version: Number(r.version) || 1, createdBy: r.created_by || '', updatedAt: iso(r.updated_at),
  };
  const toRun = (r) => r && {
    id: r.id, templateId: r.template_id, templateVersion: Number(r.template_version) || 0, unitId: r.unit_id, params: { ...plain(r.params) }, rows: Number(r.row_count) || 0,
    cells: Number(r.cell_count) || 0, sha256: r.sha256 || '', by: r.by_user || '', at: iso(r.at),
  };
  const runWhere = ({ unitIds, by, templateId, since } = {}) => {
    const vals = [];
    const parts = [];
    if (Array.isArray(unitIds)) parts.push(`unit_id = ANY($${vals.push(unitIds.map(String))}::text[])`);
    if (by) parts.push(`by_user = $${vals.push(String(by))}`);
    if (templateId) parts.push(`template_id = $${vals.push(String(templateId))}`);
    if (since) parts.push(`at >= $${vals.push(since)}::timestamptz`);
    return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', vals };
  };
  const statusWhere = (status, vals) => (status ? `WHERE status = $${vals.push(String(status))}` : '');
  const conflictOf = (err) => {
    if (err && err.code === '23505') return new ConflictError(String(err.constraint || '').includes('code') ? 'code' : 'version');
    return err;
  };

  return {
    async getStatsTemplate(id) {
      return toTemplate(await one('SELECT * FROM scx_stats_templates WHERE id = $1', [String(id)]));
    },

    async getStatsTemplateByCode(code) {
      return toTemplate(await one('SELECT * FROM scx_stats_templates WHERE code = $1', [String(code)]));
    },

    async listStatsTemplates({ status, limit, offset } = {}) {
      const vals = [];
      const where = statusWhere(status, vals);
      return (await rows(`SELECT * FROM scx_stats_templates ${where} ORDER BY code COLLATE "C" LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`, [...vals, lim(limit), off(offset)])).map(toTemplate);
    },

    async countStatsTemplates({ status } = {}) {
      const vals = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_stats_templates ${statusWhere(status, vals)}`, vals);
      return r ? r.n : 0;
    },

    async saveStatsTemplate(t, { expectedVersion = 0 } = {}) {
      if (!STATUSES.has(t.status)) throw new Error('saveStatsTemplate: bad status');
      const vals = [String(t.code), JSON.stringify(plain(t.name)), typeof t.agency === 'string' ? t.agency : '', JSON.stringify(plain(t.description)), JSON.stringify(plain(t.rows)),
        JSON.stringify(list(t.columns)), JSON.stringify(list(t.params).map(String)), String(t.headerLang || 'en'), t.format === 'xlsx' ? 'xlsx' : 'csv', t.status, t.updatedAt || new Date().toISOString()];
      try {
        if (expectedVersion === 0) {
          return toTemplate(await one(`INSERT INTO scx_stats_templates (id, code, name, agency, description, row_rule, columns, params, header_lang, format, status, updated_at, created_by, version)
            VALUES ($12, $1, $2::jsonb, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, $10, $11::timestamptz, $13, 1) RETURNING *`,
          [...vals, String(t.id || `st_${crypto.randomUUID()}`), t.createdBy || '']));
        }
        const out = await one(`UPDATE scx_stats_templates SET code = $1, name = $2::jsonb, agency = $3, description = $4::jsonb, row_rule = $5::jsonb, columns = $6::jsonb, params = $7::jsonb,
          header_lang = $8, format = $9, status = $10, updated_at = $11::timestamptz, version = version + 1 WHERE id = $12 AND version = $13 RETURNING *`, [...vals, String(t.id), Number(expectedVersion)]);
        if (!out) throw new ConflictError('version');
        return toTemplate(out);
      } catch (err) {
        throw conflictOf(err);
      }
    },

    async addStatsRun(run) {
      return toRun(await one(`INSERT INTO scx_stats_runs (id, template_id, template_version, unit_id, params, row_count, cell_count, sha256, by_user, at)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, coalesce($10::timestamptz, now())) RETURNING *`,
      [run.id || `sr_${crypto.randomUUID()}`, String(run.templateId), Number(run.templateVersion) || 0, String(run.unitId), JSON.stringify(plain(run.params)), Number(run.rows) || 0,
        Number(run.cells) || 0, String(run.sha256 || ''), String(run.by || ''), run.at || null]));
    },

    async listStatsRuns({ unitIds, by, templateId, since, limit, offset } = {}) {
      const { where, vals } = runWhere({ unitIds, by, templateId, since });
      return (await rows(`SELECT * FROM scx_stats_runs ${where} ORDER BY at DESC, id DESC LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`, [...vals, lim(limit), off(offset)])).map(toRun);
    },

    async countStatsRuns({ unitIds, by, templateId, since } = {}) {
      const { where, vals } = runWhere({ unitIds, by, templateId, since });
      const r = await one(`SELECT count(*)::int AS n FROM scx_stats_runs ${where}`, vals);
      return r ? r.n : 0;
    },
  };
};
