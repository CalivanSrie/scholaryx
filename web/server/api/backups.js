'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/backups');
const { registerJobs } = require('../lib/backups/jobs');
const { registerProbe } = require('../lib/backups/probes');

const opt = { feature: 'backups' };
const ID = /^bk_\d{8}-\d{6}$/;

function register(route, ctx) {
  const { settings, auth, features } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    runs: createRateLimiter({ max: 1, windowMinutes: 10 }),
    tests: createRateLimiter({ max: 6, windowMinutes: 60 }),
    writes: createRateLimiter({ max: 20, windowMinutes: 60 }),
  };
  const take = (name, key, code = 'too_many_requests') => {
    const wait = limits[name].take(key);
    if (wait) throw new RateLimited(code, wait);
  };
  const plainBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  const manager = (user) => {
    const x = forCtx(ctx);
    x.guard();
    x.requireManager(user);
    return x;
  };
  const onlyProof = (x, body) => {
    const { password, code, ...rest } = plainBody(body);
    if (Object.keys(rest).length) throw x.invalid(Object.fromEntries(Object.keys(rest).map((k) => [k, 'unknown_field'])));
    return { password, code };
  };

  if (features && typeof features.ready === 'function') features.ready('backups', () => forCtx(ctx).ready());
  registerProbe();
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('backups') && forCtx(ctx).on() ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/admin/backups', async ({ user, query, res }) => {
    const x = manager(user);
    take('reads', user.id);
    res.setHeader('Cache-Control', 'no-store');
    return { ...(await x.view(user, query)), runWait: limits.runs.waitFor('all') };
  }, opt);

  route('POST', '/api/admin/backups/run', async ({ req, user, body }) => {
    const x = manager(user);
    const given = onlyProof(x, body);
    if (x.running()) throw new HttpError(409, 'backup_running');
    await proof.prove(req, user, given);
    take('runs', 'all', 'too_many_backups');
    const row = await x.run({ by: user.id, user });
    return { backup: x.itemView(row, user) };
  }, opt);

  route('POST', '/api/admin/backups/:id/test', async ({ req, user, params, body }) => {
    const x = manager(user);
    const id = typeof params.id === 'string' ? params.id : '';
    if (!ID.test(id)) throw new HttpError(404, 'not_found');
    const given = onlyProof(x, body);
    if (!x.testPlace()) throw new HttpError(409, 'test_unavailable');
    if (!x.records.get(id)) throw new HttpError(404, 'not_found');
    if (x.running()) throw new HttpError(409, 'backup_running');
    await proof.prove(req, user, given);
    take('tests', 'all', 'too_many_tests');
    return { test: await x.test(id, { by: user.id, user }) };
  }, opt);

  route('GET', '/api/admin/backups/settings', async ({ user, res }) => {
    const x = manager(user);
    take('reads', user.id);
    res.setHeader('Cache-Control', 'no-store');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/admin/backups/settings', async ({ req, user, body }) => {
    const x = manager(user);
    take('writes', user.id, 'too_many_changes');
    const { password, code, ...given } = plainBody(body);
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('backups', next);
    settings.audit({
      action: 'backups_settings_changed',
      name: `schedule=${next.schedule.enabled ? 'on' : 'off'} days=${next.schedule.days.join(',')} hour=${next.schedule.hour} testAfter=${next.testAfter ? 'on' : 'off'} keep=${next.keep}`,
      by: user.id,
      byName: user.name,
    });
    return { settings: next };
  }, opt);
}

module.exports = { register };
