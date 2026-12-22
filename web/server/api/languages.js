'use strict';

const { HttpError, serializeCookie, appendCookie } = require('../lib/http');
const { createProof } = require('../lib/proof');
const { clientIp } = require('../lib/security');
const { publicUser } = require('../lib/auth');
const languages = require('../lib/languages');
const { ANY, rejectUnknown } = require('../lib/admin-guard');

const COOKIE_AGE = 365 * 24 * 3600;

function register(route, ctx) {
  const { db, auth, config, settings, access, mail = null } = ctx;
  const trustProxy = Boolean(((config && config.app && config.app.server) || {}).trustProxy);
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const secure = () => (typeof ctx.secureCookies === 'function' ? ctx.secureCookies() : false);
  const langCookie = (code) => serializeCookie('scx_lang', code, { maxAge: COOKIE_AGE, secure: secure() }).replace('; HttpOnly', '');

  route('POST', '/api/me/language', async ({ res, user, body }) => {
    if (typeof db.updateUser !== 'function') throw new HttpError(404, 'not_available');
    const code = body && body.lang;
    if (!languages.isEnabled(code, settings)) {
      const err = new HttpError(400, 'invalid_fields');
      err.fields = { lang: 'invalid' };
      throw err;
    }
    const updated = user.lang === code ? user : await db.updateUser(user.id, { lang: code });
    appendCookie(res, langCookie(code));
    return { lang: code, user: publicUser(updated || user) };
  }, { feature: 'accounts' });

  route('GET', '/api/admin/languages', async ({ user }) => {
    access.require(user, 'admin.settings');
    return languages.adminState(settings);
  }, { feature: 'admin' });

  route('POST', '/api/admin/languages', async ({ req, user, body }) => {
    access.require(user, 'admin.settings');
    rejectUnknown(body, { enabled: ANY, default: ANY });
    let plan;
    try {
      plan = languages.plan(body, settings);
    } catch (err) {
      if (!(err instanceof languages.LanguageError)) throw err;
      const e = new HttpError(400, err.code);
      if (err.field) e.fields = { [err.field]: err.code === 'invalid_fields' ? 'invalid' : err.code };
      throw e;
    }
    await proof.prove(req, user, body);
    if (!plan.changed) return languages.adminState(settings);
    languages.save(settings, { enabled: plan.next.enabled, default: plan.next.default });
    settings.audit({
      action: 'languages_changed',
      name: [
        ...plan.turnedOn.map((c) => `${c} on`),
        ...plan.turnedOff.map((c) => `${c} off`),
        ...(plan.defaultChanged ? [`default ${plan.next.default}`] : []),
      ].join(', '),
      fields: [...(plan.turnedOn.length || plan.turnedOff.length ? ['enabled'] : []), ...(plan.defaultChanged ? ['default'] : [])],
      by: user.id,
      byName: user.name,
      ip: clientIp(req, trustProxy),
    });
    return languages.adminState(settings);
  }, { feature: 'admin' });
}

module.exports = { register };
