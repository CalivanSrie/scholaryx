'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const rounds = require('../lib/admissions/rounds');
const S = require('../lib/admissions/settings');
const { bind } = require('../lib/admissions/import');

const opt = { feature: 'admissions' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  bind(ctx);
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    settings: createRateLimiter({ max: 30, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limits[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = (res) => {
    const x = rounds.forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    if (res && typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store');
    return x;
  };
  if (ctx.jobs && !ctx.jobs.has('admissions.close')) {
    ctx.jobs.every('admissions.close', { minutes: 5, feature: 'admissions' }, () => {
      const x = rounds.forCtx(ctx);
      return x.on() ? x.closeDue() : { skipped: 'off' };
    });
  }

  route('GET', '/api/admissions/settings', async ({ res, user }) => {
    const x = ready(res);
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/admissions/settings', async ({ req, res, user, body }) => {
    const x = ready(res);
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings(S.KEY, next);
    settings.audit({ action: 'admissions_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);

  route('GET', '/api/admissions/rounds', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.list(user, query);
  }, opt);

  route('POST', '/api/admissions/rounds', async ({ res, user, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    const out = await x.create(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/admissions/rounds/:id', async ({ res, user, params }) => {
    const x = ready(res);
    take('reads', user);
    return x.round(user, str(params.id, 80));
  }, opt);

  route('POST', '/api/admissions/rounds/:id', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    return x.update(user, str(params.id, 80), body);
  }, opt);

  route('POST', '/api/admissions/rounds/:id/publish', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    return x.publish(user, str(params.id, 80), body);
  }, opt);

  route('POST', '/api/admissions/rounds/:id/close', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    return x.closeNow(user, str(params.id, 80), body);
  }, opt);

  route('POST', '/api/admissions/rounds/:id/delete', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    return x.remove(user, str(params.id, 80), body);
  }, opt);

  route('GET', '/api/admissions/options', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    if (!x.rights.managesAny(user)) throw new HttpError(403, 'forbidden');
    return x.options(user, str(query.get('unitId'), 80));
  }, opt);

  route('GET', '/api/admissions/reviewers', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.reviewers(user, query);
  }, opt);
}

module.exports = { register };
