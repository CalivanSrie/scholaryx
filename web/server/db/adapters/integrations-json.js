'use strict';

const crypto = require('node:crypto');

const KEY_STATUSES = new Set(['pending', 'active', 'revoked', 'expired']);
const HOOK_STATUSES = new Set(['active', 'paused', 'disabled']);
const DELIVERY_STATUSES = new Set(['pending', 'sent', 'failed', 'dead']);
const DELIVERY_PATCH = ['status', 'attempts', 'nextAt', 'lastCode', 'lastError', 'lastAt', 'resentAt'];
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.floor(Number(n) || 0));
const textOrNull = (v) => (typeof v === 'string' && v ? v : null);
const intOrNull = (v) => (Number.isInteger(v) ? v : null);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function keyOf(r) {
  return {
    id: r.id, name: r.name || '', note: r.note || '', prefix: r.prefix, secretHash: r.secretHash || '', scopes: strings(r.scopes), unitId: r.unitId || null,
    allowFrom: strings(r.allowFrom), ratePerMinute: Number(r.ratePerMinute) || 60, expiresOn: textOrNull(r.expiresOn), status: KEY_STATUSES.has(r.status) ? r.status : 'revoked',
    caseId: textOrNull(r.caseId), revealUntil: textOrNull(r.revealUntil), createdBy: r.createdBy || '', approvedBy: textOrNull(r.approvedBy), createdAt: r.createdAt || null,
    lastUsedAt: textOrNull(r.lastUsedAt), version: Number(r.version) || 1,
  };
}

const callOf = (r) => ({ id: r.id, keyId: r.keyId, method: r.method || '', route: r.route || '', status: Number(r.status) || 0, ms: Number(r.ms) || 0, ip: r.ip || '', rows: Number(r.rows) || 0, at: r.at });

function hookOf(r) {
  return {
    id: r.id, name: r.name || '', url: r.url || '', events: strings(r.events), secretSealed: r.secretSealed || '', status: HOOK_STATUSES.has(r.status) ? r.status : 'paused',
    failures: Number(r.failures) || 0, createdBy: r.createdBy || '', createdAt: r.createdAt || null, updatedAt: r.updatedAt || null, disabledAt: textOrNull(r.disabledAt), version: Number(r.version) || 1,
  };
}

function deliveryOf(r) {
  return {
    id: r.id, webhookId: r.webhookId, eventId: r.eventId || '', event: r.event || '', data: r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : {},
    status: DELIVERY_STATUSES.has(r.status) ? r.status : 'dead', attempts: Number(r.attempts) || 0, nextAt: textOrNull(r.nextAt), lastCode: intOrNull(r.lastCode),
    lastError: textOrNull(r.lastError), lastAt: textOrNull(r.lastAt), resentAt: textOrNull(r.resentAt), createdAt: r.createdAt,
  };
}

module.exports = function integrationsJson({ data, persist, copy, ConflictError }) {
  data.apiKeys = data.apiKeys || [];
  data.apiCalls = data.apiCalls || [];
  data.webhooks = data.webhooks || [];
  data.webhookDeliveries = data.webhookDeliveries || [];
  const newest = (field) => (a, b) => cmp(b[field] || '', a[field] || '') || cmp(b.id, a.id);
  const statusIn = (statuses) => (Array.isArray(statuses) && statuses.length ? new Set(statuses.map(String)) : null);
  const callMatch = ({ keyId, from, to } = {}) => (r) => (!keyId || r.keyId === keyId) && (!from || r.at >= from) && (!to || r.at < to);
  const deliveryMatch = ({ webhookId, status } = {}) => (r) => (!webhookId || r.webhookId === webhookId) && (!status || r.status === status);
  const finished = (r) => r.status === 'sent' || r.status === 'dead';

  return {
    async getApiKey(id) {
      const r = data.apiKeys.find((x) => x.id === String(id));
      return r ? copy(keyOf(r)) : null;
    },

    async getApiKeyByPrefix(prefix) {
      const r = data.apiKeys.find((x) => x.prefix === String(prefix));
      return r ? copy(keyOf(r)) : null;
    },

    async listApiKeys({ statuses, limit, offset } = {}) {
      const want = statusIn(statuses);
      return data.apiKeys.filter((r) => !want || want.has(r.status)).sort(newest('createdAt')).slice(off(offset), off(offset) + lim(limit)).map((r) => copy(keyOf(r)));
    },

    async countApiKeys({ statuses } = {}) {
      const want = statusIn(statuses);
      return data.apiKeys.filter((r) => !want || want.has(r.status)).length;
    },

    async saveApiKey(key, { expectedVersion = 0 } = {}) {
      if (!KEY_STATUSES.has(key.status)) throw new Error('saveApiKey: bad status');
      const i = data.apiKeys.findIndex((x) => x.id === String(key.id));
      const cur = i >= 0 ? data.apiKeys[i] : null;
      if (expectedVersion === 0 ? Boolean(cur) : !cur || cur.version !== expectedVersion) throw new ConflictError('version');
      if (data.apiKeys.some((x) => x.id !== String(key.id) && x.prefix === key.prefix)) throw new ConflictError('prefix');
      const next = keyOf({
        ...key, id: String(key.id), createdBy: cur ? cur.createdBy : key.createdBy, createdAt: cur ? cur.createdAt : key.createdAt || new Date().toISOString(),
        lastUsedAt: cur ? cur.lastUsedAt : key.lastUsedAt || null, version: cur ? cur.version + 1 : 1,
      });
      if (cur) data.apiKeys[i] = next;
      else data.apiKeys.push(next);
      await persist();
      return copy(next);
    },

    async touchApiKey(id, at) {
      const r = data.apiKeys.find((x) => x.id === String(id));
      if (!r) return false;
      r.lastUsedAt = String(at);
      await persist();
      return true;
    },

    async addApiCall(row) {
      const r = callOf({ ...row, id: row.id || `ac_${crypto.randomUUID()}`, at: row.at || new Date().toISOString() });
      data.apiCalls.push(r);
      await persist();
      return copy(r);
    },

    async listApiCalls({ keyId, from, to, limit, offset } = {}) {
      return data.apiCalls.filter(callMatch({ keyId, from, to })).sort(newest('at')).slice(off(offset), off(offset) + lim(limit)).map((r) => copy(callOf(r)));
    },

    async countApiCalls({ keyId, from, to } = {}) {
      return data.apiCalls.filter(callMatch({ keyId, from, to })).length;
    },

    async apiCallStats({ keyId, from, to } = {}) {
      const counts = new Map();
      for (const r of data.apiCalls.filter(callMatch({ keyId, from, to }))) {
        const k = `${r.route}\u0000${r.status}`;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      return [...counts.entries()].map(([k, n]) => {
        const [route, status] = k.split('\u0000');
        return { route, status: Number(status), n };
      }).sort((a, b) => b.n - a.n || cmp(a.route, b.route) || a.status - b.status).slice(0, 100);
    },

    async countApiCallsBefore({ before }) {
      return data.apiCalls.filter((r) => r.at < before).length;
    },

    async deleteApiCallsBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      const gone = new Set(data.apiCalls.filter((r) => r.at < before).sort((a, b) => cmp(a.at, b.at) || cmp(a.id, b.id)).slice(0, max).map((r) => r.id));
      if (!gone.size) return 0;
      data.apiCalls = data.apiCalls.filter((r) => !gone.has(r.id));
      await persist();
      return gone.size;
    },

    async getWebhook(id) {
      const r = data.webhooks.find((x) => x.id === String(id));
      return r ? copy(hookOf(r)) : null;
    },

    async listWebhooks({ statuses } = {}) {
      const want = statusIn(statuses);
      return data.webhooks.filter((r) => !want || want.has(r.status)).sort((a, b) => cmp(a.createdAt || '', b.createdAt || '') || cmp(a.id, b.id)).slice(0, 100).map((r) => copy(hookOf(r)));
    },

    async countWebhooks({ statuses } = {}) {
      const want = statusIn(statuses);
      return data.webhooks.filter((r) => !want || want.has(r.status)).length;
    },

    async saveWebhook(hook, { expectedVersion = 0 } = {}) {
      if (!HOOK_STATUSES.has(hook.status)) throw new Error('saveWebhook: bad status');
      const i = data.webhooks.findIndex((x) => x.id === String(hook.id));
      const cur = i >= 0 ? data.webhooks[i] : null;
      if (expectedVersion === 0 ? Boolean(cur) : !cur || cur.version !== expectedVersion) throw new ConflictError('version');
      const next = hookOf({
        ...hook, id: String(hook.id), createdBy: cur ? cur.createdBy : hook.createdBy, createdAt: cur ? cur.createdAt : hook.createdAt || new Date().toISOString(),
        version: cur ? cur.version + 1 : 1,
      });
      if (cur) data.webhooks[i] = next;
      else data.webhooks.push(next);
      await persist();
      return copy(next);
    },

    async addWebhookDeliveries(list) {
      const rows = (Array.isArray(list) ? list : []).map((r) => deliveryOf({ ...r, id: r.id || `wd_${crypto.randomUUID()}`, createdAt: r.createdAt || new Date().toISOString() }));
      if (!rows.length) return 0;
      data.webhookDeliveries.push(...rows);
      await persist();
      return rows.length;
    },

    async getWebhookDelivery(id) {
      const r = data.webhookDeliveries.find((x) => x.id === String(id));
      return r ? copy(deliveryOf(r)) : null;
    },

    async listWebhookDeliveries({ webhookId, status, limit, offset } = {}) {
      return data.webhookDeliveries.filter(deliveryMatch({ webhookId, status })).sort(newest('createdAt')).slice(off(offset), off(offset) + lim(limit)).map((r) => copy(deliveryOf(r)));
    },

    async countWebhookDeliveries({ webhookId, status } = {}) {
      return data.webhookDeliveries.filter(deliveryMatch({ webhookId, status })).length;
    },

    async dueWebhookDeliveries({ now, webhookIds, limit } = {}) {
      const hooks = Array.isArray(webhookIds) ? new Set(webhookIds.map(String)) : null;
      return data.webhookDeliveries
        .filter((r) => (r.status === 'pending' || r.status === 'failed') && r.nextAt && r.nextAt <= now && (!hooks || hooks.has(r.webhookId)))
        .sort((a, b) => cmp(a.nextAt, b.nextAt) || cmp(a.id, b.id))
        .slice(0, lim(limit))
        .map((r) => copy(deliveryOf(r)));
    },

    async updateWebhookDelivery(id, patch, { fromStatus } = {}) {
      const i = data.webhookDeliveries.findIndex((x) => x.id === String(id));
      if (i < 0) return null;
      const cur = data.webhookDeliveries[i];
      if (fromStatus && cur.status !== fromStatus) return null;
      const change = {};
      for (const k of DELIVERY_PATCH) if (patch && patch[k] !== undefined) change[k] = patch[k];
      if (change.status !== undefined && !DELIVERY_STATUSES.has(change.status)) throw new Error('updateWebhookDelivery: bad status');
      const next = deliveryOf({ ...cur, ...change });
      data.webhookDeliveries[i] = next;
      await persist();
      return copy(next);
    },

    async countWebhookDeliveriesBefore({ before }) {
      return data.webhookDeliveries.filter((r) => finished(r) && r.createdAt < before).length;
    },

    async deleteWebhookDeliveriesBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      const gone = new Set(data.webhookDeliveries.filter((r) => finished(r) && r.createdAt < before).sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id)).slice(0, max).map((r) => r.id));
      if (!gone.size) return 0;
      data.webhookDeliveries = data.webhookDeliveries.filter((r) => !gone.has(r.id));
      await persist();
      return gone.size;
    },

    async listApiPeople({ unitIds = null, after = '', limit } = {}) {
      const units = Array.isArray(unitIds) ? new Set(unitIds.map(String)) : null;
      const from = String(after || '');
      return data.users
        .filter((u) => (!units || units.has(u.orgUnitId)) && (!from || u.id > from))
        .sort((a, b) => cmp(a.id, b.id))
        .slice(0, Math.max(0, Math.min(LIMIT + 1, Math.floor(Number(limit) || 0))))
        .map((u) => copy({ id: u.id, studentId: u.studentId || '', name: u.name || '', email: u.email || '', orgUnitId: u.orgUnitId || null, roles: Array.isArray(u.roles) ? u.roles : [], active: u.active !== false }));
    },
  };
};
