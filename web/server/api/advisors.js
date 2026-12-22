'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/advisors');
const { registerJobs } = require('../lib/advisors/jobs');

const opt = { feature: 'advisors' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    booking: createRateLimiter({ max: 20, windowMinutes: 60 }),
    notes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    times: createRateLimiter({ max: 30, windowMinutes: 60 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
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
  const noStore = (res) => {
    if (res && typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store');
  };
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('advisors') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/advisors/me', async ({ res, user }) => {
    const x = ready();
    take('me', user);
    noStore(res);
    return x.me(user);
  }, opt);

  route('POST', '/api/advisors/me/appointments/:id/book', async ({ res, user, params, body }) => {
    const x = ready();
    take('booking', user, 'too_many_changes');
    noStore(res);
    return x.book(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/advisors/me/appointments/:id/cancel', async ({ res, user, params, body }) => {
    const x = ready();
    take('booking', user, 'too_many_changes');
    noStore(res);
    return x.cancelMine(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/advisors/advisees', async ({ res, user, query }) => {
    const x = ready();
    take('reads', user);
    noStore(res);
    return x.advisees(user, query);
  }, opt);

  route('GET', '/api/advisors/advisees/:userId', async ({ res, user, params }) => {
    const x = ready();
    take('reads', user);
    noStore(res);
    const out = await x.advisee(user, str(params.userId, 100));
    await accessLog.log(ctx, { viewer: user, what: 'advisors.advisee', ref: str(params.userId, 100), answer: out });
    return out;
  }, opt);

  route('GET', '/api/advisors/advisees/:userId/notes', async ({ res, user, params, query }) => {
    const x = ready();
    take('notes', user);
    noStore(res);
    return x.notesFor(user, str(params.userId, 100), query);
  }, opt);

  route('POST', '/api/advisors/advisees/:userId/notes', async ({ res, user, params, body }) => {
    const x = ready();
    take('notes', user, 'too_many_changes');
    noStore(res);
    const out = await x.addNote(user, str(params.userId, 100), body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/advisors/notes/:id', async ({ res, user, params, body }) => {
    const x = ready();
    take('notes', user, 'too_many_changes');
    noStore(res);
    return x.editNote(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/advisors/appointments', async ({ res, user, query }) => {
    const x = ready();
    take('reads', user);
    noStore(res);
    return x.advisorAppointments(user, query);
  }, opt);

  route('POST', '/api/advisors/appointments', async ({ res, user, body }) => {
    const x = ready();
    x.requireAdvisor(user);
    take('times', user, 'too_many_changes');
    noStore(res);
    const out = await x.addTimes(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/advisors/appointments/:id', async ({ res, user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return x.updateTime(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/advisors/appointments/:id/cancel', async ({ res, user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return x.cancelTime(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/advisors/appointments/:id/mark', async ({ res, user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    noStore(res);
    return x.markTime(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/advisors/office', async ({ res, user, query }) => {
    const x = ready();
    take('reads', user);
    noStore(res);
    return x.office(user, query);
  }, opt);

  route('GET', '/api/advisors/office/advisors', async ({ res, user, query }) => {
    const x = ready();
    take('reads', user);
    noStore(res);
    return x.officeAdvisors(user, query);
  }, opt);

  route('GET', '/api/advisors/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/advisors/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('advisors', next);
    settings.audit({ action: 'advisors_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
