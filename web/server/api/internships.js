'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp } = require('../lib/security');
const { answerOf } = require('../lib/turnstile');
const { forCtx } = require('../lib/internships');
const { registerJobs } = require('../lib/internships/jobs');

require('../lib/internships/imports');

const opt = { feature: 'internships' };
const open = { feature: 'internships', public: true };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:]+\](:\d{1,5})?$/;
const DAY = 1440;

function register(route, ctx) {
  const { settings, auth } = ctx;
  const server = (ctx.config && ctx.config.app && ctx.config.app.server) || {};
  const trustProxy = Boolean(server.trustProxy);
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    apply: createRateLimiter({ max: 10, windowMinutes: DAY }),
    edit: createRateLimiter({ max: 60, windowMinutes: 60 }),
    logs: createRateLimiter({ max: 60, windowMinutes: 1 }),
    link: createRateLimiter({ max: 10, windowMinutes: DAY }),
    linkUser: createRateLimiter({ max: 200, windowMinutes: DAY }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    settings: createRateLimiter({ max: 30, windowMinutes: 60 }),
    openForm: createRateLimiter({ max: 20, windowMinutes: 60 }),
    sendForm: createRateLimiter({ max: 5, windowMinutes: 60 }),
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
  const originOf = (req) => {
    const publicUrl = (((settings.get() || {}).site || {}).publicUrl || '').replace(/\/+$/, '');
    if (publicUrl) return publicUrl;
    const proto = (trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (server.secureCookies ? 'https' : 'http');
    const host = (trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
    return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}` : '';
  };
  try {
    if (forCtx(ctx).on()) forCtx(ctx).seed();
  } catch (err) {
    console.warn(`[internships] could not set up the evaluation criteria: ${err.message}`);
  }
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('internships') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);
  const id = (params, k = 'id') => str(params[k], 60);
  const created = (res, out) => {
    res.statusCode = 201;
    return out;
  };

  route('GET', '/api/internships/placements', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.studentPlacements(user, query);
  }, opt);

  route('GET', '/api/internships/companies', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.studentCompanies(user, query);
  }, opt);

  route('GET', '/api/internships/me', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/internships/me/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user.id);
    return x.mine(user, id(params));
  }, opt);

  route('POST', '/api/internships', async ({ res, user, body }) => {
    const x = ready();
    if (!x.rights.student(user)) throw new HttpError(404, 'not_found');
    take('apply', user.id, 'too_many_changes');
    return created(res, await x.createApplication(user, body));
  }, opt);

  route('PUT', '/api/internships/:id', async ({ user, params, body }) => {
    const x = ready();
    take('edit', user.id, 'too_many_changes');
    return x.updateApplication(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/:id/submit', async ({ user, params, body }) => {
    const x = ready();
    await x.ownOr404(user, id(params));
    take('apply', user.id, 'too_many_changes');
    return x.submitApplication(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/:id/withdraw', async ({ user, params, body }) => {
    const x = ready();
    take('edit', user.id, 'too_many_changes');
    return x.withdrawApplication(user, id(params), body);
  }, opt);

  route('GET', '/api/internships/:id/logs', async ({ user, params }) => {
    const x = ready();
    take('logs', user.id);
    return x.logsOf(user, id(params));
  }, opt);

  route('PUT', '/api/internships/:id/logs/:week', async ({ user, params, body }) => {
    const x = ready();
    take('logs', user.id, 'too_many_changes');
    return x.putLog(user, id(params), str(params.week, 4), body);
  }, opt);

  route('POST', '/api/internships/:id/logs/:week/submit', async ({ user, params, body }) => {
    const x = ready();
    take('logs', user.id, 'too_many_changes');
    return x.submitLog(user, id(params), str(params.week, 4), body);
  }, opt);

  route('POST', '/api/internships/:id/logs/:week/review', async ({ user, params, body }) => {
    const x = ready();
    take('logs', user.id, 'too_many_changes');
    return x.reviewLog(user, id(params), str(params.week, 4), body);
  }, opt);

  route('GET', '/api/internships/supervising', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.supervising(user, query);
  }, opt);

  route('GET', '/api/internships/supervising/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user.id);
    const out = await x.supervisingOne(user, id(params));
    await accessLog.log(ctx, { viewer: user, what: 'internships.supervising', ref: id(params), answer: out });
    return out;
  }, opt);

  route('POST', '/api/internships/:id/link', async ({ req, user, params, body }) => {
    const x = ready();
    await x.staffOr404(user, id(params));
    take('link', `${user.id}:${id(params)}`, 'too_many_changes');
    take('linkUser', user.id, 'too_many_changes');
    return x.createLink(user, id(params), body, originOf(req));
  }, opt);

  route('POST', '/api/internships/:id/evaluation', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.superviseEvaluate(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/:id/result', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.superviseResult(user, id(params), body);
  }, opt);

  route('GET', '/api/internships/office', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.office(user, query);
  }, opt);

  route('GET', '/api/internships/office/companies', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.officeCompanies(user, query);
  }, opt);

  route('POST', '/api/internships/office/companies', async ({ res, user, body }) => {
    const x = ready();
    if (!x.rights.managesAny(user)) throw new HttpError(403, 'forbidden');
    take('writes', user.id, 'too_many_changes');
    const { repeated, ...out } = await x.createCompany(user, body);
    return created(res, out);
  }, opt);

  route('PUT', '/api/internships/office/companies/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.updateCompany(user, id(params), body);
  }, opt);

  route('GET', '/api/internships/office/placements', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.officePlacements(user, query);
  }, opt);

  route('POST', '/api/internships/office/placements', async ({ res, user, body }) => {
    const x = ready();
    if (!x.rights.managesAny(user)) throw new HttpError(403, 'forbidden');
    take('writes', user.id, 'too_many_changes');
    return created(res, await x.createPlacement(user, body));
  }, opt);

  route('PUT', '/api/internships/office/placements/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.updatePlacement(user, id(params), body);
  }, opt);

  route('GET', '/api/internships/office/supervisors', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.supervisors(user, query);
  }, opt);

  route('GET', '/api/internships/office/report', async ({ user, query }) => {
    const x = ready();
    take('reads', user.id);
    return x.report(user, query);
  }, opt);

  route('GET', '/api/internships/office/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user.id);
    const out = await x.officeOne(user, id(params));
    await accessLog.log(ctx, { viewer: user, what: 'internships.office', ref: id(params), answer: out });
    return out;
  }, opt);

  route('POST', '/api/internships/office/:id/supervisor', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.setSupervisor(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/office/:id/waive-mentor', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.waiveMentor(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/office/:id/cancel', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.cancelInternship(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/office/:id/result', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.correctResult(user, id(params), body);
  }, opt);

  route('POST', '/api/internships/evaluate/open', async ({ req, body }) => {
    const x = ready();
    take('openForm', clientIp(req, trustProxy));
    return x.openForm(body);
  }, open);

  route('POST', '/api/internships/evaluate', async ({ req, body }) => {
    const x = ready();
    const ip = clientIp(req, trustProxy);
    take('sendForm', ip);
    if (ctx.turnstile && ctx.turnstile.enabled && !(await ctx.turnstile.verify(answerOf(body), ip))) throw new HttpError(400, 'bot_check');
    return x.submitForm(body);
  }, open);

  route('GET', '/api/internships/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/internships/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user.id, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('internships', next);
    settings.audit({ action: 'internships_settings_changed', name: `criteria=${next.criteria.length} passPercent=${next.passPercent} logs=${next.logs} linkDays=${next.linkDays}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
