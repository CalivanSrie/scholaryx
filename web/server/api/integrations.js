'use strict';

const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/integrations');
const S = require('../lib/integrations/settings');
const { registerJobs } = require('../lib/integrations/jobs');
const { registerProbe } = require('../lib/integrations/probes');

const opt = { feature: 'integrations' };

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 30, windowMinutes: 60 }),
    pings: createRateLimiter({ max: 10, windowMinutes: 60 }),
    settings: createRateLimiter({ max: 20, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limits[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = () => {
    const x = forCtx(ctx);
    if (!x.on()) throw x.fail(404, 'not_found');
    return x;
  };
  const proving = (req, user, body) => () => proof.prove(req, user, { password: body && body.password, code: body && body.code });
  const hooksReady = () => {
    const x = ready();
    if (!x.webhooksOn()) throw x.fail(404, 'not_found');
    return x;
  };
  const read = (fn, { hooks = false } = {}) => async ({ user, params, query }) => {
    const x = hooks ? hooksReady() : ready();
    x.requireManager(user);
    take('reads', user);
    return fn(x, user, params, query);
  };
  const write = (fn, limit = 'writes', { hooks = false } = {}) => async ({ req, user, params, body }) => {
    const x = hooks ? hooksReady() : ready();
    x.requireManager(user);
    take(limit, user, 'too_many_changes');
    return fn(x, user, params, body || {}, { prove: proving(req, user, body || {}) });
  };

  ctx.machineAuth = (req, info) => forCtx(ctx).machineAuth(req, info);
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('integrations') && forCtx(ctx).on() ? forCtx(ctx).noticesFor(user, since) : []));
  forCtx(ctx).listen();
  try {
    require('../lib/access-log').forCtx(ctx).useSystemNames(async (kind, refs) => {
      if (kind !== 'apikey' || !ctx.features.on('integrations') || !forCtx(ctx).on()) return null;
      const out = new Map();
      for (const id of refs.slice(0, 200)) {
        const k = /^ak_[0-9a-f-]{36}$/.test(id) ? await ctx.db.getApiKey(id) : null;
        if (k) out.set(id, k.name);
      }
      return out;
    });
  } catch (err) {
    console.warn(`[integrations] could not name API keys in the access log: ${(err && err.code) || 'failed'}`);
  }
  registerProbe();
  registerJobs(ctx);

  route('GET', '/api/admin/integrations/settings', read((x) => ({ settings: x.config(), limits: S.LIMITS, hosts: x.webhooksOn() ? x.hosts() : [] })), opt);
  route('POST', '/api/admin/integrations/settings', write(async (x, user, params, body, { prove }) => {
    const given = body.settings;
    let next;
    try {
      next = S.readSettings(given);
    } catch (err) {
      throw x.invalid(err.fields || { settings: 'invalid' });
    }
    await prove();
    await x.saveSettings(S.KEY, next);
    settings.audit({ action: 'integrations_settings_changed', name: `maxKeys=${next.maxKeys} maxWebhooks=${next.maxWebhooks} defaultRate=${next.defaultRate} maxDays=${next.maxDays}`, by: user.id, byName: user.name });
    return { settings: next };
  }, 'settings'), opt);

  route('GET', '/api/admin/integrations/keys', read((x, user, params, query) => x.listKeys(user, query)), opt);
  route('POST', '/api/admin/integrations/keys', write((x, user, params, body, p) => x.createKey(user, body, p)), opt);
  route('GET', '/api/admin/integrations/keys/:id', read((x, user, params) => x.getKey(user, params.id)), opt);
  route('POST', '/api/admin/integrations/keys/:id/reveal', write((x, user, params, body, p) => x.revealKey(user, params.id, body, p)), opt);
  route('POST', '/api/admin/integrations/keys/:id/rotate', write((x, user, params, body, p) => x.rotateKey(user, params.id, body, p)), opt);
  route('POST', '/api/admin/integrations/keys/:id/revoke', write((x, user, params, body, p) => x.revokeKey(user, params.id, body, p)), opt);
  route('GET', '/api/admin/integrations/keys/:id/calls', read((x, user, params, query) => x.keyCalls(user, params.id, query)), opt);

  const hooks = { hooks: true };
  route('GET', '/api/admin/integrations/webhooks', read((x, user) => x.listHooks(user), hooks), opt);
  route('POST', '/api/admin/integrations/webhooks', write((x, user, params, body, p) => x.createHook(user, body, p), 'writes', hooks), opt);
  route('PUT', '/api/admin/integrations/webhooks/:id', write((x, user, params, body, p) => x.editHook(user, params.id, body, p), 'writes', hooks), opt);
  route('POST', '/api/admin/integrations/webhooks/:id/pause', write((x, user, params, body, p) => x.pauseHook(user, params.id, body, p), 'writes', hooks), opt);
  route('POST', '/api/admin/integrations/webhooks/:id/resume', write((x, user, params, body, p) => x.resumeHook(user, params.id, body, p), 'writes', hooks), opt);
  route('POST', '/api/admin/integrations/webhooks/:id/ping', write((x, user, params, body, p) => x.ping(user, params.id, body, p), 'pings', hooks), opt);
  route('GET', '/api/admin/integrations/webhooks/:id/deliveries', read((x, user, params, query) => x.listDeliveries(user, params.id, query), hooks), opt);
  route('POST', '/api/admin/integrations/deliveries/:id/resend', write((x, user, params, body, p) => x.resend(user, params.id, body, p), 'writes', hooks), opt);

  const handlerOf = (pattern) => forCtx(ctx).machineHandler(forCtx(ctx).machineList().find((m) => m.pattern === pattern));
  const machineOpt = (pattern) => ({ feature: 'integrations', machine: { scope: forCtx(ctx).machineList().find((m) => m.pattern === pattern).scope } });
  route('GET', '/api/v1/org/units', handlerOf('/api/v1/org/units'), machineOpt('/api/v1/org/units'));
  route('GET', '/api/v1/terms', handlerOf('/api/v1/terms'), machineOpt('/api/v1/terms'));
  route('GET', '/api/v1/calendar/events', handlerOf('/api/v1/calendar/events'), machineOpt('/api/v1/calendar/events'));
  route('GET', '/api/v1/courses', handlerOf('/api/v1/courses'), machineOpt('/api/v1/courses'));
  route('GET', '/api/v1/curricula', handlerOf('/api/v1/curricula'), machineOpt('/api/v1/curricula'));
  route('GET', '/api/v1/sections', handlerOf('/api/v1/sections'), machineOpt('/api/v1/sections'));
  route('GET', '/api/v1/announcements', handlerOf('/api/v1/announcements'), machineOpt('/api/v1/announcements'));
  route('GET', '/api/v1/verify/:code', handlerOf('/api/v1/verify/:code'), machineOpt('/api/v1/verify/:code'));
  route('GET', '/api/v1/people', handlerOf('/api/v1/people'), machineOpt('/api/v1/people'));
  route('GET', '/api/v1/people/:id', handlerOf('/api/v1/people/:id'), machineOpt('/api/v1/people/:id'));
  route('GET', '/api/v1/sections/:id/enrolments', handlerOf('/api/v1/sections/:id/enrolments'), machineOpt('/api/v1/sections/:id/enrolments'));
}

module.exports = { register };
