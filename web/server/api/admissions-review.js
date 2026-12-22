'use strict';

const { HttpError, str } = require('../lib/http');
const { downloadHeaders } = require('../lib/uploads');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx, openApplicationCase, closeApplicationCase } = require('../lib/admissions/review');
const apply = require('../lib/admissions/apply');

require('../lib/admissions/score-import');

const opt = { feature: 'admissions' };
const SIGNED_OUT = 'apply_signed_out';

function registerJobs(ctx) {
  if (!ctx.jobs || ctx.jobs.has('admissions.announce')) return;
  const run = (fn) => () => {
    const x = forCtx(ctx);
    return x.on() ? fn(x) : { skipped: 'off' };
  };
  ctx.jobs.every('admissions.announce', { minutes: 5, feature: 'admissions' }, run((x) => x.publishDue()));
  ctx.jobs.every('admissions.waitlist', { minutes: 15, feature: 'admissions' }, run((x) => x.runWaitlist()));
}

function register(route, ctx) {
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    score: createRateLimiter({ max: 60, windowMinutes: 1 }),
    rank: createRateLimiter({ max: 10, windowMinutes: 10 }),
    apply: createRateLimiter({ max: 20, windowMinutes: 1 }),
  };
  const take = (name, key, code = 'too_many_requests') => {
    const wait = limits[name].take(key);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = (res) => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    if (res && typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store');
    return x;
  };
  const signedIn = (user, a) => {
    if (user) throw new HttpError(404, 'not_found');
    if (!a) throw new HttpError(401, SIGNED_OUT);
    take('apply', a.id);
    return a;
  };
  const id = (params, key = 'id') => str(params[key], 80);
  registerJobs(ctx);
  apply.useCaseOpener((c, { application }) => openApplicationCase(c, application.id));
  apply.useCaseCloser((c, { application }) => closeApplicationCase(c, application.id));

  route('GET', '/api/admissions/rounds/:id/applications', async ({ res, user, params, query }) => {
    const x = ready(res);
    take('reads', user.id);
    return x.applications(user, id(params), query);
  }, opt);

  route('GET', '/api/admissions/applications/:id', async ({ res, user, params }) => {
    const x = ready(res);
    take('reads', user.id);
    return x.application(user, id(params));
  }, opt);

  route('GET', '/api/admissions/applications/:id/files/:fileId', async ({ res, user, params }) => {
    const x = ready(res);
    take('reads', user.id);
    const file = await x.file(user, id(params), id(params, 'fileId'));
    res.writeHead(200, { ...downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }), 'Cache-Control': 'no-store' });
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('POST', '/api/admissions/applications/:id/score', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('score', user.id, 'too_many_changes');
    return x.score(user, id(params), body);
  }, opt);

  route('GET', '/api/admissions/rounds/:id/rank', async ({ res, user, params, query }) => {
    const x = ready(res);
    take('reads', user.id);
    return x.preview(user, id(params), query);
  }, opt);

  route('POST', '/api/admissions/rounds/:id/rank', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('rank', user.id, 'too_many_changes');
    return x.rank(user, id(params), body);
  }, opt);

  route('GET', '/api/apply/applications/:id/result', async ({ res, user, applicant, params }) => {
    const x = ready(res);
    return x.applicantResult(signedIn(user, applicant), id(params));
  }, { ...opt, public: true });

  route('POST', '/api/apply/applications/:id/confirm', async ({ res, user, applicant, params, body }) => {
    const x = ready(res);
    return x.confirmSeat(signedIn(user, applicant), id(params), body);
  }, { ...opt, public: true });

  route('POST', '/api/apply/applications/:id/decline', async ({ res, user, applicant, params, body }) => {
    const x = ready(res);
    return x.declineSeat(signedIn(user, applicant), id(params), body);
  }, { ...opt, public: true });
}

module.exports = { register, registerJobs };
