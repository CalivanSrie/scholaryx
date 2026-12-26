'use strict';

const { HttpError } = require('../lib/http');
const { RateLimited } = require('../lib/rate-limits');
const { createRateLimiter } = require('../lib/rate-limit');
const { clientIp } = require('../lib/security');
const geo = require('../lib/geo');
const gate = require('../lib/admissions');
const codes = require('../lib/admissions/codes');
const applicants = require('../lib/admissions/applicants');
const apply = require('../lib/admissions/apply');

const opt = { feature: 'admissions', public: true };
const ID = /^aa_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function register(route, ctx) {
  const trustProxy = Boolean(ctx.config && ctx.config.app && ctx.config.app.server && ctx.config.app.server.trustProxy);
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    creates: createRateLimiter({ max: 20, windowMinutes: 60 }),
    uploads: createRateLimiter({ max: 30, windowMinutes: 60 }),
  };
  const take = (name, key) => {
    const wait = limits[name].take(key);
    if (wait) throw new RateLimited('too_many_requests', wait);
  };
  const ready = (res) => {
    if (!gate.forCtx(ctx).on()) throw new HttpError(404, 'not_found');
    res.setHeader('Cache-Control', 'no-store');
  };
  const signedIn = (res, applicant, kind = 'reads') => {
    ready(res);
    if (!applicant) throw new HttpError(401, 'apply_signed_out');
    take(kind, applicant.id);
    return applicant;
  };
  const idOf = (params) => {
    const id = String(params.id || '');
    if (!ID.test(id)) throw new HttpError(404, 'not_found');
    return id;
  };
  const ipOf = (req) => clientIp(req, trustProxy);
  const formOf = () => ({ token: ctx.messages ? ctx.messages.formToken(codes.FORM) : '', turnstile: ctx.turnstile ? ctx.turnstile.siteKey : '' });
  apply.registerJobs(ctx);
  require('../lib/admissions/results').onPublished(apply.mailResults);
  require('../lib/admissions/confirm').onOffered(apply.mailPromoted);

  route('GET', '/api/apply/rounds', async ({ res, query }) => {
    ready(res);
    return apply.listRounds(ctx, query);
  }, opt);

  route('GET', '/api/apply/rounds/:code', async ({ res, params }) => {
    ready(res);
    return apply.getRound(ctx, String(params.code || ''));
  }, opt);

  route('POST', '/api/apply/code', async ({ req, res, body }) => {
    ready(res);
    return codes.requestCode(ctx, body, { ip: ipOf(req), res });
  }, opt);

  route('POST', '/api/apply/sign-in', async ({ req, res, body }) => {
    ready(res);
    return codes.signIn(ctx, body, { ip: ipOf(req), res, req });
  }, opt);

  route('POST', '/api/apply/sign-out', async ({ req, res }) => {
    ready(res);
    await applicants.endSession(ctx, req, res);
    res.setHeader('Clear-Site-Data', '"storage"');
    return { ok: true };
  }, opt);

  route('GET', '/api/apply/me', async ({ res, applicant, query }) => {
    ready(res);
    if (!applicant) return { signedIn: false, form: formOf() };
    take('reads', applicant.id);
    return { signedIn: true, ...(await apply.me(ctx, applicant, query)) };
  }, opt);

  route('POST', '/api/apply/applications', async ({ res, applicant, body }) => {
    const who = signedIn(res, applicant, 'creates');
    return apply.create(ctx, who, body);
  }, opt);

  route('GET', '/api/apply/applications/:id', async ({ res, applicant, params }) => {
    const who = signedIn(res, applicant);
    return apply.getOwn(ctx, who, idOf(params));
  }, opt);

  route('POST', '/api/apply/applications/:id', async ({ res, applicant, params, body }) => {
    const who = signedIn(res, applicant, 'writes');
    return apply.update(ctx, who, idOf(params), body);
  }, opt);

  route('POST', '/api/apply/applications/:id/files', async ({ res, applicant, params, query, body }) => {
    const who = signedIn(res, applicant, 'uploads');
    return apply.upload(ctx, who, idOf(params), body, query.get('doc'));
  }, { ...opt, upload: 'student' });

  route('POST', '/api/apply/applications/:id/send', async ({ res, applicant, params, body }) => {
    const who = signedIn(res, applicant, 'writes');
    return apply.send(ctx, who, idOf(params), body);
  }, opt);

  route('POST', '/api/apply/applications/:id/withdraw', async ({ res, applicant, params, body }) => {
    const who = signedIn(res, applicant, 'writes');
    return apply.withdraw(ctx, who, idOf(params), body);
  }, opt);

  route('GET', '/api/apply/geo/th/provinces', async ({ res, applicant }) => {
    signedIn(res, applicant);
    return { items: geo.provinces().map(geo.publicName) };
  }, opt);

  route('GET', '/api/apply/geo/th/provinces/:id/districts', async ({ res, applicant, params }) => {
    signedIn(res, applicant);
    const list = geo.districtsOf(params.id);
    if (!list) throw new HttpError(404, 'not_found');
    return { items: list.map(geo.publicName) };
  }, opt);

  route('GET', '/api/apply/geo/th/districts/:id/subdistricts', async ({ res, applicant, params }) => {
    signedIn(res, applicant);
    const list = geo.subdistrictsOf(params.id);
    if (!list) throw new HttpError(404, 'not_found');
    return { items: list.map(geo.publicSub) };
  }, opt);
}

module.exports = { register };
