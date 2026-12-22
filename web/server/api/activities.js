'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { downloadHeaders } = require('../lib/uploads');
const languages = require('../lib/languages');
const hooks = require('../lib/graduation/hooks');
const { forCtx, supported } = require('../lib/activities');
const { registerJobs } = require('../lib/activities/jobs');
require('../lib/activities/docgen');
require('../lib/activities/imports');

const opt = { feature: 'activities' };
const HOST = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

function register(route, ctx) {
  const { settings, auth } = ctx;
  const server = (ctx.config && ctx.config.app && ctx.config.app.server) || {};
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    code: createRateLimiter({ max: 120, windowMinutes: 1 }),
    signUp: createRateLimiter({ max: 10, windowMinutes: 1 }),
    checkin: createRateLimiter({ max: 600, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 60, windowMinutes: 1 }),
    pdf: createRateLimiter({ max: 10, windowMinutes: 1440 }),
    upload: createRateLimiter({ max: 20, windowMinutes: 60 }),
    claims: createRateLimiter({ max: 10, windowMinutes: 1440 }),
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
  const originOf = (req) => {
    const publicUrl = ((settings.get().site || {}).publicUrl || '').replace(/\/+$/, '');
    if (publicUrl) return publicUrl;
    const proto = (server.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (server.secureCookies ? 'https' : 'http');
    const host = (server.trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
    return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}` : '';
  };
  const send = (res, file, inline = false) => {
    res.writeHead(200, downloadHeaders({ mime: file.mime, size: file.buffer.length, name: file.name, inline }));
    res.end(file.buffer);
  };

  if (supported(ctx.db)) hooks.useActivityHours({ key: 'activities', feature: 'activities', minutes: async ({ db, studentId }) => (await db.hoursTotals({ userId: studentId })).minutes });
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('activities') && forCtx(ctx).on() ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/activities', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.list(user, query);
  }, opt);

  route('GET', '/api/activities/me', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.me(user, query);
  }, opt);

  route('GET', '/api/activities/me/code', async ({ user }) => {
    const x = ready();
    take('code', user);
    return x.personalCode(user);
  }, opt);

  route('GET', '/api/activities/me/hours', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.myHours(user, query);
  }, opt);

  route('GET', '/api/activities/me/hours/pdf', async ({ req, res, user, query }) => {
    const x = ready();
    take('pdf', user, 'too_many_requests');
    const lang = languages.known(query.get('lang')) ? query.get('lang') : '';
    const out = await x.transcriptPdf(user, lang, originOf(req));
    send(res, { buffer: out.pdf, mime: 'application/pdf', name: out.name }, query.get('inline') === '1');
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/activities/me/claims', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.myClaims(user, query);
  }, opt);

  route('POST', '/api/activities/uploads', async ({ res, user, body }) => {
    const x = ready();
    take('upload', user, 'too_many_changes');
    const out = await x.saveClaimFile(user, body);
    res.statusCode = 201;
    return out;
  }, { ...opt, upload: 'student' });

  route('POST', '/api/activities/claims', async ({ res, user, body }) => {
    const x = ready();
    take('claims', user, 'too_many_changes');
    const out = await x.createClaim(user, body);
    res.statusCode = out.existing ? 200 : 201;
    return { claim: out.claim, caseId: out.caseId };
  }, opt);

  route('POST', '/api/activities/claims/:id/withdraw', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.withdrawClaim(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/activities/office', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.office(user, query);
  }, opt);

  route('POST', '/api/activities/office', async ({ res, user, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.createActivity(user, body);
    res.statusCode = out.existing ? 200 : 201;
    return { activity: out.activity };
  }, opt);

  route('GET', '/api/activities/office/people', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.people(user, query);
  }, opt);

  route('GET', '/api/activities/office/staff', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.staff(user, query);
  }, opt);

  route('GET', '/api/activities/office/report', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.report(user, query);
  }, opt);

  route('GET', '/api/activities/office/claims', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeClaims(user, query);
  }, opt);

  route('GET', '/api/activities/office/claims/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.officeClaim(user, str(params.id, 60));
  }, opt);

  route('GET', '/api/activities/office/claims/:id/files/:fileId', async ({ res, user, params }) => {
    const x = ready();
    take('reads', user);
    send(res, await x.officeClaimFile(user, str(params.id, 60), str(params.fileId, 60)));
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/activities/office/hours/:userId', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    const out = await x.officeHours(user, str(params.userId, 80), query);
    await accessLog.log(ctx, { viewer: user, what: 'activities.hours', ref: str(params.userId, 80), answer: out });
    return out;
  }, opt);

  route('POST', '/api/activities/office/hours/:id/revoke', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.revokeHours(user, str(params.id, 60), body);
  }, opt);

  route('PUT', '/api/activities/office/:id', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.updateActivity(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/activities/office/:id/publish', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.publish(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/activities/office/:id/close', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.close(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/activities/office/:id/cancel', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.cancel(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/activities/office/:id/confirm', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.confirm(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/activities/office/:id/sign-ups', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeSignUps(user, str(params.id, 60), query);
  }, opt);

  route('POST', '/api/activities/office/:id/checkin', async ({ user, params, body }) => {
    const x = ready();
    take('checkin', user, 'too_many_requests');
    return x.checkin(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/activities/office/:id/checkin/remove', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.changeCheckin(user, str(params.id, 60), body, { add: false });
  }, opt);

  route('POST', '/api/activities/office/:id/hours/:userId', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.changeCheckin(user, str(params.id, 60), { ...plain(body), userId: str(params.userId, 80) }, { add: null });
  }, opt);

  route('GET', '/api/activities/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/activities/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = plain(body);
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveConfig(next);
    settings.audit({
      action: 'activities_settings_changed',
      name: `categories=${next.categories.length} claims=${next.claims} claimMaxMinutes=${next.claimMaxMinutes} checkinWindowMinutes=${next.checkinWindowMinutes} codeSeconds=${next.codeSeconds} editDays=${next.editDays} dailySignUps=${next.dailySignUps}`,
      by: user.id,
      byName: user.name,
    });
    x.forgetJoin();
    return { settings: next };
  }, opt);

  route('POST', '/api/activities/settings/rotate-key', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...rest } = plain(body);
    if (Object.keys(rest).length) throw x.invalid(Object.fromEntries(Object.keys(rest).map((k) => [k, 'unknown_field'])));
    await proof.prove(req, user, { password, code });
    return { rotated: true, ...x.rotateKey(user) };
  }, opt);

  route('GET', '/api/activities/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    return x.detail(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/activities/:id/sign-up', async ({ res, user, params, body }) => {
    const x = ready();
    take('signUp', user, 'too_many_changes');
    const out = await x.signUp(user, str(params.id, 60), body);
    res.statusCode = out.existing ? 200 : 201;
    return { signUp: out.signUp };
  }, opt);

  route('POST', '/api/activities/:id/cancel', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.cancelSignUp(user, str(params.id, 60), body);
  }, opt);
}

module.exports = { register };
