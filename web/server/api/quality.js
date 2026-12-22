'use strict';

const { HttpError } = require('../lib/http');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/quality');
const { registerJobs } = require('../lib/quality/jobs');

const opt = { feature: 'dataQuality' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 60 }),
    scanPerson: createRateLimiter({ max: 1, windowMinutes: 10 }),
    scanAll: createRateLimiter({ max: 1, windowMinutes: 2 }),
  };
  const take = (name, key, code = 'too_many_requests') => {
    const wait = limits[name].take(key);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = () => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  const on = () => ctx.features.on('dataQuality') && forCtx(ctx).on();
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (on() ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/quality', async ({ user, query }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user.id);
    return x.overview(user, query);
  }, opt);

  route('POST', '/api/quality/scan', async ({ user }) => {
    const x = ready();
    x.requireViewer(user);
    if (x.scanning()) return { ok: true, queued: false };
    take('scanPerson', user.id);
    take('scanAll', 'all');
    x.runScan().catch((err) => x.log.warn(`[quality] scan failed: ${err.code || err.message}`));
    return { ok: true, queued: true };
  }, opt);

  route('POST', '/api/quality/ignores/:id/remove', async ({ user, params, body }) => {
    const x = ready();
    x.requireViewer(user);
    take('writes', user.id, 'too_many_changes');
    return x.removeIgnore(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/quality/:check', async ({ user, params, query }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user.id);
    return x.items(user, str(params.check, 60), query);
  }, opt);

  route('POST', '/api/quality/:check/ignore', async ({ user, params, body }) => {
    const x = ready();
    x.requireViewer(user);
    take('writes', user.id, 'too_many_changes');
    return x.ignore(user, str(params.check, 60), body);
  }, opt);
}

module.exports = { register };
