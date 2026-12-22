'use strict';

const crypto = require('node:crypto');

const STATUSES = new Set(['off', 'proposed', 'active', 'held']);
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));

module.exports = function retentionPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toRule = (r) => r && {
    key: r.key, days: Number(r.days) || 0, status: STATUSES.has(r.status) ? r.status : 'off', proposedDays: r.proposed_days === null ? null : Number(r.proposed_days),
    effectiveOn: r.effective_on || null, caseId: r.case_id || null, heldReason: r.held_reason || null, version: Number(r.version) || 1, updatedBy: r.updated_by || '', updatedAt: iso(r.updated_at),
  };
  const toRun = (r) => r && { id: r.id, key: r.key, before: iso(r.before_at), removed: Number(r.removed) || 0, ok: r.ok === true, error: r.error || null, at: iso(r.at) };
  const runWhere = ({ key, keys, ok, since } = {}) => {
    const vals = [];
    const parts = [];
    if (key) parts.push(`key = $${vals.push(String(key))}`);
    if (Array.isArray(keys)) parts.push(`key = ANY($${vals.push(keys.map(String))}::text[])`);
    if (ok === true || ok === false) parts.push(`ok = $${vals.push(ok)}`);
    if (since) parts.push(`at >= $${vals.push(since)}::timestamptz`);
    return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', vals };
  };

  return {
    async getRetentionRule(key) {
      return toRule(await one('SELECT * FROM scx_retention_rules WHERE key = $1', [String(key)]));
    },

    async listRetentionRules() {
      return (await rows('SELECT * FROM scx_retention_rules ORDER BY key')).map(toRule);
    },

    async saveRetentionRule(rule, { expectedVersion = 0 } = {}) {
      if (!STATUSES.has(rule.status)) throw new Error('saveRetentionRule: bad status');
      const vals = [String(rule.key), Number(rule.days) || 0, rule.status, Number.isInteger(rule.proposedDays) ? rule.proposedDays : null, rule.effectiveOn || null,
        rule.caseId || null, rule.heldReason || null, rule.updatedBy || '', rule.updatedAt || new Date().toISOString()];
      if (expectedVersion === 0) {
        try {
          return toRule(await one(`INSERT INTO scx_retention_rules (key, days, status, proposed_days, effective_on, case_id, held_reason, updated_by, updated_at, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, 1) RETURNING *`, vals));
        } catch (err) {
          if (err.code === '23505') throw new ConflictError('version');
          throw err;
        }
      }
      const out = await one(`UPDATE scx_retention_rules SET days = $2, status = $3, proposed_days = $4, effective_on = $5, case_id = $6, held_reason = $7, updated_by = $8,
        updated_at = $9::timestamptz, version = version + 1 WHERE key = $1 AND version = $10 RETURNING *`, [...vals, Number(expectedVersion)]);
      if (!out) throw new ConflictError('version');
      return toRule(out);
    },

    async addRetentionRun(run) {
      return toRun(await one(`INSERT INTO scx_retention_runs (id, key, before_at, removed, ok, error, at)
        VALUES ($1, $2, $3::timestamptz, $4, $5, $6, coalesce($7::timestamptz, now())) RETURNING *`,
      [run.id || `rr_${crypto.randomUUID()}`, String(run.key), run.before, Number(run.removed) || 0, run.ok === true, run.error || null, run.at || null]));
    },

    async listRetentionRuns({ key, keys, ok, since, limit, offset } = {}) {
      const { where, vals } = runWhere({ key, keys, ok, since });
      return (await rows(`SELECT * FROM scx_retention_runs ${where} ORDER BY at DESC, id DESC LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`, [...vals, lim(limit), off(offset)])).map(toRun);
    },

    async countRetentionRuns({ key, keys, ok, since } = {}) {
      const { where, vals } = runWhere({ key, keys, ok, since });
      const r = await one(`SELECT count(*)::int AS n FROM scx_retention_runs ${where}`, vals);
      return r ? r.n : 0;
    },
  };
};
