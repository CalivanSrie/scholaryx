'use strict';

const crypto = require('node:crypto');
const { HttpError, parseCookies, cookieName, appendCookie, hostCookieName, readHostCookie } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { forCtx } = require('../lib/attendance');
const { registerJobs } = require('../lib/attendance/jobs');

const opt = { feature: 'attendance' };
const DEVICE = 'scx_att';
const DEVICE_VALUE = /^[A-Za-z0-9_-]{43}$/;
const DEVICE_DAYS = 180;
const OLD_PLACE = '/api/attendance';
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function register(route, ctx) {
  const { settings, auth } = ctx;
  const proof = createProof({ db: ctx.db, auth, mail: ctx.mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const limits = {
    me: createRateLimiter({ max: 60, windowMinutes: 1 }),
    checkIn: createRateLimiter({ max: 10, windowMinutes: 1 }),
    code: createRateLimiter({ max: 20, windowMinutes: 1 }),
    marks: createRateLimiter({ max: 60, windowMinutes: 1 }),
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
  const secure = () => Boolean(typeof ctx.secureCookies === 'function' ? ctx.secureCookies() : false);
  const plainName = () => cookieName(DEVICE, false);
  const cookieLine = (name, value, place, days) => [`${name}=${value}`, `Path=${place}`, 'HttpOnly', 'SameSite=Strict', `Max-Age=${days * 86400}`, ...(secure() ? ['Secure'] : [])].join('; ');
  const deviceCookie = (value) => cookieLine(hostCookieName(plainName(), secure), value, secure() ? '/' : OLD_PLACE, DEVICE_DAYS);
  const dropPlainCookie = () => cookieLine(plainName(), '', OLD_PLACE, 0);
  (ctx.noticeSources = ctx.noticeSources || []).push(async (user, since) => (ctx.features.on('attendance') ? forCtx(ctx).noticesFor(user, since) : []));
  registerJobs(ctx);

  route('GET', '/api/attendance/me', async ({ user, query }) => {
    const x = ready();
    take('me', user);
    return x.me(user, query);
  }, opt);

  route('POST', '/api/attendance/check-in', async ({ req, res, user, body }) => {
    const x = ready();
    take('checkIn', user, 'too_many_changes');
    const given = readHostCookie(parseCookies(req.headers.cookie), plainName(), { secure, valid: (v) => typeof v === 'string' && DEVICE_VALUE.test(v) });
    const device = given.value || crypto.randomBytes(32).toString('base64url');
    const out = await x.checkIn(user, body, device);
    if (!given.value || given.plain) appendCookie(res, deviceCookie(device));
    if (given.plain) appendCookie(res, dropPlainCookie());
    return out;
  }, opt);

  route('GET', '/api/attendance/sections', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.sections(user, query);
  }, opt);

  route('GET', '/api/attendance/sections/:id', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.sectionView(user, str(params.id, 100), query);
  }, opt);

  route('PUT', '/api/attendance/sections/:id/plan', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.setPlan(user, str(params.id, 100), body);
  }, opt);

  route('POST', '/api/attendance/sections/:id/sessions', async ({ res, user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    const out = await x.open(user, str(params.id, 100), body);
    res.statusCode = 201;
    return out;
  }, opt);

  route('GET', '/api/attendance/sessions/:id', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.sessionView(user, str(params.id, 60), query);
  }, opt);

  route('GET', '/api/attendance/sessions/:id/code', async ({ user, params }) => {
    const x = ready();
    take('code', user);
    return x.code(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/attendance/sessions/:id/extend', async ({ user, params, body }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.extend(user, str(params.id, 60), body);
  }, opt);

  route('POST', '/api/attendance/sessions/:id/close', async ({ user, params }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.close(user, str(params.id, 60));
  }, opt);

  route('POST', '/api/attendance/sessions/:id/cancel', async ({ user, params }) => {
    const x = ready();
    take('writes', user, 'too_many_changes');
    return x.cancel(user, str(params.id, 60));
  }, opt);

  route('PUT', '/api/attendance/sessions/:id/marks', async ({ user, params, body }) => {
    const x = ready();
    take('marks', user, 'too_many_changes');
    return x.saveMarks(user, str(params.id, 60), body);
  }, opt);

  route('GET', '/api/attendance/sessions/:id/changes', async ({ user, params, query }) => {
    const x = ready();
    take('reads', user);
    return x.changes(user, str(params.id, 60), query);
  }, opt);

  route('GET', '/api/attendance/office', async ({ user, query }) => {
    const x = ready();
    take('reads', user);
    return x.office(user, query);
  }, opt);

  route('GET', '/api/attendance/settings', async ({ user }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    return { settings: x.config() };
  }, opt);

  route('POST', '/api/attendance/settings', async ({ req, user, body }) => {
    const x = ready();
    if (!x.rights.managesRoot(user)) throw new HttpError(403, 'forbidden');
    take('settings', user, 'too_many_changes');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const next = x.readSettings(given);
    await proof.prove(req, user, { password, code });
    x.saveSettings('attendance', next);
    settings.audit({ action: 'attendance_settings_changed', name: Object.entries(next).map(([k, v]) => `${k}=${v}`).join(' '), by: user.id, byName: user.name });
    return { settings: next };
  }, opt);
}

module.exports = { register };
