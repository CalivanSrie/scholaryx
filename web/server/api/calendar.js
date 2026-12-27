'use strict';

const { HttpError } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp } = require('../lib/security');
const { downloadHeaders } = require('../lib/uploads');
const { forCtx } = require('../lib/calendar');

const opt = { feature: 'calendarFeeds' };
const HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:]+\](:\d{1,5})?$/;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const server = (ctx.config && ctx.config.app && ctx.config.app.server) || {};
  const trustProxy = Boolean(server.trustProxy);
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    links: createRateLimiter({ max: 10, windowMinutes: 60 }),
    reads: createRateLimiter({ max: 120, windowMinutes: 1 }),
    writes: createRateLimiter({ max: 30, windowMinutes: 60 }),
    admin: createRateLimiter({ max: 30, windowMinutes: 60 }),
    token: createRateLimiter({ max: 60, windowMinutes: 60 }),
    address: createRateLimiter({ max: 300, windowMinutes: 60 }),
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
    if (/^https?:\/\/[^/\s]+$/.test(publicUrl)) return publicUrl;
    const proto = (trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (server.secureCookies ? 'https' : 'http');
    const host = (trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || String(req.headers.host || '');
    return HOST.test(host) && (proto === 'http' || proto === 'https') ? `${proto}://${host}` : '';
  };
  const hostOf = (origin) => {
    try {
      return origin ? new URL(origin).hostname : 'scholaryx';
    } catch {
      return 'scholaryx';
    }
  };
  const plainBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});

  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('calendarFeeds') ? forCtx(ctx).noticesFor(user, since) : []));

  if (ctx.auth && typeof ctx.auth.endAllSessions === 'function') {
    const endAllSessions = ctx.auth.endAllSessions;
    ctx.auth.endAllSessions = (userId) => {
      const out = Promise.resolve(endAllSessions(userId));
      const x = forCtx(ctx);
      ctx.calendarPending = Promise.all([ctx.calendarPending, out]).then(() => x.accountEnded(userId)).catch((err) => {
        console.warn(`[calendar] could not stop the calendar links of an account: ${(err && (err.code || err.name)) || 'error'}`);
      });
      return out;
    };
  }

  route('GET', '/api/calendar/feeds', async ({ user }) => {
    const x = ready();
    take('reads', user.id);
    return x.list(user);
  }, opt);

  route('POST', '/api/calendar/feeds', async ({ req, res, user, body }) => {
    const x = ready();
    take('links', user.id, 'too_many_changes');
    const out = await x.create(user, body, { origin: originOf(req) });
    res.statusCode = 201;
    return out;
  }, opt);

  route('POST', '/api/calendar/feeds/:id/rotate', async ({ req, res, user, params, body }) => {
    const x = ready();
    take('links', user.id, 'too_many_changes');
    const out = await x.rotate(user, str(params.id, 60), body, { origin: originOf(req) });
    res.statusCode = 201;
    return out;
  }, opt);

  route('POST', '/api/calendar/feeds/:id/revoke', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user.id, 'too_many_changes');
    return x.revoke(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/calendar/file', async ({ req, res, user, query }) => {
    const x = ready();
    take('reads', user.id);
    const origin = originOf(req);
    const out = await x.file(user, { sources: str(query.get('sources') || '', 200), lang: str(query.get('lang') || '', 5) }, { origin, host: hostOf(origin) });
    const data = Buffer.from(out.body, 'utf8');
    res.writeHead(200, downloadHeaders({ mime: 'text/calendar; charset=utf-8', size: data.length, name: 'scholaryx.ics' }));
    res.end(data);
    return undefined;
  }, { ...opt, download: true });

  route('GET', '/api/calendar/feed/:token', async ({ req, res, params }) => {
    const x = ready();
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Referrer-Policy', 'no-referrer');
    take('address', clientIp(req, trustProxy) || 'unknown');
    const path = str(params.token, 60);
    const m = x.FEED_PATH.exec(path);
    if (!m) throw new HttpError(404, 'not_found');
    const hash = x.hashOf(m[1]);
    take('token', hash);
    let out;
    try {
      const origin = originOf(req);
      out = await x.fetch(path, { origin, host: hostOf(origin) });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      console.warn(`[calendar] a calendar link failed (ref ${hash.slice(0, 8)}): ${(err && (err.code || err.name)) || 'error'}`);
      throw new HttpError(503, 'calendar_unavailable');
    }
    const data = Buffer.from(out.body, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Length': data.length,
      'Content-Disposition': 'inline; filename="calendar.ics"',
      'Cache-Control': 'private, max-age=900',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
    return undefined;
  }, { ...opt, public: true });

  route('POST', '/api/admin/calendar/revoke-all', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.admin(user)) throw new HttpError(403, 'forbidden');
    take('admin', user.id, 'too_many_changes');
    const { password, code, ...rest } = plainBody(body);
    if (Object.keys(rest).length) throw x.invalid(Object.fromEntries(Object.keys(rest).map((k) => [k, 'unknown_field'])));
    await proof.prove(req, user, { password, code });
    return x.revokeAll(user);
  }, opt);

  route('GET', '/api/admin/calendar/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.admin(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/admin/calendar/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.admin(user)) throw new HttpError(403, 'forbidden');
    take('admin', user.id, 'too_many_changes');
    const { password, code, ...given } = plainBody(body);
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('calendarFeeds', next);
    const sources = Object.entries(next.sources).filter(([, v]) => v).map(([k]) => k).join(',');
    settings.audit({ action: 'calendar_settings_changed', name: `sources=${sources} pastDays=${next.pastDays} futureDays=${next.futureDays} maxFeeds=${next.maxFeeds} idleDays=${next.idleDays}`, by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
