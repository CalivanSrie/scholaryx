// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const { HttpError, authCookie, appendCookie, readAuthCookie, str } = require('../lib/http');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');
const { clientIp } = require('../lib/security');
const { actsAsAdmin } = require('../lib/network');
const { deviceLabel } = require('../lib/device');
const { isAppClient } = require('../lib/app-client');
const { createJobs } = require('../lib/jobs');
const languages = require('../lib/languages');
const AR = require('../lib/academics/rules');
const { noticeWords } = require('../lib/notice-words');

const COOKIE = 'scx_notices';
const DB_METHODS = ['addNoticeKey', 'getNoticeKey', 'findNoticeKeyByHash', 'listNoticeKeys', 'moveNoticeKey', 'touchNoticeKey', 'deleteNoticeKeys'];
const KEY_ID = /^dn_[0-9a-f-]{36}$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/;
const MAX_KEYS = 10;
const IDLE_DAYS = 30;
const COOKIE_DAYS = 180;
const DAY = 864e5;

const hashOf = (token) => crypto.hash('sha256', String(token), 'hex');
const idOf = (n) => crypto.hash('sha256', JSON.stringify([n.kind, n.at, n.href || '', n.requestId || '']), 'base64url').slice(0, 22);
const sameHash = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const pathOf = (href) => (typeof href === 'string' && /^\/(?![/\\])[^\\\s]*$/.test(href) ? href : '/hub');

function register(route, ctx) {
  const { db, settings, auth, access, features } = ctx;
  const opt = { feature: 'notifications' };
  const trustProxy = Boolean(((ctx.config && ctx.config.app && ctx.config.app.server) || {}).trustProxy);
  const supported = DB_METHODS.every((m) => typeof db[m] === 'function');
  const limits = {
    changes: createRateLimiter({ max: 20, windowMinutes: 60 }),
    reads: createRateLimiter({ max: 30, windowMinutes: 60 }),
  };
  const take = (name, key) => {
    const wait = limits[name].take(key);
    if (wait) throw new RateLimited('too_many_requests', wait);
  };
  const audit = (action, user, name) => settings.audit({ action, name, by: user.id, byName: user.name });
  const idleSince = () => new Date(Date.now() - IDLE_DAYS * DAY).toISOString();
  const cookieId = (req) => {
    const id = req ? readAuthCookie(req, COOKIE, ctx.secureCookies) : '';
    return typeof id === 'string' && KEY_ID.test(id) ? id : '';
  };
  const setCookie = (res, id) => appendCookie(res, authCookie(COOKIE, id, { maxAge: id ? COOKIE_DAYS * 86400 : 0, secure: ctx.secureCookies() }));
  const locked = (user) => Boolean(ctx.demoGuard && ctx.demoGuard.refuses(user, 'POST', '/api/me/device-notices'));

  const quietly = async (what, fn) => {
    try {
      return await fn();
    } catch (err) {
      console.warn(`[notifications] ${what}: ${(err && (err.code || err.name)) || 'error'}`);
      return null;
    }
  };

  if (supported) {
    ctx.jobs = ctx.jobs || createJobs({ privateDir: settings.privateDir, features: () => ctx.features, start: process.env.SCX_JOBS !== '0', db: ctx.db, fresh: ctx.fresh });
    if (!ctx.jobs.has('notices.cleanup')) {
      ctx.jobs.every('notices.cleanup', { minutes: 1440, feature: 'notifications' }, async () => ({ removed: await db.deleteNoticeKeys({ unusedBefore: idleSince() }) }));
    }

    const { startSession, endSession, endAllSessions, endSessionById } = auth;
    auth.startSession = async (res, user, req) => {
      const sessionId = await startSession(res, user, req);
      const id = cookieId(req);
      if (id) {
        await quietly('a phone could not be tied to its new sign-in', async () => {
          if (await db.moveNoticeKey({ id, userId: user.id, sessionId })) return;
          await db.deleteNoticeKeys({ id });
          setCookie(res, '');
        });
      }
      return sessionId;
    };
    auth.endSession = async (req, res) => {
      const id = cookieId(req);
      const out = await endSession(req, res);
      if (id) {
        await quietly('the key of a phone could not be removed at sign-out', () => db.deleteNoticeKeys({ id }));
        setCookie(res, '');
      }
      return out;
    };
    auth.endAllSessions = async (userId) => {
      const out = await endAllSessions(userId);
      await quietly('the phone keys of an account could not be removed', () => db.deleteNoticeKeys({ userId }));
      return out;
    };
    auth.endSessionById = async (userId, sessionId) => {
      const out = await endSessionById(userId, sessionId);
      if (sessionId) await quietly('the key of a phone could not be removed', () => db.deleteNoticeKeys({ userId, sessionId }));
      return out;
    };
  }

  const ready = () => {
    if (!supported || !features.on('app') || typeof ctx.noticesFor !== 'function') throw new HttpError(404, 'not_found');
  };
  const itemOf = (k, here) => ({ id: k.id, device: k.device || '', createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, here: k.id === here });
  const listed = async (req, user) => (await db.listNoticeKeys(user.id)).map((k) => itemOf(k, cookieId(req)));

  route('GET', '/api/me/device-notices', async ({ req, user }) => {
    if (!supported || !features.on('app') || locked(user)) return { available: false, devices: [] };
    return { available: true, devices: await listed(req, user) };
  }, opt);

  route('POST', '/api/me/device-notices', async ({ req, res, user }) => {
    ready();
    if (!isAppClient(req)) throw new HttpError(404, 'not_found');
    take('changes', user.id);
    const old = cookieId(req);
    if (old) await db.deleteNoticeKeys({ id: old });
    const current = (await auth.listSessions(req, user.id)).find((s) => s.current);
    if (!current) throw new HttpError(401, 'unauthorized');
    const token = crypto.randomBytes(32).toString('base64url');
    const cookieLang = /(?:^|;\s*)scx_lang=([a-z]{2,3})(?:;|$)/.exec(String(req.headers.cookie || ''));
    const known = (await ctx.noticesFor(user)).items.map(idOf);
    const key = await db.addNoticeKey({
      id: `dn_${crypto.randomUUID()}`, userId: user.id, sessionId: current.id, tokenHash: hashOf(token), device: deviceLabel(req.headers['user-agent']),
      lang: cookieLang ? cookieLang[1] : null, createdAt: new Date().toISOString(),
    }, { max: MAX_KEYS });
    setCookie(res, key.id);
    audit('notice_key_created', user, key.id);
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 201;
    return { key: token, known };
  }, opt);

  route('POST', '/api/me/device-notices/stop', async ({ req, res, user, body }) => {
    ready();
    take('changes', user.id);
    const here = cookieId(req);
    const id = body && body.id !== undefined ? str(body.id, 60) : here;
    if (!id && !(body && body.id !== undefined)) return { devices: await listed(req, user) };
    if (!KEY_ID.test(id)) throw new HttpError(404, 'not_found');
    const removed = await db.deleteNoticeKeys({ id, userId: user.id });
    if (!removed && id !== here) throw new HttpError(404, 'not_found');
    if (removed) audit('notice_key_stopped', user, id);
    if (id === here) setCookie(res, '');
    return { devices: (await listed(req, user)).filter((d) => d.id !== id) };
  }, opt);

  route('GET', '/api/device-notices', async ({ req, res }) => {
    ready();
    res.setHeader('Cache-Control', 'no-store');
    const m = BEARER.exec(String(req.headers.authorization || ''));
    if (!m) throw new HttpError(401, 'invalid_key');
    const hash = hashOf(m[1]);
    const key = await db.findNoticeKeyByHash(hash);
    if (!key || !sameHash(key.tokenHash, hash)) throw new HttpError(401, 'invalid_key');
    if ((key.lastUsedAt || key.createdAt) < idleSince()) {
      await db.deleteNoticeKeys({ id: key.id });
      throw new HttpError(401, 'invalid_key');
    }
    const user = await db.findUserById(key.userId);
    if (!user || user.active === false || locked(user)) {
      await db.deleteNoticeKeys({ id: key.id });
      throw new HttpError(401, 'invalid_key');
    }
    take('reads', key.id);
    await db.touchNoticeKey({ id: key.id, at: new Date().toISOString() });
    const outside = actsAsAdmin(access, user) && !ctx.network.adminAllowed(clientIp(req, trustProxy));
    if (outside || user.mustChangePassword === true || access.needsTwoFactorSetup(user)) return { items: [] };
    const lang = [user.lang, key.lang].find((code) => languages.isEnabled(code, settings)) || languages.defaultLang(settings);
    const { timezone: timeZone } = AR.settingsOf(settings);
    const { items } = await ctx.noticesFor(user);
    return { items: items.filter((n) => n.unread).map((n) => ({ id: idOf(n), at: n.at, text: noticeWords(n, { lang, timeZone }), href: pathOf(n.href) })) };
  }, { ...opt, public: true });
}

module.exports = { register, idOf, pathOf, COOKIE };
