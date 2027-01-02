'use strict';

const path = require('node:path');
const { HttpError, str } = require('../lib/http');
const imports = require('../lib/imports');
const { createProof } = require('../lib/proof');
const languages = require('../lib/languages');
const { createRateLimiter } = require('../lib/rate-limit');
const { RateLimited } = require('../lib/rate-limits');

require('../lib/imports/accounts');
require('../lib/imports/org-units');

const FORMATS = new Set(['csv', 'xlsx']);
const EXPORTS_PER_MINUTE = 20;

function register(route, ctx) {
  const { db, settings, access, auth, mail = null } = ctx;
  let store = null;
  const tokens = () => {
    if (!settings.privateDir) throw new HttpError(404, 'not_available');
    store = store || imports.createTokenStore(path.join(settings.privateDir, 'imports'));
    return store;
  };
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, by: user.id, byName: user.name }) });
  const on = (key) => !key || !ctx.features || typeof ctx.features.on !== 'function' || ctx.features.on(key);
  const context = (user, req) => ({ db, settings, access, auth, mail, facultySites: ctx.facultySites, secondAdmin: ctx.secondAdmin || null, user, req, state: {} });
  const formatOf = (query) => (FORMATS.has(query.get('format')) ? query.get('format') : 'csv');
  const langOf = (query) => (languages.isEnabled(query.get('lang'), settings) ? query.get('lang') : languages.defaultLang(settings));
  const opt = { feature: 'imports' };
  const exportsLimit = createRateLimiter({ max: EXPORTS_PER_MINUTE, windowMinutes: 1 });

  const demoLocked = (type) => Boolean(ctx.demoGuard) && ctx.demoGuard.isLockedRoute('GET', `/api/imports/${type.key}/export`);
  const active = (type, user, req) => on(type.feature) && !demoLocked(type) && (typeof type.enabled !== 'function' || type.enabled(context(user, req)));

  function need(user, key, req, { exporting = false } = {}) {
    const type = imports.getType(key);
    if (!type || !active(type, user, req)) throw new HttpError(404, 'not_found');
    if (exporting && type.exportPermissions) access.requireAny(user, [type.permission, ...type.exportPermissions]);
    else access.require(user, type.permission);
    return type;
  }

  route('GET', '/api/imports/types', async ({ user, req, query }) => {
    const lang = langOf(query);
    const list = imports.listTypes().filter((t) => access.can(user, t.permission) && active(t, user, req));
    const view = (t) => ({ ...imports.typeView(t, context(user, req), lang), ...(ctx.demoGuard ? { exportOnly: true } : {}) });
    return { types: list.map(view), maxBytes: 5 * 1024 * 1024 };
  }, opt);

  route('GET', '/api/imports/:type/template', async ({ user, req, res, params, query }) => {
    const type = need(user, params.type, req);
    await imports.sendTemplate(res, type, context(user, req), { format: formatOf(query), lang: langOf(query) });
  }, opt);

  route('POST', '/api/imports/:type/preview', async ({ user, req, params, body }) => {
    const type = need(user, params.type, req);
    return imports.preview(type, body, context(user, req), tokens());
  }, { ...opt, upload: 'import' });

  route('POST', '/api/imports/:type/commit', async ({ user, req, params, body }) => {
    const type = need(user, params.type, req);
    return imports.commit(type, { token: str(body.token, 64), skipInvalid: body.skipInvalid === true }, context(user, req), tokens(), {
      prove: () => proof.prove(req, user, body),
    });
  }, opt);

  route('GET', '/api/imports/:type/export', async ({ user, req, res, params, query }) => {
    const type = need(user, params.type, req, { exporting: true });
    const wait = exportsLimit.take(user.id);
    if (wait) throw new RateLimited('too_many_requests', wait);
    await imports.sendExport(res, type, context(user, req), { format: formatOf(query), query });
    settings.audit({ action: 'import_exported', name: `${type.key} (${formatOf(query)})`, by: user.id, byName: user.name });
  }, opt);
}

module.exports = { register };
