'use strict';

const crypto = require('node:crypto');

const STATUSES = new Set(['off', 'proposed', 'active', 'held']);
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const intOrNull = (v) => (Number.isInteger(v) ? v : null);
const textOrNull = (v) => (typeof v === 'string' && v ? v : null);

function ruleOf(r) {
  return {
    key: r.key, days: Number(r.days) || 0, status: STATUSES.has(r.status) ? r.status : 'off', proposedDays: intOrNull(r.proposedDays), effectiveOn: textOrNull(r.effectiveOn),
    caseId: textOrNull(r.caseId), heldReason: textOrNull(r.heldReason), version: Number(r.version) || 1, updatedBy: r.updatedBy || '', updatedAt: r.updatedAt || null,
  };
}

const runOf = (r) => ({ id: r.id, key: r.key, before: r.before, removed: Number(r.removed) || 0, ok: r.ok === true, error: r.error || null, at: r.at });

module.exports = function retentionJson({ data, persist, copy, ConflictError }) {
  data.retentionRules = data.retentionRules || [];
  data.retentionRuns = data.retentionRuns || [];
  const runMatches = ({ key, keys, ok, since } = {}) => {
    const wanted = Array.isArray(keys) ? new Set(keys.map(String)) : null;
    return (r) => (!key || r.key === key) && (!wanted || wanted.has(r.key)) && (ok === undefined || ok === null || r.ok === ok) && (!since || r.at >= since);
  };
  const newest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

  return {
    async getRetentionRule(key) {
      const r = data.retentionRules.find((x) => x.key === String(key));
      return r ? copy(ruleOf(r)) : null;
    },

    async listRetentionRules() {
      return data.retentionRules.map(ruleOf).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map(copy);
    },

    async saveRetentionRule(rule, { expectedVersion = 0 } = {}) {
      if (!STATUSES.has(rule.status)) throw new Error('saveRetentionRule: bad status');
      const i = data.retentionRules.findIndex((x) => x.key === String(rule.key));
      const cur = i >= 0 ? data.retentionRules[i] : null;
      if (expectedVersion === 0 ? Boolean(cur) : !cur || cur.version !== expectedVersion) throw new ConflictError('version');
      const next = ruleOf({ ...rule, key: String(rule.key), version: cur ? cur.version + 1 : 1, updatedAt: rule.updatedAt || new Date().toISOString() });
      if (cur) data.retentionRules[i] = next;
      else data.retentionRules.push(next);
      await persist();
      return copy(next);
    },

    async addRetentionRun(run) {
      const row = runOf({ ...run, id: run.id || `rr_${crypto.randomUUID()}`, at: run.at || new Date().toISOString() });
      data.retentionRuns.push(row);
      await persist();
      return copy(row);
    },

    async listRetentionRuns({ key, keys, ok, since, limit, offset } = {}) {
      return data.retentionRuns.filter(runMatches({ key, keys, ok, since })).sort(newest).slice(off(offset), off(offset) + lim(limit)).map((r) => copy(runOf(r)));
    },

    async countRetentionRuns({ key, keys, ok, since } = {}) {
      return data.retentionRuns.filter(runMatches({ key, keys, ok, since })).length;
    },
  };
};
