'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/retention');
const { registerJobs } = require('../lib/retention/jobs');

const opt = { feature: 'retention' };
const KEY = /^[a-z][A-Za-z0-9]{2,39}$/;

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    kinds: createRateLimiter({ max: 60, windowMinutes: 1 }),
    rules: createRateLimiter({ max: 10, windowMinutes: 1 }),
    runs: createRateLimiter({ max: 60, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 20, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limits[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = () => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    return x;
  };
  const keyOf = (params) => {
    const key = typeof params.key === 'string' ? params.key : '';
    if (!KEY.test(key)) throw new HttpError(404, 'not_found');
    return key;
  };
  const office = (x, user) => {
    if (x.mode() === 'demo') throw new HttpError(403, 'demo_locked');
    x.requireOffice(user);
    return x;
  };
  const write = (method) => async ({ req, user, params, body }) => {
    const x = ready();
    const key = keyOf(params);
    office(x, user);
    take('writes', user, 'too_many_changes');
    return x[method](user, key, body, { prove: () => proof.prove(req, user, body || {}) });
  };
  if (ctx.signIns && typeof ctx.signIns.useRetention === 'function') ctx.signIns.useRetention(() => (ctx.features.on('retention') ? forCtx(ctx).keepsSignIns() : true));
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('retention') && forCtx(ctx).on() ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/retention/kinds', async ({ user }) => {
    const x = ready();
    take('kinds', user);
    return { kinds: await x.publicKinds() };
  }, opt);

  route('GET', '/api/retention/rules', async ({ user, query }) => {
    const x = office(ready(), user);
    take('rules', user);
    return x.office(user, query);
  }, opt);

  route('POST', '/api/retention/rules/:key/propose', write('propose'), opt);
  route('POST', '/api/retention/rules/:key/hold', write('hold'), opt);
  route('POST', '/api/retention/rules/:key/release', write('release'), opt);
  route('POST', '/api/retention/rules/:key/off', write('turnOff'), opt);

  route('GET', '/api/retention/runs', async ({ user, query }) => {
    const x = office(ready(), user);
    take('runs', user);
    return x.runs(user, query);
  }, opt);
}

module.exports = { register };
