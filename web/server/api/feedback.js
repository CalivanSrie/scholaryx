'use strict';

const { HttpError } = require('../lib/http');
const accessLog = require('../lib/access-log');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/feedback');

const opt = { feature: 'feedback' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    sendMinute: createRateLimiter({ max: 10, windowMinutes: 1 }),
    sendDay: createRateLimiter({ max: () => forCtx(ctx).config().dailyLimit, windowMinutes: 24 * 60 }),
    follow: createRateLimiter({ max: 10, windowMinutes: 60 }),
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
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('feedback') ? forCtx(ctx).noticesFor(user, since) : []));
  if (ctx.db && typeof ctx.db.addFeedback === 'function' && settings && typeof settings.getOverrides === 'function') {
    try {
      forCtx(ctx).seed();
    } catch (err) {
      console.warn(`[feedback] could not add the standard topics: ${err.message}`);
    }
  }

  route('GET', '/api/feedback/options', async ({ user }) => {
    const x = ready();
    take('reads', user);
    return x.options(user);
  }, opt);

  route('POST', '/api/feedback', async ({ res, user, body: given }) => {
    const x = ready();
    if (!x.rights.active(user)) throw new HttpError(404, 'not_found');
    x.readSend(given);
    take('sendMinute', user, 'too_many_changes');
    take('sendDay', user, 'too_many_changes');
    const out = await x.send(user, given);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/feedback/me', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.me(user, query);
  }, opt);

  route('POST', '/api/feedback/follow', async ({ user, body: given }) => {
    const x = ready();
    take('follow', user, 'too_many_changes');
    return x.follow(user, given);
  }, opt);

  route('GET', '/api/feedback/office', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.officeList(user, query);
  }, opt);

  route('GET', '/api/feedback/office/report', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.report(user, query);
  }, opt);

  route('GET', '/api/feedback/office/:id', async ({ user, params }) => {
    const x = ready();
    take('reads', user);
    const out = await x.officeItem(user, str(params.id, 60));
    await accessLog.log(ctx, { viewer: user, what: 'feedback.sender', ref: str(params.id, 60), answer: out });
    return out;
  }, opt);

  route('POST', '/api/feedback/office/:id/reply', async ({ user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.reply(user, str(params.id, 60), given);
  }, opt);

  route('POST', '/api/feedback/office/:id/status', async ({ user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.setStatus(user, str(params.id, 60), given);
  }, opt);

  route('POST', '/api/feedback/office/:id/move', async ({ user, params, body: given }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.move(user, str(params.id, 60), given);
  }, opt);

  route('GET', '/api/feedback/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/feedback/settings', async ({ req, user, body: given }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    if (!given || typeof given !== 'object' || Array.isArray(given)) throw x.invalid({ settings: 'invalid' });
    const { password, code, ...rest } = given;
    const next = x.readSettings(rest);
    await proof.prove(req, user, { password, code });
    x.saveSettings('feedback', next);
    settings.audit({ action: 'feedback_settings_changed', name: `allowAnonymous=${next.allowAnonymous} dailyLimit=${next.dailyLimit} topics=${next.topics.length}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
