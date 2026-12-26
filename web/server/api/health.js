'use strict';

const { HttpError } = require('../lib/http');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp } = require('../lib/security');
const { forCtx } = require('../lib/health');
const { registerJobs } = require('../lib/health/jobs');

const opt = { feature: 'systemHealth' };

function register(route, ctx) {
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    check: createRateLimiter({ max: 6, windowMinutes: 60 }),
    live: createRateLimiter({ max: 60, windowMinutes: 1 }),
  };
  const take = (name, key, code = 'too_many_requests') => {
    const wait = limits[name].take(key);
    if (wait) throw new RateLimited(code, wait);
  };
  const trustProxy = () => Boolean(((ctx.config && ctx.config.app && ctx.config.app.server) || {}).trustProxy);
  const ready = () => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  const on = () => ctx.features.on('systemHealth') && forCtx(ctx).on();
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (on() ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/admin/health', async ({ user }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user.id);
    return x.view(await x.check());
  }, opt);

  route('POST', '/api/admin/health/check', async ({ user }) => {
    const x = ready();
    x.requireViewer(user);
    take('check', 'all');
    const result = await x.check({ deep: true });
    x.forgetReadiness();
    ctx.settings.audit({ action: 'health_checked', name: result.probes.map((p) => p.key).join(','), by: user.id, byName: user.name || '' });
    return x.view(result);
  }, opt);

  route('GET', '/api/admin/health/history', async ({ user }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user.id);
    return x.history();
  }, opt);

  route('GET', '/api/admin/health/readiness', async ({ user }) => {
    const x = ready();
    x.requireViewer(user);
    take('reads', user.id);
    return x.readiness();
  }, opt);

  route('GET', '/api/health/live', async ({ req, res }) => {
    const x = ready();
    take('live', clientIp(req, trustProxy()) || 'unknown');
    const ok = await x.live();
    if (!ok) res.statusCode = 503;
    return { ok };
  }, { ...opt, public: true });
}

module.exports = { register };
