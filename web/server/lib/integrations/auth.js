'use strict';

const crypto = require('node:crypto');
const { buildList, normalizeIp } = require('../network');
const { createRateLimiter } = require('../rate-limit');
const { RateLimited } = require('../rate-limits');
const { clientIp } = require('../security');
const { sign } = require('./egress');

const TOUCH_MS = 60 * 1000;
const DUMMY = crypto.createHash('sha256').update('scx-no-such-key').digest();

module.exports = function auth(svc) {
  const { db } = svc;
  const rates = new Map();
  const limiter = createRateLimiter({ max: (keyId) => rates.get(keyId) || 60, windowMinutes: 1 });
  const touched = new Map();
  const patterns = [];
  let warnedAt = 0;

  svc.limiter = limiter;
  svc.ipOf = (req) => normalizeIp(clientIp(req, Boolean(((svc.ctx.config && svc.ctx.config.app && svc.ctx.config.app.server) || {}).trustProxy)));
  svc.addPattern = (method, pattern) => {
    const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\?:(\w+)/g, '[^/]+')}$`);
    patterns.push({ method, pattern, re });
  };
  svc.patternOf = (method, pathname) => {
    const p = patterns.find((x) => x.method === method && x.re.test(pathname));
    return p ? p.pattern : '';
  };

  svc.recordCall = async ({ keyId, method, route, status, ms = 0, ip = '', rows = 0 }) => {
    try {
      await db.addApiCall({
        id: `ac_${crypto.randomUUID()}`, keyId, method: String(method || '').slice(0, 10), route: String(route || '').slice(0, 120), status: Number(status) || 0,
        ms: Math.max(0, Math.round(Number(ms) || 0)), ip: String(ip || '').slice(0, 64), rows: Math.max(0, Math.floor(Number(rows) || 0)), at: svc.nowIso(),
      });
    } catch (err) {
      const t = svc.clock();
      if (t - warnedAt > 60000) {
        warnedAt = t;
        svc.log.warn(`[integrations] could not record an API call: ${(err && err.code) || 'failed'}`);
      }
    }
  };

  const invalid = () => svc.fail(401, 'invalid_key');

  svc.machineAuth = async (req, { scope, method, pathname }) => {
    if (!svc.on()) throw svc.fail(404, 'not_found');
    const header = req && req.headers ? req.headers.authorization : '';
    const m = /^Bearer ([A-Za-z0-9_-]{1,80})$/.exec(typeof header === 'string' ? header.trim() : '');
    const parsed = m ? svc.parseKey(m[1]) : null;
    const found = parsed ? await db.getApiKeyByPrefix(parsed.prefix) : null;
    const want = found && /^[0-9a-f]{64}$/.test(found.secretHash) ? Buffer.from(found.secretHash, 'hex') : DUMMY;
    const got = crypto.createHash('sha256').update(parsed ? parsed.text : 'scx-no-such-key-given').digest();
    const same = crypto.timingSafeEqual(want, got);
    if (!found || !parsed || !same || svc.effectiveStatus(found) !== 'active') throw invalid();
    const route = svc.patternOf(method, pathname);
    const ip = svc.ipOf(req);
    const started = svc.clock();
    if (found.allowFrom.length) {
      const list = buildList(found.allowFrom.map((address) => ({ address })));
      const family = ip.includes(':') ? 'ipv6' : 'ipv4';
      let inside = false;
      try {
        inside = Boolean(ip) && list.check(ip, family);
      } catch {
        inside = false;
      }
      if (!inside) {
        await svc.recordCall({ keyId: found.id, method, route, status: 403, ip, ms: svc.clock() - started });
        throw svc.fail(403, 'address_not_allowed');
      }
    }
    rates.set(found.id, found.ratePerMinute);
    const wait = limiter.take(found.id);
    if (wait) {
      await svc.recordCall({ keyId: found.id, method, route, status: 429, ip, ms: svc.clock() - started });
      throw new RateLimited('too_many_requests', wait);
    }
    const scopes = found.scopes.filter(svc.scopeLive);
    if (!scopes.includes(scope)) await svc.recordCall({ keyId: found.id, method, route, status: 403, ip, ms: svc.clock() - started });
    const last = touched.get(found.id) || 0;
    if (started - last > TOUCH_MS) {
      touched.set(found.id, started);
      if (touched.size > 1000) touched.delete(touched.keys().next().value);
      if (typeof db.touchApiKey === 'function') db.touchApiKey(found.id, new Date(started).toISOString()).catch(() => {});
    }
    return { keyId: found.id, scopes, unitId: found.unitId, sign: (text) => sign(found.secretHash, text, Math.floor(svc.clock() / 1000)) };
  };
};
