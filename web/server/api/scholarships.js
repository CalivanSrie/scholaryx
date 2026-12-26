'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const { forCtx } = require('../lib/scholarships');
const { registerJobs } = require('../lib/scholarships/jobs');

require('../lib/scholarships/imports');

const opt = { feature: 'scholarships' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    calls: createRateLimiter({ max: 60, windowMinutes: 1 }),
    uploads: createRateLimiter({ max: 20, windowMinutes: 60 }),
    apply: createRateLimiter({ max: 20, windowMinutes: 60 }),
    own: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    review: createRateLimiter({ max: 60, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    settings: createRateLimiter({ max: 30, windowMinutes: 60 }),
  };
  const take = (name, user, code = 'too_many_requests') => {
    const wait = limits[name].take(user.id);
    if (wait) throw new RateLimited(code, wait);
  };
  const ready = (res) => {
    const x = forCtx(ctx);
    if (!x.on()) throw new HttpError(404, 'not_found');
    if (res && typeof res.setHeader === 'function') res.setHeader('Cache-Control', 'no-store');
    return x;
  };
  const send = (res, file) => {
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
    return undefined;
  };
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('scholarships') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/scholarships/calls', async ({ res, user, query }) => {
    const x = ready(res);
    take('calls', user);
    return x.calls(user, query);
  }, opt);

  route('GET', '/api/scholarships/calls/:id', async ({ res, user, params }) => {
    const x = ready(res);
    take('reads', user);
    return x.call(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/scholarships/uploads', async ({ res, user, body }) => {
    const x = ready(res);
    take('uploads', user, 'too_many_changes');
    const out = await x.upload(user, body);
    res.statusCode = 201;
    return out;
  }, { ...opt, upload: 'student' });

  route('POST', '/api/scholarships/applications', async ({ res, user, body }) => {
    const x = ready(res);
    take('apply', user, 'too_many_changes');
    const out = await x.createApplication(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/scholarships/applications/:id', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('apply', user, 'too_many_changes');
    return x.updateApplication(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/scholarships/applications/:id/submit', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('apply', user, 'too_many_changes');
    return x.submit(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/scholarships/applications/:id/withdraw', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('apply', user, 'too_many_changes');
    return x.withdraw(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/scholarships/me', async ({ res, user, query }) => {
    const x = ready(res);
    take('own', user);
    return x.mine(user, query);
  }, opt);

  route('GET', '/api/scholarships/me/files/:fileId', async ({ res, user, params }) => {
    const x = ready(res);
    take('own', user);
    return send(res, await x.myFile(user, str(params.fileId, 60)));
  }, { ...opt, download: true });

  route('POST', '/api/scholarships/awards/:id/decline', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('apply', user, 'too_many_changes');
    return x.decline(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/scholarships/office/calls', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.officeCalls(user, query);
  }, opt);

  route('POST', '/api/scholarships/office/calls', async ({ res, user, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    const out = await x.createCall(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('PUT', '/api/scholarships/office/calls/:id', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    return x.updateCall(user, str(params.id, 60), body);
  }, opt);

  const callAction = (action) => async ({ res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    return x.confirmedAction(user, str(params.id, 60), action, body);
  };
  route('POST', '/api/scholarships/office/calls/:id/publish', callAction('publish'), opt);
  route('POST', '/api/scholarships/office/calls/:id/announce', callAction('announce'), opt);
  route('POST', '/api/scholarships/office/calls/:id/cancel', callAction('cancel'), opt);

  route('GET', '/api/scholarships/office/calls/:id/applications', async ({ res, user, params, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.callApplications(user, str(params.id, 60), query);
  }, opt);

  route('GET', '/api/scholarships/office/applications/:id', async ({ res, user, params }) => {
    const x = ready(res);
    take('reads', user);
    const out = await x.officeApplication(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'scholarships.application', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('GET', '/api/scholarships/office/applications/:id/files/:fileId', async ({ res, user, params }) => {
    const x = ready(res);
    take('reads', user);
    return send(res, await x.officeFile(user, str(params.id, 60), str(params.fileId, 60)));
  }, { ...opt, download: true });

  route('POST', '/api/scholarships/office/applications/:id/review', async ({ res, user, params, body }) => {
    const x = ready(res);
    take('review', user, 'too_many_changes');
    return x.review(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/scholarships/office/awards', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.officeAwards(user, query);
  }, opt);

  route('POST', '/api/scholarships/office/awards/:id/withdraw', async ({ req, res, user, params, body }) => {
    const x = ready(res);
    take('writes', user, 'too_many_changes');
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    return x.withdrawAward(user, str(params.id, 60), given, { prove: () => proof.prove(req, user, { password: given.password, code: given.code }) });
  }, opt);

  route('GET', '/api/scholarships/office/reviewers', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.reviewers(user, query);
  }, opt);

  route('GET', '/api/scholarships/office/report', async ({ res, user, query }) => {
    const x = ready(res);
    take('reads', user);
    return x.report(user, query);
  }, opt);

  route('GET', '/api/scholarships/settings', async ({ res, user }) => {
    const x = ready(res);
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/scholarships/settings', async ({ req, res, user, body }) => {
    const x = ready(res);
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('scholarships', next);
    settings.audit({ action: 'scholarships_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
