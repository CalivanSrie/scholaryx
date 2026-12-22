'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/bookings');
const { registerJobs } = require('../lib/bookings/jobs');

const opt = { feature: 'bookings' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    book: createRateLimiter({ max: 30, windowMinutes: 60 }),
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    settings: createRateLimiter({ max: 30, windowMinutes: 60 }),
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
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('bookings') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/bookings/resources', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.resources(user, query);
  }, opt);

  route('GET', '/api/bookings/resources/:id/availability', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.availability(user, str(params.id, 60), query);
  }, opt);

  route('POST', '/api/bookings', async ({ res, user, body }) => {
    const x = ready();
    take('book', user, 'too_many_changes');
    const out = await x.book(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/bookings/me', async ({ user, query }) => {
    const x = ready();
    take('me', user);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/bookings/me/:id', async ({ user, params }) => {
    const x = ready();
    take('me', user);
    return x.mine(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/bookings/:id/cancel', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.cancel(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/bookings/:id/checkout', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.checkout(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/bookings/:id/return', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.giveBack(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/bookings/office/resources', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeResources(user, query);
  }, opt);

  route('POST', '/api/bookings/office/resources', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.createResource(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/bookings/office/resources/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.updateResource(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/bookings/office/bookings', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeBookings(user, query);
  }, opt);

  route('GET', '/api/bookings/managers', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.managers(user, query);
  }, opt);

  route('GET', '/api/bookings/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/bookings/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('bookings', next);
    settings.audit({ action: 'bookings_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
