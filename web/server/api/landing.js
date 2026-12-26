'use strict';

/**
 * Public front page ("/") and its back-office settings (Admin → Front page).
 * The page reads GET /api/landing; admins change it with the routes under /api/admin/landing.
 */

const { HttpError } = require('../lib/http');
const { sha256 } = require('../lib/uploads');
const { checkUpload } = require('../lib/file-checks/pool');
const { sendFile, PUBLIC_MEDIA_CACHE } = require('../lib/static');
const { clientIp } = require('../lib/security');
const landing = require('../lib/landing');
const { LANDING_SHAPE, rejectUnknown } = require('../lib/admin-guard');

function register(route, { config, settings, access, siteFiles }) {
  const requireAdmin = (user) => access.require(user, 'admin.settings');
  const current = () => landing.normalize(settings.get().landing);
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const lang = (params) => {
    if (!landing.LANGS.includes(params.lang)) throw new HttpError(404, 'not_found');
    return params.lang;
  };
  const save = (value) => settings.saveOverrides({ ...settings.getOverrides(), landing: value });

  route('GET', '/api/landing', async () => landing.publicView(settings.get().landing), { feature: 'landing', public: true });

  route('GET', '/api/landing/banner/:lang', async ({ req, res, params }) => {
    const banner = current().hero.banner[lang(params)];
    if (!banner) throw new HttpError(404, 'not_found');
    const sent = await sendFile(req, res, siteFiles.path(banner.file), { headers: { 'Cache-Control': PUBLIC_MEDIA_CACHE } });
    if (!sent) throw new HttpError(404, 'not_found');
    return undefined;
  }, { feature: 'landing', public: true });

  route('GET', '/api/admin/landing', async ({ user }) => {
    requireAdmin(user);
    return landing.adminView(settings.get().landing);
  }, { feature: 'landing' });

  route('POST', '/api/admin/landing', async ({ req, user, body }) => {
    requireAdmin(user);
    rejectUnknown(body, LANDING_SHAPE);
    const before = current();
    const { value, errors } = landing.validate({ ...(body && typeof body === 'object' ? body : {}), enabled: before.enabled }, before, settings);
    if (Object.keys(errors).length) {
      const err = new HttpError(400, 'invalid_settings');
      err.fields = errors;
      throw err;
    }
    save(value);
    settings.audit({ action: 'landing_saved', fields: changed(before, value), by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
    return landing.adminView(settings.get().landing);
  }, { feature: 'landing' });

  route('POST', '/api/admin/landing/banner/:lang', async ({ req, user, body, purpose, params }) => {
    requireAdmin(user);
    const which = lang(params);
    const type = await checkUpload(body, purpose);
    if (type.width < type.height) throw new HttpError(422, 'banner_not_wide');
    const file = `banner-${which}-${sha256(body).slice(0, 16)}.webp`;
    siteFiles.save(file, body);
    const value = current();
    const previous = value.hero.banner[which];
    value.hero.banner[which] = { file, width: type.width, height: type.height };
    save(value);
    if (previous && previous.file !== file) siteFiles.remove(previous.file);
    settings.audit({ action: 'landing_banner_set', name: which, by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
    return landing.adminView(settings.get().landing);
  }, { feature: 'landing', upload: 'banner' });

  route('POST', '/api/admin/landing/banner/:lang/delete', async ({ req, user, params }) => {
    requireAdmin(user);
    const which = lang(params);
    const value = current();
    const previous = value.hero.banner[which];
    if (!previous) throw new HttpError(404, 'not_found');
    value.hero.banner[which] = null;
    save(value);
    siteFiles.remove(previous.file);
    settings.audit({ action: 'landing_banner_removed', name: which, by: user.id, byName: user.name, ip: clientIp(req, trustProxy) });
    return landing.adminView(settings.get().landing);
  }, { feature: 'landing' });
}

/** Names of the fields that changed, for the history (never the values). */
function changed(before, after, prefix = '') {
  const out = [];
  for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const a = before ? before[key] : undefined;
    const b = after ? after[key] : undefined;
    const name = prefix ? `${prefix}.${key}` : key;
    if (a && b && typeof a === 'object' && typeof b === 'object') out.push(...changed(a, b, name));
    else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(name);
  }
  return out;
}

module.exports = { register };
