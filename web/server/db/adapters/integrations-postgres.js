'use strict';

const crypto = require('node:crypto');

const KEY_STATUSES = new Set(['pending', 'active', 'revoked', 'expired']);
const HOOK_STATUSES = new Set(['active', 'paused', 'disabled']);
const DELIVERY_STATUSES = new Set(['pending', 'sent', 'failed', 'dead']);
const DELIVERY_PATCH = { status: 'status', attempts: 'attempts', nextAt: 'next_at', lastCode: 'last_code', lastError: 'last_error', lastAt: 'last_at', resentAt: 'resent_at' };
const TIMES = new Set(['next_at', 'last_at', 'resent_at']);
const LIMIT = 200;
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

module.exports = function integrationsPostgres({ rows, one, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toKey = (r) => r && {
    id: r.id, name: r.name || '', note: r.note || '', prefix: r.prefix, secretHash: r.secret_hash || '', scopes: strings(r.scopes), unitId: r.unit_id || null,
    allowFrom: strings(r.allow_from), ratePerMinute: Number(r.rate_per_minute) || 60, expiresOn: r.expires_on || null, status: KEY_STATUSES.has(r.status) ? r.status : 'revoked',
    caseId: r.case_id || null, revealUntil: iso(r.reveal_until), createdBy: r.created_by || '', approvedBy: r.approved_by || null, createdAt: iso(r.created_at),
    lastUsedAt: iso(r.last_used_at), version: Number(r.version) || 1,
  };
  const toCall = (r) => r && { id: r.id, keyId: r.key_id, method: r.method || '', route: r.route || '', status: Number(r.status) || 0, ms: Number(r.ms) || 0, ip: r.ip || '', rows: Number(r.rows) || 0, at: iso(r.at) };
  const toHook = (r) => r && {
    id: r.id, name: r.name || '', url: r.url || '', events: strings(r.events), secretSealed: r.secret_sealed || '', status: HOOK_STATUSES.has(r.status) ? r.status : 'paused',
    failures: Number(r.failures) || 0, createdBy: r.created_by || '', createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), disabledAt: iso(r.disabled_at), version: Number(r.version) || 1,
  };
  const toDelivery = (r) => r && {
    id: r.id, webhookId: r.webhook_id, eventId: r.event_id || '', event: r.event || '', data: r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : {},
    status: DELIVERY_STATUSES.has(r.status) ? r.status : 'dead', attempts: Number(r.attempts) || 0, nextAt: iso(r.next_at), lastCode: r.last_code === null || r.last_code === undefined ? null : Number(r.last_code),
    lastError: r.last_error || null, lastAt: iso(r.last_at), resentAt: iso(r.resent_at), createdAt: iso(r.created_at),
  };
  const statusWhere = (statuses, vals) => (Array.isArray(statuses) && statuses.length ? `WHERE status = ANY($${vals.push(statuses.map(String))}::text[])` : '');
  const callWhere = ({ keyId, from, to } = {}) => {
    const vals = [];
    const parts = [];
    if (keyId) parts.push(`key_id = $${vals.push(String(keyId))}`);
    if (from) parts.push(`at >= $${vals.push(from)}::timestamptz`);
    if (to) parts.push(`at < $${vals.push(to)}::timestamptz`);
    return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', vals };
  };
  const deliveryWhere = ({ webhookId, status } = {}) => {
    const vals = [];
    const parts = [];
    if (webhookId) parts.push(`webhook_id = $${vals.push(String(webhookId))}`);
    if (status) parts.push(`status = $${vals.push(String(status))}`);
    return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', vals };
  };
  const keyVals = (k) => [String(k.id), k.name || '', k.note || '', String(k.prefix), k.secretHash || '', JSON.stringify(strings(k.scopes)), k.unitId || null, JSON.stringify(strings(k.allowFrom)),
    Number(k.ratePerMinute) || 60, k.expiresOn || null, k.status, k.caseId || null, k.revealUntil || null, k.approvedBy || null];
  const hookVals = (h) => [String(h.id), h.name || '', h.url || '', JSON.stringify(strings(h.events)), h.secretSealed || '', h.status, Number(h.failures) || 0,
    h.updatedAt || new Date().toISOString(), h.disabledAt || null];

  return {
    async getApiKey(id) {
      return toKey(await one('SELECT * FROM scx_api_keys WHERE id = $1', [String(id)]));
    },

    async getApiKeyByPrefix(prefix) {
      return toKey(await one('SELECT * FROM scx_api_keys WHERE prefix = $1', [String(prefix)]));
    },

    async listApiKeys({ statuses, limit, offset } = {}) {
      const vals = [];
      const where = statusWhere(statuses, vals);
      return (await rows(`SELECT * FROM scx_api_keys ${where} ORDER BY created_at DESC, id COLLATE "C" DESC LIMIT $${vals.push(lim(limit))} OFFSET $${vals.push(off(offset))}`, vals)).map(toKey);
    },

    async countApiKeys({ statuses } = {}) {
      const vals = [];
      const where = statusWhere(statuses, vals);
      return Number((await one(`SELECT count(*)::int AS n FROM scx_api_keys ${where}`, vals)).n) || 0;
    },

    async saveApiKey(key, { expectedVersion = 0 } = {}) {
      if (!KEY_STATUSES.has(key.status)) throw new Error('saveApiKey: bad status');
      const vals = keyVals(key);
      try {
        if (expectedVersion === 0) {
          return toKey(await one(`INSERT INTO scx_api_keys (id, name, note, prefix, secret_hash, scopes, unit_id, allow_from, rate_per_minute, expires_on, status, case_id, reveal_until,
            approved_by, created_by, created_at, version)
            VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12, $13::timestamptz, $14, $15, coalesce($16::timestamptz, now()), 1) RETURNING *`,
          [...vals, key.createdBy || '', key.createdAt || null]));
        }
        const out = await one(`UPDATE scx_api_keys SET name = $2, note = $3, prefix = $4, secret_hash = $5, scopes = $6::jsonb, unit_id = $7, allow_from = $8::jsonb, rate_per_minute = $9,
          expires_on = $10, status = $11, case_id = $12, reveal_until = $13::timestamptz, approved_by = $14, version = version + 1 WHERE id = $1 AND version = $15 RETURNING *`,
        [...vals, Number(expectedVersion)]);
        if (!out) throw new ConflictError('version');
        return toKey(out);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(String(err.constraint || '').includes('prefix') ? 'prefix' : 'version');
        throw err;
      }
    },

    async touchApiKey(id, at) {
      const out = await one('UPDATE scx_api_keys SET last_used_at = $2::timestamptz WHERE id = $1 RETURNING id', [String(id), String(at)]);
      return Boolean(out);
    },

    async addApiCall(row) {
      return toCall(await one(`INSERT INTO scx_api_calls (id, key_id, method, route, status, ms, ip, rows, at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9::timestamptz, now())) RETURNING *`,
      [row.id || `ac_${crypto.randomUUID()}`, String(row.keyId), row.method || '', row.route || '', Number(row.status) || 0, Number(row.ms) || 0, row.ip || '', Number(row.rows) || 0, row.at || null]));
    },

    async listApiCalls({ keyId, from, to, limit, offset } = {}) {
      const { where, vals } = callWhere({ keyId, from, to });
      return (await rows(`SELECT * FROM scx_api_calls ${where} ORDER BY at DESC, id COLLATE "C" DESC LIMIT $${vals.push(lim(limit))} OFFSET $${vals.push(off(offset))}`, vals)).map(toCall);
    },

    async countApiCalls({ keyId, from, to } = {}) {
      const { where, vals } = callWhere({ keyId, from, to });
      return Number((await one(`SELECT count(*)::int AS n FROM scx_api_calls ${where}`, vals)).n) || 0;
    },

    async apiCallStats({ keyId, from, to } = {}) {
      const { where, vals } = callWhere({ keyId, from, to });
      return (await rows(`SELECT route, status, count(*)::int AS n FROM scx_api_calls ${where} GROUP BY route, status ORDER BY n DESC, route COLLATE "C", status LIMIT 100`, vals))
        .map((r) => ({ route: r.route, status: Number(r.status), n: Number(r.n) }));
    },

    async countApiCallsBefore({ before }) {
      return Number((await one('SELECT count(*)::int AS n FROM scx_api_calls WHERE at < $1::timestamptz', [before])).n) || 0;
    },

    async deleteApiCallsBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      if (!max) return 0;
      const out = await one(`WITH gone AS (DELETE FROM scx_api_calls WHERE id IN (SELECT id FROM scx_api_calls WHERE at < $1::timestamptz ORDER BY at, id LIMIT $2) RETURNING 1)
        SELECT count(*)::int AS n FROM gone`, [before, max]);
      return Number(out.n) || 0;
    },

    async getWebhook(id) {
      return toHook(await one('SELECT * FROM scx_webhooks WHERE id = $1', [String(id)]));
    },

    async listWebhooks({ statuses } = {}) {
      const vals = [];
      const where = statusWhere(statuses, vals);
      return (await rows(`SELECT * FROM scx_webhooks ${where} ORDER BY created_at, id COLLATE "C" LIMIT 100`, vals)).map(toHook);
    },

    async countWebhooks({ statuses } = {}) {
      const vals = [];
      const where = statusWhere(statuses, vals);
      return Number((await one(`SELECT count(*)::int AS n FROM scx_webhooks ${where}`, vals)).n) || 0;
    },

    async saveWebhook(hook, { expectedVersion = 0 } = {}) {
      if (!HOOK_STATUSES.has(hook.status)) throw new Error('saveWebhook: bad status');
      const vals = hookVals(hook);
      if (expectedVersion === 0) {
        try {
          return toHook(await one(`INSERT INTO scx_webhooks (id, name, url, events, secret_sealed, status, failures, updated_at, disabled_at, created_by, created_at, version)
            VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10, coalesce($11::timestamptz, now()), 1) RETURNING *`,
          [...vals, hook.createdBy || '', hook.createdAt || null]));
        } catch (err) {
          if (err.code === '23505') throw new ConflictError('version');
          throw err;
        }
      }
      const out = await one(`UPDATE scx_webhooks SET name = $2, url = $3, events = $4::jsonb, secret_sealed = $5, status = $6, failures = $7, updated_at = $8::timestamptz,
        disabled_at = $9::timestamptz, version = version + 1 WHERE id = $1 AND version = $10 RETURNING *`, [...vals, Number(expectedVersion)]);
      if (!out) throw new ConflictError('version');
      return toHook(out);
    },

    async addWebhookDeliveries(list) {
      const items = (Array.isArray(list) ? list : []).map((r) => ({
        id: r.id || `wd_${crypto.randomUUID()}`, webhook_id: String(r.webhookId), event_id: r.eventId || '', event: r.event || '', data: r.data && typeof r.data === 'object' ? r.data : {},
        status: DELIVERY_STATUSES.has(r.status) ? r.status : 'pending', attempts: Number(r.attempts) || 0, next_at: r.nextAt || null, created_at: r.createdAt || new Date().toISOString(),
      }));
      if (!items.length) return 0;
      const out = await one(`WITH added AS (INSERT INTO scx_webhook_deliveries (id, webhook_id, event_id, event, data, status, attempts, next_at, created_at)
        SELECT x.id, x.webhook_id, x.event_id, x.event, x.data, x.status, x.attempts, x.next_at, x.created_at
        FROM jsonb_to_recordset($1::jsonb) AS x(id text, webhook_id text, event_id text, event text, data jsonb, status text, attempts int, next_at timestamptz, created_at timestamptz)
        RETURNING 1) SELECT count(*)::int AS n FROM added`, [JSON.stringify(items)]);
      return Number(out.n) || 0;
    },

    async getWebhookDelivery(id) {
      return toDelivery(await one('SELECT * FROM scx_webhook_deliveries WHERE id = $1', [String(id)]));
    },

    async listWebhookDeliveries({ webhookId, status, limit, offset } = {}) {
      const { where, vals } = deliveryWhere({ webhookId, status });
      return (await rows(`SELECT * FROM scx_webhook_deliveries ${where} ORDER BY created_at DESC, id COLLATE "C" DESC LIMIT $${vals.push(lim(limit))} OFFSET $${vals.push(off(offset))}`, vals))
        .map(toDelivery);
    },

    async countWebhookDeliveries({ webhookId, status } = {}) {
      const { where, vals } = deliveryWhere({ webhookId, status });
      return Number((await one(`SELECT count(*)::int AS n FROM scx_webhook_deliveries ${where}`, vals)).n) || 0;
    },

    async dueWebhookDeliveries({ now, webhookIds, limit } = {}) {
      const vals = [now || new Date().toISOString()];
      const hooks = Array.isArray(webhookIds) ? `AND webhook_id = ANY($${vals.push(webhookIds.map(String))}::text[])` : '';
      return (await rows(`SELECT * FROM scx_webhook_deliveries WHERE status IN ('pending', 'failed') AND next_at IS NOT NULL AND next_at <= $1::timestamptz ${hooks}
        ORDER BY next_at, id COLLATE "C" LIMIT $${vals.push(lim(limit))}`, vals)).map(toDelivery);
    },

    async updateWebhookDelivery(id, patch, { fromStatus } = {}) {
      const vals = [String(id)];
      const sets = [];
      for (const [k, col] of Object.entries(DELIVERY_PATCH)) {
        if (!patch || patch[k] === undefined) continue;
        if (k === 'status' && !DELIVERY_STATUSES.has(patch[k])) throw new Error('updateWebhookDelivery: bad status');
        sets.push(`${col} = $${vals.push(patch[k])}${TIMES.has(col) ? '::timestamptz' : ''}`);
      }
      const guard = fromStatus ? ` AND status = $${vals.push(String(fromStatus))}` : '';
      if (!sets.length) return toDelivery(await one(`SELECT * FROM scx_webhook_deliveries WHERE id = $1${guard}`, vals));
      return toDelivery(await one(`UPDATE scx_webhook_deliveries SET ${sets.join(', ')} WHERE id = $1${guard} RETURNING *`, vals));
    },

    async countWebhookDeliveriesBefore({ before }) {
      return Number((await one(`SELECT count(*)::int AS n FROM scx_webhook_deliveries WHERE status IN ('sent', 'dead') AND created_at < $1::timestamptz`, [before])).n) || 0;
    },

    async deleteWebhookDeliveriesBefore({ before, limit }) {
      const max = Math.max(0, Math.floor(Number(limit) || 0));
      if (!max) return 0;
      const out = await one(`WITH gone AS (DELETE FROM scx_webhook_deliveries WHERE id IN (SELECT id FROM scx_webhook_deliveries WHERE status IN ('sent', 'dead') AND created_at < $1::timestamptz
        ORDER BY created_at, id LIMIT $2) RETURNING 1) SELECT count(*)::int AS n FROM gone`, [before, max]);
      return Number(out.n) || 0;
    },

    async listApiPeople({ unitIds = null, after = '', limit } = {}) {
      const vals = [];
      const parts = [];
      if (Array.isArray(unitIds)) parts.push(`u.org_unit_id = ANY($${vals.push(unitIds.map(String))}::text[])`);
      if (after) parts.push(`u.id COLLATE "C" > $${vals.push(String(after))}`);
      const max = Math.max(0, Math.min(LIMIT + 1, Math.floor(Number(limit) || 0)));
      const got = await rows(`SELECT u.id, u.student_id, u.name, u.email, u.org_unit_id, u.active,
        coalesce((SELECT jsonb_agg(jsonb_build_object('roleId', r.role_id, 'scopeUnitId', r.scope_unit_id)) FROM scx_user_roles r WHERE r.user_id = u.id), '[]'::jsonb) AS roles
        FROM scx_users u ${parts.length ? `WHERE ${parts.join(' AND ')}` : ''} ORDER BY u.id COLLATE "C" LIMIT $${vals.push(max)}`, vals);
      return got.map((u) => ({ id: u.id, studentId: u.student_id || '', name: u.name || '', email: u.email || '', orgUnitId: u.org_unit_id || null, roles: Array.isArray(u.roles) ? u.roles : [], active: u.active !== false }));
    },
  };
};
