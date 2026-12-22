'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const { forCtx } = require('../lib/issues');
const { registerJobs } = require('../lib/issues/jobs');

const opt = { feature: 'issues' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    uploads: createRateLimiter({ max: 30, windowMinutes: 60 }),
    reportDay: createRateLimiter({ max: () => forCtx(ctx).config().dailyLimit, windowMinutes: 1440 }),
    reportMinute: createRateLimiter({ max: 10, windowMinutes: 1 }),
    comments: createRateLimiter({ max: 30, windowMinutes: 60 }),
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
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('issues') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/issues/options', async ({ user }) => {
    const x = ready();
    take('reads', user);
    return x.options(user);
  }, opt);

  route('POST', '/api/issues/uploads', async ({ req, res, user, body }) => {
    const x = ready();
    take('uploads', user, 'too_many_uploads');
    const out = await x.upload(user, body, req.headers['x-file-name']);
    res.statusCode = 201;
    return out;
  }, { ...opt, upload: 'issuePhoto' });

  route('POST', '/api/issues', async ({ res, user, body }) => {
    const x = ready();
    if (!x.rights.active(user)) throw new HttpError(404, 'not_found');
    take('reportMinute', user, 'too_many_requests');
    take('reportDay', user, 'too_many_reports');
    const out = await x.create(user, body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/issues/me', async ({ user, query }) => {
    const x = ready();
    take('me', user);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/issues/office', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.office(user, query);
  }, opt);

  route('GET', '/api/issues/office/report', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.report(user, query);
  }, opt);

  route('GET', '/api/issues/handlers', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.handlers(user, query);
  }, opt);

  route('GET', '/api/issues/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.active(user)) throw new HttpError(404, 'not_found');
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/issues/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.active(user)) throw new HttpError(404, 'not_found');
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveConfig(next);
    settings.audit({ action: 'issues_settings_changed', name: `categories=${next.categories.length} autoCloseDays=${next.autoCloseDays} reopenDays=${next.reopenDays} rateDays=${next.rateDays} dailyLimit=${next.dailyLimit}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);

  route('GET', '/api/issues/:id', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    const out = await x.view(user, str(params.id, 60), query);
    await accessLog.log(ctx, { viewer: user, what: 'issues.reporter', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('GET', '/api/issues/:id/photos/:fileId', async ({ res, user, params }) => {
    const x = ready();
    take('reads', user);
    const file = await x.download(user, str(params.id, 60), str(params.fileId, 60));
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline: false }));
    res.end(file.buffer);
    return undefined;
  }, { ...opt, download: true });

  route('POST', '/api/issues/:id/comment', async ({ user, params, body }) => {
    const x = ready();
    take('comments', user, 'too_many_changes');
    return x.comment(user, str(params.id, 60), body);
  }, opt);

  const action = (fn) => async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x[fn](user, str(params.id, 60), body);
  };
  route('POST', '/api/issues/:id/confirm', action('confirm'), opt);
  route('POST', '/api/issues/:id/reopen', action('reopen'), opt);
  route('POST', '/api/issues/:id/rate', action('rate'), opt);
  route('POST', '/api/issues/:id/assign', action('assign'), opt);
  route('POST', '/api/issues/:id/status', action('setStatus'), opt);
  route('POST', '/api/issues/:id/priority', action('setPriority'), opt);
  route('POST', '/api/issues/:id/reassign', action('reassign'), opt);
}

module.exports = { register };
